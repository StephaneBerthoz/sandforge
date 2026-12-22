import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useActReport, useKeptPanels } from './useKeptPanels';

/** The panels of a tab, on the org shown at each render. */
function panelsOn(shown: string | undefined) {
  return renderHook(({ org }: { org: string | undefined }) => useKeptPanels(org), {
    initialProps: { org: shown },
  });
}

describe('useKeptPanels', () => {
  it('draws the panel of the org on screen alone while nothing runs', () => {
    const { result, rerender } = panelsOn('org-1');
    act(() => result.current.report('org-1', false));
    expect(result.current.draws('org-1')).toBe(true);
    expect(result.current.draws('org-2')).toBe(false);

    rerender({ org: undefined });
    expect(result.current.draws('org-1')).toBe(false);
  });

  it('keeps the panel whose act is under way, under another tab and another org', () => {
    const { result, rerender } = panelsOn('org-1');
    act(() => result.current.report('org-1', true));

    rerender({ org: undefined });
    expect(result.current.draws('org-1')).toBe(true);
    rerender({ org: 'org-2' });
    expect(result.current.draws('org-1')).toBe(true);
    expect(result.current.draws('org-2')).toBe(true);
  });

  it('keeps an act that ended unseen until its panel is on screen, and no longer', () => {
    const { result, rerender } = panelsOn('org-1');
    act(() => result.current.report('org-1', true));
    rerender({ org: undefined });
    act(() => result.current.report('org-1', false));
    expect(result.current.draws('org-1')).toBe(true);

    rerender({ org: 'org-1' });
    expect(result.current.draws('org-1')).toBe(true);
    rerender({ org: undefined });
    expect(result.current.draws('org-1')).toBe(false);
  });

  it('keeps nothing of an act that ended on screen', () => {
    const { result, rerender } = panelsOn('org-1');
    act(() => result.current.report('org-1', true));
    act(() => result.current.report('org-1', false));
    rerender({ org: undefined });
    expect(result.current.draws('org-1')).toBe(false);
  });
});

describe('useActReport', () => {
  it('says each start and each end once, to the callback of the last render', () => {
    const first = vi.fn();
    const last = vi.fn();
    const { rerender } = renderHook(
      ({ underWay, to }: { underWay: boolean; to: (underWay: boolean) => void }) =>
        useActReport(underWay, to),
      { initialProps: { underWay: false, to: first } },
    );
    expect(first.mock.calls).toEqual([[false]]);

    rerender({ underWay: true, to: last });
    rerender({ underWay: true, to: last });
    rerender({ underWay: false, to: last });
    expect(first).toHaveBeenCalledTimes(1);
    expect(last.mock.calls).toEqual([[true], [false]]);
  });
});
