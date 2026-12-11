# AWS에 접속하지 않고 배포 역할의 신뢰 조건을 검사한다.
# 실행: terraform -chdir=infra/ci init -backend=false && terraform -chdir=infra/ci test

mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "111111111111" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
  mock_resource "aws_iam_openid_connect_provider" {
    defaults = { arn = "arn:aws:iam::111111111111:oidc-provider/token.actions.githubusercontent.com" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::111111111111:role/albapay-github-deploy" }
  }
}


run "deploy_role" {
  command = plan

  assert {
    condition     = length(aws_iam_openid_connect_provider.github) == 1 && aws_iam_openid_connect_provider.github[0].client_id_list == toset(["sts.amazonaws.com"])
    error_message = "OIDC 공급자는 STS만 대상으로 해야 한다."
  }

  # 정책 문서의 JSON은 가짜지만, 문서에 넣는 조건 값은 그대로 검사할 수 있다.
  assert {
    condition = (
      one(data.aws_iam_policy_document.deploy_trust.statement).actions == toset(["sts:AssumeRoleWithWebIdentity"]) &&
      anytrue([for c in one(data.aws_iam_policy_document.deploy_trust.statement).condition :
      c.variable == "token.actions.githubusercontent.com:sub" && c.test == "StringEquals" && c.values == tolist(["repo:dlafhr789@82028430/albapay@1440541431:environment:production"])]) &&
      anytrue([for c in one(data.aws_iam_policy_document.deploy_trust.statement).condition :
      c.variable == "token.actions.githubusercontent.com:aud" && c.values == tolist(["sts.amazonaws.com"])])
    )
    error_message = "배포 역할은 이 저장소의 production 환경 토큰만 믿어야 한다."
  }

  assert {
    condition = anytrue([for st in data.aws_iam_policy_document.deploy_roles.statement :
    st.effect == "Deny" && st.resources == toset(["arn:aws:iam::111111111111:role/albapay-github-deploy"]) && contains(st.actions, "iam:UpdateAssumeRolePolicy")])
    error_message = "배포 역할은 자기 신뢰 정책과 권한을 고칠 수 없어야 한다."
  }

  # mock 공급자는 IAM의 문자 제한을 검사하지 않아서 여기서 막는다.
  assert {
    condition     = can(regex("^[\\x09\\x0A\\x0D\\x20-\\x7E]*$", aws_iam_role.deploy.description))
    error_message = "IAM 역할 설명에는 한글을 넣을 수 없다. AWS가 역할 생성을 거부한다."
  }

  assert {
    condition     = aws_iam_role.deploy.max_session_duration == 3600
    error_message = "배포 자격 증명은 1시간이면 충분하다."
  }

  assert {
    condition     = aws_iam_role_policy_attachment.deploy_power_user.policy_arn == "arn:aws:iam::aws:policy/PowerUserAccess"
    error_message = "배포 역할은 배포용 IAM 사용자와 같은 PowerUserAccess를 쓴다."
  }
}

run "existing_provider" {
  command = plan

  variables {
    github_oidc_provider_arn = "arn:aws:iam::111111111111:oidc-provider/token.actions.githubusercontent.com"
  }

  assert {
    condition     = length(aws_iam_openid_connect_provider.github) == 0
    error_message = "이미 있는 공급자를 넘기면 새로 만들지 않아야 한다."
  }
}
