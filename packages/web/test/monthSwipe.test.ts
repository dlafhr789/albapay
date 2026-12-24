import { describe, expect, it } from 'vitest';
import { swipeTarget } from '../src/lib/monthSwipe';

describe('swipeTarget', () => {
  it('goes to the next month when dragged left far enough', () => {
    expect(swipeTarget(-140, 0, 360)).toBe(1);
  });

  it('goes to the previous month when dragged right far enough', () => {
    expect(swipeTarget(140, 0, 360)).toBe(-1);
  });

  it('stays when the drag is short and slow', () => {
    expect(swipeTarget(-60, -0.1, 360)).toBe(0);
  });

  it('accepts a short flick', () => {
    expect(swipeTarget(-40, -0.8, 360)).toBe(1);
  });

  it('stays when flicked back', () => {
    expect(swipeTarget(-200, 0.8, 360)).toBe(0);
  });
});
