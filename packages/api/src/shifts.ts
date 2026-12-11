import type { LocalDate, ShiftCreateInput, ShiftRecord, ShiftUpdateInput } from '@albapay/shared';
import { toShiftTimes } from '@albapay/shared';
import type { AppDeps } from './deps';
import { notFound, versionConflict } from './http/errors';
import { assertNotLocked } from './locks';

// 근무 추가·수정·삭제 규칙. 웹앱 API(`routes/shifts.ts`)와 MCP 도구(`mcp/tools.ts`)가 함께 쓴다.
// 입력 검사는 부르는 쪽이 끝낸 뒤에 부른다. 실패하면 ApiError나 StoreError를 던진다.

/** 규칙에서 생긴 근무는 지우지 않고 이 상태로 남긴다. 실제 시각은 '근무함'에서만 의미가 있어서 비운다. */
function cancelledFromRule(shift: ShiftRecord, updatedAt: string): ShiftRecord {
  return {
    ...shift,
    status: 'CANCELLED',
    actualStart: null,
    actualEnd: null,
    actualBreakMin: null,
    detached: true,
    version: shift.version + 1,
    updatedAt,
  };
}

export async function createShift({ store, now, newId }: AppDeps, input: ShiftCreateInput): Promise<ShiftRecord> {
  await assertNotLocked(store, [input.workDate]);
  const shift: ShiftRecord = {
    id: newId(),
    workDate: input.workDate,
    ruleId: null,
    kind: input.kind,
    status: input.status,
    ...toShiftTimes(input),
    detached: false,
    memo: input.memo,
    version: 1,
    updatedAt: now().toISOString(),
  };
  await store.createShift(shift);
  return shift;
}

/** 근무를 통째로 바꾼다. 날짜가 바뀌면 옮기고, 응답은 옮긴 뒤의 근무다. */
export async function updateShift(
  { store, now, newId }: AppDeps,
  target: { workDate: LocalDate; id: string },
  input: ShiftUpdateInput,
): Promise<ShiftRecord> {
  const current = await store.getShift(target.workDate, target.id);
  if (!current) throw notFound('근무가 없습니다.');
  if (current.version !== input.version) {
    throw versionConflict('다른 곳에서 먼저 수정된 근무입니다. 다시 불러온 뒤 수정하세요.');
  }
  await assertNotLocked(store, [current.workDate, input.workDate]);

  const updatedAt = now().toISOString();
  const fields = {
    kind: input.kind,
    status: input.status,
    ...toShiftTimes(input),
    memo: input.memo,
  };
  const original = { workDate: current.workDate, id: current.id, expectedVersion: input.version };

  if (input.workDate === current.workDate) {
    const next: ShiftRecord = {
      ...current,
      ...fields,
      // 규칙에서 생긴 근무를 따로 고치면, 이후 규칙을 바꿔도 이 근무는 다시 만들지 않는다.
      detached: current.detached || current.ruleId !== null,
      version: current.version + 1,
      updatedAt,
    };
    await store.replaceShift(next, input.version);
    return next;
  }

  if (current.ruleId === null) {
    const moved: ShiftRecord = {
      ...current,
      ...fields,
      workDate: input.workDate,
      version: current.version + 1,
      updatedAt,
    };
    await store.moveShift(original, null, moved);
    return moved;
  }

  // 규칙에서 생긴 근무는 원래 날짜에 빠진 날로 남기고, 새 날짜에는 직접 추가한 근무를 만든다.
  const created: ShiftRecord = {
    id: newId(),
    workDate: input.workDate,
    ruleId: null,
    ...fields,
    detached: false,
    version: 1,
    updatedAt,
  };
  await store.moveShift(original, cancelledFromRule(current, updatedAt), created);
  return created;
}

/**
 * 직접 추가한 근무는 지우고 `null`을 돌려준다.
 * 규칙에서 생긴 근무는 지우지 않고 빠진 날(`CANCELLED`)로 바꿔서 그 근무를 돌려준다.
 */
export async function deleteShift(
  { store, now }: AppDeps,
  target: { workDate: LocalDate; id: string },
  version: number,
): Promise<ShiftRecord | null> {
  const current = await store.getShift(target.workDate, target.id);
  if (!current) throw notFound('근무가 없습니다.');
  await assertNotLocked(store, [current.workDate]);

  if (current.ruleId !== null) {
    const cancelled = cancelledFromRule(current, now().toISOString());
    await store.replaceShift(cancelled, version);
    return cancelled;
  }
  await store.deleteShift(current.workDate, current.id, version);
  return null;
}
