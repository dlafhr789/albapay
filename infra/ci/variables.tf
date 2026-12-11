variable "name" {
  description = "리소스 이름 접두사"
  type        = string
  default     = "albapay"
}

variable "region" {
  description = "AWS 리전. IAM은 전역 서비스라 공급자 설정에만 쓴다"
  type        = string
  default     = "ap-northeast-2"
}

variable "github_repository" {
  description = "배포 역할을 쓸 수 있는 GitHub 저장소(owner/name)"
  type        = string
  default     = "dlafhr789/albapay"
}

variable "github_subject_repository" {
  description = "OIDC 토큰 sub의 저장소 부분. 이 저장소는 GitHub의 변경 불가 sub(immutable subject)를 써서 owner@소유자ID/name@저장소ID 형식이다. 설정은 gh api repos/<저장소>/actions/oidc/customization/sub로 본다"
  type        = string
  default     = "dlafhr789@82028430/albapay@1440541431"
}

variable "github_environment" {
  description = "배포 역할을 쓸 수 있는 GitHub Actions 환경. 저장소 설정에서 main 브랜치만 쓰게 묶는다"
  type        = string
  default     = "production"
}

variable "github_oidc_provider_arn" {
  description = "계정에 GitHub OIDC 공급자가 이미 있으면 그 ARN. null이면 새로 만든다. 공급자는 주소마다 계정에 하나만 둘 수 있다"
  type        = string
  default     = null
}
