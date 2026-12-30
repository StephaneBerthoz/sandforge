import { describe, expect, it } from 'vitest';
import type { ForgeGraph } from '@sandforge/shared';

import { graphNode, graphOf, idField, lookupField, textField } from '../../test/keptTargetOrg.js';
import {
  readsBesideFiles,
  requestsLeftToFinish,
  sentOfTheWholeOrg,
  type AskedOfTheRunTakenUp,
  type RunTakenUp,
} from './leftToFinish.js';
import type { ForgeWriteBoundary } from './ForgeExecutor.js';
import type { PendingFkUpdate } from './stages/BatchWriter.js';
import type { FileToCopy } from './stages/FileCopier.js';
import { WrittenBefore } from './stages/ForgeStageConfig.js';

const id = (prefix: string, at: number): string => `${prefix}${String(at).padStart(12, '0')}AAA`;

/** Stamps that read the records a call names twice, whatever they hang from: one before it, one after. */
const stamps: AskedOfTheRunTakenUp['stamps'] = {
  objectsOf: (ids) => new Set([...ids].map((one) => one.slice(0, 3))),
  readsAroundACall: async (named, rows) => 2 * [...named].length * Math.ceil(rows / 200),
};
/** Of a part that takes nothing up: none of its calls names a record of a part before. */
const noStamps: AskedOfTheRunTakenUp['stamps'] = {
  objectsOf: () => new Set(),
  readsAroundACall: async () => 0,
};

const graph: ForgeGraph = graphOf([graphNode('Account'), graphNode('Order')], []);

function runOf(
  more: Partial<RunTakenUp> = {},
  writtenBefore: Record<string, string> = {},
  lookupsFilledIn = true,
) {
  return {
    config: {
      fieldExclusions: {},
      fieldMappings: {},
      dryRun: false,
      writtenBefore: new WrittenBefore(
        new Map([['001SRC', '001TGT'], ...Object.entries(writtenBefore)]),
        undefined,
        { lookupsFilledIn },
      ),
    },
    graph,
    remapper: { get: (sourceId: string) => writtenBefore[sourceId] },
    preread: new Map(),
    pendingFkUpdates: [],
    secondPassInStore: false,
    fileRequests: 0,
    fileCalls: 0,
    ...more,
  } satisfies RunTakenUp;
}

const storeOf = (more: Partial<NonNullable<RunTakenUp['store']>> = {}) => ({
  statusesOwed: () => new Map(),
  owedPages: function* () {},
  wasPatched: () => false,
  wasLeftOwed: () => false,
  owesUntold: () => false,
  countsByObject: () => [],
  createdBefore: new Set<string>(),
  ...more,
});

const asked = (more: Partial<AskedOfTheRunTakenUp> = {}): AskedOfTheRunTakenUp => ({
  stamps,
  targetSetsOf: async () => ({ ok: false, error: new Error('not described') }),
  filledInByNone: () => false,
  articles: () => new Map(),
  clock: false,
  ...more,
});

const none: ForgeWriteBoundary['objects'] = [];
const requestsOf = async (...of: Parameters<typeof requestsLeftToFinish>): Promise<number> =>
  (await requestsLeftToFinish(...of)).requests;
const readsOf = async (...of: Parameters<typeof readsBesideFiles>): Promise<number> =>
  (await readsBesideFiles(...of)).reads;
/** In how many calls of two hundred records it goes, as the dates of other runs' records are counted. */
const callsOf = async (...of: Parameters<typeof requestsLeftToFinish>): Promise<number> =>
  (await requestsLeftToFinish(...of)).calls.reduce(
    (sum, { counted }) => sum + counted.rows / 200,
    0,
  );
const owed = (more: Partial<PendingFkUpdate> = {}): PendingFkUpdate => ({
  objectApiName: 'Account',
  newId: '001A',
  sourceId: '001S',
  fieldName: 'Main__c',
  sourceRefId: '003S',
  ...more,
});

describe('what a run taken up sends to finish what the one before left', () => {
  it('is nothing of a run that follows no other', async () => {
    const run = {
      ...runOf({ pendingFkUpdates: [owed()] }),
      config: { ...runOf().config, writtenBefore: new WrittenBefore(new Map()) },
    };
    expect(await requestsOf(run, none, asked({ clock: true }))).toBe(0);
  });

  it('counts the statuses owed two hundred at a time, their lifecycle once, and the clock when nothing else is written', async () => {
    const store = storeOf({
      statusesOwed: () => new Map([['Order', { count: 450, samples: [] }]]),
    });

    // The lifecycle; three calls, each asked first, and the orders read before and after.
    expect(await requestsOf(runOf({ store }), none, asked())).toBe(1 + 3 * (2 + 2));
    expect(await requestsOf(runOf({ store }), none, asked({ clock: true }))).toBe(
      1 + 3 * (2 + 2) + 2,
    );
    // Its rows have the lifecycle and the clock read already.
    const objects = [{ objectApiName: 'Order', rows: [{ Id: '801A' }] }];
    expect(await requestsOf(runOf({ store }), objects, asked({ clock: true }))).toBe(3 * (2 + 2));
  });

  it('counts the drafts a run retried may have left, which its journal does not say', async () => {
    const orders = [
      { Id: '801A', Status: 'Activated' },
      { Id: '801B', Status: 'Draft' },
      { Id: '801C', Status: 'Activated' },
    ];
    const run = runOf(
      { preread: new Map([['Order', { records: orders, fieldInfos: [idField] }]]) },
      { '801A': '801TA', '801B': '801TB' },
    );
    // Of the three, one was written past Draft before: the last is this run's to write.
    expect(await requestsOf(run, none, asked())).toBe(1 + 2 + 2);
  });

  it('counts an update of the records whose lookup names one that is there, or that the run writes', async () => {
    const pendingFkUpdates = [
      owed(),
      owed({ fieldName: 'Other__c' }),
      owed({ newId: '001B', sourceRefId: '003W' }),
      // Named by nothing in the target, and by nothing the run writes: left as it is.
      owed({ newId: '001C', sourceRefId: '003GONE' }),
    ];
    const run = runOf({ pendingFkUpdates }, { '003S': '003T' });
    const objects = [{ objectApiName: 'Contact', rows: [{ Id: '003W' }] }];

    // One call for both; the accounts it goes to and the contact each of two lookups names, read twice.
    expect(await requestsOf(run, objects, asked())).toBe(1 + 2 * 3);
  });

  it('counts the look at a lookup an earlier part sent and had no answer of, before it goes again', async () => {
    const pendingFkUpdates = Array.from({ length: 201 }, (_, at) => owed({ newId: id('001', at) }));
    const of = (store: ReturnType<typeof storeOf>, more: Partial<RunTakenUp> = {}) =>
      requestsOf(runOf({ pendingFkUpdates, store, ...more }, { '003S': '003T' }), none, asked());
    const unanswered = storeOf({ wasLeftOwed: (_id, field) => field === 'Main__c' });

    const looked = (await of(unanswered)) - (await of(storeOf()));
    expect(looked).toBe(2);

    // Read page by page from the journal, as it is held in memory.
    const inJournal = {
      owedPages: function* () {
        yield pendingFkUpdates.map((update) => ({ update, toRowWrittenBefore: false }));
      },
    };
    const more = { pendingFkUpdates: [], secondPassInStore: true };
    expect(
      (await of({ ...unanswered, ...inJournal }, more)) - (await of(storeOf(inJournal), more)),
    ).toBe(2);
  });

  it('counts a read, and no update, of a lookup only an insert sets', async () => {
    const fieldInfos = [
      idField,
      lookupField('Pricebook2Id', 'Account', { nillable: false }),
      textField('Name'),
    ];
    const run = runOf(
      {
        preread: new Map([
          [
            'PricebookEntry',
            {
              records: Array.from({ length: 201 }, (_, at) => ({
                Id: id('01u', at),
                Pricebook2Id: '01sS',
              })),
              fieldInfos,
            },
          ],
        ]),
        remapper: { get: () => '01sT' },
      },
      Object.fromEntries(
        Array.from({ length: 201 }, (_, at) => [id('01u', at), id('01u', 500 + at)]),
      ),
    );
    const sets = {
      creatable: new Set(['Pricebook2Id']),
      updateable: new Set<string>(),
      picklistValuesByField: null,
      picklistFields: new Map(),
      fields: fieldInfos,
    };

    expect(
      await requestsOf(run, none, asked({ targetSetsOf: async () => ({ ok: true, sets }) })),
    ).toBe(2 + 2);
  });

  it('counts, of a retry, the read of the lookups the run retried may have left empty, and their update', async () => {
    const written = { '001A': '001TA', '001B': '001TB' };
    const fieldInfos = [idField, lookupField('ParentId', 'Account')];
    const records = [{ Id: '001A', ParentId: '001B' }];
    const preread = new Map([['Account', { records, fieldInfos }]]);
    const more = { preread, remapper: { get: () => '001TB' } };
    const sets = {
      creatable: new Set(['ParentId']),
      updateable: new Set(['ParentId']),
      picklistValuesByField: null,
      picklistFields: new Map(),
      fields: fieldInfos,
    };
    const described = asked({ targetSetsOf: async () => ({ ok: true, sets }) });

    // Read empty, looked at again as the pass begins, then updated.
    expect(await requestsOf(runOf(more, written, false), none, described)).toBe(1 + 1 + 1 + 2 * 2);
    expect(await requestsOf(runOf(more, written), none, described)).toBe(0);
  });

  it('counts the relations of contacts with their own account gone over again', async () => {
    const relation = (Id: string, IsDirect: boolean) => ({
      Id,
      AccountId: id('001', 1),
      ContactId: id('003', 1),
      IsDirect,
    });
    const records = [relation('07kA', true), relation('07kB', false), relation('07kC', true)];
    const run = runOf(
      { preread: new Map([['AccountContactRelation', { records, fieldInfos: [idField] }]]) },
      { '07kA': '07kT', '07kB': '07kU' },
    );
    // The read that finds it, and the update that may give it what it lacks.
    expect(await requestsOf(run, none, asked())).toBe(2);
  });

  it('counts each article still to publish on its own', async () => {
    const articles = () => new Map([['Knowledge__kav', { asked: 201, toPublish: 3 }]]);
    expect(await requestsOf(runOf(), none, asked({ articles }))).toBe(2 + 3 * (1 + 2));
  });

  it('says its calls, those of its files among them, of a run that follows no other too', async () => {
    const run = {
      ...runOf({ fileCalls: 3 }),
      config: { ...runOf().config, writtenBefore: new WrittenBefore(new Map()) },
    };
    expect(await requestsLeftToFinish(run, none, asked())).toEqual({
      requests: 0,
      calls: [{ rows: [], counted: { rows: 3 * 200 } }],
    });

    const store = storeOf({
      statusesOwed: () => new Map([['Order', { count: 450, samples: [] }]]),
    });
    const articles = () => new Map([['Knowledge__kav', { asked: 201, toPublish: 3 }]]);
    const left = runOf({ store, fileCalls: 2, pendingFkUpdates: [owed()] }, { '003S': '003T' });
    // Two files, three calls of statuses, one of a lookup, and each article alone.
    expect(await callsOf(left, none, asked({ articles }))).toBe(2 + 3 + 1 + 3);
    const wholeOrg = sentOfTheWholeOrg({ files: { count: 10, bytes: 40 } });
    expect(await callsOf(runOf(), none, asked({ wholeOrg }))).toBe(10);
  });

  it('counts, of the whole org, the lookups its journal owes as it sends them, what its files hang on, and its dates', async () => {
    const store = storeOf({
      createdBefore: new Set(['Account', 'Contact']),
      countsByObject: () => [
        { objectApiName: 'Account', created: 3, linked: 0 },
        { objectApiName: 'Contact', created: 2, linked: 0 },
        { objectApiName: 'Case', created: 0, linked: 4 },
      ],
      owedPages: function* () {
        yield [
          { update: owed(), toRowWrittenBefore: false },
          { update: owed({ newId: '001B' }), toRowWrittenBefore: false },
        ];
        yield [{ update: owed({ newId: '001C' }), toRowWrittenBefore: false }];
      },
      wasPatched: (recordId) => recordId === '001B',
    });
    const run = runOf({ store, secondPassInStore: true });
    const objects = [{ objectApiName: 'Contact', rows: [], counted: { rows: 5 } }];
    const wholeOrg = sentOfTheWholeOrg({ files: { count: 10, bytes: 40 } });

    expect(await requestsOf(run, objects, asked({ wholeOrg }))).toBe(
      // One call for the two accounts left, read before and after;
      1 +
        2 +
        // two reads a file, of the record it hangs on;
        10 * 2 +
        // and the dates of the accounts, none of which it writes.
        1,
    );
    expect(sentOfTheWholeOrg()).toBeUndefined();
    expect(sentOfTheWholeOrg({ files: { unmeasured: true } })).toEqual({ bulk: {}, files: 0 });
  });
});

describe('what a run reads beside the files it copies', () => {
  const file = (at: number, more: Partial<FileToCopy> = {}): FileToCopy => ({
    objectApiName: 'ContentDocument',
    sourceId: id('069', at),
    body: { objectApiName: 'ContentVersion', id: id('068', at) },
    name: `File ${String(at)}`,
    bytes: 4,
    hosts: [{ id: '001S' }],
    fields: {},
    ...more,
  });
  const attachment = (at: number): FileToCopy => ({
    ...file(at),
    objectApiName: 'Attachment',
    body: { objectApiName: 'Attachment', id: id('00P', at) },
  });
  const copyOf = (sourceId: string): string | undefined => sourceId.replace(/S$/, 'T');

  it('is when the target dated them, and nothing else, of a run that takes none up', async () => {
    const files = [...Array.from({ length: 201 }, (_, at) => file(at)), attachment(900)];
    expect(await readsOf(files, copyOf, noStamps)).toBe(2 + 1);
    expect(await readsOf([], copyOf, noStamps)).toBe(0);
  });

  it('is, of a run taken up, how the records each call names were dated, around that call', async () => {
    const hosts = [{ id: '001S' }, { id: '003S' }];
    const into = { documentId: '069T', linked: ['001T'] };
    const reads = (files: FileToCopy[]): Promise<number> => readsOf(files, copyOf, stamps);

    // The account it is published on, then the contact it is linked to; and its date.
    expect(await reads([file(1, { hosts })])).toBe(2 + 2 + 1);
    expect(await reads([attachment(1)])).toBe(2 + 1);
    // A version of a copy names its document, whose links are to the contact alone.
    expect(await reads([file(1, { hosts, into })])).toBe(2 + 4 + 1);
    expect(await reads([file(1, { hosts, into: { ...into, unchanged: true } })])).toBe(4);
    // One whose record this run writes names none of the run before.
    expect(await readsOf([file(1)], () => undefined, stamps)).toBe(1);
    // Its insert, and the call that links it to the contact.
    expect((await readsBesideFiles([file(1, { hosts })], copyOf, stamps)).calls).toBe(2);
  });
});
