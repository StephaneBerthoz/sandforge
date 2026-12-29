import { beforeEach, describe, expect, it } from 'vitest';
import { WriteSaves } from './writeSaves';

const id = (prefix: string, n = 1): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const ACCOUNT = id('001');
const OPPORTUNITY = id('006');
const LINE = id('00k');
const at = (time: string): string => `2026-10-22T${time}.000+0000`;

let saves: WriteSaves;
beforeEach(() => {
  saves = new WriteSaves();
  saves.hangs(LINE, OPPORTUNITY);
  saves.hangs(OPPORTUNITY, ACCOUNT);
  saves.saved(LINE, at('10:00:10'));
});

describe('the date a write gave a record', () => {
  it('is that of a row under it, at any level, give or take two seconds', () => {
    for (const record of [OPPORTUNITY, ACCOUNT]) {
      expect(saves.explain(record, at('10:00:10'))).toBe(true);
      expect(saves.explain(record, at('10:00:08'))).toBe(true);
      expect(saves.explain(record, at('10:00:12'))).toBe(true);
      expect(saves.explain(record, at('10:00:13'))).toBe(false);
      expect(saves.explain(record, at('10:00:07'))).toBe(false);
    }
  });

  it('is none of a row under another record, nor of the record itself', () => {
    saves.saved(id('00k', 2), at('10:05:00'));
    saves.hangs(id('00k', 2), id('006', 2));
    saves.saved(ACCOUNT, at('10:06:00'));

    expect(saves.explain(id('006', 2), at('10:05:00'))).toBe(true);
    expect(saves.explain(OPPORTUNITY, at('10:05:00'))).toBe(false);
    expect(saves.explain(ACCOUNT, at('10:06:00'))).toBe(false);
  });

  it('is told of every date a row was saved at, and by either length of an id', () => {
    saves.saved(LINE.slice(0, 15), at('10:07:00'));

    expect(saves.explain(ACCOUNT, at('10:00:10'))).toBe(true);
    expect(saves.explain(ACCOUNT.slice(0, 15), at('10:07:01'))).toBe(true);
  });

  it('is none where nothing says when the rows were saved, or records name each other', () => {
    const none = new WriteSaves();
    none.hangs(LINE, OPPORTUNITY);
    none.saved(LINE, null);
    none.saved(LINE, 'soon');
    expect(none.explain(OPPORTUNITY, at('10:00:10'))).toBe(false);

    saves.hangs(ACCOUNT, OPPORTUNITY);
    expect(saves.explain(ACCOUNT, at('10:00:10'))).toBe(true);
    expect(saves.explain(ACCOUNT, 'no date')).toBe(false);
  });
});
