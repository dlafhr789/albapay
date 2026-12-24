import { useLayoutEffect, useRef, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { reducedMotion } from './router';

/** 이만큼 움직이기 전에는 누르기로 본다. */
const START_PX = 8;
/** 이보다 빠르게 튕기면 조금만 끌어도 달을 넘긴다(px/ms). */
const FLICK_SPEED = 0.35;
/** 속도는 마지막 이만큼의 움직임으로 잰다(ms). */
const SPEED_WINDOW_MS = 100;
const SLIDE = 'transform 300ms cubic-bezier(0.2, 0.8, 0.2, 1)';

/** 손을 뗐을 때 갈 달. 왼쪽으로 끌면 다음 달(1), 오른쪽으로 끌면 이전 달(-1), 덜 끌었거나 되돌리는 중이면 제자리(0) */
export function swipeTarget(dx: number, speed: number, width: number): -1 | 0 | 1 {
  if (dx === 0 || width <= 0) return 0;
  const direction = dx < 0 ? 1 : -1;
  if (Math.abs(speed) >= FLICK_SPEED) return Math.sign(speed) === Math.sign(dx) ? direction : 0;
  return Math.abs(dx) >= width / 3 ? direction : 0;
}

interface Drag {
  id: number;
  startX: number;
  startY: number;
  /** 끌기 시작할 때 이미 밀려 있던 거리. 넘어가는 중에 다시 잡으면 0이 아니다. */
  base: number;
  dx: number;
  active: boolean;
  points: { x: number; time: number }[];
}

function currentOffset(track: HTMLElement): number {
  const transform = getComputedStyle(track).transform;
  return transform && transform !== 'none' ? new DOMMatrixReadOnly(transform).m41 : 0;
}

/**
 * 달력을 좌우로 끌어 달을 넘긴다. 달을 먼저 바꾸고, 바뀐 자리에서 눈에 보이던 위치부터 제자리까지 미끄러뜨린다.
 * 그래서 제목과 급여는 바로 바뀌고, 넘어가는 중에 또 눌러도 끊기지 않는다.
 */
export function useMonthSwipe(
  month: string,
  onChange: (delta: -1 | 1) => void,
): {
  trackRef: RefObject<HTMLDivElement | null>;
  go: (delta: -1 | 1) => void;
  handlers: {
    onPointerDown: (event: PointerEvent<HTMLElement>) => void;
    onPointerMove: (event: PointerEvent<HTMLElement>) => void;
    onPointerUp: (event: PointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: PointerEvent<HTMLElement>) => void;
    onClickCapture: (event: MouseEvent<HTMLElement>) => void;
  };
} {
  const trackRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const slideFrom = useRef(0);
  const suppressClick = useRef(false);

  function settle(from: number): void {
    const track = trackRef.current;
    if (!track) return;
    track.style.transition = 'none';
    track.style.transform = from === 0 ? '' : `translateX(${from}px)`;
    if (from === 0) return;
    // 시작 위치를 먼저 그리게 해야 transition이 걸린다.
    track.getBoundingClientRect();
    track.style.transition = SLIDE;
    track.style.transform = 'translateX(0)';
  }

  // 달이 바뀐 화면을 그리기 직전에 위치를 맞춰서 깜빡이지 않는다.
  useLayoutEffect(() => {
    settle(slideFrom.current);
    slideFrom.current = 0;
  }, [month]);

  function go(delta: -1 | 1): void {
    const track = trackRef.current;
    if (track && !reducedMotion()) {
      const width = track.clientWidth;
      // 양옆 한 달씩만 그려 두므로 한 달 너비보다 멀리서 시작하면 빈칸이 보인다.
      slideFrom.current = Math.max(-width, Math.min(width, currentOffset(track) + delta * width));
    }
    flushSync(() => onChange(delta));
  }

  function finish(event: PointerEvent<HTMLElement>, cancelled: boolean): void {
    const state = drag.current;
    if (!state || state.id !== event.pointerId) return;
    drag.current = null;
    const track = trackRef.current;
    if (!state.active || !track) return;
    const recent = state.points.filter((point) => event.timeStamp - point.time <= SPEED_WINDOW_MS);
    const first = recent[0];
    const elapsed = first ? event.timeStamp - first.time : 0;
    const speed = first && elapsed > 0 ? (event.clientX - first.x) / elapsed : 0;
    const target = cancelled ? 0 : swipeTarget(state.dx, speed, track.clientWidth);
    if (target === 0) settle(reducedMotion() ? 0 : currentOffset(track));
    else go(target);
  }

  return {
    trackRef,
    go,
    handlers: {
      onPointerDown(event) {
        suppressClick.current = false;
        if (!event.isPrimary || event.button !== 0) return;
        drag.current = { id: event.pointerId, startX: event.clientX, startY: event.clientY, base: 0, dx: 0, active: false, points: [] };
      },
      onPointerMove(event) {
        const state = drag.current;
        const track = trackRef.current;
        if (!state || !track || state.id !== event.pointerId) return;
        const dx = event.clientX - state.startX;
        const dy = event.clientY - state.startY;
        if (!state.active) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) < START_PX) return;
          if (Math.abs(dy) >= Math.abs(dx)) {
            drag.current = null;
            return;
          }
          state.active = true;
          state.startX = event.clientX;
          state.base = currentOffset(track);
          suppressClick.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          track.style.transition = 'none';
        }
        const width = track.clientWidth;
        state.dx = Math.max(-width, Math.min(width, state.base + event.clientX - state.startX));
        state.points.push({ x: event.clientX, time: event.timeStamp });
        if (state.points.length > 20) state.points.shift();
        track.style.transform = `translateX(${state.dx}px)`;
      },
      onPointerUp: (event) => finish(event, false),
      onPointerCancel: (event) => finish(event, true),
      // 끌고 나서 손을 뗀 자리의 날짜가 열리지 않게 한다.
      onClickCapture(event) {
        if (!suppressClick.current) return;
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
    },
  };
}
