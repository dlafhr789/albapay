output "deploy_role_arn" {
  description = "GitHub 저장소의 production 환경 비밀 AWS_DEPLOY_ROLE_ARN에 넣는다. 계정 ID가 들어 있어서 커밋하지 않는다"
  value       = aws_iam_role.deploy.arn
}
