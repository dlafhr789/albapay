# 모니터링

한 사람이 쓰는 앱이라 사람이 지켜보지 않는다. 문제가 생기면 CloudWatch 알람이 메일을 보내고, 무엇이 문제인지는 그때 로그를 열어 확인한다. Terraform 구성은 `infra/app/alarms.tf`에 있다.

알림 메일은 예산 알림과 같은 `alert_email`로 온다. 알람은 SNS 주제(`albapay-alerts`)로 보내고, 그 주제를 메일로 구독한다. 구독은 처음 `apply`한 뒤 AWS가 보내는 메일의 **Confirm subscription**을 눌러야 시작된다.

## 알람

| 알람 | 지표 | 조건 | 무엇을 뜻하나 |
| --- | --- | --- | --- |
| `albapay-api-error-logs` | 로그 지표 `Albapay/ApiErrorLogs` | 5분에 1번 이상 | API가 500으로 답했다 |
| `albapay-api-lambda-errors` | `AWS/Lambda` `Errors` (api) | 5분에 1번 이상 | 시간 초과, 메모리 부족처럼 앱 코드까지 가지 못한 실패 |
| `albapay-api-invocation-spike` | `AWS/Lambda` `Invocations` (api) | 5분에 1,000번 초과 | 한 사람이 쓰는 양이 아니다. 누군가 요청을 퍼붓고 있을 수 있다 |
| `albapay-lambda-throttles` | `AWS/Lambda` `Throttles` (계정 전체) | 5분에 1번 이상 | 동시 실행 한도에 걸려 거부된 호출이 있다 |
| `albapay-materializer-errors` | `AWS/Lambda` `Errors` (materializer) | 5분에 1번 이상 | 매일 근무를 채우는 작업이 실패했다 |
| `albapay-materializer-missed` | `AWS/Lambda` `Invocations` (materializer) | 25시간 동안 0번 | 매일 도는 작업이 아예 실행되지 않았다 |
| `albapay-dynamodb-read-throttles` | `AWS/DynamoDB` `ReadThrottleEvents` | 5분에 1번 이상 | 읽기가 프로비저닝 용량(10)을 넘어 거부됐다 |
| `albapay-dynamodb-write-throttles` | `AWS/DynamoDB` `WriteThrottleEvents` | 5분에 1번 이상 | 쓰기가 프로비저닝 용량(10)을 넘어 거부됐다 |
| `albapay-breaker-invoked` | `AWS/Lambda` `Invocations` (breaker) | 5분에 1번 이상 | 예산 초과 차단기가 CloudFront 배포를 껐다. 아래 [예산 초과 차단기](#예산-초과-차단기)를 본다 |

알람이 정상으로 돌아오면 OK 메일도 온다. 문제가 저절로 풀렸는지 알 수 있게 하기 위해서다.

### 왜 이렇게 골랐나

- **API 오류를 로그로 센다**: API는 처리하지 못한 오류를 Hono의 `onError`에서 500으로 바꿔 돌려준다. Lambda 입장에서는 정상 종료라 `Errors` 지표에 잡히지 않는다. 그래서 `onError`가 남기는 ERROR 로그를 지표 필터로 세어 지표를 만든다. Lambda 로그 형식이 JSON이라 `console.error`는 `level`이 `ERROR`인 줄이 된다.
- **호출 급증을 따로 본다**: 토큰 없이 요청을 퍼부어도 401로 끝나기 전에 Lambda가 실행되고, CloudFront와 Lambda는 요청 수만큼 요금이 나간다. 비용 집계는 몇 시간씩 늦으므로 호출 수로 먼저 안다. 기준은 `api_invocation_alarm_threshold` 변수로 바꾼다.
- **실행되지 않은 것도 본다**: 스케줄이 꺼지거나 역할 권한이 깨지면 materializer는 오류 없이 그냥 실행되지 않는다. 실행되지 않은 시간에는 지표가 아예 없으므로 `treat_missing_data = "breaching"`으로 없는 것을 '실행 안 됨'으로 센다.
  - 1시간 단위 25개가 모두 0일 때 알린다. 하루 단위 하나로 보면 실행 시각이 몇 초만 밀려도 창 밖으로 빠져 거짓 알림이 날 수 있다.
- **DynamoDB는 요금 대신 거부로 끝난다**: 용량을 프로비저닝으로 고정해서 요청이 몰려도 요금이 늘지 않는다. 대신 거부가 생기면 앱이 실패하므로 알린다.

### 비용

상시 무료 한도는 알람 지표 10개, 사용자 지정 지표 10개다. 알람 하나가 지표 하나를 보면 알람 지표 하나로 센다.

- 지금 알람 지표는 9개, 사용자 지정 지표는 로그에서 만든 `ApiErrorLogs` 1개다.
- 함수별 쓰로틀 알람 대신 계정 전체 `Throttles` 지표 하나를 본다. 알람 지표를 아끼기 위해서다.
- SNS 메일 발송은 월 1,000건까지 무료다.

## 대시보드

CloudWatch 대시보드 `albapay` 한 화면에서 앱 전체 상태를 본다. 구성은 `infra/app/dashboard.tf`에 있다. 주소는 Terraform 출력으로 확인하고, AWS 콘솔에 로그인한 브라우저에서 연다.

```bash
terraform -chdir=infra/app output -raw dashboard_url
```

위에서부터 이 순서로 놓았다.

| 줄 | 위젯 | 보는 것 |
| --- | --- | --- |
| 1 | 알람 | 알람 9개의 현재 상태. 빨간 것이 있으면 아래 줄에서 원인을 찾는다 |
| 2 | API 호출과 오류 | 5분마다 호출 수, 500 응답, 시간 초과·실패 |
| 2 | API 응답 시간 | 중앙값, 95%, 최대(ms). 처음 호출(콜드 스타트)은 최대에서 튄다 |
| 2 | Lambda 동시 실행과 쓰로틀 | API 동시 실행 수와 계정 전체 쓰로틀 |
| 3 | CloudFront 요청, 오류 비율 | 웹앱·API·피드 요청 전체. 4xx에는 토큰이 없는 401이 포함된다 |
| 3 | 이번 달 예상 요금 | 계정 전체 예상 요금(USD). 아래 설정을 켜야 보인다 |
| 4 | DynamoDB 읽기·쓰기, 거부 | 초당 사용량과 프로비저닝 용량(10)을 같은 단위로 겹쳐 본다 |
| 5 | 매일 근무 채우기, 예산 초과 차단기 | 하루마다 실행·실패 수. 차단기는 평소 0이다 |
| 6 | 최근 오류 로그 | 세 함수의 ERROR·WARN 로그 최근 50줄 |

- CloudFront 지표는 전역 서비스라 us-east-1에만 쌓인다. 위젯에 리전을 따로 지정해서 같은 화면에 보인다.
- DynamoDB 소비량 지표는 기간 동안의 합이다. 5분 합을 300초로 나눠야 초당 단위인 프로비저닝 용량과 비교할 수 있다.
- **예상 요금 위젯**은 결제 지표를 켜야 값이 나온다. 루트 사용자나 결제 권한이 있는 사용자로 결제 및 비용 관리 콘솔 → **결제 기본 설정** → **알림 기본 설정**에서 **CloudWatch 결제 알림 받기**를 켠다. 켠 뒤 지표가 쌓이기까지 몇 시간 걸린다.

비용: 대시보드는 3개까지 무료(각 지표 50개)이고 이 대시보드는 지표 23개를 쓴다. 로그 위젯은 열 때마다 Logs Insights 질의를 돌려서 읽은 로그 양만큼 요금이 나간다(GB당 0.0076달러). 로그가 하루 수 KB라 무시할 수준이다.

## 예산 초과 차단기

실제 비용이 월 예산(기본 5달러)을 넘으면 CloudFront 배포를 자동으로 끈다. 배포가 꺼지면 웹앱, API, 캘린더 피드가 모두 멈추고 요청 요금도 멈춘다. 구성은 `infra/app/breaker.tf`, 이렇게 정한 이유와 한계는 [ADR 0005](decisions/0005-budget-breaker.md)에 있다.

```
AWS Budgets(실제 비용 100% 초과) → SNS albapay-budget → Lambda albapay-breaker → CloudFront 배포 끄기
```

- Budgets의 비용 집계는 몇 시간씩 늦다. 넘는 순간이 아니라 넘은 것을 알아챈 뒤 멈춘다.
- 같은 달에는 한 번만 돈다. Budgets가 같은 기준을 한 달에 한 번만 알리기 때문이다.

### 다시 켜기

1. 원인부터 막는다. 호출 급증이면 앱 토큰과 캘린더 구독 주소를 새로 만든다. 다른 서비스 비용이면 `monthly_budget_usd`를 올린다.
2. 저장소 루트에서 `apply`한다. Terraform 구성에는 배포가 켜져 있다고 적혀 있어서, 꺼진 배포를 다시 켠다.

```bash
export AWS_PROFILE=albapay
terraform -chdir=infra/app plan -out=app.tfplan
terraform -chdir=infra/app apply app.tfplan
```

plan에 `aws_cloudfront_distribution.main`의 `enabled`가 `false -> true`로 나오면 맞다. 배포가 다시 퍼지는 데 몇 분 걸린다.

원인을 막기 전에 로컬에서 `apply`하지 않는다. 배포가 다시 열리고, 같은 달에는 차단기가 다시 돌지 않는다. `main`에 병합할 때 도는 자동 배포는 배포가 꺼져 있으면 `apply`하지 않고 실패하므로, 배포를 다시 켠 뒤에 그 작업을 다시 돌린다.

## 알림을 받았을 때

1. 메일의 알람 이름으로 위 표에서 무엇이 문제인지 찾는다.
2. CloudWatch 콘솔 → 로그 그룹 `/aws/lambda/albapay-api` 또는 `/aws/lambda/albapay-materializer`에서 알람 시각 전후의 로그를 본다. 로그 형식이 JSON이라 Logs Insights에서 `filter level = "ERROR"`로 걸러진다.
3. 호출 급증이면 정상 사용인지 먼저 본다. 아니면 앱 토큰을 새로 발급하고, 계속되면 CloudFront 배포를 끈다.
