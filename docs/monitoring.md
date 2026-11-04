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

알람이 정상으로 돌아오면 OK 메일도 온다. 문제가 저절로 풀렸는지 알 수 있게 하기 위해서다.

### 왜 이렇게 골랐나

- **API 오류를 로그로 센다**: API는 처리하지 못한 오류를 Hono의 `onError`에서 500으로 바꿔 돌려준다. Lambda 입장에서는 정상 종료라 `Errors` 지표에 잡히지 않는다. 그래서 `onError`가 남기는 ERROR 로그를 지표 필터로 세어 지표를 만든다. Lambda 로그 형식이 JSON이라 `console.error`는 `level`이 `ERROR`인 줄이 된다.
- **호출 급증을 따로 본다**: 토큰 없이 요청을 퍼부어도 401로 끝나기 전에 Lambda가 실행되고, CloudFront와 Lambda는 요청 수만큼 요금이 나간다. 비용 집계는 몇 시간씩 늦으므로 호출 수로 먼저 안다. 기준은 `api_invocation_alarm_threshold` 변수로 바꾼다.
- **실행되지 않은 것도 본다**: 스케줄이 꺼지거나 역할 권한이 깨지면 materializer는 오류 없이 그냥 실행되지 않는다. 실행되지 않은 시간에는 지표가 아예 없으므로 `treat_missing_data = "breaching"`으로 없는 것을 '실행 안 됨'으로 센다.
  - 1시간 단위 25개가 모두 0일 때 알린다. 하루 단위 하나로 보면 실행 시각이 몇 초만 밀려도 창 밖으로 빠져 거짓 알림이 날 수 있다.
- **DynamoDB는 요금 대신 거부로 끝난다**: 용량을 프로비저닝으로 고정해서 요청이 몰려도 요금이 늘지 않는다. 대신 거부가 생기면 앱이 실패하므로 알린다.

### 비용

상시 무료 한도는 알람 지표 10개, 사용자 지정 지표 10개다. 알람 하나가 지표 하나를 보면 알람 지표 하나로 센다.

- 지금 알람 지표는 8개, 사용자 지정 지표는 로그에서 만든 `ApiErrorLogs` 1개다.
- 함수별 쓰로틀 알람 대신 계정 전체 `Throttles` 지표 하나를 본다. 알람 지표를 아끼기 위해서다.
- SNS 메일 발송은 월 1,000건까지 무료다.

## 알림을 받았을 때

1. 메일의 알람 이름으로 위 표에서 무엇이 문제인지 찾는다.
2. CloudWatch 콘솔 → 로그 그룹 `/aws/lambda/albapay-api` 또는 `/aws/lambda/albapay-materializer`에서 알람 시각 전후의 로그를 본다. 로그 형식이 JSON이라 Logs Insights에서 `filter level = "ERROR"`로 걸러진다.
3. 호출 급증이면 정상 사용인지 먼저 본다. 아니면 앱 토큰을 새로 발급하고, 계속되면 CloudFront 배포를 끈다.
