import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { refusalWords } from '@sandforge/shared';
import {
  FrozenLoadFailedError,
  ReloadTakesAlongError,
  loadRecordsRefusal,
  type FoundUnderThePurge,
  type LoadWritten,
} from '../modules/frozendataset/FrozenDatasetLoader.js';
import type { StoppedCall } from '../modules/frozendataset/SasReferenceIdMappingStore.js';
import {
  earlierLoadOpenBefore,
  earlierLoadOpenRefusal,
} from '../modules/frozendataset/earlierLoadOpen.js';
import type { LoadJobRead } from '../modules/frozendataset/loadJobs.js';
import { leavesRecordsRefusal } from '../modules/frozendataset/undeletableHold.js';

/**
 * What keeps a load of the Frozen page from writing, or stopped one part way,
 * is built from what it read: the records a removal would leave, the call an
 * earlier load left open, what it had written. It is told in English, for the
 * log and the command line, and the page says it in its own language
 * (`refusal-words.ts`). `refusalSources.test.ts` reads the sentences written
 * whole: these are built by a function, so each is called in every form it has.
 */
const said = (text: string | undefined): void => {
  expect(text).toBeDefined();
  const unknown = (text ?? '').split('\n').filter((line) => refusalWords(line) === undefined);
  expect(unknown).toEqual([]);
};

describe('a reload that would leave records of the loads it replaces', () => {
  const NONE = { keptChanged: 0, undeletable: 0, notVisible: 0, unread: 0 };
  type Previewed = Parameters<typeof leavesRecordsRefusal>[0][number]['objects'][number];
  const refusal = (
    objects: ReadonlyArray<Partial<Previewed> & { objectApiName: string }>,
    { swept = false, declared = {} as Record<string, string>, active = [] as string[] } = {},
  ): string | undefined =>
    leavesRecordsRefusal(
      [{ objects: objects.map((object) => ({ ...NONE, ...object })) }],
      swept,
      declared,
      new Set(active),
    );

  it.each([
    ['changed since', { keptChanged: 3 }],
    ['changed while the load wrote', { keptChanged: 2, keptChangedDuring: 2 }],
    ['held', { keptDependents: 1, heldBy: ['Contact'] }],
    ['held by several', { keptDependents: 1200, heldBy: ['AccountContactRelation', 'Contact'] }],
    ['held by what could not be read', { keptDependents: 2, heldUnread: 2 }],
    ['the user may not delete', { undeletable: 4 }],
    ['out of sight', { notVisible: 1 }],
    ['unread', { unread: 7 }],
  ])('%s', (_, object) => {
    said(refusal([{ objectApiName: 'Account', ...object }]));
  });

  it('for every reason at once, in several objects', () => {
    said(
      refusal([
        {
          objectApiName: 'Account',
          keptChanged: 5,
          keptChangedDuring: 2,
          keptDependents: 3,
          heldBy: ['Contact', 'Invoice__c'],
          undeletable: 1,
          notVisible: 1,
          unread: 1,
        },
        { objectApiName: 'Order', undeletable: 1 },
      ]),
    );
  });

  it('for what the automation of the org likely made', () => {
    const held = {
      objectApiName: 'Account',
      keptDependents: 2,
      heldBy: ['Task', 'Contact'],
      heldByAutomation: 2,
    };
    said(refusal([held]));
    said(refusal([held], { declared: { Contact: 'IsActive__c' } }));
    said(refusal([held], { declared: { Contact: 'IsActive__c', Task: 'Open__c' } }));
  });

  it('with the records to deactivate first', () => {
    const declared = { Contact: 'IsActive__c', Order: 'Live__c' };
    said(
      refusal(
        [
          { objectApiName: 'Account', keptDependents: 1, heldBy: ['Contact', 'Order'] },
          { objectApiName: 'Contract', keptDependents: 1, heldBy: ['Order'] },
        ],
        { declared, active: ['Account', 'Contract'] },
      ),
    );
  });
});

describe('a reload whose purge would take along, or cut loose, what it finds', () => {
  const deleted: FoundUnderThePurge = { objectApiName: 'Quote', count: 2, under: ['Opportunity'] };
  const cut: FoundUnderThePurge = {
    objectApiName: 'Invoice__c',
    count: 1,
    under: ['Account', 'Contact'],
    lookups: ['Account__c', 'Payer__c'],
  };
  const stay: FoundUnderThePurge = { ...cut, objectApiName: 'Case', deactivated: true };

  it.each([
    [[deleted]],
    [[cut]],
    [[stay]],
    [[deleted, { ...deleted, objectApiName: 'Order', under: ['Account', 'Contract'] }]],
    [[deleted, cut, stay]],
    [[cut, stay]],
    [[{ ...cut, ofPersonAccounts: true as const }]],
    [[deleted, { ...stay, ofPersonAccounts: true as const }]],
  ])('%j', (found) => {
    said(new ReloadTakesAlongError(found).message);
  });
});

describe('a load while an earlier one left a call open', () => {
  const AT = '2026-12-13T10:00:09.000Z';
  const BEGAN = '2026-12-13T10:00:00.000Z';
  const JOB = '750000000000001AAA';
  const rest: StoppedCall = {
    call: { objectApiName: 'Contact', rows: 150, at: AT },
    startedAt: BEGAN,
    loadedAt: AT,
    namesRecords: true,
  };
  const unnamed: StoppedCall = { ...rest, loadedAt: undefined, namesRecords: undefined };
  const dating = { datedBy: {} } as Pick<StoppedCall, 'datedBy'>;
  const inAJob: StoppedCall = { ...rest, call: { ...rest.call, rows: 900, job: JOB } };
  const maybeAJob: StoppedCall = { ...rest, call: { ...rest.call, rows: 900 } };
  const broken: StoppedCall = { ...rest, call: { ...rest.call, broke: true } };
  const read = (jobRead: StoppedCall['jobRead']): StoppedCall => ({ ...inAJob, jobRead });

  it.each<[string, StoppedCall[]]>([
    ['its records date', [rest]],
    ['it had named no record before', [unnamed]],
    ['its load dates, alone', [{ ...unnamed, ...dating, asLoad: AT }]],
    ['that broke once it was out', [broken]],
    ['that broke before any record was named', [{ ...unnamed, call: broken.call }]],
    ['that may have gone as a job', [maybeAJob]],
    ['a Bulk API job', [inAJob]],
    ['a job of a load that named no record', [{ ...unnamed, call: inAJob.call }]],
    ['a job still running', [read({ state: 'running' })]],
    ['a job never closed', [read({ state: 'running', openUntil: '2026-12-13T12:00:00.000Z' })]],
    ['a job that could not be read', [read({ state: 'unread', reason: 'INVALID_SESSION_ID' })]],
    ['several', [rest, broken, inAJob, maybeAJob, unnamed]],
  ])('%s', (_, open) => {
    said(earlierLoadOpenRefusal({ open }, 'UAT (dev-1)'));
  });

  it('or is under way elsewhere', () => {
    const load = { journal: '/sas/loads/one.ndjson', pid: 14242, startedAt: BEGAN };
    said(earlierLoadOpenRefusal({ open: [], elsewhere: [load] }, 'UAT'));
    said(earlierLoadOpenRefusal({ open: [rest], elsewhere: [load, { ...load, pid: 7 }] }, 'UAT'));
  });

  it('or its calls could not be read', () => {
    said(earlierLoadOpenRefusal({ unread: "EACCES: permission denied, open '/sas/x'" }, 'UAT'));
  });

  it('or its job ended since, whose records a reload would delete', async () => {
    for (const loadedAt of [AT, undefined]) {
      const job = {
        job: JOB,
        objectApiName: 'Contact',
        rows: 900,
        at: AT,
        startedAt: BEGAN,
        ...(loadedAt ? { loadedAt } : {}),
        read: { state: 'ended', created: ['003000000000001AAA'], failed: 0 },
        answered: true,
      } as unknown as LoadJobRead;
      let asked = false;
      const refused = await earlierLoadOpenBefore(
        () => ({ openCalls: async () => ({ stopped: asked ? [] : [inAJob], elsewhere: [] }) }),
        'UAT',
        { read: async () => ((asked = true), [job]), reload: true },
      );
      said(refused?.error.message);
    }
  });
});

describe('a load stopped part way', () => {
  const written = (
    created: Record<string, number>,
    purged: Record<string, number> = {},
    left?: LoadWritten['left'],
  ): LoadWritten =>
    ({
      perObject: Object.entries(created).map(([objectApiName, inserted]) => ({
        objectApiName,
        inserted,
      })),
      placeholders: [],
      purge: { deleted: purged, deactivated: {} },
      ...(left ? { left } : {}),
    }) as unknown as LoadWritten;
  const left: LoadWritten['left'] = {
    records: [{ objectApiName: 'Contact', records: 60 }],
    lookups: [{ objectApiName: 'Account', field: 'Main__c', records: 2 }],
    statuses: [{ objectApiName: 'Order', records: 3 }],
  };
  /** Why it failed is the org's to say, or one of the sentences above. */
  const cause = new Error('Nothing was written.');

  it.each<[string, LoadWritten]>([
    ['before it had written anything', written({})],
    ['that created records', written({ Account: 2, Contact: 1200 })],
    ['that deleted those of earlier loads', written({}, { Account: 3 })],
    ['that did both', written({ Account: 2 }, { Account: 3 })],
    [
      'with records still to write',
      written({ Account: 2 }, {}, { ...left, lookups: [], statuses: [] }),
    ],
    [
      'with lookups still to set',
      written({ Account: 2 }, {}, { ...left, records: [], statuses: [] }),
    ],
    [
      'with statuses still to set',
      written({ Order: 3 }, {}, { ...left, records: [], lookups: [] }),
    ],
    ['with all of them', written({ Account: 2 }, { Account: 3 }, left)],
    ['stopped in its purge, with records still to write', written({}, { Account: 3 }, left)],
  ])('%s', (_, wrote) => {
    said(new FrozenLoadFailedError(cause, wrote).message);
    said(new FrozenLoadFailedError(cause, wrote, 'ENOSPC: no space left on device').message);
  });

  it('or held to fewer records than it would insert', () => {
    said(loadRecordsRefusal(1200, 1000));
  });
});

describe('a write Production Guard stops once a load is under way', () => {
  it.each(['confirmation declined', 'The org is marked read-only.'])('for: %s', (why) => {
    said(`Production guard refused bulkInsert on Account: ${why}`);
  });
});

describe('a refusal the Frozen page is sent by its code', () => {
  const SRC = join(__dirname, '..');
  const WHAT_IT_ANSWERED = 'a step that failed: the org’s or the disk’s words, or a sentence above';
  /** The codes no case of the page's words holds, each with what says them. */
  const SAID_OTHERWISE: Readonly<Record<string, string>> = {
    ACCEPT_CALL_ERROR: WHAT_IT_ANSWERED,
    AUTOMATION_ERROR: WHAT_IT_ANSWERED,
    DATASET_UNREADABLE: WHAT_IT_ANSWERED,
    EXTRACT_ERROR: WHAT_IT_ANSWERED,
    LOAD_ERROR: WHAT_IT_ANSWERED,
    PREVIEW_ERROR: WHAT_IT_ANSWERED,
    REMOVE_ERROR: WHAT_IT_ANSWERED,
    REMOVE_PREVIEW_ERROR: WHAT_IT_ANSWERED,
    REPLACE_LEAVES_RECORDS: WHAT_IT_ANSWERED,
    REPLAY_ERROR: WHAT_IT_ANSWERED,
    RULES_APPROVE_ERROR: WHAT_IT_ANSWERED,
    RULES_CLEAR_ERROR: WHAT_IT_ANSWERED,
    RULES_CREATE_ERROR: WHAT_IT_ANSWERED,
    RULES_DRAFT_ERROR: WHAT_IT_ANSWERED,
    RULES_INVALID: 'the rules file’s own faults, each worded (refusalSources.test.ts)',
    SELECT_ERROR: WHAT_IT_ANSWERED,
    SWEEP_ERROR: WHAT_IT_ANSWERED,
    VERIFY_ERROR: WHAT_IT_ANSWERED,
    FROZEN_SALT_CREATED: 'a notice, not a refusal: hostNotices.ts',
    GUARD_BLOCKED: 'every page says it alike: panelRefusalWords, by the guard’s reason',
    GUARD_DECLINED: 'every page says it alike: panelRefusalWords',
    INVALID_PAYLOAD: 'the page builds the request: useMessageResponse.ts',
    REPLAY_NO_PILOT: 'the page offers no pilot of a replay',
    REPLAY_STAGING_UNCONFIRMED: 'the card of the replay, by the name it asks: ReplayCheckpoint.tsx',
  };
  const read = (file: string): string => readFileSync(join(SRC, file), 'utf8');

  it('has words there, or is said otherwise', () => {
    const sent = new Set(
      [...read('bridge/handlers/FrozenDatasetHandler.ts').matchAll(/'([A-Z]+(?:_[A-Z]+)+)'/g)].map(
        ([, code]) => code,
      ),
    );
    const worded = new Set(
      [
        ...read('../../webview/src/pages/Frozen/frozenErrorWords.ts').matchAll(/case '([A-Z_]+)'/g),
      ].map(([, code]) => code),
    );
    expect(sent.size).toBeGreaterThan(40);
    expect([...sent].filter((code) => !worded.has(code) && !(code in SAID_OTHERWISE))).toEqual([]);
    expect(Object.keys(SAID_OTHERWISE).filter((code) => !sent.has(code))).toEqual([]);
  });
});
