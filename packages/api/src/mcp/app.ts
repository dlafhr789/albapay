import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Hono } from 'hono';
import { ulid } from 'ulid';
import { todayInSeoul, type ApiErrorBody } from '@albapay/shared';
import type { AppDeps } from '../deps';
import { MCP_TOKEN_HEADER, requireToken } from '../http/auth';
import { toApiError } from '../http/errors';
import { registerShiftTools, serverInstructions } from './tools';

/** MCP 엔드포인트 경로. Claude 커넥터에는 `https://<CloudFront 도메인>/mcp`를 등록한다. */
export const MCP_PATH = '/mcp';

export const SERVER_INFO = { name: 'albapay', version: '1.0.0' } as const;

function createServer(deps: AppDeps): McpServer {
  const server = new McpServer(SERVER_INFO, {
    instructions: serverInstructions(todayInSeoul(deps.now())),
  });
  registerShiftTools(server, deps);
  return server;
}

/**
 * Claude 커넥터가 부르는 MCP 서버(Streamable HTTP).
 *
 * Lambda는 요청 사이에 상태를 이어 갈 수 없어서 세션 없이(stateless) 동작한다.
 * 요청마다 서버를 새로 만들고, 응답은 SSE 스트림 대신 JSON 한 번으로 돌려준다.
 * 도구가 DynamoDB를 몇 번 읽고 쓰는 것으로 끝나서 스트리밍할 진행 상황이 없다.
 */
export function createMcpApp(deps: Pick<AppDeps, 'store'> & Partial<Omit<AppDeps, 'store'>>): Hono {
  const resolved: AppDeps = {
    store: deps.store,
    now: deps.now ?? (() => new Date()),
    newId: deps.newId ?? (() => ulid()),
  };
  const app = new Hono();

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  // 웹앱 API와 같이 경로보다 인증을 먼저 확인한다. 토큰 없이는 어떤 경로가 있는지 알 수 없다.
  app.use('*', requireToken(resolved.store, 'mcp', MCP_TOKEN_HEADER));

  app.post(MCP_PATH, async (c) => {
    // sessionIdGenerator를 주지 않으면 세션 없이 동작한다.
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    const server = createServer(resolved);
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      await server.close();
    }
  });

  // 세션이 없어서 서버가 먼저 보내는 SSE 스트림(GET)도, 세션 종료(DELETE)도 없다. 명세대로 405로 알린다.
  app.on(['GET', 'DELETE'], MCP_PATH, (c) => {
    c.header('Allow', 'POST');
    return c.json<ApiErrorBody>({ error: { code: 'NOT_FOUND', message: 'POST만 받습니다.' } }, 405);
  });

  app.notFound((c) =>
    c.json<ApiErrorBody>({ error: { code: 'NOT_FOUND', message: '없는 경로입니다.' } }, 404),
  );

  app.onError((error, c) => {
    const apiError = toApiError(error);
    if (apiError) return c.json(apiError.toBody(), apiError.status);
    console.error('Unhandled error', { method: c.req.method, path: c.req.path, error });
    return c.json<ApiErrorBody>({ error: { code: 'INTERNAL', message: '서버 오류가 발생했습니다.' } }, 500);
  });

  return app;
}
