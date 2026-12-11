# 배포

AWS 계정 하나에 Terraform으로 배포한다. 처음 한 번은 로컬에서 아래 순서대로 하고, 그 뒤로는 `main`에 병합하면 GitHub Actions가 배포한다([7. 자동 배포](#7-자동-배포)). 구성은 셋으로 나뉜다.

| 폴더 | 만드는 것 | 상태 파일 |
| --- | --- | --- |
| `infra/bootstrap` | Terraform 상태를 담는 S3 버킷 | 로컬 `terraform.tfstate` |
| `infra/app` | 앱이 쓰는 모든 리소스 | 위 버킷 |
| `infra/ci` | GitHub Actions 배포용 OIDC 공급자와 IAM 역할 | 위 버킷(키만 다름) |

상태 버킷을 따로 만드는 이유는 `infra/app`의 상태를 저장할 곳이 `infra/app`보다 먼저 있어야 하기 때문이다. `infra/bootstrap`은 버킷 하나만 관리해서 상태 파일을 잃어도 `terraform import`로 다시 가져올 수 있다.

## 준비

- Terraform 1.10 이상. S3 백엔드의 `use_lockfile`(DynamoDB 테이블 없이 상태 잠금)이 1.10부터 있다.
- AWS CLI 2.32 이상. 아래의 `aws login`이 2.32부터 있다.
- 2025년 7월 15일 이후에 만든 계정이 무료 플랜(Free plan)이면 6개월이 지나거나 크레딧을 다 쓰면 계정이 닫힌다. 계속 쓸 앱이라 유료 플랜(Paid plan)으로 바꿔 둔다. 유료 플랜에서도 상시 무료 한도는 그대로 적용된다.

아래 명령 블록은 그대로 붙여 넣어도 되게 명령 줄에 주석을 달지 않았다. macOS 기본 셸인 zsh는 대화형으로 입력한 명령의 `#`을 주석으로 보지 않는다.

### 배포용 IAM 사용자

루트 계정 자격 증명은 CLI에 등록하지 않는다. 배포만 하는 IAM 사용자를 따로 만든다.

1. IAM 콘솔에서 사용자를 만들고 콘솔 접근을 켠다. `aws login`이 콘솔 로그인을 쓰기 때문이다. MFA를 등록하고, 액세스 키는 만들지 않는다.
2. AWS 관리형 정책 두 개를 붙인다.
   - `PowerUserAccess`: IAM과 Organizations를 뺀 모든 서비스
   - `SignInLocalDevelopmentAccess`: `aws login`
3. [`infra/deployer-policy.json`](../infra/deployer-policy.json)을 인라인 정책으로 붙인다. Terraform이 Lambda와 Scheduler의 IAM 역할을 만들어야 해서, 이름이 `albapay-`로 시작하는 역할만 만들고 고칠 수 있게 한다. GitHub OIDC 공급자를 다루는 권한과, `albapay-` 역할에 `PowerUserAccess`만 붙일 수 있는 권한도 들어 있다([7. 자동 배포](#7-자동-배포)).
   - 이 사용자는 다른 사용자를 만들 수 없다. 다만 `albapay-` 역할의 정책을 고칠 수 있어서, 마음먹으면 그 역할로 권한을 넓힐 수 있다. 권한 경계로 막는 일은 남아 있다([ADR 0006](decisions/0006-github-actions-oidc-deploy.md)).

### CLI 로그인

`aws login`은 브라우저로 콘솔에 로그인해서 짧은 수명의 자격 증명을 받는다. 자격 증명은 15분마다 새로 받고 세션은 최대 12시간이라, 오래 사는 액세스 키가 파일에 남지 않는다.

```bash
brew install hashicorp/tap/terraform
aws login --profile albapay-signin
```

Terraform 같은 도구는 이 로그인 방식을 아직 직접 읽지 못할 수 있다. 그래서 CLI가 자격 증명을 꺼내 넘겨주는 프로필을 `~/.aws/config`에 하나 더 둔다.

```ini
[profile albapay]
credential_process = aws configure export-credentials --profile albapay-signin --format process
region = ap-northeast-2
```

새 터미널마다 프로필을 지정하고, 배포용 사용자로 들어왔는지 확인한다. 세션이 끝나면 `aws login --profile albapay-signin`만 다시 하면 된다.

```bash
export AWS_PROFILE=albapay
aws sts get-caller-identity
```

## 1. 상태 버킷

처음 한 번만 한다.

```bash
cd infra/bootstrap
terraform init
terraform apply
terraform output -raw state_bucket
```

버킷 이름은 `albapay-tfstate-` 뒤에 난수가 붙는다. 계정 ID를 이름에 넣지 않기 위해서다. 버킷은 다음과 같이 만든다.

- 버전 관리를 켜서 덮어쓴 상태 파일을 90일 동안 되돌릴 수 있다.
- 공개 접근을 모두 막고, HTTPS가 아닌 요청은 버킷 정책으로 거부한다.
- `prevent_destroy`가 걸려 있어서 `terraform destroy`로 지워지지 않는다.

`infra/bootstrap/terraform.tfstate`는 `.gitignore`에 들어 있다. 커밋하지 않는다.

`terraform init`이 만드는 `.terraform.lock.hcl`은 커밋한다. 공급자 버전과 해시를 고정해서, 다른 컴퓨터나 CI에서도 같은 공급자를 받는다.

## 2. 앱 리소스

Lambda 묶음을 빌드한다. Terraform이 이 결과를 압축해서 올린다.

```bash
pnpm install
pnpm --filter @albapay/api build
```

커밋하지 않는 설정 파일 두 개를 만든다. `backend.hcl`에는 1단계의 상태 버킷 이름이 들어가고, `terraform.tfvars`에는 예산 알림을 받을 이메일을 넣는다.

```bash
cd infra/app
printf 'bucket = "%s"\nregion = "ap-northeast-2"\n' "$(terraform -chdir=../bootstrap output -raw state_bucket)" > backend.hcl
cp terraform.tfvars.example terraform.tfvars
open -e terraform.tfvars
```

계획을 파일로 저장한 뒤 그 계획 그대로 적용한다. `Plan:` 줄에서 `to destroy`가 0인지 보고 진행한다. 계획 파일(`*.tfplan`)은 `.gitignore`에 들어 있다.

```bash
terraform init -backend-config=backend.hcl
terraform plan -out=app.tfplan
terraform apply app.tfplan
```

구성 전체와 요청 흐름은 [architecture.md](architecture.md)에 있다.

코드를 바꾼 뒤에는 빌드하고 `terraform apply`만 다시 하면 된다. 묶음의 해시가 바뀐 함수만 새로 올라간다.

| 리소스 | 설정 | 이유 |
| --- | --- | --- |
| DynamoDB 테이블 | 프로비저닝 읽기·쓰기 각 10, 시점 복구, 삭제 방지 | 상시 무료 한도(각 25) 안에서 고정 비용 0원. 실수로 지우거나 덮어쓴 데이터를 35일 안으로 되돌릴 수 있다 |
| Lambda `api` | Node.js 24, arm64, 512MB, 10초 | 웹앱 API. 메모리를 늘리면 CPU도 늘어서 콜드 스타트가 짧아진다 |
| Lambda `materializer` | Node.js 24, arm64, 256MB, 120초 | 반복 규칙의 근무를 채운다. 규칙을 처음 펼칠 때 근무 수십 건을 차례로 쓴다 |
| Lambda `mcp` | Node.js 24, arm64, 512MB, 10초 | Claude 커넥터용 MCP 서버. Function URL은 인증 없이 받고 함수 안에서 MCP 토큰을 확인한다 |
| 로그 그룹 | 30일 보관 | 함수가 처음 로그를 쓸 때 자동으로 생기는 로그 그룹은 보관 기간이 무제한이다 |
| EventBridge Scheduler | 매일 04:00 Asia/Seoul | 서울 시간대로 지정해서 UTC 변환을 하지 않는다 |
| CloudFront | `/api/*`·`/cal/*`는 Lambda `api`, `/mcp`는 Lambda `mcp`, 그 외는 S3 | 웹앱과 API를 한 도메인으로 내보낸다. 처음 만들거나 바꾸면 전 세계 엣지에 퍼지는 데 몇 분 걸린다 |
| CloudFront 함수 | S3 쪽 요청에서 확장자 없는 경로를 `/index.html`로 | 화면 주소(`/payroll`)에서 새로 고쳐도 같은 화면이 열린다 |
| S3 웹 버킷 | 공개 접근 차단 | 이 CloudFront 배포만 읽을 수 있다 |

함수마다 IAM 역할을 따로 두고, 테이블 하나와 자기 로그 그룹에만 권한을 준다.

### 예산 알림과 알람 메일

`terraform.tfvars`에 `alert_email`을 넣으면 AWS Budgets 월 예산(기본 5달러)을 만든다. 이번 달 예상 비용이 80%를 넘을 것 같을 때와 실제 비용이 예산을 넘었을 때 메일이 온다.

실제 비용이 예산을 넘으면 메일과 함께 CloudFront 배포를 자동으로 꺼서 요금을 멈춘다. 다시 켜는 방법은 [모니터링 문서](monitoring.md#예산-초과-차단기)에 있다.

같은 주소로 CloudWatch 알람 메일도 받는다. 처음 `apply`하면 AWS Notifications에서 구독 확인 메일이 오고, **Confirm subscription**을 눌러야 알람 메일이 오기 시작한다. 알람 목록과 알림을 받았을 때 할 일은 [모니터링 문서](monitoring.md)에 있다.

운영 현황은 CloudWatch 대시보드에서 본다. 주소는 `terraform -chdir=infra/app output -raw dashboard_url`로 확인한다. 이번 달 예상 요금 위젯은 결제 지표를 켜야 값이 나온다([모니터링 문서](monitoring.md#대시보드)).

- 평소 요금이 상시 무료 한도 안이라서, 요금이 나오기 시작하면 설정 실수나 비정상 호출일 가능성이 높다.
- 비용 할당 태그를 켜지 않아도 되게 계정 전체 비용을 본다. 같은 계정에 다른 서비스가 있으면 `monthly_budget_usd`를 그만큼 올린다.
- 이메일 주소는 `terraform.tfvars`에만 두고 커밋하지 않는다.

## 3. 토큰 발급

웹앱과 API가 쓰는 토큰을 발급한다. 서버에는 SHA-256 해시만 저장되고 원본은 이때 한 번만 화면에 나온다. 비밀번호 관리자 같은 곳에 바로 저장한다. 저장소 루트에서 실행한다.

```bash
TABLE_NAME=$(terraform -chdir=infra/app output -raw table_name) \
  pnpm --filter @albapay/api issue-token api
```

다시 발급하면 저장된 해시가 바뀌어서 이전 토큰은 바로 쓸 수 없다.

## 4. 확인

웹앱이 아직 없어도 터미널에서 API를 부를 수 있다. 호출 스크립트(`packages/api/scripts/call.ts`)가 토큰 헤더와 본문 해시 헤더를 붙여 준다. 토큰은 셸 기록에 남지 않게 `read -s`로 입력받는다. `read` 줄에서는 화면에 아무것도 보이지 않는 채로 토큰을 붙여 넣고 엔터를 친다.

```bash
export ALBAPAY_URL=$(terraform -chdir=infra/app output -raw url)
read -rs ALBAPAY_TOKEN
export ALBAPAY_TOKEN
pnpm --filter @albapay/api call GET /api/config
```

`200 OK`와 `{ "settings": null, "wages": [], "deductions": [] }`가 나오면 CloudFront, Function URL, Lambda, DynamoDB가 모두 이어진 것이다. 웹앱은 아직 올리지 않아서 브라우저로 `/`를 열면 403(AccessDenied)이 정상이다. 본문이 있는 요청은 이렇게 보낸다.

```bash
pnpm --filter @albapay/api call PUT /api/config/wages/2026-01-01 '{"hourlyWage":10320}'
```

CloudFront를 거치지 않으면 막히는지도 확인한다. Function URL로 직접 보내면 서명이 없어서 `403`이 나와야 한다.

```bash
curl -s -o /dev/null -w '%{http_code}\n' \
  "$(aws lambda get-function-url-config --function-name albapay-api --query FunctionUrl --output text)api/config"
```

## 5. 웹앱 올리기

웹앱을 빌드해서 S3 웹 버킷에 올리고 CloudFront 캐시를 비운다. 버킷 이름과 배포 ID는 Terraform 출력에서 읽는다. 저장소 루트에서 실행한다.

```bash
pnpm --filter @albapay/web upload
```

스크립트(`packages/web/scripts/upload.sh`)는 이 순서로 올린다.

1. 이름에 해시가 붙은 파일(`assets/`)을 `max-age=31536000, immutable`로 올린다. 내용이 바뀌면 이름도 바뀌어서 오래 캐시해도 된다.
2. 이름이 고정된 파일(`index.html`, `sw.js`, 매니페스트, 아이콘)을 `no-cache`로 올린다. 브라우저가 매번 새 버전이 있는지 확인한다.
3. 더는 쓰지 않는 해시 파일을 지운다. 새 `index.html`이 올라간 뒤에 지워야 그사이 연 화면이 깨지지 않는다.
4. CloudFront 캐시를 `/*` 하나로 비운다. 경로 하나로 세어서 월 무료 횟수(1,000개) 안이다.

### 아이폰에 설치

1. 사파리에서 `terraform -chdir=infra/app output -raw url` 주소를 연다.
2. 공유 버튼 → **홈 화면에 추가**를 누른다.
3. 홈 화면의 알바페이를 열고 3단계에서 발급한 토큰을 넣는다. 사파리와 홈 화면 앱은 저장소가 따로라서, 사파리에서 넣은 토큰은 앱에서 보이지 않는다.

## 6. 캘린더 구독

근무 일정을 아이폰 캘린더에 보이게 한다. 피드가 어떻게 만들어지는지는 [API 문서](api.md#캘린더-구독)에, 주소에 토큰을 넣는 이유는 [ADR 0004](decisions/0004-calendar-feed-token-in-url.md)에 있다.

1. 알바페이 → **설정** → **캘린더 구독** → **구독 주소 만들기**를 누른다. 주소는 이때 한 번만 보인다.
2. **캘린더에 추가**를 누르고 구독 창에서 **구독**을 누른다.
   - 구독 창이 뜨지 않으면 **주소 복사**를 누른 뒤, 설정 앱 → **앱** → **캘린더** → **캘린더 계정** → **계정 추가** → **기타** → **구독 캘린더 추가**에서 서버 칸에 붙여 넣는다.
3. 같은 **캘린더 계정** 화면의 **새로운 데이터 가져오기**(Fetch New Data)를 **매시간**으로 둔다. 캘린더가 피드를 다시 받아 가는 간격이 이 설정을 따른다.
4. 알림을 쓰려면 같은 화면에서 구독한 캘린더를 누르고 **알림 제거**를 끈다. 켜져 있으면 아이폰이 피드의 알림을 지운다. 이동 시간과 알림 시각은 알바페이 설정의 **애플 캘린더**에서 정한다.

주소를 다른 사람에게 보여 줬거나 잃어버렸으면 **주소 새로 만들기**를 누른다. 이전 주소는 바로 끊기므로 캘린더의 이전 구독을 지우고 새 주소를 다시 추가한다.

터미널에서 피드를 확인할 수도 있다. 주소가 셸 기록에 남지 않게 `read -s`로 입력받는다.

```bash
read -rs ALBAPAY_FEED_URL
curl -s -D - -o /dev/null "$ALBAPAY_FEED_URL"
```

`200`과 `content-type: text/calendar; charset=utf-8`이 나오면 된다. 주소의 토큰을 한 글자만 바꿔도 `404`가 나와야 한다.

## 7. 자동 배포

`main`에 병합하면 GitHub Actions가 검사를 모두 돌린 뒤 배포한다. Lambda 빌드, `terraform plan`과 `apply`, 웹앱 업로드를 로컬 배포와 같은 순서로 한다. AWS 자격 증명은 저장하지 않고, 워크플로가 GitHub의 OIDC 토큰으로 1시간짜리 역할 자격 증명을 받는다. 이유는 [ADR 0006](decisions/0006-github-actions-oidc-deploy.md)에 있다.

처음 한 번만 아래를 한다.

### 배포용 사용자 정책 고치기

배포 역할을 만들려면 배포용 IAM 사용자에게 OIDC 공급자를 다루는 권한이 더 필요하다. 이 사용자는 자기 정책을 고칠 수 없어서, 루트나 관리자 계정으로 콘솔에 로그인해서 고친다.

1. IAM 콘솔 → **사용자** → 배포용 사용자 → **권한** 탭에서 인라인 정책을 연다.
2. **편집** → **JSON**에 [`infra/deployer-policy.json`](../infra/deployer-policy.json)의 내용을 통째로 붙여 넣고 저장한다.

### 배포 역할 만들기

`infra/app`과 같은 상태 버킷을 쓴다. 저장소 루트에서 실행한다.

```bash
export AWS_PROFILE=albapay
terraform -chdir=infra/ci init -backend-config=../app/backend.hcl
terraform -chdir=infra/ci plan -out=ci.tfplan
terraform -chdir=infra/ci apply ci.tfplan
```

계정에 GitHub OIDC 공급자가 이미 있으면 `apply`가 `EntityAlreadyExists`로 실패한다. 공급자는 주소마다 계정에 하나만 둘 수 있다. 그때는 있는 공급자의 ARN을 넘긴다.

```bash
terraform -chdir=infra/ci plan -out=ci.tfplan -var="github_oidc_provider_arn=$(aws iam list-open-id-connect-providers --query "OpenIDConnectProviderList[?ends_with(Arn, 'token.actions.githubusercontent.com')].Arn" --output text)"
terraform -chdir=infra/ci apply ci.tfplan
```

### GitHub 환경과 비밀

1. 저장소 **Settings** → **Environments** → **New environment**에서 `production`을 만든다.
2. 그 환경의 **Deployment branches and tags**를 **Selected branches and tags**로 바꾸고 `main`만 넣는다. 배포 역할은 이 환경의 작업만 믿는다.
3. 환경 비밀 세 개를 넣는다. 값이 셸 기록이나 화면에 남지 않게 `gh`로 넣는다. 저장소 루트에서 실행한다.

```bash
terraform -chdir=infra/ci output -raw deploy_role_arn | gh secret set AWS_DEPLOY_ROLE_ARN --env production
sed -n 's/^bucket *= *"\(.*\)"/\1/p' infra/app/backend.hcl | gh secret set TF_STATE_BUCKET --env production
gh secret set ALERT_EMAIL --env production
```

마지막 명령은 값을 물어본다. `terraform.tfvars`의 `alert_email`과 같은 주소를 붙여 넣는다.

월 예산을 5달러가 아닌 값으로 쓰면 변수도 넣는다. 로컬 `terraform.tfvars`의 `monthly_budget_usd`와 같아야 한다. 다르면 로컬과 CI가 번갈아 값을 바꾼다.

```bash
gh variable set MONTHLY_BUDGET_USD --env production --body 5
```

### main 보호

배포 역할을 받을 수 있는 것은 `main`에서 도는 작업뿐이라, `main`에 무엇이 들어가는지가 곧 배포 권한이다. 저장소 **Settings** → **Rules** → **Rulesets**에서 `main`에 규칙을 만든다.

- **Require a pull request before merging**
- **Require status checks to pass**: `타입 검사, 테스트, 빌드`, `Terraform 검사`
- **Block force pushes**

### 배포가 실패하면

- **차단기 확인에서 실패**: CloudFront 배포가 꺼져 있다. 예산 초과 차단기가 돌았을 수 있다. [모니터링 문서](monitoring.md#다시-켜기)대로 로컬에서 다시 켠 뒤, 실패한 작업을 **Re-run jobs**로 다시 돌린다.
- **AWS 자격 증명에서 `Not authorized to perform sts:AssumeRoleWithWebIdentity`**: 토큰의 `sub`가 배포 역할의 신뢰 조건과 다르다. `gh api repos/dlafhr789/albapay/actions/oidc/customization/sub`의 `sub_claim_prefix`가 `infra/ci`의 `github_subject_repository` 앞에 `repo:`를 붙인 값과 같은지 본다. 저장소를 새로 만들면 저장소 ID가 바뀐다.
- **상태 잠금에서 실패**: 로컬에서 `apply`하는 중이었다. 로컬 작업이 끝난 뒤 다시 돌린다.

## 8. Claude 커넥터

Claude에서 말로 근무를 조회하고 고칠 수 있게 MCP 서버를 커스텀 커넥터로 등록한다. 도구와 동작은 [mcp.md](mcp.md)에, 인증을 이렇게 정한 이유는 [ADR 0007](decisions/0007-mcp-server-static-token.md)에 있다.

MCP 토큰을 발급하고 서버 주소를 확인한다. 토큰은 앱 토큰과 따로라서, 이 토큰으로는 웹앱 API를 쓸 수 없다.

```bash
TABLE_NAME=$(terraform -chdir=infra/app output -raw table_name) \
  pnpm --filter @albapay/api issue-token mcp
terraform -chdir=infra/app output -raw mcp_url
```

claude.ai의 커넥터 화면(**설정** → **커넥터**)에서 **추가** → **커스텀 커넥터 추가**를 누른다. 개인 플랜 기준이고, 화면의 이름은 Claude 앱 버전에 따라 조금씩 다르다.

1. 서버 주소에 `mcp_url` 출력(`https://<CloudFront 도메인>/mcp`)을 넣고 **계속**을 누른다.
2. 인증 방식에서 **API key**를 고르고 토큰을 넣는다. **Send as**는 `x-api-key`를 고른다. **API key**가 없는 화면이면 **No sign-in**을 고른 뒤 **Request headers**에 이름 `x-api-key`, 값으로 토큰을 넣는다.
3. **추가**를 누른다. 등록한 커넥터는 Claude 데스크톱·모바일 앱에서도 쓸 수 있다.

Claude Code에서는 이렇게 등록한다. 토큰이 셸 기록에 남지 않게 `read -s`로 입력받는다.

```bash
read -rs ALBAPAY_MCP_TOKEN
claude mcp add --transport http albapay "$(terraform -chdir=infra/app output -raw mcp_url)" --header "x-api-key: $ALBAPAY_MCP_TOKEN"
```

커넥터 설정은 추가한 뒤에 바꿀 수 없다. 토큰을 새로 발급하면 이전 토큰은 바로 `401`이 되므로, 커넥터를 지우고 새 토큰으로 다시 추가한다.

연결을 확인한다. 토큰 없이 부르면 `401`, 토큰을 넣고 `initialize`를 보내면 `200`과 `"serverInfo":{"name":"albapay"`가 나와야 한다.

```bash
export ALBAPAY_MCP_URL=$(terraform -chdir=infra/app output -raw mcp_url)
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$ALBAPAY_MCP_URL"
curl -s -X POST "$ALBAPAY_MCP_URL" -H "x-api-key: $ALBAPAY_MCP_TOKEN" \
  -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
```

## 구성 검사

PR을 올리거나 `main`에 병합하면 GitHub Actions(`.github/workflows/ci.yml`)가 아래 검사와 타입 검사, 단위·통합 테스트, 빌드를 모두 돌린다. 통합 테스트는 작업 안에 DynamoDB Local 컨테이너를 띄워서 돈다. 로컬에서 같은 검사를 돌리는 방법은 이렇다.

`infra/app/tests`의 테스트는 AWS 공급자를 가짜로 바꿔서 계정 없이 돈다. Function URL 인증 방식, CloudFront 권한, `/api/*`·`/cal/*`·`/mcp` 캐시 정책 같은 보안 설정이 바뀌면 실패한다. 인증 없이 받는 Function URL이 MCP 함수가 아닌 다른 함수에 붙어도 실패한다.

```bash
terraform -chdir=infra/app init -backend=false
terraform -chdir=infra/app test
terraform fmt -check -recursive infra
```
