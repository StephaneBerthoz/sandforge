import { describe, expect, it } from 'vitest';
import {
  alreadyLinkedLines,
  alreadyLinkedNotCounted,
  linkedToExistingLines,
} from './syncLinkedLines.js';

const RUN_AT = '2026-10-14T08:00:00.000Z';

describe('the records an earlier run linked', () => {
  it('are said linked to what the target held, and apart from it to the copy of an earlier run by its date', () => {
    const said = { alreadyLinked: 3, alreadyLinkedToCopies: [{ records: 2, runAt: RUN_AT }] };

    expect(alreadyLinkedLines(said)).toEqual([
      '1 already linked by an earlier run of this configuration to records the target held, left as they are',
      `2 already linked by an earlier run of this configuration to a copy the run of ${RUN_AT} made, left as they are`,
    ]);
    expect(alreadyLinkedNotCounted(said)).toEqual([
      'not counted: 1 record(s) an earlier run of this configuration linked to records the target held, left as they are',
      `not counted: 2 record(s) an earlier run of this configuration linked to a copy the run of ${RUN_AT} made, left as they are`,
    ]);
  });

  it('are never said held by the target when each is linked to a copy', () => {
    const said = { alreadyLinked: 2, alreadyLinkedToCopies: [{ records: 2, runAt: RUN_AT }] };

    expect(alreadyLinkedLines(said).join('\n')).not.toContain('the target held');
    expect(alreadyLinkedLines({ alreadyLinked: 2 })).toHaveLength(1);
    expect(alreadyLinkedLines({})).toEqual([]);
  });
});

describe('the records a run links', () => {
  it('are said linked to the copy of an earlier run, which its removal deletes, with the words of the refusal once', () => {
    const refusal = 'DUPLICATE_VALUE: duplicate value found';

    expect(
      linkedToExistingLines({ records: 1, refusal, copies: [{ records: 1, runAt: RUN_AT }] }),
    ).toEqual([
      `1 record(s) linked to a copy the run of ${RUN_AT} made, not written: the target refused ` +
        `them as a duplicate of it (${refusal}); what the run writes under them points at that ` +
        'copy, which removing that run deletes.',
    ]);
    const both = linkedToExistingLines({
      records: 3,
      refusal,
      copies: [{ records: 1, runAt: RUN_AT }],
    });
    expect(both).toHaveLength(2);
    expect(both[0]).toMatch(/^2 record\(s\) linked to a record the target holds, not written/);
    expect(both.filter((line) => line.includes(refusal))).toHaveLength(1);
    expect(linkedToExistingLines(undefined)).toEqual([]);
  });
});
