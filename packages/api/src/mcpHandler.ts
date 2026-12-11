// MCP 서버의 Lambda 진입점. CloudFront `/mcp` 동작 뒤의 Function URL이 이 핸들러를 호출한다.
// 웹앱 API와 함수를 나눈 이유는 docs/decisions/0007에 있다.
import { handle } from '@hono/aws-lambda';
import { createDocumentClient, createDynamoClient, dbConfigFromEnv } from './db/client';
import { Store } from './db/store';
import { createMcpApp } from './mcp/app';

const config = dbConfigFromEnv();
const store = new Store(createDocumentClient(createDynamoClient(config)), config.tableName);

export const handler = handle(createMcpApp({ store }));
