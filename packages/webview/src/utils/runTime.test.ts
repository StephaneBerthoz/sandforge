import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { runTimeText } from './runTime';

const t = ((key: string) => key) as unknown as TFunction;

describe('runTimeText', () => {
  it('names a run by its day and minute', () => {
    expect(runTimeText(t, '2026-10-14T08:05:31')).toBe('2026-10-14 08:05');
  });

  it('says a date that does not read as one unknown', () => {
    expect(runTimeText(t, 'soon')).toBe('common.dateUnknown');
  });
});
