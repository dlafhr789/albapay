# MCP 서버

Claude에 커스텀 커넥터로 등록하면 대화로 근무를 조회·추가·수정·삭제할 수 있다. 서버는 `/mcp` 하나로 MCP Streamable HTTP 요청을 받고, 요청마다 `x-api-key` 헤더의 MCP 토큰을 확인한다. 근무를 바꾸는 규칙은 웹앱 API와 같은 코드(`packages/api/src/shifts.ts`)를 쓴다. 이렇게 정한 이유는 [ADR 0005](decisions/0005-mcp-server-static-token.md)에 있다.

```mermaid
sequenceDiagram
  participant C as Claude
  participant CF as CloudFront /mcp
  participant L as Lambda mcp
  participant D as DynamoDB

  C->>CF: POST /mcp, x-api-key, JSON-RPC
  CF->>L: Function URL (인증 NONE)
  L->>D: GetItem CONFIG / TOKEN#mcp
  alt 토큰이 없거나 틀림
    L-->>C: 401
  else 맞음
    L->>D: 근무 읽기·쓰기 (웹앱 API와 같은 함수)
    L-->>C: 200 JSON-RPC 응답
  end
```

Claude에 등록하는 방법은 [배포 문서의 Claude 커넥터](deploy.md#7-claude-커넥터)에 있다.

## 인증

- MCP 토큰은 앱 토큰, 캘린더 토큰과 따로 만든다. 서버에는 SHA-256 해시만 `CONFIG` / `TOKEN#mcp`에 저장한다.
- 토큰이 없거나 틀리면 경로가 있든 없든 `401`이다. 앱 토큰(`X-App-Token`)으로는 MCP를 쓸 수 없고, MCP 토큰으로는 웹앱 API를 쓸 수 없다.
- 새로 발급하면 이전 토큰은 바로 쓸 수 없다. Claude의 커넥터는 인증 설정을 바꿀 수 없어서, 지우고 새 토큰으로 다시 추가한다.

```bash
TABLE_NAME=<테이블> pnpm --filter @albapay/api issue-token mcp
```

## 프로토콜

- MCP 프로토콜 2025-11-25까지 받는다. 공식 TypeScript SDK(`@modelcontextprotocol/sdk`)가 버전을 맞춘다.
- 세션 없이 동작한다. 요청마다 서버를 새로 만들고, 응답은 SSE 스트림 대신 JSON 한 번으로 보낸다. Lambda는 요청 사이에 상태를 이어 갈 수 없고, 도구가 몇 번의 DB 읽기·쓰기로 끝나서 스트리밍할 진행 상황이 없다.
- `GET /mcp`(서버가 먼저 보내는 SSE 스트림)와 `DELETE /mcp`(세션 종료)는 `405`다.
- 연결할 때 보내는 서버 안내(`instructions`)에 서울 기준 오늘 날짜를 넣는다. "이번 주 토요일" 같은 말을 Claude가 서울 날짜로 바꾸게 하기 위해서다.

## 도구

| 도구 | 하는 일 | 웹앱 API |
| --- | --- | --- |
| `list_shifts` | `from`~`to`(양 끝 포함, 최대 93일)의 근무를 날짜·시작 시각 순으로 | `GET /api/shifts` |
| `add_shift` | 근무를 직접 추가한다. `kind`를 빼면 대타·추가 근무(`EXTRA`) | `POST /api/shifts` |
| `update_shift` | 근무를 고치거나 다른 날짜로 옮긴다. 바꿀 필드만 받는다 | `PUT /api/shifts/{workDate}/{id}` |
| `delete_shift` | 직접 추가한 근무는 지우고, 규칙에서 생긴 근무는 빠진 날로 바꾼다 | `DELETE /api/shifts/{workDate}/{id}` |

입력 값의 형식과 규칙은 [API 문서의 근무](api.md#근무)와 같다. 시각은 `HH:mm`이고, 종료가 시작과 같거나 이르면 다음 날 종료(밤샘 근무)로 저장한다. 응답의 근무는 API 응답과 같은 형태를 JSON 문자열로 담는다.

### 수정은 바꿀 필드만

웹앱 API의 수정은 전체 교체지만, `update_shift`는 바꿀 필드만 받아서 지금 값에 덮어쓴다. 모델이 근무의 모든 필드를 다시 적다가 메모나 종류를 빠뜨리는 실수를 막기 위해서다. 덮어쓴 결과는 API와 같은 전체 교체 스키마로 다시 검사한다.

```json
{
  "workDate": "2026-11-21",
  "id": "01JC8Q0Z3R7W2V5N6M4K1H9G0F",
  "version": 1,
  "status": "WORKED",
  "actual": { "end": "23:30" }
}
```

- `version`은 `list_shifts`로 마지막에 읽은 값이다. 그 사이 다른 곳에서 고쳤으면 `VERSION_CONFLICT`다.
- `planned`, `actual`은 바꿀 시각만 보낸다. `actual`의 빠진 값은 지금의 실제 시각, 그것도 없으면 예정 시각으로 채운다. 위 예시는 예정 시작 시각부터 23:30까지 일한 것으로 저장한다.
- `status`를 `WORKED`가 아닌 상태로 바꾸면 실제 시각을 지운다. `actual: null`로 직접 지울 수도 있다.
- `moveTo`를 보내면 그 날짜로 옮긴다. 옮기는 규칙은 API와 같다.
- `memo: null`이나 빈 문자열은 메모를 지운다. 빼면 그대로 둔다.

### 오류

도구가 실패하면 MCP 도구 결과의 `isError`가 `true`이고, 본문은 웹앱 API와 같은 `{ "error": { "code", "message", "details" } }`다. 코드는 [API 문서의 오류 표](api.md#오류)와 같다. Claude는 이 메시지를 읽고 사용자에게 설명하거나 다시 시도한다.

```json
{
  "error": {
    "code": "PERIOD_LOCKED",
    "message": "확정한 정산 기간(2026-10-01~2026-10-31)의 근무는 바꿀 수 없습니다. 확정을 먼저 해제하세요."
  }
}
```

## 로컬에서 시험하기

로컬 API 서버(`pnpm --filter @albapay/api dev`)가 같은 포트의 `/mcp`에 MCP 서버도 띄운다. 토큰은 앱 토큰과 같은 `local-dev-token`이다. Claude Code에 등록하면 바로 시험할 수 있다.

```bash
claude mcp add --transport http albapay-local http://127.0.0.1:8787/mcp --header "x-api-key: local-dev-token"
```

## 하지 않은 것

- 설정, 시급·공제 이력, 반복 규칙, 정산 확정은 도구로 내놓지 않았다. 토큰이 새었을 때 바뀌는 범위를 근무 기록으로 줄이기 위해서다.
- OAuth 로그인은 만들지 않았다. 사용자가 한 명이라 고정 토큰으로 충분하다. 다시 검토할 조건은 ADR 0005에 있다.
- 요청 제한이 없다. 토큰 없는 요청은 DB를 읽기 전에 거부한다.
