import { describe, expect, it } from 'vitest';
import { defaultTransition, matchPath, withQuery } from '../src/lib/router';

describe('matchPath', () => {
  it('reads named segments', () => {
    expect(matchPath('/day/:date', '/day/2026-11-13')).toEqual({ date: '2026-11-13' });
  });

  it('rejects a different shape', () => {
    expect(matchPath('/day/:date', '/day')).toBeNull();
    expect(matchPath('/rules/new', '/rules/abc')).toBeNull();
  });
});

describe('withQuery', () => {
  it('drops empty values', () => {
    expect(withQuery('/', { month: '2026-11', date: null })).toBe('/?month=2026-11');
    expect(withQuery('/payroll', {})).toBe('/payroll');
  });
});

describe('defaultTransition', () => {
  it('slides between tabs in their order', () => {
    expect(defaultTransition('/', '/payroll')).toBe('tab-next');
    expect(defaultTransition('/settings', '/rules')).toBe('tab-prev');
  });

  it('keeps depth transitions and same-path changes', () => {
    expect(defaultTransition('/', '/day/2026-11-13')).toBe('forward');
    expect(defaultTransition('/rules/new', '/rules')).toBe('back');
    expect(defaultTransition('/', '/')).toBe('none');
  });
});
