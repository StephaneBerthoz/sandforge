import { describe, expect, it } from 'vitest';
import { syncNoteKeys, syncNoteWords } from './sync-notes.js';
import { RUN_NOTE_LISTS, RUN_SENTENCES } from './sync-run-notes.js';

describe('the notes only a run of Sync writes', () => {
  it('are told among the others, by a key of their own', () => {
    const keys = syncNoteKeys();
    const own = [...RUN_SENTENCES, ...Object.values(RUN_NOTE_LISTS).flat()].flatMap(
      (each) => each.keys,
    );
    expect(own.filter((key) => !keys.includes(key))).toEqual([]);
    expect(new Set(RUN_SENTENCES.flatMap((each) => each.keys)).size).toBe(RUN_SENTENCES.length);
  });

  it('tell what hit a limit: a trigger by its name, or something of the org', () => {
    const said = (who: string) =>
      syncNoteWords(
        `${who} hit a Salesforce limit on a call of 200: sent 100 at a time, 1 call more.`,
      );
    const held = {
      hit: [{ key: 'sync.written.notes.aLimit', params: {} }],
      from: '200',
      size: '100',
      count: 1,
    };
    expect(said("The target's automation")).toEqual([
      {
        key: 'sync.written.notes.limitSmaller',
        params: { ...held, who: [{ key: 'sync.written.notes.someAutomation', params: {} }] },
      },
    ]);
    expect(said('Ledger_Trigger')).toEqual([
      {
        key: 'sync.written.notes.limitSmaller',
        params: {
          ...held,
          who: [{ key: 'sync.written.notes.named', params: { name: 'Ledger_Trigger' } }],
        },
      },
    ]);
  });

  it('tell an object left out after why the target takes none of it', () => {
    expect(
      syncNoteWords(
        'Object is not in the target org, or the user the run writes as cannot see it: ' +
          'Lot__c. None of its records were sent. Left out of the run, as confirmed before it wrote.',
      )?.map(({ key }) => key),
    ).toEqual(['sync.simulation.notes.notInTarget', 'sync.written.notes.leftOutAsConfirmed']);
  });
});
