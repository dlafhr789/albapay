terraform {
  # S3 백엔드의 use_lockfile(DynamoDB 테이블 없이 상태 잠금)이 1.10부터 있다.
  required_version = ">= 1.10"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.71"
    }
  }

  # infra/app과 같은 상태 버킷에 키만 다르게 둔다.
  # terraform -chdir=infra/ci init -backend-config=../app/backend.hcl
  backend "s3" {
    key          = "ci/terraform.tfstate"
    use_lockfile = true
    encrypt      = true
  }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = {
      Project   = var.name
      ManagedBy = "terraform"
    }
  }
}
