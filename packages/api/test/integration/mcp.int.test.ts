import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ShiftRecord } from '@albapay/shared';
import type { Store } from '../../src/db/store';
import { hashToken } from '../../src/http/auth';
import { createMcpApp } from '../../src/mcp/app';
import { createTestStore, shiftRecord } from './helpers';

// SDK의 실제 MCP 클라이언트로 서버를 불러서, Claude 같은 클라이언트와 프로토콜이 맞는지까지 확인한다.

const TOKEN = 'mcp-test-token-0123456789abcdefghijklmnopq';
const NOW = new Date('2026-11-18T03:00:00.000Z'); // 서울 2026-11-18 12:00

let store: Store;
let drop: () => Promise<void>;
let app: Hono;
let idSequence = 0;

beforeAll(async () => {
  ({ store, drop } = await createTestStore());
  await store.putTokenHash('mcp', hashToken(TOKEN), NOW.toISOString());
  app = createMcpApp({ store, now: () => NOW, newId: () => `m${++idSequence}` });
});

afterAll(async () => {
  await drop?.();
});

async function connect(token: string | null = TOKEN): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL('https://albapay.test/mcp'), {
    requestInit: { headers: token === null ? {} : { 'x-api-key': token } },
    fetch: async (url, init) => app.request(String(url), init),
  });
  const client = new Client({ name: 'albapay-test', version: '0.0.0' });
  await client.connect(transport);
  return client;
}

async function callTool(client: Client, name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  const first = result.content[0];
  if (first?.type !== 'text') throw new Error('text 결과가 없습니다.');
  return { isError: result.isError === true, body: JSON.parse(first.text) };
}

describe('MCP server', () => {
  it('rejects a connection without the MCP token or with the web app token', async () => {
    await expect(connect(null)).rejects.toThrow();
    await expect(connect('wrong-token-0123456789abcdefghijklmnopqrstu')).rejects.toThrow();

    const response = await app.request('/mcp', { method: 'POST', body: '{}' });
    expect(response.status).toBe(401);
  });

  it('tells the client today in Seoul and lists four tools', async () => {
    const client = await connect();
    expect(client.getInstructions()).toContain('오늘은 2026-11-18(Asia/Seoul)');

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(['add_shift', 'delete_shift', 'list_shifts', 'update_shift']);
    expect(tools.find((tool) => tool.name === 'list_shifts')?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((tool) => tool.name === 'delete_shift')?.annotations?.destructiveHint).toBe(true);
    await client.close();
  });

  it('adds, lists, updates, moves and deletes a shift with the same rules as the web API', async () => {
    const client = await connect();

    const added = await callTool(client, 'add_shift', {
      workDate: '2026-11-21',
      planned: { start: '22:00', end: '02:00' },
      memo: '대타',
    });
    expect(added.isError).toBe(false);
    const shift = added.body.shift as ShiftRecord;
    expect(shift).toMatchObject({
      kind: 'EXTRA',
      status: 'SCHEDULED',
      plannedStart: '2026-11-21T22:00',
      plannedEnd: '2026-11-22T02:00',
      plannedBreakMin: 0,
      memo: '대타',
      version: 1,
    });

    const listed = await callTool(client, 'list_shifts', { from: '2026-11-21', to: '2026-11-21' });
    expect(listed.body.shifts.map((s: ShiftRecord) => s.id)).toEqual([shift.id]);

    // 바꿀 필드만 보내면 메모와 종류는 그대로 남는다.
    const worked = await callTool(client, 'update_shift', {
      workDate: '2026-11-21',
      id: shift.id,
      version: 1,
      status: 'WORKED',
      actual: { end: '03:00' },
    });
    expect(worked.isError).toBe(false);
    expect(worked.body.shift).toMatchObject({
      kind: 'EXTRA',
      memo: '대타',
      status: 'WORKED',
      actualStart: '2026-11-21T22:00',
      actualEnd: '2026-11-22T03:00',
      version: 2,
    });

    // 근무함이 아닌 상태로 바꾸면 실제 시각은 지워진다.
    const moved = await callTool(client, 'update_shift', {
      workDate: '2026-11-21',
      id: shift.id,
      version: 2,
      status: 'SCHEDULED',
      moveTo: '2026-11-23',
    });
    expect(moved.body.shift).toMatchObject({ workDate: '2026-11-23', actualStart: null, version: 3 });
    expect(await store.getShift('2026-11-21', shift.id)).toBeNull();

    const deleted = await callTool(client, 'delete_shift', { workDate: '2026-11-23', id: shift.id, version: 3 });
    expect(deleted.body).toEqual({ deleted: true, shift: null });
    expect(await store.getShift('2026-11-23', shift.id)).toBeNull();
    await client.close();
  });

  it('cancels a shift made by a recurring rule instead of deleting it', async () => {
    const ruleShift = shiftRecord('2026-11-25', { id: 'r_RULE1_20261125', ruleId: 'RULE1' });
    await store.createShift(ruleShift);
    const client = await connect();

    const result = await callTool(client, 'delete_shift', { workDate: '2026-11-25', id: ruleShift.id, version: 1 });
    expect(result.body).toMatchObject({ deleted: false, shift: { status: 'CANCELLED', detached: true, version: 2 } });
    await client.close();
  });

  it('returns validation, conflict and lock errors as tool errors in the web API error shape', async () => {
    const client = await connect();

    const invalid = await callTool(client, 'add_shift', {
      workDate: '2026-11-26',
      planned: { start: '10:00', end: '10:00' },
    });
    expect(invalid.isError).toBe(true);
    expect(invalid.body.error.code).toBe('VALIDATION');
    expect(invalid.body.error.details).toContainEqual({ path: 'planned.end', message: '시작과 종료 시각이 같습니다.' });

    const missingActual = await callTool(client, 'add_shift', {
      workDate: '2026-11-26',
      status: 'WORKED',
      planned: { start: '10:00', end: '14:00' },
    });
    expect(missingActual.body.error.details).toContainEqual({
      path: 'actual',
      message: '근무함 상태에는 실제 시각이 필요합니다.',
    });

    const tooLong = await callTool(client, 'list_shifts', { from: '2026-01-01', to: '2026-12-31' });
    expect(tooLong.body.error.code).toBe('VALIDATION');

    const target = shiftRecord('2026-11-27');
    await store.createShift(target);
    const stale = await callTool(client, 'update_shift', { workDate: '2026-11-27', id: target.id, version: 9, memo: 'x' });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    const missing = await callTool(client, 'delete_shift', { workDate: '2026-11-27', id: 'nope', version: 1 });
    expect(missing.body.error.code).toBe('NOT_FOUND');

    await store.createPayslip({
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      lockedAt: NOW.toISOString(),
      result: {} as never,
    });
    const locked = await callTool(client, 'add_shift', {
      workDate: '2026-10-15',
      planned: { start: '10:00', end: '14:00' },
    });
    expect(locked.body.error.code).toBe('PERIOD_LOCKED');
    await client.close();
  });

  it('answers GET and DELETE with 405 because the server keeps no session', async () => {
    for (const method of ['GET', 'DELETE']) {
      const response = await app.request('/mcp', { method, headers: { 'x-api-key': TOKEN } });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
    }
  });
});
