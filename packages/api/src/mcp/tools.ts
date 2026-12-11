import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  localDateSchema,
  shiftCreateSchema,
  shiftUpdateSchema,
  toClockTime,
  toDayNumber,
  type ClockRange,
  type ShiftRecord,
} from '@albapay/shared';
import type { AppDeps } from '../deps';
import { ApiError, notFound, toApiError } from '../http/errors';
import { parse } from '../http/validate';
import { createShift, deleteShift, updateShift } from '../shifts';

// MCP 도구 네 개. 근무를 바꾸는 규칙은 웹앱 API와 같은 함수(`../shifts.ts`)를 쓴다.
// 도구 입력은 MCP 스키마로 모양만 검사하고, 웹앱 API와 같은 zod 스키마로 다시 검사해서 같은 오류 메시지를 돌려준다.

/** 한 번에 조회하는 기간의 최대 일수. 석 달이면 달마다 Query 네 번 안에 끝난다. */
export const MAX_LIST_DAYS = 93;

const dateField = z.string().describe('YYYY-MM-DD (서울 날짜)');
const timeField = z.string().describe('HH:mm (서울 시각, 24시간제)');
const breakField = z.number().int().min(0).describe('무급 휴게 시간(분)');
const kindField = z
  .enum(['REGULAR', 'EXTRA'])
  .describe('REGULAR: 계약서에 정한 근무(주휴수당 판정에 들어감), EXTRA: 대타·추가 근무');
const statusField = z
  .enum(['SCHEDULED', 'WORKED', 'ABSENT', 'CANCELLED'])
  .describe('SCHEDULED: 예정, WORKED: 근무함(actual 필요), ABSENT: 결근, CANCELLED: 빠진 날');
const memoField = z.string().max(200).nullable().describe('메모. null이나 빈 문자열이면 지운다');
const idField = z.string().min(1).max(64).describe('list_shifts가 돌려준 근무 id');
const versionField = z
  .number()
  .int()
  .min(1)
  .describe('list_shifts로 마지막에 읽은 version. 그 뒤에 다른 곳에서 고쳤으면 VERSION_CONFLICT');

function result(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

/** 오류를 웹앱 API와 같은 `{ error: { code, message, details } }` 형태로 돌려준다. */
function errorResult(error: unknown): CallToolResult {
  const apiError = toApiError(error);
  if (!apiError) console.error('Unhandled MCP tool error', { error });
  const body = apiError?.toBody() ?? { error: { code: 'INTERNAL', message: '서버 오류가 발생했습니다.' } };
  return { isError: true, content: [{ type: 'text', text: JSON.stringify(body) }] };
}

async function run(action: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return result(await action());
  } catch (error) {
    return errorResult(error);
  }
}

function plannedOf(shift: ShiftRecord): ClockRange {
  return { start: toClockTime(shift.plannedStart), end: toClockTime(shift.plannedEnd), breakMin: shift.plannedBreakMin };
}

function actualOf(shift: ShiftRecord): ClockRange | null {
  if (shift.actualStart === null || shift.actualEnd === null) return null;
  return { start: toClockTime(shift.actualStart), end: toClockTime(shift.actualEnd), breakMin: shift.actualBreakMin ?? 0 };
}

const partialRange = z.object({ start: timeField.optional(), end: timeField.optional(), breakMin: breakField.optional() });
type PartialRange = z.infer<typeof partialRange>;

function mergeRange(base: ClockRange, patch: PartialRange): ClockRange {
  return { start: patch.start ?? base.start, end: patch.end ?? base.end, breakMin: patch.breakMin ?? base.breakMin };
}

interface ShiftPatch {
  moveTo?: string | undefined;
  kind?: ShiftRecord['kind'] | undefined;
  status?: ShiftRecord['status'] | undefined;
  planned?: PartialRange | undefined;
  actual?: PartialRange | null | undefined;
  memo?: string | null | undefined;
}

/**
 * 웹앱 API의 수정은 전체 교체지만, 도구는 바꿀 필드만 받아서 지금 값에 덮어쓴 전체 본문을 만든다.
 * 모델이 근무의 모든 필드를 다시 적다가 메모나 종류를 빠뜨리는 실수를 막기 위해서다.
 */
export function mergeShiftPatch(current: ShiftRecord, version: number, patch: ShiftPatch): unknown {
  const status = patch.status ?? current.status;
  const planned = mergeRange(plannedOf(current), patch.planned ?? {});
  let actual: ClockRange | null;
  if (patch.actual === null) {
    actual = null;
  } else if (patch.actual !== undefined) {
    // 실제 시각 중 빠진 값은 지금의 실제 시각, 그것도 없으면 예정 시각으로 채운다.
    actual = mergeRange(actualOf(current) ?? planned, patch.actual);
  } else if (status === 'WORKED') {
    actual = actualOf(current);
  } else {
    // 상태를 '근무함'이 아닌 것으로 바꾸면 실제 시각은 의미가 없어서 비운다.
    actual = null;
  }
  return {
    version,
    workDate: patch.moveTo ?? current.workDate,
    kind: patch.kind ?? current.kind,
    status,
    planned,
    actual,
    memo: patch.memo === undefined ? current.memo : patch.memo,
  };
}

export function registerShiftTools(server: McpServer, deps: AppDeps): void {
  server.registerTool(
    'list_shifts',
    {
      title: '근무 조회',
      description:
        `from~to(양 끝 포함, 최대 ${MAX_LIST_DAYS}일)의 근무를 날짜·시작 시각 순으로 돌려준다. ` +
        '근무를 고치거나 지우기 전에 이 도구로 id와 version을 먼저 읽는다. ' +
        '시각(plannedStart 등)은 서울 시각이고, 밤샘 근무는 종료가 다음 날짜로 적혀 있다. ' +
        'ruleId가 있는 근무는 반복 규칙에서 만든 근무다.',
      inputSchema: { from: dateField, to: dateField },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ from, to }) =>
      run(async () => {
        const range = parse(z.object({ from: localDateSchema, to: localDateSchema }), { from, to });
        const days = toDayNumber(range.to) - toDayNumber(range.from) + 1;
        if (days < 1 || days > MAX_LIST_DAYS) {
          throw new ApiError(400, 'VALIDATION', `기간은 1~${MAX_LIST_DAYS}일이어야 합니다. to는 from과 같거나 뒤여야 합니다.`);
        }
        return { shifts: await deps.store.listShiftsBetween(range.from, range.to) };
      }),
  );

  server.registerTool(
    'add_shift',
    {
      title: '근무 추가',
      description:
        '근무 하나를 직접 추가한다. 시각은 HH:mm이고, 종료가 시작과 같거나 이르면 다음 날 종료(밤샘 근무)로 저장한다. ' +
        'kind를 빼면 EXTRA(대타·추가 근무)다. 계약서에 정한 정규 근무면 REGULAR로 보낸다. ' +
        '확정한 정산 기간의 날짜면 PERIOD_LOCKED 오류다.',
      inputSchema: {
        workDate: dateField.describe('근무를 시작하는 날짜(YYYY-MM-DD). 밤샘 근무도 시작한 날짜다'),
        planned: z.object({ start: timeField, end: timeField, breakMin: breakField.default(0) }).describe('예정 시각'),
        kind: kindField.optional(),
        status: statusField.optional(),
        actual: z
          .object({ start: timeField, end: timeField, breakMin: breakField.default(0) })
          .nullable()
          .optional()
          .describe('실제 일한 시각. status가 WORKED일 때만, 그리고 그때는 반드시 넣는다'),
        memo: memoField.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (args) =>
      run(async () => {
        const input = parse(shiftCreateSchema, args);
        return { shift: await createShift(deps, input) };
      }),
  );

  server.registerTool(
    'update_shift',
    {
      title: '근무 수정',
      description:
        '근무를 고친다. 바꿀 필드만 보내면 나머지는 지금 값을 유지한다. planned와 actual도 바꿀 시각만 보내면 된다. ' +
        'moveTo를 보내면 그 날짜로 옮긴다. 반복 규칙에서 만든 근무를 옮기면 원래 날짜는 빠진 날로 남고 새 날짜에 새 id의 근무가 생긴다. ' +
        'status를 WORKED로 바꾸며 actual을 빼면 지금의 실제 시각을 쓰고, 그것도 없으면 오류다. ' +
        'WORKED가 아닌 상태로 바꾸면 실제 시각은 지워진다.',
      inputSchema: {
        workDate: dateField.describe('고칠 근무의 지금 날짜'),
        id: idField,
        version: versionField,
        moveTo: dateField.optional().describe('옮길 날짜. 빼면 옮기지 않는다'),
        kind: kindField.optional(),
        status: statusField.optional(),
        planned: partialRange.optional().describe('바꿀 예정 시각'),
        actual: partialRange
          .nullable()
          .optional()
          .describe('바꿀 실제 시각. null이면 실제 시각을 지운다. 빠진 값은 지금의 실제 시각, 없으면 예정 시각으로 채운다'),
        memo: memoField.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    ({ workDate, id, version, ...patch }) =>
      run(async () => {
        const target = parse(z.object({ workDate: localDateSchema, id: z.string() }), { workDate, id });
        const current = await deps.store.getShift(target.workDate, target.id);
        if (!current) throw notFound('근무가 없습니다.');
        const input = parse(shiftUpdateSchema, mergeShiftPatch(current, version, patch));
        return { shift: await updateShift(deps, target, input) };
      }),
  );

  server.registerTool(
    'delete_shift',
    {
      title: '근무 삭제',
      description:
        '근무를 지운다. 직접 추가한 근무는 없어지고, 반복 규칙에서 만든 근무는 지우지 않고 빠진 날(CANCELLED)로 바뀐다. ' +
        '응답의 deleted가 true면 지워졌고, false면 shift에 빠진 날로 바뀐 근무가 있다.',
      inputSchema: { workDate: dateField.describe('지울 근무의 날짜'), id: idField, version: versionField },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    ({ workDate, id, version }) =>
      run(async () => {
        const target = parse(z.object({ workDate: localDateSchema, id: z.string() }), { workDate, id });
        const cancelled = await deleteShift(deps, target, version);
        return cancelled ? { deleted: false, shift: cancelled } : { deleted: true, shift: null };
      }),
  );
}

/** 모델이 날짜를 서울 기준으로 계산하도록, 연결할 때마다 오늘 날짜를 알려 준다. */
export function serverInstructions(today: string): string {
  return [
    `알바페이 근무 일정 도구다. 오늘은 ${today}(Asia/Seoul)이고, 날짜와 시각은 모두 서울 기준이다.`,
    '"이번 주", "내일" 같은 말은 이 날짜를 기준으로 YYYY-MM-DD 날짜로 바꿔 보낸다.',
    '근무를 고치거나 지우기 전에 list_shifts로 id와 version을 읽는다.',
    '확정한 정산 기간의 근무는 바꿀 수 없다(PERIOD_LOCKED). 사용자가 웹앱에서 확정을 먼저 해제해야 한다.',
    '급여 계산과 반복 규칙은 이 도구로 바꿀 수 없다. 웹앱에서 한다.',
  ].join('\n');
}
