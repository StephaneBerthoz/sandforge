import { describe, expect, it } from 'vitest';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import { externalIdKey, fingerprintFields, jobRowKeys, rowFingerprint } from './ForgeInFlight.js';
import { insertCallsIn, unattributedCountOf, unattributedOf } from './insertCallJournal.js';
import { memoryJournalKey } from './journalKey.js';

/** The key of the journals held in memory: what a run of this version prints its rows under. */
const KEY = memoryJournalKey().read();
const SOURCE = '003000000000001AAA';
const WRITTEN = '003000000000901AAA';
const SENT = { LastName: 'Marked', Ext__c: 'EXT-1' };

function opened() {
  const file = memoryRunFile(
    `${JSON.stringify({ run: { journalId: 'j', targetOrgId: 'tgt', startedAt: '2026-12-27T08:00:00.000Z' } })}\n`,
  );
  const store = ForgeRunStore.open(file);
  store.beginPart(new Date('2026-12-27T08:00:00.000Z'));
  /** The lines of the journal of tag `tag`. */
  const lines = (tag: string): unknown[][] => {
    store.flush();
    return file
      .text()
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown)
      .filter((line): line is unknown[] => Array.isArray(line) && line[0] === tag);
  };
  return { store, lines };
}

describe('insertCallsIn', () => {
  it('keeps each call before it goes, its rows by their source id and what tells each apart, and its answer', () => {
    const { store, lines } = opened();
    const calls = insertCallsIn(store);
    const fields = fingerprintFields([SENT]);

    // A row without a source id is looked for by no one.
    const insert = calls.sending('Contact', [
      { sourceId: SOURCE, payload: SENT },
      { sourceId: undefined, payload: SENT },
    ]);
    calls.sending('Contact', [{ sourceId: SOURCE, payload: SENT }], 'Ext__c');
    calls.sending('Contact', [{ sourceId: SOURCE, payload: SENT }], undefined, true);
    calls.answered(insert ?? '');

    const print = rowFingerprint(SENT, fields, KEY);
    expect(lines('x').map((line) => line[5])).toEqual([
      [[SOURCE, print]],
      [[SOURCE, print, externalIdKey(SENT, 'Ext__c', KEY)]],
      [[SOURCE, print, '', jobRowKeys([SENT], KEY)[0]]],
    ]);
    expect(lines('a')).toEqual([['a', insert]]);
    expect(lines('f')).toEqual([]);
  });

  it('says with a call of feed items which posts the platform writes too it holds, in a line no list of its records reads', () => {
    const { store, lines } = opened();
    const calls = insertCallsIn(store);
    const post = (Type?: string) => ({
      sourceId: undefined,
      payload: { ParentId: SOURCE, ...(Type === undefined ? {} : { Type }) },
    });

    // The API takes no tracked change: a call that sends one wrote none.
    const none = calls.sending('FeedItem', [post('TextPost'), post(), post('TrackedChange')]);
    const both = calls.sending('FeedItem', [
      post('CreateRecordEvent'),
      post('ChangeStatusPost'),
      post('CreateRecordEvent'),
    ]);

    expect(lines('f')).toEqual([
      ['f', none, []],
      ['f', both, ['CreateRecordEvent', 'ChangeStatusPost']],
    ]);
    const text = lines('f').map((line) => `${JSON.stringify(line)}\n`);
    const reopened = ForgeRunStore.open(memoryRunFile(text.join('')));
    expect([...reopened.mappings()]).toEqual([]);
  });
});

describe('what a run says of the records a job wrote under no row', () => {
  it('names them by their object, or counts them, and says nothing when there are none', () => {
    const { store } = opened();
    expect(unattributedOf(store)).toEqual({});
    expect(unattributedCountOf(undefined)).toEqual({});

    insertCallsIn(store).unattributed?.('Contact', [WRITTEN]);
    insertCallsIn(store).unattributed?.('Contact', ['003000000000902AAA']);

    expect(unattributedOf(store)).toEqual({
      unattributed: [{ objectApiName: 'Contact', ids: [WRITTEN, '003000000000902AAA'] }],
    });
    expect(unattributedCountOf(store)).toEqual({
      unattributedCount: [{ objectApiName: 'Contact', count: 2 }],
    });
  });

  it('names them beside their count once the disk refused lines of the journal, which may be theirs', () => {
    const kept = memoryRunFile();
    const store = ForgeRunStore.open({
      ...kept,
      append: () => {
        throw new Error('ENOSPC: no space left on device');
      },
    });
    insertCallsIn(store).unattributed?.('Contact', [WRITTEN]);
    store.flush();

    expect(unattributedCountOf(store)).toEqual({
      unattributed: [{ objectApiName: 'Contact', ids: [WRITTEN] }],
      unattributedCount: [{ objectApiName: 'Contact', count: 1 }],
    });
  });

  it('leaves to the parts before what their jobs wrote', () => {
    const { store, lines } = opened();
    insertCallsIn(store).unattributed?.('Contact', [WRITTEN]);
    const text = lines('n').map((line) => `${JSON.stringify(line)}\n`);
    const resumed = ForgeRunStore.open(memoryRunFile(text.join('')));
    resumed.beginPart(new Date('2026-12-27T09:00:00.000Z'));

    expect(unattributedOf(resumed)).toEqual({});
    // A row refused as a copy of one is linked to the run's own all the same.
    expect(resumed.createdTarget(WRITTEN)).toBe(true);
  });
});
