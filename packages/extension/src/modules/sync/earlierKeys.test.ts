import { describe, expect, it, vi } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { cpuCostOf } from '../../test/cpuTime.js';
import { EarlierKeys } from './earlierKeys.js';
import type { EarlierRuns } from './earlierRunOpen.js';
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
  source: Pick<EarlierRuns, 'sourceOrganizationId' | 'sourcesBefore'> = {},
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
        ...source,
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

  it('knows a run given the source by another alias, by the Organization Id each keeps', async () => {
    const ORG = '00D000000000001AAA';
    const given = (sourceOrganizationId?: string) => (run: SyncRunKept) =>
      keysOf([run], undefined, { sourceOrganizationId }).refusal();
    const other = kept({ sourceOrgId: 'uat', sourceOrganizationId: ORG });

    expect(await given(ORG)(other)).toContain('run-1.ndjson');
    expect(await given('00D000000000002AAA')(other)).toBeUndefined();
    // A file kept before, or an org that does not say: the alias alone tells.
    expect(await given()(other)).toBeUndefined();
    expect(await given(ORG)(kept())).toContain('run-1.ndjson');
  });

  it('knows a run of the source before it was refreshed, whose records keep their ids', async () => {
    const [ORG, REFRESHED] = ['00D000000000001AAA', '00D000000000002AAA'];
    const refused = (sourceOrgId: string, source: Partial<EarlierRuns>) =>
      keysOf([kept({ sourceOrgId, sourceOrganizationId: ORG })], undefined, source).refusal();

    expect(await refused('SRC', { sourceOrganizationId: REFRESHED })).toContain('run-1.ndjson');
    const known = { sourcesBefore: [{ sourceOrgId: 'uat', sourceOrganizationId: REFRESHED }] };
    expect(await refused('uat', { sourceOrganizationId: REFRESHED, ...known })).toContain(
      'run-1.ndjson',
    );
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
      expect(await keys.rewroteKeyOf(object, async () => OPPORTUNITY)).toBe(false);
      expect(await refusal(object)).toBeUndefined();
      expect(query).not.toHaveBeenCalled();
    }
    expect(await keysOf([kept()]).keys.rewroteKeyOf(opportunity(), async () => null)).toBe(true);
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
    expect(await keys.rewroteKeyOf(opportunity(), async () => OPPORTUNITY)).toBe(false);
    expect(await keys.matchedBefore([opportunity()])).toEqual(new Map());
  });
});

describe('EarlierKeys, an upsert on an email or a phone number a run made unreachable', () => {
  const CONTACT = targetWriteFieldsOf({
    name: 'Contact',
    fields: [
      field('LastName'),
      field('Email', 'email', { length: 80, idLookup: true }),
      field('Phone', 'phone', { length: 40 }),
      field('Email_Notes__c'),
      field('Ext_Id__c', 'string', { externalId: true, idLookup: true }),
    ],
  });
  const person = fakeId('003', 1);
  const copy = fakeId('0tc', 1);
  const contact = (over: Partial<SyncObjectConfig> = {}): SyncObjectConfig =>
    opportunity({ objectApiName: 'Contact', externalIdField: 'Email', ...over });
  /** A run that anonymized nothing and inserted the contact. */
  const plain = (over: Partial<SyncRunKept> = {}): SyncRunKept =>
    kept({
      created: [{ objectApiName: 'Contact', ids: [copy] }],
      copies: { [person]: copy },
      copiedOf: ['Contact'],
      notAsRead: undefined,
      ...over,
    });
  const ROW = {
    LastName: 'Dupont',
    Email: 'marie@acme.example',
    Phone: '+33612345678',
    Email_Notes__c: 'Marie : marie@acme.example',
  };
  const refusal = (
    run: SyncRunKept,
    held: Record<string, unknown>,
    object = contact(),
    row: Record<string, unknown> = ROW,
  ) =>
    keysOf([run], [{ Id: copy, ...ROW, ...held }]).keys.refusalOf(
      object,
      [row],
      [{ ...row, Id: person }],
      async () => CONTACT,
    );

  it('is refused, with what the run did of it and the field to match on instead', async () => {
    expect(await refusal(plain(), { Email: 'marie@acme.example.invalid' })).toBe(
      '1 Contact record an earlier run copied with its emails and phone numbers made ' +
        "unreachable (run-1.ndjson) no longer holds the source's value in Email: matched on " +
        'it, it would be written a second time. Match Contact on a field no run makes ' +
        'unreachable, such as an External ID; or take back run-1.ndjson, then run again.',
    );
    const phone = contact({ externalIdField: undefined, matchKey: ['LastName', 'phone'] });
    expect(await refusal(plain(), { Phone: '+33639981234' }, phone)).toContain('in Phone: ');
    // A text its name gives to emails, among other words; and one the target refused every form of.
    const notes = contact({ externalIdField: 'Email_Notes__c' });
    const Email_Notes__c = 'Marie : marie@acme.example.invalid';
    expect(await refusal(plain(), { Email_Notes__c }, notes)).toContain('in Email_Notes__c: ');
    expect(await refusal(plain(), { Email: null })).toContain('in Email: ');
  });

  it('is refused as well when a Real-Time session made the copy, and sent to that session', async () => {
    const session = plain({
      realtime: true,
      configId: 'realtime:run-1',
      matchFields: { Contact: 'Ext_Id__c' },
    });
    const { keys, wayOut } = keysOf(
      [session],
      [{ Id: copy, ...ROW, Email: 'marie@acme.example.invalid' }],
    );
    const said = await keys.refusalOf(
      contact(),
      [ROW],
      [{ ...ROW, Id: person }],
      async () => CONTACT,
    );

    expect(said).toContain('in Email: matched on it, it would be written a second time');
    expect(wayOut).toHaveBeenCalledWith('run-1.ndjson', new Set(['unpaired']), {
      inHistory: false,
      session: true,
    });
  });

  it('says both of a key a run anonymized a field of and made another unreachable', async () => {
    const run = plain({ notAsRead: { Contact: { anonymized: ['LastName'] } } });
    const both = contact({ externalIdField: undefined, matchKey: ['LastName', 'Email'] });
    const said = await refusal(run, { LastName: 'Vega', Email: 'marie@acme.example.test' }, both);
    expect(said).toContain('copied, anonymized or with its emails and phone numbers made');
    expect(said).toContain('in LastName, Email: ');
    expect(said).toContain('a field no run anonymizes or makes unreachable');
  });

  it('is refused still once a later run told to keep them wrote the copy without its email', async () => {
    const later = plain({
      runId: 'run-2',
      startedAt: '2026-12-02T10:00:00.000Z',
      keepContactPoints: true,
    });
    const held = { Id: copy, ...ROW, Email: 'marie@acme.example.invalid' };
    const { keys } = keysOf([later, plain()], [held]);
    const said = await keys.refusalOf(
      contact(),
      [ROW],
      [{ ...ROW, Id: person }],
      async () => CONTACT,
    );
    // The run that made it so: taking the other back gives nothing back.
    expect(said).toContain('(run-1.ndjson)');
    // Written by it as the source holds it, or made again since: found, or not the first run's.
    const same = keysOf([later, plain()], [{ ...held, Email: ROW.Email }]);
    expect(
      await same.keys.refusalOf(contact(), [ROW], [{ ...ROW, Id: person }], async () => CONTACT),
    ).toBeUndefined();
  });

  it('is refused still when a run left the field out of some records, that one or a later one', async () => {
    const without = { Contact: { without: ['Email'] } };
    const held = { Id: copy, ...ROW, Email: 'marie@acme.example.invalid' };
    const later = plain({
      runId: 'run-2',
      startedAt: '2026-12-02T10:00:00.000Z',
      keepContactPoints: true,
      notAsRead: without,
    });
    for (const runs of [[plain({ notAsRead: without })], [later, plain()]]) {
      const said = await keysOf(runs, [held]).keys.refusalOf(
        contact(),
        [ROW],
        [{ ...ROW, Id: person }],
        async () => CONTACT,
      );
      expect(said).toContain('made unreachable (run-1.ndjson) no longer holds');
    }
  });

  it('is not, where the copy holds an address of its own: the run left it, or it changed since', async () => {
    expect(await refusal(plain(), {})).toBeUndefined();
    expect(await refusal(plain(), { Email: 'm.dupont@acme.com' })).toBeUndefined();
  });

  it('reads nothing where no run made it unreachable', async () => {
    const describeIt = vi.fn(async () => CONTACT);
    for (const [run, object] of [
      [plain({ matchFields: { Contact: 'Email' } }), contact()],
      [plain({ matchFields: { Contact: ['LastName', 'email'] } }), contact()],
      [plain({ keepContactPoints: true }), contact()],
      [plain({ copiedOf: ['Account'] }), contact()],
      [plain({ copies: undefined, copiedOf: undefined }), contact()],
      [plain(), contact({ operation: 'insert' })],
    ] as const) {
      expect(await keysOf([run]).keys.rewroteKeyOf(object, describeIt)).toBe(false);
      expect(describeIt).not.toHaveBeenCalled();
    }
    const { keys } = keysOf([plain()]);
    expect(await keys.rewroteKeyOf(contact({ externalIdField: 'Ext_Id__c' }), describeIt)).toBe(
      false,
    );
    expect(await keys.rewroteKeyOf(contact(), describeIt)).toBe(true);
    // A target that does not describe the object refuses it by itself.
    const silent = async () => Promise.reject(new Error('NOT_FOUND'));
    expect(await keys.rewroteKeyOf(contact(), silent)).toBe(false);
  });
});

describe('EarlierKeys, an upsert on a field a run left out', () => {
  const byExternalId = opportunity({ externalIdField: 'Ext_Id__c' });
  const row = { Name: 'Contrat Marie Dupont', Ext_Id__c: 'K-1' };
  /** A run whose records the target took once without their External ID. */
  const without = (over: Partial<SyncRunKept> = {}): SyncRunKept =>
    kept({ notAsRead: { Opportunity: { without: ['Ext_Id__c'] } }, ...over });
  const copy = (Ext_Id__c: string | null) => [{ Id: COPY, Ext_Id__c }];

  it('is refused while the copy holds nothing there, with the run and what to match on instead', async () => {
    expect(await keysOf([without()], copy(null)).refusal(byExternalId, row)).toBe(
      '1 Opportunity record an earlier run copied without that field (run-1.ndjson) does not hold ' +
        "the source's value in Ext_Id__c: matched on it, it would be written a second time. Match " +
        'Opportunity on a field no run leaves out, such as an External ID; or take back ' +
        'run-1.ndjson, then run again.',
    );
  });

  it('is not once the copy holds a value of its own, filled in the target since', async () => {
    for (const value of ['K-1', 'K-9']) {
      expect(await keysOf([without()], copy(value)).refusal(byExternalId, row)).toBeUndefined();
    }
  });

  it('is refused still once a later run wrote the copy, the field still empty there', async () => {
    const later = kept({
      runId: 'run-2',
      startedAt: '2026-12-02T10:00:00.000Z',
      notAsRead: {},
    });
    expect(await keysOf([without(), later], copy(null)).refusal(byExternalId, row)).toContain(
      'run-1.ndjson',
    );
  });

  it('says both of a key a run left one field of and gave another a value of its own', async () => {
    const both = opportunity({ externalIdField: undefined, matchKey: ['Name', 'Ext_Id__c'] });
    const run = kept({
      notAsRead: { Opportunity: { shortTexts: ['Name'], without: ['Ext_Id__c'] } },
    });
    const held = [{ Id: COPY, Name: 'Contrat Rosa Vega', Ext_Id__c: null }];
    expect(await keysOf([run], held).refusal(both, row)).toContain(
      '1 Opportunity record an earlier run copied with a field left out, anonymized or made ' +
        "unreachable (run-1.ndjson) does not hold the source's value in Name, Ext_Id__c: matched " +
        'on it, it would be written a second time. Match Opportunity on a field no run leaves out ' +
        'or changes, such as an External ID;',
    );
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
