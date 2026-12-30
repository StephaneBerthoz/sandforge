import { describe, expect, it, vi } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { cpuCostOf } from '../../test/cpuTime.js';
import { EarlierKeys } from './earlierKeys.js';
import type { SyncRunKept } from './SyncRunCreations.js';
import { MatchKeyReadCancelled } from './syncMatchKeys.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const SOURCE = fakeId('006', 1);
const COPY = fakeId('0tg', 1);

const field = (name: string, type = 'string', over: object = {}) => ({
  name,
  type,
  length: 120,
  createable: true,
  filterable: true,
  ...over,
});
const OPPORTUNITY = targetWriteFieldsOf({
  name: 'Opportunity',
  fields: [
    field('Name', 'string', { idLookup: true }),
    field('AccountId', 'reference', { referenceTo: ['Account'] }),
    field('Ext_Id__c', 'string', { externalId: true, idLookup: true }),
  ],
});

const opportunity = (over: Partial<SyncObjectConfig> = {}): SyncObjectConfig => ({
  objectApiName: 'Opportunity',
  operation: 'upsert',
  externalIdField: 'Name',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
  ...over,
});

/** A run of the configuration that inserted the opportunity and replaced what its name held. */
const kept = (over: Partial<SyncRunKept> = {}): SyncRunKept => ({
  runId: 'run-1',
  configId: 'config-1',
  configName: 'Opportunities',
  sourceOrgId: 'SRC',
  targetOrgId: 'TGT',
  startedAt: '2026-12-01T10:00:00.000Z',
  end: { at: '2026-12-01T10:01:00.000Z', status: 'success' },
  created: [{ objectApiName: 'Opportunity', ids: [COPY] }],
  copies: { [SOURCE]: COPY },
  notAsRead: { Opportunity: { shortTexts: ['Name', 'NextStep'] } },
  ...over,
});

/** The same, matched on its name, which it wrote as read. */
const matchedOnName = (over: Partial<SyncRunKept> = {}): SyncRunKept =>
  kept({
    matchFields: { Opportunity: 'Name' },
    notAsRead: { Opportunity: { shortTexts: ['NextStep'] } },
    ...over,
  });

function keysOf(
  runs: readonly SyncRunKept[],
  held: ReadonlyArray<Record<string, unknown>> = [{ Id: COPY, Name: 'Contrat Rosa Vega' }],
) {
  const query = vi.fn(async (soql: string) =>
    held.filter((row) =>
      Object.values(row).some((value) => soql.split(' WHERE ')[1].includes(`'${String(value)}'`)),
    ),
  );
  const wayOut = vi.fn((file: string) => `take back ${file}`);
  const keys = new EarlierKeys(
    { id: 'config-1', sourceOrgId: 'SRC' },
    {
      runs: {
        list: async () => runs,
        pathOf: (runId) => `${runId}.ndjson`,
        target: { targetOrgId: 'TGT' },
        wayOut,
      },
      query,
    },
  );
  const refusal = (
    object = opportunity(),
    row: Record<string, unknown> = { Name: 'Contrat Marie Dupont' },
  ) => keys.refusalOf(object, [row], [{ ...row, Id: SOURCE }], async () => OPPORTUNITY);
  return { keys, query, wayOut, refusal };
}

describe('EarlierKeys, an upsert on a field an earlier run anonymized', () => {
  it('is refused with the records, the field, the run and the ways out, no value said', async () => {
    const { refusal, wayOut } = keysOf([kept()]);

    expect(await refusal()).toBe(
      '1 Opportunity record an earlier run copied and anonymized (run-1.ndjson) no longer holds ' +
        "the source's value in Name: matched on it, it would be written a second time. Match " +
        'Opportunity on a field no run anonymizes, such as an External ID; or take back ' +
        'run-1.ndjson, then run again.',
    );
    expect(wayOut).toHaveBeenCalledWith('run-1.ndjson', new Set(['unpaired']), { inHistory: true });
  });

  it('is refused on a key of fields too, a lookup of it told nothing by', async () => {
    const both = opportunity({ externalIdField: undefined, matchKey: ['AccountId', 'name'] });
    const row = { Name: 'Contrat Marie Dupont', AccountId: fakeId('001', 1) };
    const held = { Id: COPY, Name: 'Contrat Rosa Vega', AccountId: fakeId('0ta', 1) };
    expect(await keysOf([kept()], [held]).refusal(both, row)).toContain('in Name: matched on it');
    // The lookup alone differs: the target's account is not the source's.
    expect(
      await keysOf([kept()], [{ ...held, Name: row.Name }]).refusal(both, row),
    ).toBeUndefined();
  });

  it('is not, when the copy still holds the value, in any case, or is gone', async () => {
    const same = keysOf([kept()], [{ Id: COPY, Name: 'CONTRAT Marie Dupont' }]);
    expect(await same.refusal()).toBeUndefined();
    expect(await keysOf([kept()], []).refusal()).toBeUndefined();
  });

  it('is not for a row whose key is empty now: the write holds it back itself', async () => {
    for (const Name of [null, '', undefined, '  ']) {
      const { refusal, query } = keysOf([kept()]);
      expect(await refusal(opportunity(), { Name })).toBeUndefined();
      expect(query).not.toHaveBeenCalled();
    }
    const both = opportunity({ externalIdField: undefined, matchKey: ['Name', 'AccountId'] });
    expect(
      await keysOf([kept()]).refusal(both, { Name: 'Contrat Marie Dupont', AccountId: null }),
    ).toBeUndefined();
  });

  it('is not, when another record of the target holds the value: that one is written over', async () => {
    const { refusal } = keysOf(
      [kept()],
      [
        { Id: COPY, Name: 'Contrat Rosa Vega' },
        { Id: fakeId('0tg', 2), Name: 'Contrat Marie Dupont' },
      ],
    );
    expect(await refusal()).toBeUndefined();
  });

  it('is refused still when the record that holds the value is under another parent', async () => {
    const both = opportunity({ externalIdField: undefined, matchKey: ['Name', 'AccountId'] });
    const parent = (n: number) => fakeId('001', n);
    const parentCopy = (n: number) => fakeId('0ta', n);
    const row = { Name: 'Contrat Marie Dupont', AccountId: parent(1) };
    const pairs = { [SOURCE]: COPY, [parent(1)]: parentCopy(1), [parent(2)]: parentCopy(2) };
    const beside = (AccountId: string) => [
      { Id: COPY, Name: 'Contrat Rosa Vega', AccountId: parentCopy(1) },
      { Id: fakeId('0tg', 2), Name: row.Name, AccountId },
    ];
    const refusal = (copies: Record<string, string>, AccountId: string) =>
      keysOf([kept({ copies })], beside(AccountId)).refusal(both, row);

    expect(await refusal(pairs, parentCopy(2))).toContain('in Name: matched on it');
    expect(await refusal(pairs, parentCopy(1))).toBeUndefined();
    // No run kept a copy of its parent: another record of that name says nothing.
    expect(await refusal({ [SOURCE]: COPY }, parentCopy(1))).toContain('in Name: matched on it');
    // Unless the two orgs hold the parent under one id.
    expect(await refusal({ [SOURCE]: COPY }, parent(1))).toBeUndefined();
  });

  it('goes by the last run that wrote the record, whichever order they are listed in', async () => {
    const later = matchedOnName({ runId: 'run-2', startedAt: '2026-12-02T10:00:00.000Z' });
    expect(await keysOf([later, kept()]).refusal()).toBeUndefined();
    const before = matchedOnName({ runId: 'run-0', startedAt: '2026-11-30T10:00:00.000Z' });
    expect(await keysOf([kept(), before]).refusal()).toContain('run-1.ndjson');
  });

  it('reads nothing of the target where no run says it rewrote the key', async () => {
    for (const [runs, object] of [
      [[matchedOnName()], opportunity()],
      [[kept()], opportunity({ externalIdField: 'Ext_Id__c' })],
      [[kept()], opportunity({ operation: 'insert' })],
      [[kept()], opportunity({ operation: 'update', externalIdField: undefined })],
      [[kept({ sourceOrgId: 'OTHER' })], opportunity()],
      [[kept({ targetOrgId: 'OTHER' })], opportunity()],
      [[kept({ copies: undefined })], opportunity()],
    ] as const) {
      const { keys, query, refusal } = keysOf(runs);
      expect(await keys.rewroteKeyOf(object)).toBe(false);
      expect(await refusal(object)).toBeUndefined();
      expect(query).not.toHaveBeenCalled();
    }
    expect(await keysOf([kept()]).keys.rewroteKeyOf(opportunity())).toBe(true);
  });

  it('is not refused for runs whose folder cannot be read', async () => {
    const keys = new EarlierKeys(
      { id: 'config-1', sourceOrgId: 'SRC' },
      {
        runs: {
          list: async () => Promise.reject(new Error('EACCES')),
          pathOf: (runId) => runId,
          target: { targetOrgId: 'TGT' },
          wayOut: (file) => file,
        },
        query: async () => [],
      },
    );
    expect(await keys.rewroteKeyOf(opportunity())).toBe(false);
    expect(await keys.matchedBefore([opportunity()])).toEqual(new Map());
  });
});

describe('EarlierKeys, a run of many records', () => {
  const ROWS = 100_000;
  const source = (n: number): string => fakeId('006', n);
  const copy = (n: number): string => fakeId('0tg', n);
  const rows = Array.from({ length: ROWS }, (_, n) => ({ Name: `Contrat ${n}` }));
  const sources = rows.map((row, n) => ({ ...row, Id: source(n) }));
  /** Each copy under another name, and as many records beside that hold the source's. */
  const target = new Map<string, Record<string, unknown>>();
  rows.forEach((row, n) => {
    target.set(copy(n), { Id: copy(n), Name: `Dossier ${n}` });
    target.set(row.Name, { Id: fakeId('0tx', n), Name: row.Name });
  });
  const keysAmong = (cancelled?: () => boolean) => {
    const query = vi.fn(async (soql: string) =>
      [...soql.split(' WHERE ')[1].matchAll(/'([^']*)'/g)].flatMap(([, value]) => {
        const row = target.get(value);
        return row ? [row] : [];
      }),
    );
    const run = kept({
      copies: Object.fromEntries(rows.map((_, n) => [source(n), copy(n)])),
    });
    const keys = new EarlierKeys(
      { id: 'config-1', sourceOrgId: 'SRC' },
      {
        runs: {
          list: async () => [run],
          pathOf: (runId) => runId,
          target: { targetOrgId: 'TGT' },
          wayOut: (file) => file,
        },
        query,
        ...(cancelled ? { cancelled } : {}),
      },
    );
    return { keys, query };
  };

  it('is told in a time that grows as its records do', async () => {
    const { keys } = keysAmong();
    const { result, worked } = await cpuCostOf(() =>
      keys.lostAmong(opportunity(), rows, sources, async () => OPPORTUNITY),
    );
    expect(result.size).toBe(0);
    expect(worked).toBeLessThan(30_000);
  });

  it('stops between two reads of the target once it is cancelled', async () => {
    for (const reads of [1, Math.ceil(ROWS / 200) + 1]) {
      const { keys, query } = keysAmong(() => query.mock.calls.length >= reads);
      await expect(
        keys.lostAmong(opportunity(), rows, sources, async () => OPPORTUNITY),
      ).rejects.toThrow(MatchKeyReadCancelled);
      expect(query).toHaveBeenCalledTimes(reads);
    }
  });
});

describe('EarlierKeys, what an earlier run matched on', () => {
  const byKey = opportunity({ externalIdField: 'Ext_Id__c' });
  const before = async (run: SyncRunKept, object = byKey) => [
    ...((await keysOf([run]).keys.matchedBefore([object])).get('Opportunity') ?? []),
  ];

  it('is told of a run of the configuration that anonymized, once this one matches on another field', async () => {
    expect(await before(matchedOnName())).toEqual(['name']);
    expect(await before(matchedOnName({ matchFields: { Opportunity: ['Name', 'Id'] } }))).toEqual([
      'name',
    ]);
    // It still matches on it.
    expect(await before(matchedOnName(), opportunity())).toEqual([]);
  });

  it('is not told of another configuration, of a run that anonymized nothing, nor of one taken back', async () => {
    expect(await before(matchedOnName({ configId: 'config-2' }))).toEqual([]);
    expect(await before(matchedOnName({ notAsRead: {} }))).toEqual([]);
    expect(await before(matchedOnName({ notAsRead: undefined }))).toEqual([]);
    expect(
      await before(
        matchedOnName({
          removal: {
            undo: {
              removedAt: '2026-12-01T11:00:00.000Z',
              deleted: 1,
              alreadyGone: 0,
              kept: 0,
              refused: 0,
            },
          },
        }),
      ),
    ).toEqual([]);
  });

  it('is not told of an External ID left beside an operation that matches on none, unless a run wrote over records by it', async () => {
    const insert = opportunity({ operation: 'insert' });
    expect(await before(matchedOnName(), insert)).toEqual([]);
    expect(
      await before(
        matchedOnName({
          overwritten: [{ objectApiName: 'Opportunity', backup: 'b-1', ids: [COPY] }],
        }),
        insert,
      ),
    ).toEqual(['name']);
  });
});
