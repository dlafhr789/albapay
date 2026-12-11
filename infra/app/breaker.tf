# 예산 초과 차단기. 실제 비용이 월 예산을 넘으면 CloudFront 배포를 꺼서 요청과 요금을 멈춘다.
#
#   AWS Budgets(실제 비용 100% 초과) -> SNS albapay-budget -> Lambda albapay-breaker -> CloudFront 배포 끄기
#
# 이유와 한계(비용 집계가 몇 시간 늦다, apply하면 다시 켜진다)는 docs/decisions/0005-budget-breaker.md에 있다.
#
# lambda.tf의 함수 묶음(for_each)에 넣지 않는다. 이 함수는 배포 ID를 환경 변수로 받는데,
# 배포가 api 함수의 Function URL을 쓰기 때문에 같은 묶음에 넣으면 의존 관계가 돈다.

locals {
  breaker_name = "${var.name}-breaker"
}

data "archive_file" "breaker" {
  type        = "zip"
  source_dir  = "${local.lambda_dist}/breaker"
  output_path = "${path.module}/.build/breaker.zip"
}

resource "aws_cloudwatch_log_group" "breaker" {
  name              = "/aws/lambda/${local.breaker_name}"
  retention_in_days = var.log_retention_days
}

resource "aws_iam_role" "breaker" {
  name               = local.breaker_name
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

# 이 배포 하나의 설정을 읽고 고치는 권한만 준다. 배포를 지우거나 다른 배포를 건드릴 수 없다.
data "aws_iam_policy_document" "breaker" {
  statement {
    sid       = "DisableDistribution"
    actions   = ["cloudfront:GetDistributionConfig", "cloudfront:UpdateDistribution"]
    resources = [aws_cloudfront_distribution.main.arn]
  }

  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.breaker.arn}:*"]
  }
}

resource "aws_iam_role_policy" "breaker" {
  name   = local.breaker_name
  role   = aws_iam_role.breaker.id
  policy = data.aws_iam_policy_document.breaker.json
}

resource "aws_lambda_function" "breaker" {
  function_name = local.breaker_name
  description   = "실제 비용이 월 예산을 넘으면 CloudFront 배포를 끈다"
  role          = aws_iam_role.breaker.arn

  runtime       = "nodejs24.x"
  architectures = ["arm64"]
  handler       = "index.handler"
  memory_size   = 128
  timeout       = 30

  filename         = data.archive_file.breaker.output_path
  source_code_hash = data.archive_file.breaker.output_base64sha256

  environment {
    variables = {
      DISTRIBUTION_ID = aws_cloudfront_distribution.main.id
      NODE_OPTIONS    = "--enable-source-maps"
    }
  }

  logging_config {
    log_format = "JSON"
    log_group  = aws_cloudwatch_log_group.breaker.name
  }

  depends_on = [aws_iam_role_policy.breaker]
}

# ── 예산 알림 -> 차단기 ─────────────────────────────────

resource "aws_sns_topic" "budget" {
  name = "${var.name}-budget"
}

# 이 계정의 Budgets만 이 주제에 보낼 수 있다. 다른 누구도 차단기를 부를 수 없다.
data "aws_iam_policy_document" "budget_topic" {
  statement {
    sid       = "AllowBudgets"
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.budget.arn]

    principals {
      type        = "Service"
      identifiers = ["budgets.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }

    condition {
      test     = "ArnLike"
      variable = "aws:SourceArn"
      values   = ["arn:aws:budgets::${local.account_id}:*"]
    }
  }
}

resource "aws_sns_topic_policy" "budget" {
  arn    = aws_sns_topic.budget.arn
  policy = data.aws_iam_policy_document.budget_topic.json
}

resource "aws_sns_topic_subscription" "breaker" {
  topic_arn = aws_sns_topic.budget.arn
  protocol  = "lambda"
  endpoint  = aws_lambda_function.breaker.arn
}

resource "aws_lambda_permission" "breaker_sns" {
  statement_id  = "AllowBudgetTopic"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.breaker.function_name
  principal     = "sns.amazonaws.com"
  source_arn    = aws_sns_topic.budget.arn
}

# 차단기가 돌았으면 메일로 알린다. 예산 초과 메일과 따로 와서, 서비스가 멈췄다는 것을 놓치지 않게 한다.
resource "aws_cloudwatch_metric_alarm" "breaker_invoked" {
  alarm_name        = "${local.breaker_name}-invoked"
  alarm_description = "예산 초과 차단기가 실행됐다. CloudFront 배포가 꺼져서 웹앱, API, 캘린더 피드가 멈췄다. 되살리는 방법은 docs/monitoring.md에 있다."

  namespace           = "AWS/Lambda"
  metric_name         = "Invocations"
  dimensions          = { FunctionName = aws_lambda_function.breaker.function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"

  alarm_actions = local.alarm_actions
}
