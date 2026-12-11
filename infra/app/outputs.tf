output "table_name" {
  description = "DynamoDB 테이블 이름. 토큰을 발급할 때 TABLE_NAME으로 쓴다"
  value       = aws_dynamodb_table.main.name
}

output "lambda_functions" {
  description = "Lambda 함수 이름"
  value       = merge({ for key, fn in aws_lambda_function.this : key => fn.function_name }, { breaker = aws_lambda_function.breaker.function_name })
}

output "url" {
  description = "웹앱과 API 주소"
  value       = "https://${aws_cloudfront_distribution.main.domain_name}"
}

output "mcp_url" {
  description = "Claude 커스텀 커넥터에 등록하는 MCP 서버 주소"
  value       = "https://${aws_cloudfront_distribution.main.domain_name}/mcp"
}

output "distribution_id" {
  description = "캐시를 비울 때 쓰는 CloudFront 배포 ID"
  value       = aws_cloudfront_distribution.main.id
}

output "web_bucket" {
  description = "웹앱 정적 파일을 올리는 버킷"
  value       = aws_s3_bucket.web.bucket
}

output "dashboard_url" {
  description = "CloudWatch 대시보드 주소. AWS 콘솔에 로그인한 브라우저에서 연다"
  value       = "https://${var.region}.console.aws.amazon.com/cloudwatch/home?region=${var.region}#dashboards/dashboard/${aws_cloudwatch_dashboard.main.dashboard_name}"
}
