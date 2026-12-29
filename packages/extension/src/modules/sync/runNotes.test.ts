import { describe, expect, it } from 'vitest';
import { syncNoteWords } from '@sandforge/shared';
import { RUN_NOTES } from './runNotes';

const WHY = "EACCES: permission denied, open '/runs/run-1.ndjson'";

describe('RUN_NOTES', () => {
  it.each(Object.entries(RUN_NOTES))('writes %s in words the panel tells', (_name, note) => {
    const written = (note as (...held: unknown[]) => string)(
      ...(note.length === 3
        ? [3, 'Contact', 'Account']
        : note.length === 2
          ? ['Contact', WHY]
          : [WHY]),
    );
    // Given a count where it takes one, a reason everywhere else.
    const words = syncNoteWords(written) ?? syncNoteWords((note as (n: number) => string)(3));
    if (note === RUN_NOTES.leftOutAsConfirmed) {
      // After the target's refusal, which its own wording tells.
      expect(written).toBe(`${WHY} Left out of the run, as confirmed before it wrote.`);
      return;
    }
    expect(words, written).toHaveLength(1);
    expect(words?.[0].key).toMatch(/^syncNotes\.run\./);
  });

  it('says of a record deleted before the one it hung from what a removal cannot do', () => {
    expect(RUN_NOTES.hangingFromUnread('Contact', WHY)).toContain('cannot bring back');
    expect(RUN_NOTES.restoredOnlyWithAnother(2, 'Product2')).toContain('cannot bring them back');
    expect(RUN_NOTES.relationsUnkept(2, WHY)).toContain('cannot make them again');
  });
});
