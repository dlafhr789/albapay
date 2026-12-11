variable "name" {
  description = "리소스 이름 접두사"
  type        = string
  default     = "albapay"
}

variable "region" {
  description = "DynamoDB, Lambda, S3를 만들 리전. CloudFront는 전역 서비스라 리전과 상관없다"
  type        = string
  default     = "ap-northeast-2"
}

variable "log_retention_days" {
  description = "Lambda 로그 보관 기간(일)"
  type        = number
  default     = 30
}

variable "alert_email" {
  description = "예산 알림과 CloudWatch 알람을 받을 이메일. null이면 예산을 만들지 않고 알람 메일 구독도 하지 않는다. terraform.tfvars에 넣고 커밋하지 않는다"
  type        = string
  default     = null
}

variable "monthly_budget_usd" {
  description = "월 예산(USD). 계정 전체 비용 기준이다"
  type        = number
  default     = 5
}

variable "api_invocation_alarm_threshold" {
  description = "API 호출이 5분에 이 횟수를 넘으면 알린다. 한 사람이 앱을 쓸 때는 5분에 수십 번이다"
  type        = number
  default     = 1000
}

variable "github_repository" {
  description = "이 저장소의 owner/name. 대시보드에서 운영 문서로 가는 링크에 쓴다"
  type        = string
  default     = "dlafhr789/albapay"
}
