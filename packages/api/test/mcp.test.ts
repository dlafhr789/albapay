import type { APIGatewayProxyResult, LambdaEvent } from '@hono/aws-lambda';
import { describe, expect, it } from 'vitest';
import type { ShiftRecord } from '@albapay/shared';
import { mergeShiftPatch, serverInstructions } from '../src/mcp/tools';
import { functionUrlEvent } from './events';

const worked: ShiftRecord = {
  id: 's1',
  workDate: '2026-11-13',
  ruleId: null,
  kind: 'REGULAR',
  status: 'WORKED',
  plannedStart: '2026-11-13T18:00',
  plannedEnd: '2026-11-13T23:00',
  plannedBreakMin: 30,
  actualStart: '2026-11-13T17:00',
  actualEnd: '2026-11-13T23:00',
  actualBreakMin: 30,
  detached: false,
  memo: '한 시간 일찍 출근',
  version: 2,
  updatedAt: '2026-11-13T15:02:11.512Z',
};

const scheduled: ShiftRecord = { ...worked, status: 'SCHEDULED', actualStart: null, actualEnd: null, actualBreakMin: null };

describe('mergeShiftPatch', () => {
  it('keeps every field that the patch leaves out', () => {
    expect(mergeShiftPatch(worked, 2, {})).toEqual({
      version: 2,
      workDate: '2026-11-13',
      kind: 'REGULAR',
      status: 'WORKED',
      planned: { start: '18:00', end: '23:00', breakMin: 30 },
      actual: { start: '17:00', end: '23:00', breakMin: 30 },
      memo: '한 시간 일찍 출근',
    });
  });

  it('changes only the given clock fields and reads overnight end times as clock times', () => {
    const overnight = { ...scheduled, plannedStart: '2026-11-13T22:00', plannedEnd: '2026-11-14T02:00' };
    expect(mergeShiftPatch(overnight, 2, { planned: { end: '03:00' } })).toMatchObject({
      planned: { start: '22:00', end: '03:00', breakMin: 30 },
      actual: null,
    });
  });

  it('fills a new actual range from the planned range when there was none', () => {
    expect(mergeShiftPatch(scheduled, 2, { status: 'WORKED', actual: { end: '23:30' } })).toMatchObject({
      status: 'WORKED',
      actual: { start: '18:00', end: '23:30', breakMin: 30 },
    });
  });

  it('clears the actual range when the status leaves WORKED', () => {
    expect(mergeShiftPatch(worked, 2, { status: 'ABSENT' })).toMatchObject({ status: 'ABSENT', actual: null });
  });

  it('moves the shift and clears the memo only when asked', () => {
    expect(mergeShiftPatch(worked, 2, { moveTo: '2026-11-14', memo: null })).toMatchObject({
      workDate: '2026-11-14',
      memo: null,
    });
  });
});

describe('serverInstructions', () => {
  it('states today in Seoul', () => {
    expect(serverInstructions('2026-11-18')).toContain('오늘은 2026-11-18(Asia/Seoul)');
  });
});

describe('MCP Lambda handler', () => {
  it('rejects a request without the MCP token before touching the database', async () => {
    process.env['TABLE_NAME'] = 'unused';
    const { handler } = await import('../src/mcpHandler');

    for (const headers of [{}, { 'x-app-token': 'web-app-token' }]) {
      const event = functionUrlEvent('POST', '/mcp', headers) as unknown as LambdaEvent;
      const response = (await handler(event)) as APIGatewayProxyResult;
      expect(response.statusCode).toBe(401);
      expect(response.headers?.['cache-control']).toBe('no-store');
    }
  });
});
