# CloudWatch 대시보드 하나로 앱 전체 상태를 본다. 위에서부터 알람, API, CloudFront, DynamoDB, 매일 작업, 최근 오류 로그 순이다.
# 대시보드는 3개까지 무료(각 지표 50개)이고, 이 대시보드는 지표 23개를 쓴다.
# 위젯마다 무엇을 보는지는 docs/monitoring.md에 있다.

locals {
  dashboard_name = var.name
  api_function   = aws_lambda_function.this["api"].function_name
  mat_function   = aws_lambda_function.this["materializer"].function_name

  # CloudFront 지표는 전역 서비스라 us-east-1에만 쌓인다. 위젯에서 리전을 따로 지정한다.
  cloudfront_dims = ["DistributionId", aws_cloudfront_distribution.main.id, "Region", "Global"]

  dashboard_alarms = concat(
    [
      aws_cloudwatch_metric_alarm.api_error_logs.arn,
      aws_cloudwatch_metric_alarm.api_lambda_errors.arn,
      aws_cloudwatch_metric_alarm.api_invocation_spike.arn,
      aws_cloudwatch_metric_alarm.lambda_throttles.arn,
      aws_cloudwatch_metric_alarm.materializer_errors.arn,
      aws_cloudwatch_metric_alarm.materializer_missed.arn,
      aws_cloudwatch_metric_alarm.breaker_invoked.arn,
    ],
    [for alarm in aws_cloudwatch_metric_alarm.dynamodb_throttles : alarm.arn],
  )

  dashboard_widgets = [
    {
      type = "text", x = 0, y = 0, width = 24, height = 2
      properties = {
        markdown = join("\n", [
          "## 알바페이 운영 현황",
          "알람이 울리면 [모니터링 문서](https://github.com/${var.github_repository}/blob/main/docs/monitoring.md)의 '알림을 받았을 때'를 따른다. 시각은 브라우저 시간대로 보인다.",
        ])
      }
    },
    {
      type = "alarm", x = 0, y = 2, width = 24, height = 3
      properties = {
        title  = "알람"
        alarms = local.dashboard_alarms
      }
    },

    # ── API ──
    {
      type = "metric", x = 0, y = 5, width = 8, height = 6
      properties = {
        title  = "API 호출과 오류 (5분 합)"
        region = var.region
        stat   = "Sum"
        period = 300
        view   = "timeSeries"
        metrics = [
          ["AWS/Lambda", "Invocations", "FunctionName", local.api_function, { label = "호출" }],
          [local.metric_namespace, "ApiErrorLogs", { label = "500 응답", color = "#d62728" }],
          ["AWS/Lambda", "Errors", "FunctionName", local.api_function, { label = "시간 초과·실패", color = "#ff7f0e" }],
        ]
        yAxis = { left = { min = 0 } }
      }
    },
    {
      type = "metric", x = 8, y = 5, width = 8, height = 6
      properties = {
        title  = "API 응답 시간 (ms)"
        region = var.region
        period = 300
        view   = "timeSeries"
        metrics = [
          ["AWS/Lambda", "Duration", "FunctionName", local.api_function, { stat = "p50", label = "중앙값" }],
          ["AWS/Lambda", "Duration", "FunctionName", local.api_function, { stat = "p95", label = "95%" }],
          ["AWS/Lambda", "Duration", "FunctionName", local.api_function, { stat = "Maximum", label = "최대" }],
        ]
        yAxis = { left = { min = 0 } }
      }
    },
    {
      type = "metric", x = 16, y = 5, width = 8, height = 6
      properties = {
        title  = "Lambda 동시 실행과 쓰로틀"
        region = var.region
        period = 300
        view   = "timeSeries"
        metrics = [
          ["AWS/Lambda", "ConcurrentExecutions", "FunctionName", local.api_function, { stat = "Maximum", label = "API 동시 실행(최대)" }],
          ["AWS/Lambda", "Throttles", { stat = "Sum", label = "쓰로틀(계정 전체)", color = "#d62728" }],
        ]
        yAxis = { left = { min = 0 } }
      }
    },

    # ── CloudFront ──
    {
      type = "metric", x = 0, y = 11, width = 8, height = 6
      properties = {
        title   = "CloudFront 요청 (5분 합)"
        region  = "us-east-1"
        stat    = "Sum"
        period  = 300
        view    = "timeSeries"
        metrics = [concat(["AWS/CloudFront", "Requests"], local.cloudfront_dims, [{ label = "요청" }])]
        yAxis   = { left = { min = 0 } }
      }
    },
    {
      type = "metric", x = 8, y = 11, width = 8, height = 6
      properties = {
        title  = "CloudFront 오류 비율 (%)"
        region = "us-east-1"
        stat   = "Average"
        period = 300
        view   = "timeSeries"
        metrics = [
          concat(["AWS/CloudFront", "4xxErrorRate"], local.cloudfront_dims, [{ label = "4xx (토큰 없음 401 포함)" }]),
          concat(["AWS/CloudFront", "5xxErrorRate"], local.cloudfront_dims, [{ label = "5xx", color = "#d62728" }]),
        ]
        yAxis = { left = { min = 0, max = 100 } }
      }
    },
    {
      type = "metric", x = 16, y = 11, width = 8, height = 6
      properties = {
        title   = "이번 달 예상 요금 (USD, 계정 전체)"
        region  = "us-east-1"
        stat    = "Maximum"
        period  = 21600
        view    = "singleValue"
        metrics = [["AWS/Billing", "EstimatedCharges", "Currency", "USD", { label = "예상 요금" }]]
      }
    },

    # ── DynamoDB ──
    # 소비량 지표는 기간 합이라, 기간 초로 나눠 초당 값으로 바꿔야 프로비저닝 용량과 같은 단위가 된다.
    {
      type = "metric", x = 0, y = 17, width = 8, height = 6
      properties = {
        title  = "DynamoDB 읽기 (초당 용량 단위)"
        region = var.region
        period = 300
        view   = "timeSeries"
        metrics = [
          ["AWS/DynamoDB", "ConsumedReadCapacityUnits", "TableName", aws_dynamodb_table.main.name, { id = "read", stat = "Sum", visible = false }],
          [{ expression = "read / PERIOD(read)", label = "사용", id = "readPerSecond" }],
          ["AWS/DynamoDB", "ProvisionedReadCapacityUnits", "TableName", aws_dynamodb_table.main.name, { stat = "Average", label = "프로비저닝" }],
        ]
        yAxis = { left = { min = 0 } }
      }
    },
    {
      type = "metric", x = 8, y = 17, width = 8, height = 6
      properties = {
        title  = "DynamoDB 쓰기 (초당 용량 단위)"
        region = var.region
        period = 300
        view   = "timeSeries"
        metrics = [
          ["AWS/DynamoDB", "ConsumedWriteCapacityUnits", "TableName", aws_dynamodb_table.main.name, { id = "write", stat = "Sum", visible = false }],
          [{ expression = "write / PERIOD(write)", label = "사용", id = "writePerSecond" }],
          ["AWS/DynamoDB", "ProvisionedWriteCapacityUnits", "TableName", aws_dynamodb_table.main.name, { stat = "Average", label = "프로비저닝" }],
        ]
        yAxis = { left = { min = 0 } }
      }
    },
    {
      type = "metric", x = 16, y = 17, width = 8, height = 6
      properties = {
        title  = "DynamoDB 거부 (5분 합)"
        region = var.region
        stat   = "Sum"
        period = 300
        view   = "timeSeries"
        metrics = [
          ["AWS/DynamoDB", "ReadThrottleEvents", "TableName", aws_dynamodb_table.main.name, { label = "읽기 거부" }],
          ["AWS/DynamoDB", "WriteThrottleEvents", "TableName", aws_dynamodb_table.main.name, { label = "쓰기 거부" }],
        ]
        yAxis = { left = { min = 0 } }
      }
    },

    # ── 매일 작업, 차단기 ──
    {
      type = "metric", x = 0, y = 23, width = 12, height = 6
      properties = {
        title  = "매일 근무 채우기 (하루 합)"
        region = var.region
        stat   = "Sum"
        period = 86400
        view   = "bar"
        metrics = [
          ["AWS/Lambda", "Invocations", "FunctionName", local.mat_function, { label = "실행" }],
          ["AWS/Lambda", "Errors", "FunctionName", local.mat_function, { label = "실패", color = "#d62728" }],
        ]
        yAxis = { left = { min = 0 } }
      }
    },
    {
      type = "metric", x = 12, y = 23, width = 12, height = 6
      properties = {
        title  = "예산 초과 차단기 실행"
        region = var.region
        stat   = "Sum"
        period = 3600
        view   = "timeSeries"
        metrics = [
          ["AWS/Lambda", "Invocations", "FunctionName", aws_lambda_function.breaker.function_name, { label = "실행", color = "#d62728" }],
        ]
        yAxis = { left = { min = 0 } }
      }
    },

    # ── 로그 ──
    # Logs Insights 질의는 읽은 로그 양만큼 요금이 나가지만(GB당 0.0076달러) 로그가 하루 수 KB라 무시할 수준이다.
    {
      type = "log", x = 0, y = 29, width = 24, height = 7
      properties = {
        title  = "최근 오류 로그"
        region = var.region
        view   = "table"
        query = join(" | ", [
          "SOURCE '${aws_cloudwatch_log_group.lambda["api"].name}' | SOURCE '${aws_cloudwatch_log_group.lambda["materializer"].name}' | SOURCE '${aws_cloudwatch_log_group.breaker.name}'",
          "fields @timestamp, @log, level, message",
          "filter level = 'ERROR' or level = 'WARN'",
          "sort @timestamp desc",
          "limit 50",
        ])
      }
    },
  ]
}

resource "aws_cloudwatch_dashboard" "main" {
  dashboard_name = local.dashboard_name
  dashboard_body = jsonencode({ widgets = local.dashboard_widgets })
}
