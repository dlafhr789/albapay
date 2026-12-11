# GitHub Actions가 AWS에 배포할 때 쓰는 IAM 역할. 이유는 docs/decisions/0006-github-actions-oidc-deploy.md에 있다.
#
# 액세스 키를 GitHub에 저장하지 않는다. 워크플로가 GitHub에서 받은 OIDC 토큰을 STS에 내고, 이 역할의 1시간짜리 자격 증명을 받는다.
# 토큰에는 저장소와 환경 이름이 들어 있어서, 이 저장소의 production 환경에서 도는 작업만 역할을 받을 수 있다.
#
# infra/app이 이 역할로 배포되므로, 이 구성은 infra/app과 따로 두고 사람이 로컬에서 apply한다.

data "aws_caller_identity" "current" {}

locals {
  account_id      = data.aws_caller_identity.current.account_id
  github_issuer   = "token.actions.githubusercontent.com"
  deploy_role     = "${var.name}-github-deploy"
  oidc_provider   = var.github_oidc_provider_arn != null ? var.github_oidc_provider_arn : aws_iam_openid_connect_provider.github[0].arn
  power_user_arn  = "arn:aws:iam::aws:policy/PowerUserAccess"
  deploy_role_arn = "arn:aws:iam::${local.account_id}:role/${local.deploy_role}"
}

# GitHub의 OIDC 공급자. AWS가 GitHub의 인증서를 직접 확인해서 지문(thumbprint)을 넣지 않아도 된다.
resource "aws_iam_openid_connect_provider" "github" {
  count = var.github_oidc_provider_arn == null ? 1 : 0

  url            = "https://${local.github_issuer}"
  client_id_list = ["sts.amazonaws.com"]
}

data "aws_iam_policy_document" "deploy_trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.oidc_provider]
    }

    condition {
      test     = "StringEquals"
      variable = "${local.github_issuer}:aud"
      values   = ["sts.amazonaws.com"]
    }

    # 환경을 쓰는 작업의 토큰은 sub가 repo:<저장소>:environment:<환경>이다.
    # 이 저장소는 변경 불가 sub를 써서 <저장소>에 소유자 ID와 저장소 ID가 붙는다(repo:owner@ID/name@ID:...).
    # 이름만 쓰는 sub와 달리, 저장소를 지우고 같은 이름으로 다시 만들어도 이 역할을 받지 못한다.
    # 다른 저장소, 다른 환경, 환경 없이 도는 작업(PR 검사 등)은 이 역할을 받지 못한다.
    condition {
      test     = "StringEquals"
      variable = "${local.github_issuer}:sub"
      values   = ["repo:${var.github_subject_repository}:environment:${var.github_environment}"]
    }
  }
}

# IAM 역할 설명은 ASCII와 라틴-1 문자만 받는다. 한글을 넣으면 CreateRole이 ValidationError로 실패한다.
resource "aws_iam_role" "deploy" {
  name                 = local.deploy_role
  description          = "Deploys infra/app from GitHub Actions (${var.github_repository}, ${var.github_environment})"
  assume_role_policy   = data.aws_iam_policy_document.deploy_trust.json
  max_session_duration = 3600
}

# 배포용 IAM 사용자와 같은 권한이다. PowerUserAccess는 IAM을 빼고 모든 서비스를 다룬다.
resource "aws_iam_role_policy_attachment" "deploy_power_user" {
  role       = aws_iam_role.deploy.name
  policy_arn = local.power_user_arn
}

# infra/app이 Lambda, Scheduler, 차단기의 IAM 역할을 만든다. 이름이 albapay-로 시작하는 역할만 다룬다.
data "aws_iam_policy_document" "deploy_roles" {
  statement {
    sid = "ManageAlbapayRoles"
    actions = [
      "iam:CreateRole",
      "iam:DeleteRole",
      "iam:GetRole",
      "iam:UpdateRole",
      "iam:UpdateAssumeRolePolicy",
      "iam:TagRole",
      "iam:UntagRole",
      "iam:PutRolePolicy",
      "iam:GetRolePolicy",
      "iam:DeleteRolePolicy",
      "iam:ListRolePolicies",
      "iam:ListAttachedRolePolicies",
      "iam:ListInstanceProfilesForRole",
      "iam:PassRole",
    ]
    resources = ["arn:aws:iam::${local.account_id}:role/${var.name}-*"]
  }

  # 자기 자신은 고치지 못하게 한다. 신뢰 정책이나 권한을 넓혀 다른 곳에서 이 역할을 쓰게 만들 수 없다.
  statement {
    sid    = "DenySelfEdit"
    effect = "Deny"
    actions = [
      "iam:DeleteRole",
      "iam:UpdateRole",
      "iam:UpdateAssumeRolePolicy",
      "iam:PutRolePolicy",
      "iam:DeleteRolePolicy",
      "iam:AttachRolePolicy",
      "iam:DetachRolePolicy",
      "iam:TagRole",
      "iam:UntagRole",
    ]
    resources = [local.deploy_role_arn]
  }
}

resource "aws_iam_role_policy" "deploy_roles" {
  name   = "${local.deploy_role}-roles"
  role   = aws_iam_role.deploy.id
  policy = data.aws_iam_policy_document.deploy_roles.json
}
