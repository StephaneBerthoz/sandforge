import { describe, expect, it } from 'vitest';
import i18n from '../../i18n';
import { resumeHintWords } from './resumeHint';

const savedAt = '2026-12-28T10:00:00.000Z';
const object = (more: Record<string, unknown> = {}) => ({
  objectApiName: 'Contact',
  done: true,
  toReadBack: 0,
  toRetry: 0,
  ...more,
});
const hint = (objects?: ReturnType<typeof object>[], rebuilt?: true): string =>
  resumeHintWords({ savedAt, objects, ...(rebuilt ? { rebuilt } : {}) }, i18n.t.bind(i18n));

describe('resumeHintWords', () => {
  it('says that a run read every record, of one that left only what the org refused', () => {
    const said = hint([object({ toRetry: 2 }), object({ toRetry: 1 })]);
    expect(said).toContain('read every record and left 3 as they were');
    expect(said).not.toContain('stopped before the end');
  });

  it('says that it stopped before the end as soon as an object was not read to its last row', () => {
    for (const objects of [
      [object({ toRetry: 2 }), object({ done: false, toRead: 40 })],
      [object({ toRetry: 2, toReadBack: 200 })],
      [object({ toRetry: 2, putBack: 5 })],
      [object()],
      [],
      undefined,
    ]) {
      expect(hint(objects)).toContain('stopped before the end');
    }
  });

  it('says that it masked every record, of one that left only history and posts to delete', () => {
    const said = hint([object({ historyOf: 200 }), object({ historyOf: 40 }), object()]);
    expect(said).toContain('masked every record, and left the field history and the feed of 240');
    expect(said).toContain('masks nothing again');
    expect(said).not.toContain('stopped before the end');
    expect(hint([object({ historyOf: 200, toRetry: 2 })])).toContain('left 2 as they were');
    expect(hint([object({ historyOf: 200, done: false })])).toContain('stopped before the end');
  });

  it('says first that its place was made again, whatever it left', () => {
    expect(hint([object({ toRetry: 2 })], true)).toContain('does not say whole where');
  });
});
