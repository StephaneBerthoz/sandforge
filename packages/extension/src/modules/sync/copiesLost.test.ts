import { describe, expect, it, vi } from 'vitest';
import type { SyncObjectConfig } from '@sandforge/shared';
import { CopiesLost } from './copiesLost.js';
import type { SyncRunKept } from './SyncRunCreations.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const SOURCE = fakeId('00Q', 1);
const COPY = fakeId('0tq', 1);

const LEAD = targetWriteFieldsOf({
  name: 'Lead',
  fields: [
    { name: 'Ext__c', type: 'string', externalId: true, createable: true, filterable: true },
    { name: 'Email', type: 'email', createable: true, filterable: true, idLookup: true },
  ],
});
const lead = (externalIdField = 'Ext__c'): SyncObjectConfig => ({
  objectApiName: 'Lead',
  operation: 'upsert',
  externalIdField,
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
});

/** A run that copied the lead and wrote its key with a value of its own. */
const kept = (over: Partial<SyncRunKept> = {}): SyncRunKept => ({
  runId: 'run-1',
  configId: 'config-1',
  configName: 'Leads',
  sourceOrgId: 'SRC',
  targetOrgId: 'TGT',
  startedAt: '2026-12-01T10:00:00.000Z',
  created: [{ objectApiName: 'Lead', ids: [COPY] }],
  copiedOf: ['Lead'],
  copies: { [SOURCE]: COPY },
  notAsRead: { Lead: { anonymized: ['Ext__c'] } },
  ...over,
});

/** A session over the runs `store` holds, whose files are told by how many there are. */
function session(store: { runs: SyncRunKept[]; stamp?: () => Promise<string> }) {
  const list = vi.fn(async () => store.runs);
  const query = vi.fn(async (soql: string) =>
    soql.includes(COPY) ? [{ Id: COPY, Ext__c: 'made up', Email: 'jane@acme.com.invalid' }] : [],
  );
  const copies = new CopiesLost(
    { id: '', sourceOrgId: 'SRC' },
    {
      runs: { list, pathOf: (runId) => runId, target: { targetOrgId: 'TGT' }, wayOut: () => '' },
      query,
    },
    store.stamp ?? (async () => String(store.runs.length)),
  );
  const batch = async (object = lead(), describe = async () => LEAD as typeof LEAD | undefined) => [
    ...(await copies.among(
      object,
      [{ Id: SOURCE, Ext__c: 'K1', Email: 'jane@acme.com' }],
      describe,
    )),
  ];
  return { batch, list, query };
}

describe('CopiesLost, what a session asks of the runs kept', () => {
  it('reads their files again once one was added, and not at each batch', async () => {
    const other = kept({ runId: 'run-0', notAsRead: { Lead: { anonymized: ['LastName'] } } });
    const store = { runs: [other] };
    const { batch, list, query } = session(store);

    for (let n = 0; n < 3; n++) expect(await batch()).toEqual([]);
    expect(list).toHaveBeenCalledTimes(1);
    expect(query).not.toHaveBeenCalled();

    store.runs = [other, kept()];
    expect(await batch()).toEqual([SOURCE]);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('reads them for each batch once a run wrote the key itself, and holds none of what they copied', async () => {
    const store = { runs: [kept()] };
    const { batch, list } = session(store);

    expect(await batch()).toEqual([SOURCE]);
    // What the run made was deleted since, its file as it was.
    store.runs = [kept({ copies: {} })];
    expect(await batch()).toEqual([]);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('asks each object of its own key', async () => {
    const { batch } = session({ runs: [kept()] });

    expect(await batch({ ...lead(), objectApiName: 'Contact' })).toEqual([]);
    expect(await batch()).toEqual([SOURCE]);
  });

  it('asks again where the target did not say its emails, and where the files cannot be told apart', async () => {
    const neutralized = { runs: [kept({ notAsRead: {} })] };
    const { batch, list } = session(neutralized);
    const refused = async () => Promise.reject(new Error('INVALID_SESSION_ID'));

    expect(await batch(lead('Email'), refused)).toEqual([]);
    expect(await batch(lead('Email'))).toEqual([SOURCE]);
    expect(list).toHaveBeenCalledTimes(2);

    const unread = session({
      runs: [],
      stamp: async () => Promise.reject(new Error('EACCES')),
    });
    expect(await unread.batch()).toEqual([]);
    expect(await unread.batch()).toEqual([]);
    expect(unread.list).toHaveBeenCalledTimes(2);
  });

  it('takes no batch’s word for files another saw change as it read them', async () => {
    const store = { runs: [] as SyncRunKept[] };
    const { batch, list } = session(store);
    let read: (runs: SyncRunKept[]) => void = () => undefined;
    list.mockImplementationOnce(() => new Promise((resolve) => (read = resolve)));

    const first = batch();
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    store.runs = [kept()];
    expect(await batch()).toEqual([SOURCE]);
    // The first ends on what it read before the run was added.
    read([]);
    expect(await first).toEqual([]);
    expect(await batch()).toEqual([SOURCE]);
  });
});
