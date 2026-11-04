# 문제가 생기면 메일로 알린다. 받는 주소는 예산 알림과 같은 alert_email이다.
#
# 알람은 상시 무료 한도(알람 지표 10개, 사용자 지정 지표 10개) 안에 들도록 꼭 필요한 것만 둔다.
# 지표 하나를 보는 알람 하나가 알람 지표 하나로 세어진다. 목록과 이유는 docs/monitoring.md에 있다.

resource "aws_sns_topic" "alerts" {
  name = "${var.name}-alerts"
  # AWS 관리형 키(alias/aws/sns)로 암호화하면 CloudWatch가 이 주제에 보내지 못한다.
  # 고객 관리형 키는 월 1달러가 들고, 알림 내용은 알람 이름과 지표 값뿐이라 암호화하지 않는다.
}

# 메일 구독은 받은 메일의 링크를 눌러 확인해야 시작된다.
resource "aws_sns_topic_subscription" "alerts_email" {
  count = var.alert_email == null ? 0 : 1

  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

locals {
  alarm_actions = [aws_sns_topic.alerts.arn]
  # 로그에서 만든 지표를 담는 이름공간
  metric_namespace = "Albapay"
}

# ── API ─────────────────────────────────────────────────

# API는 처리하지 못한 오류를 500으로 바꿔 돌려주므로 Lambda의 Errors 지표에 잡히지 않는다.
# 대신 onError가 남기는 ERROR 로그를 세어 지표로 만든다.
resource "aws_cloudwatch_log_metric_filter" "api_errors" {
  name           = "${var.name}-api-errors"
  log_group_name = aws_cloudwatch_log_group.lambda["api"].name
  # Lambda 로그 형식이 JSON이라 console.error는 level이 ERROR인 줄이 된다.
  pattern = "{ $.level = \"ERROR\" }"

  metric_transformation {
    name      = "ApiErrorLogs"
    namespace = local.metric_namespace
    value     = "1"
    unit      = "Count"
  }
}

resource "aws_cloudwatch_metric_alarm" "api_error_logs" {
  alarm_name        = "${var.name}-api-error-logs"
  alarm_description = "API가 500으로 답한 요청이 있다. 로그 그룹 /aws/lambda/${var.name}-api에서 level이 ERROR인 줄을 본다."

  namespace           = local.metric_namespace
  metric_name         = aws_cloudwatch_log_metric_filter.api_errors.metric_transformation[0].name
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"

  alarm_actions = local.alarm_actions
  ok_actions    = local.alarm_actions
}

# 시간 초과, 메모리 부족, 시작 실패처럼 Hono까지 가지 못한 오류
resource "aws_cloudwatch_metric_alarm" "api_lambda_errors" {
  alarm_name        = "${var.name}-api-lambda-errors"
  alarm_description = "API Lambda가 시간 초과나 메모리 부족으로 실패했다."

  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.this["api"].function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"

  alarm_actions = local.alarm_actions
  ok_actions    = local.alarm_actions
}

# 토큰 없이 요청을 퍼부어도 401로 끝나기 전에 Lambda는 실행된다. 비용 집계보다 몇 시간 빨리 알 수 있다.
resource "aws_cloudwatch_metric_alarm" "api_invocation_spike" {
  alarm_name        = "${var.name}-api-invocation-spike"
  alarm_description = "API 호출이 5분에 ${var.api_invocation_alarm_threshold}번을 넘었다. 한 사람이 쓰는 양이 아니다."

  namespace           = "AWS/Lambda"
  metric_name         = "Invocations"
  dimensions          = { FunctionName = aws_lambda_function.this["api"].function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanThreshold"
  threshold           = var.api_invocation_alarm_threshold
  treat_missing_data  = "notBreaching"

  alarm_actions = local.alarm_actions
  ok_actions    = local.alarm_actions
}

# 함수를 가리지 않는 계정 전체 지표 하나로 모든 함수의 쓰로틀을 본다.
resource "aws_cloudwatch_metric_alarm" "lambda_throttles" {
  alarm_name        = "${var.name}-lambda-throttles"
  alarm_description = "Lambda 동시 실행 한도에 걸려 거부된 호출이 있다."

  namespace           = "AWS/Lambda"
  metric_name         = "Throttles"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"

  alarm_actions = local.alarm_actions
  ok_actions    = local.alarm_actions
}

# ── 매일 도는 작업 ───────────────────────────────────────

resource "aws_cloudwatch_metric_alarm" "materializer_errors" {
  alarm_name        = "${var.name}-materializer-errors"
  alarm_description = "반복 규칙의 근무를 채우는 작업이 실패했다. 다음 날 실행이 같은 날짜부터 다시 채운다."

  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.this["materializer"].function_name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"

  alarm_actions = local.alarm_actions
  ok_actions    = local.alarm_actions
}

# 스케줄이 꺼지거나 권한이 깨지면 오류 없이 그냥 실행되지 않는다. 25시간 동안 한 번도 실행되지 않으면 알린다.
# 1시간 단위 25개를 모두 보는 이유: 하루 단위 하나로 보면 실행 시각이 몇 초만 밀려도 창 밖으로 빠질 수 있다.
resource "aws_cloudwatch_metric_alarm" "materializer_missed" {
  alarm_name        = "${var.name}-materializer-missed"
  alarm_description = "반복 규칙의 근무를 채우는 작업이 25시간 동안 실행되지 않았다. 스케줄(${var.name}-materializer)을 확인한다."

  namespace           = "AWS/Lambda"
  metric_name         = "Invocations"
  dimensions          = { FunctionName = aws_lambda_function.this["materializer"].function_name }
  statistic           = "Sum"
  period              = 3600
  evaluation_periods  = 25
  datapoints_to_alarm = 25
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  # 실행되지 않은 시간에는 지표가 아예 없다. 없는 것을 '실행 안 됨'으로 센다.
  treat_missing_data = "breaching"

  alarm_actions = local.alarm_actions
  ok_actions    = local.alarm_actions
}

# ── DynamoDB ───────────────────────────────────────────

# 프로비저닝 용량(읽기·쓰기 각 10)을 넘은 요청은 요금 대신 거부로 끝난다. 거부가 생기면 용량을 다시 본다.
resource "aws_cloudwatch_metric_alarm" "dynamodb_throttles" {
  for_each = {
    read  = "ReadThrottleEvents"
    write = "WriteThrottleEvents"
  }

  alarm_name        = "${var.name}-dynamodb-${each.key}-throttles"
  alarm_description = "DynamoDB ${each.key == "read" ? "읽기" : "쓰기"}가 프로비저닝 용량을 넘어 거부됐다."

  namespace           = "AWS/DynamoDB"
  metric_name         = each.value
  dimensions          = { TableName = aws_dynamodb_table.main.name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 1
  treat_missing_data  = "notBreaching"

  alarm_actions = local.alarm_actions
  ok_actions    = local.alarm_actions
}
