# 알바페이

[![CI](https://github.com/dlafhr789/albapay/actions/workflows/ci.yml/badge.svg)](https://github.com/dlafhr789/albapay/actions/workflows/ci.yml)

근무를 기록하면 급여를 계산하고, 근무 일정을 애플 캘린더에 자동으로 띄워 주는 1인용 웹앱이다.

> 개발 중이다. 진행 상황은 [CHANGELOG.md](CHANGELOG.md)에 있다.

## 만든 이유

쓰던 알바 급여 앱에 두 가지가 없었다.

- 기본 캘린더 연동: 근무 일정을 다른 일정과 한 캘린더에서 보고 싶었다.
- 반복 근무 등록: 매주 같은 근무를 하루씩 따로 입력해야 했다.

## 구성

- 프론트엔드: React + TypeScript PWA. 아이폰 홈 화면에 추가해서 앱처럼 쓴다. 네이티브 앱은 무료 서명이 7일마다 만료돼서 쓰지 않았다.
- 캘린더: 근무 일정을 iCalendar(.ics) 구독 URL로 내보내고, 애플 캘린더가 이 URL을 주기적으로 다시 받아온다. 그래서 캘린더 쪽은 읽기 전용이다.
- Claude 커넥터: MCP 서버를 Claude에 커스텀 커넥터로 등록하면 "토요일에 대타 하나 추가해 줘"처럼 말로 근무를 조회·추가·수정·삭제한다. [docs/mcp.md](docs/mcp.md)
- 백엔드: AWS Lambda와 DynamoDB. CloudFront 뒤에서만 호출된다.
- 인프라: Terraform으로 관리한다.

## 계산 범위

- 기본급, 주휴수당, 공제(3.3% 또는 4대보험 항목별 선택)를 계산한다.
- 상시 5인 미만 사업장을 전제로 해서 야간·연장·휴일 가산수당은 계산하지 않는다.

## 개발

Node.js 22 이상, pnpm, Docker가 필요하다.

```bash
pnpm install
pnpm typecheck
pnpm test
docker compose up -d
pnpm test:int
docker compose down
pnpm --filter @albapay/api build
```

`pnpm test`는 DB 없이 도는 단위 테스트, `pnpm test:int`는 DynamoDB Local(`localhost:8000`)에 붙는 통합 테스트다. 마지막 줄은 Lambda 배포 묶음을 `packages/api/dist`에 만든다.

로컬에서 API를 띄우려면 DynamoDB Local을 켠 채로 아래를 실행한다. 테이블을 만들고 개발용 토큰 `local-dev-token`을 등록한 뒤 `http://127.0.0.1:8787`에서 받는다. 배포 테이블에 쓰지 않도록 로컬 주소가 아니면 실행하지 않는다.

```bash
pnpm --filter @albapay/api dev
```

웹앱은 다른 터미널에서 띄운다. `http://localhost:5173`에서 열리고 `/api` 요청은 위의 로컬 API로 넘어간다. 처음 열면 토큰을 묻는데 `local-dev-token`을 넣는다.

```bash
pnpm --filter @albapay/web dev
```

데이터 구조는 [docs/data-model.md](docs/data-model.md), 급여 계산 규칙은 [docs/payroll-rules.md](docs/payroll-rules.md), 배포 방법은 [docs/deploy.md](docs/deploy.md)에 있다.

## 라이선스

[MIT](LICENSE)
