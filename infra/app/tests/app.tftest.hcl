# AWS에 접속하지 않고 구성을 검사한다. 공급자를 가짜(mock)로 바꿔서 리소스를 만든 것처럼 값을 채운다.
# 실행: terraform -chdir=infra/app init -backend=false && terraform -chdir=infra/app test

mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "111111111111" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::111111111111:role/mock" }
  }
  mock_resource "aws_lambda_function" {
    defaults = { arn = "arn:aws:lambda:ap-northeast-2:111111111111:function:mock" }
  }
  mock_resource "aws_dynamodb_table" {
    defaults = { arn = "arn:aws:dynamodb:ap-northeast-2:111111111111:table/mock" }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = { arn = "arn:aws:logs:ap-northeast-2:111111111111:log-group:mock" }
  }
  mock_resource "aws_s3_bucket" {
    defaults = {
      arn                         = "arn:aws:s3:::albapay-web-mock"
      bucket_regional_domain_name = "albapay-web-mock.s3.ap-northeast-2.amazonaws.com"
    }
  }
  mock_resource "aws_lambda_function_url" {
    defaults = { function_url = "https://abc123.lambda-url.ap-northeast-2.on.aws/" }
  }
  mock_resource "aws_cloudfront_function" {
    defaults = { arn = "arn:aws:cloudfront::111111111111:function/albapay-spa-routing" }
  }
  mock_resource "aws_budgets_budget" {
    defaults = { arn = "arn:aws:budgets::111111111111:budget/albapay-monthly" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:ap-northeast-2:111111111111:albapay-alerts" }
  }
  mock_resource "aws_cloudfront_distribution" {
    defaults = {
      arn         = "arn:aws:cloudfront::111111111111:distribution/EXAMPLE"
      domain_name = "d111111abcdef8.cloudfront.net"
    }
  }
}

mock_provider "archive" {}

variables {
  alert_email = "alerts@example.com"
}

run "app" {
  command = apply

  assert {
    condition     = aws_dynamodb_table.main.deletion_protection_enabled && aws_dynamodb_table.main.point_in_time_recovery[0].enabled
    error_message = "테이블은 삭제 방지와 시점 복구를 켜야 한다."
  }

  assert {
    condition     = alltrue([for fn in aws_lambda_function.this : fn.runtime == "nodejs24.x" && fn.architectures == tolist(["arm64"])])
    error_message = "Lambda는 nodejs24.x, arm64여야 한다."
  }

  assert {
    condition     = aws_lambda_function_url.api.authorization_type == "AWS_IAM"
    error_message = "Function URL은 서명한 요청만 받아야 한다."
  }

  assert {
    condition = (
      aws_lambda_permission.cloudfront_function_url.action == "lambda:InvokeFunctionUrl" &&
      aws_lambda_permission.cloudfront_invoke.action == "lambda:InvokeFunction" &&
      aws_lambda_permission.cloudfront_function_url.source_arn == aws_cloudfront_distribution.main.arn &&
      aws_lambda_permission.cloudfront_invoke.source_arn == aws_cloudfront_distribution.main.arn
    )
    error_message = "CloudFront 배포 하나에만 두 호출 권한을 모두 줘야 한다."
  }

  assert {
    condition     = one([for o in aws_cloudfront_distribution.main.origin : o.domain_name if o.origin_id == "api"]) == "abc123.lambda-url.ap-northeast-2.on.aws"
    error_message = "API 오리진은 Function URL의 호스트 이름이어야 한다."
  }

  assert {
    condition = (
      aws_cloudfront_distribution.main.ordered_cache_behavior[0].path_pattern == "/api/*" &&
      aws_cloudfront_distribution.main.ordered_cache_behavior[0].target_origin_id == "api" &&
      aws_cloudfront_distribution.main.ordered_cache_behavior[0].cache_policy_id == data.aws_cloudfront_cache_policy.disabled.id
    )
    error_message = "/api/*는 캐시하지 않고 Lambda로 보내야 한다."
  }

  assert {
    condition = (
      aws_cloudfront_distribution.main.ordered_cache_behavior[1].path_pattern == "/cal/*" &&
      aws_cloudfront_distribution.main.ordered_cache_behavior[1].target_origin_id == "api" &&
      aws_cloudfront_distribution.main.ordered_cache_behavior[1].cache_policy_id == data.aws_cloudfront_cache_policy.disabled.id &&
      toset(aws_cloudfront_distribution.main.ordered_cache_behavior[1].allowed_methods) == toset(["GET", "HEAD"]) &&
      length(aws_cloudfront_distribution.main.ordered_cache_behavior[1].function_association) == 0
    )
    error_message = "/cal/*는 읽기만 받고, 캐시하지 않고 Lambda로 보내야 한다."
  }

  assert {
    condition = (
      anytrue([
        for association in aws_cloudfront_distribution.main.default_cache_behavior[0].function_association :
        association.event_type == "viewer-request" && association.function_arn == aws_cloudfront_function.spa_routing.arn
      ]) &&
      length(aws_cloudfront_distribution.main.ordered_cache_behavior[0].function_association) == 0
    )
    error_message = "웹앱 경로 함수는 S3 동작에만 붙고 /api/*에는 붙지 않아야 한다."
  }

  assert {
    condition = (
      aws_cloudfront_distribution.main.ordered_cache_behavior[2].path_pattern == "/mcp" &&
      aws_cloudfront_distribution.main.ordered_cache_behavior[2].target_origin_id == "mcp" &&
      aws_cloudfront_distribution.main.ordered_cache_behavior[2].cache_policy_id == data.aws_cloudfront_cache_policy.disabled.id &&
      contains(aws_cloudfront_distribution.main.ordered_cache_behavior[2].allowed_methods, "POST") &&
      aws_cloudfront_distribution.main.ordered_cache_behavior[2].response_headers_policy_id == aws_cloudfront_response_headers_policy.security.id
    )
    error_message = "/mcp는 POST를 받고, 캐시하지 않고, MCP 함수로 보내야 한다."
  }

  assert {
    condition = (
      aws_lambda_function_url.mcp.authorization_type == "NONE" &&
      aws_lambda_function_url.mcp.function_name == aws_lambda_function.this["mcp"].function_name &&
      one([for o in aws_cloudfront_distribution.main.origin : o.domain_name if o.origin_id == "mcp"]) == split("/", aws_lambda_function_url.mcp.function_url)[2]
    )
    error_message = "인증 없이 받는 Function URL은 MCP 함수 것이어야 하고, /mcp 오리진이 그 URL을 가리켜야 한다."
  }

  assert {
    condition = (
      aws_lambda_permission.mcp_function_url.function_name == aws_lambda_function.this["mcp"].function_name &&
      aws_lambda_permission.mcp_invoke.function_name == aws_lambda_function.this["mcp"].function_name
    )
    error_message = "누구나 부를 수 있는 권한은 MCP 함수에만 줘야 한다."
  }

  assert {
    condition     = output.mcp_url == "https://d111111abcdef8.cloudfront.net/mcp"
    error_message = "mcp_url 출력이 CloudFront 도메인의 /mcp가 아니다."
  }

  assert {
    condition     = aws_s3_bucket_public_access_block.web.block_public_policy && aws_s3_bucket_public_access_block.web.restrict_public_buckets
    error_message = "웹 버킷은 공개 접근을 막아야 한다."
  }

  assert {
    condition     = aws_scheduler_schedule.materializer.schedule_expression_timezone == "Asia/Seoul"
    error_message = "매일 도는 작업은 서울 시간으로 돌아야 한다."
  }

  assert {
    condition = alltrue(concat(
      [for alarm in [
        aws_cloudwatch_metric_alarm.api_error_logs,
        aws_cloudwatch_metric_alarm.api_lambda_errors,
        aws_cloudwatch_metric_alarm.api_invocation_spike,
        aws_cloudwatch_metric_alarm.lambda_throttles,
        aws_cloudwatch_metric_alarm.materializer_errors,
        aws_cloudwatch_metric_alarm.materializer_missed,
      ] : contains(alarm.alarm_actions, aws_sns_topic.alerts.arn)],
      [for alarm in aws_cloudwatch_metric_alarm.dynamodb_throttles : contains(alarm.alarm_actions, aws_sns_topic.alerts.arn)],
    ))
    error_message = "모든 알람은 알림 주제로 보내야 한다."
  }

  assert {
    condition     = aws_cloudwatch_metric_alarm.materializer_missed.treat_missing_data == "breaching" && aws_cloudwatch_metric_alarm.materializer_missed.evaluation_periods * aws_cloudwatch_metric_alarm.materializer_missed.period > 86400
    error_message = "매일 도는 작업이 하루 넘게 실행되지 않으면 알려야 한다."
  }

  assert {
    condition     = length(aws_sns_topic_subscription.alerts_email) == 1 && aws_sns_topic_subscription.alerts_email[0].protocol == "email"
    error_message = "alert_email이 있으면 알람을 메일로 받아야 한다."
  }

  assert {
    condition = (
      one([for n in aws_budgets_budget.monthly[0].notification : n.subscriber_sns_topic_arns if n.notification_type == "ACTUAL"]) == toset([aws_sns_topic.budget.arn]) &&
      aws_sns_topic_subscription.breaker.endpoint == aws_lambda_function.breaker.arn &&
      aws_lambda_permission.breaker_sns.source_arn == aws_sns_topic.budget.arn &&
      aws_lambda_function.breaker.environment[0].variables["DISTRIBUTION_ID"] == aws_cloudfront_distribution.main.id
    )
    error_message = "실제 비용이 예산을 넘으면 차단기가 이 배포를 꺼야 한다."
  }

  assert {
    condition     = contains(aws_cloudwatch_metric_alarm.breaker_invoked.alarm_actions, aws_sns_topic.alerts.arn)
    error_message = "차단기가 돌면 메일로 알려야 한다."
  }

  assert {
    condition = (
      length(jsondecode(aws_cloudwatch_dashboard.main.dashboard_body).widgets) > 0 &&
      length(one([for w in jsondecode(aws_cloudwatch_dashboard.main.dashboard_body).widgets : w.properties.alarms if w.type == "alarm"])) == 9 &&
      alltrue([for w in jsondecode(aws_cloudwatch_dashboard.main.dashboard_body).widgets : w.x + w.width <= 24])
    )
    error_message = "대시보드는 알람 9개를 모두 보여 주고, 위젯이 24칸 격자를 넘지 않아야 한다."
  }

  assert {
    condition     = output.url == "https://d111111abcdef8.cloudfront.net"
    error_message = "url 출력이 CloudFront 도메인이 아니다."
  }
}
