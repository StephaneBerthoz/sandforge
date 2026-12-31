import { describe, expect, it } from 'vitest';
import {
  fieldlessTransformRefusal,
  refusalWords,
  stepPieces,
  unreadablePatternRefusal,
  type EmailSender,
  type SyncObjectConfig,
} from '@sandforge/shared';
import { LOCK_RESENDS_NOT_COUNTED } from '../core/engine/lockedRows.js';
import { withGivenAnswer } from '../core/precheck/ProductionGuard.js';
import {
  BEFORE_RUN_DELETED_WORDS,
  beforeRunFailedWords,
} from '../modules/checkpoint/beforeRunCheckpoint.js';
import {
  apiBudgetRefusal,
  deliverabilityAfterLeaseStop,
  deliverabilityGate,
  emailRefusal,
  fileStorageRefusal,
  sourceApiBudgetRefusal,
  storageRefusal,
  type ApiBudgetCheck,
  type EmailCheck,
  type RunRequestParts,
  type StorageCheck,
} from '../modules/forge/ForgeRunGate.js';
import { emailsRefusalWords } from '../modules/forge/runEmailsSaid.js';
import { EarlierKeys } from '../modules/sync/earlierKeys.js';
import {
  earlierRunOpenRefusal,
  panelWayOut,
  type EarlierRunOpen,
  type EarlierRunOpenWhy,
} from '../modules/sync/earlierRunOpen.js';
import type { SyncRunKept } from '../modules/sync/SyncRunCreations.js';
import {
  fileStorageShortfallRefusal,
  fileStorageShortfallWords,
} from '../modules/sync/SyncFiles.js';
import {
  earlierNotFoundRefusal,
  earlierUnreadRefusal,
  filesNotCopied,
  personAccountsNotGiven,
  stoppedResult,
} from '../modules/sync/SyncOrchestrator.js';
import {
  syncGateStops,
  targetReadsAgainNotCounted,
  unwritableRefusal,
  type MeasuredSyncWrite,
} from '../modules/sync/SyncRunGate.js';
import { syncRunningRefusal } from '../modules/sync/syncRunLock.js';
import { uncountedWords } from '../modules/sync/syncUncounted.js';
import { targetWriteFieldsOf } from '../modules/sync/targetWriteFields.js';
import { NOT_REPLAYED_WROTE_WORDS, syncEmailsAnswerOf } from './handlers/SyncOpsHandler.js';

/**
 * What stops a run is built from what it counted: a storage past what the org
 * has left, an earlier run that left a call open, the objects the target
 * takes none of. It is told in English, for the log and the command line, and
 * a page says it in its own language (`refusal-words.ts`) — in the banner, in
 * the history of Sync, in what a schedule notifies and in a pipeline's step.
 * `refusalSources.test.ts` reads the sentences written whole: these are built
 * by a function, so each function is called, in every form it has.
 */
const saidInEveryLanguage = (text: string | undefined): void => {
  expect(text).toBeDefined();
  expect(refusalWords(text ?? ''), text).toBeDefined();
};

/** The same of what is read piece by piece, a list of names and the org's words among them. */
const saidByPieces = (text: string | undefined): void => {
  expect(text).toBeDefined();
  const { pieces } = stepPieces(text ?? '');
  expect(
    pieces
      .map(({ said }) => said)
      .filter((said) => typeof said === 'string')
      .filter((said) => refusalWords(`${said}.`) === undefined),
    text,
  ).toEqual([]);
};

const object = (objectApiName: string): SyncObjectConfig => ({
  objectApiName,
  operation: 'insert',
  fieldMappings: [],
  transformRules: [],
  excludedFields: [],
  addOnFields: [],
  batchSize: 200,
  insertOrder: 0,
});
const CONTACT = object('Contact');
const INVOICE = object('Invoice__c');

describe('what keeps a run of Sync from starting', () => {
  it.each(['editor', 'commandLine'] as const)(
    'another run of its configuration, from %s',
    (ranFrom) => {
      saidInEveryLanguage(
        syncRunningRefusal(
          {
            acquiredAt: '2026-12-01T10:00:00.000Z',
            host: 'build-01',
            hostStartedAt: '2026-12-01T08:00:00.000Z',
            pid: 4242,
            ranFrom,
          },
          'Accounts, then "contacts"',
        ),
      );
    },
  );

  it('what earlier runs copied, unread', () => {
    saidInEveryLanguage(earlierUnreadRefusal('EACCES: permission denied', [CONTACT]));
    saidInEveryLanguage(earlierUnreadRefusal('the file is cut short', [CONTACT, INVOICE]));
  });

  it('what earlier runs copied, not found in the target', () => {
    saidInEveryLanguage(earlierNotFoundRefusal(new Error('INVALID_SESSION_ID: expired')));
  });

  it('a rule of the configuration', () => {
    const upper = { type: 'uppercase', objectApiName: 'Account' } as const;
    const trim = { type: 'trim', objectApiName: 'Contact' } as const;
    const bad = { objectApiName: 'Account', field: 'Name', pattern: '(', reason: 'Unterminated' };
    for (const rules of [[upper], [upper, trim], [upper, trim, upper]]) {
      saidInEveryLanguage(`${fieldlessTransformRefusal(rules)} Nothing was read or written.`);
    }
    for (const rules of [[bad], [bad, { ...bad, field: undefined }]]) {
      saidInEveryLanguage(
        `${unreadablePatternRefusal(rules as Parameters<typeof unreadablePatternRefusal>[0])} Nothing was read or written.`,
      );
    }
  });

  it('records that could not be counted', () => {
    saidInEveryLanguage(uncountedWords('INVALID_FIELD: No such column'));
    saidInEveryLanguage(uncountedWords('QUERY_TIMEOUT: Your query request was running too long.'));
  });

  const WHYS: EarlierRunOpenWhy[] = ['call', 'broken', 'job', 'unpaired'];
  const ENDS: Array<EarlierRunOpen['ended']> = [
    undefined,
    { inHistory: true },
    { inHistory: false },
    { inHistory: false, session: true },
  ];
  const open = (why: EarlierRunOpenWhy, over: Partial<EarlierRunOpen> = {}): EarlierRunOpen => ({
    runId: 'run-1',
    file: '/home/me/.config/sync-runs/run-1.ndjson',
    objectApiName: 'Contact',
    rows: 200,
    why,
    ...over,
  });

  it.each(WHYS.flatMap((why) => ENDS.map((ended) => ({ why, ended }))))(
    'an earlier run that left something open: $why, $ended',
    ({ why, ended }) => {
      saidInEveryLanguage(earlierRunOpenRefusal([open(why, { ended })], panelWayOut));
    },
  );

  it('earlier runs that left several things open', () => {
    const second = { runId: 'run-2', file: '/home/me/.config/sync-runs/run-2.ndjson' };
    saidInEveryLanguage(earlierRunOpenRefusal([open('call'), open('broken')], panelWayOut));
    saidInEveryLanguage(
      earlierRunOpenRefusal(
        [
          open('call'),
          open('unpaired', { objectApiName: 'Invoice__c' }),
          open('broken', { ...second, ended: { inHistory: true } }),
        ],
        panelWayOut,
      ),
    );
    // One that stopped beside one that ended without reading back what it wrote.
    for (const why of ['job', 'unpaired'] as const) {
      saidInEveryLanguage(
        earlierRunOpenRefusal(
          [open('call'), open(why, { ...second, ended: { inHistory: false } })],
          panelWayOut,
        ),
      );
    }
  });
});

describe('what an earlier run did of the field a run finds its records by', () => {
  const SOURCE = '003000000000001AAA';
  const COPY = '0tc000000000001AAA';
  const run = (over: Partial<SyncRunKept>): SyncRunKept => ({
    runId: 'run-1',
    configId: 'config-1',
    configName: 'Contacts',
    sourceOrgId: 'SRC',
    targetOrgId: 'TGT',
    startedAt: '2026-12-01T10:00:00.000Z',
    end: { at: '2026-12-01T10:01:00.000Z', status: 'success' },
    created: [{ objectApiName: 'Contact', ids: [COPY] }],
    copies: { [SOURCE]: COPY },
    copiedOf: ['Contact'],
    ...over,
  });
  const ROW = { LastName: 'Someone', Email: 'someone@source.example' };
  const field = (name: string, type: string) => ({
    name,
    type,
    length: 80,
    createable: true,
    filterable: true,
    idLookup: true,
  });
  /** The refusal of an upsert on `matchKey`, after a run that left the copy as `held`. */
  const refusal = async (
    over: Partial<SyncRunKept>,
    held: Partial<Record<keyof typeof ROW, string | null>>,
    matchKey: string[] = ['Email'],
  ): Promise<string | undefined> => {
    const query = async (soql: string): Promise<object[]> =>
      soql.includes(COPY) ? [{ Id: COPY, ...ROW, ...held }] : [];
    const list = async (): Promise<SyncRunKept[]> => [run(over)];
    const pathOf = (runId: string): string => `/runs/${runId}.ndjson`;
    return new EarlierKeys(
      { id: 'config-1', sourceOrgId: 'SRC' },
      { runs: { list, pathOf, target: { targetOrgId: 'TGT' }, wayOut: panelWayOut }, query },
    ).refusalOf(
      { ...CONTACT, operation: 'upsert', matchKey },
      [ROW],
      [{ ...ROW, Id: SOURCE }],
      async () =>
        targetWriteFieldsOf({
          name: 'Contact',
          fields: [field('LastName', 'string'), field('Email', 'email')],
        }),
    );
  };

  it('anonymized it', async () => {
    saidInEveryLanguage(
      await refusal(
        { notAsRead: { Contact: { anonymized: ['LastName'] } } },
        { LastName: 'Vega' },
        ['LastName'],
      ),
    );
  });

  it('made it unreachable, in a run of its configuration or in a session', async () => {
    const held = { Email: 'someone@source.example.invalid' };
    saidInEveryLanguage(await refusal({}, held));
    saidInEveryLanguage(
      await refusal(
        { realtime: true, configId: 'realtime:run-1', matchFields: { Contact: 'Ext_Id__c' } },
        held,
      ),
    );
  });

  it('left it out', async () => {
    saidInEveryLanguage(
      await refusal(
        { keepContactPoints: true, notAsRead: { Contact: { without: ['Email'] } } },
        { Email: null },
      ),
    );
  });

  it('did one thing of a field and another of the next', async () => {
    const held = { LastName: 'Vega', Email: null };
    const anonymized = ['LastName'];
    for (const notAsRead of [
      { Contact: { anonymized } },
      { Contact: { anonymized, without: ['Email'] } },
    ]) {
      const said = await refusal({ notAsRead }, held, ['LastName', 'Email']);
      saidInEveryLanguage(said);
      expect(said).toContain('in LastName, Email');
    }
  });
});

describe('what a stopped run says', () => {
  const stopped = (objects: SyncObjectConfig[], reason?: string): string | undefined =>
    stoppedResult('config-1', 'op-1', [], 0, objects, reason).error;

  it('says before what it stopped', () => {
    saidInEveryLanguage(stopped([]));
    saidInEveryLanguage(stopped([CONTACT]));
    saidInEveryLanguage(stopped([CONTACT, INVOICE]));
  });

  it('says what was left to give or to copy', () => {
    for (const reason of [
      personAccountsNotGiven(1),
      personAccountsNotGiven(12),
      filesNotCopied(CONTACT),
    ]) {
      saidInEveryLanguage(stopped([], reason));
      saidInEveryLanguage(stopped([INVOICE], reason));
    }
  });

  it('says what became of its checkpoint, and that it is not played again by itself', () => {
    saidInEveryLanguage(BEFORE_RUN_DELETED_WORDS);
    saidInEveryLanguage(NOT_REPLAYED_WROTE_WORDS);
  });
});

describe('what the target takes none of', () => {
  const REASONS = [
    'notInTarget',
    'notCreateable',
    'notUpdateable',
    'unread',
    'notAKey',
    'notAMatchKey',
  ] as const;

  it.each(REASONS)('an object alone: %s', (why) => {
    for (const rows of [1, 1200]) {
      saidInEveryLanguage(
        unwritableRefusal(
          [{ objectApiName: 'Invoice__c', rows, why, key: 'Number__c' }],
          'my.sandbox-2',
        ),
      );
    }
  });

  it('several, with what they hold back and a way for each', () => {
    const closed = { objectApiName: 'Invoice__c', rows: 3, why: 'notInTarget' } as const;
    const keyed = { objectApiName: 'Product2', rows: 1, why: 'notAKey', key: 'Code' } as const;
    const heldBack = [
      { objectApiName: 'Line__c', rows: 9, parent: 'Invoice__c', field: 'Invoice__c' },
      { objectApiName: 'Note__c', rows: 1, parent: 'Line__c', field: 'Line__c' },
    ];
    for (const unwritable of [
      [closed, keyed],
      [closed, { ...closed, objectApiName: 'Other__c' }],
      [keyed, { ...keyed, objectApiName: 'Asset', key: undefined }],
      [closed],
    ]) {
      saidInEveryLanguage(unwritableRefusal(unwritable, 'TGT', heldBack));
    }
  });
});

describe('what a run would go past', () => {
  const uncounted = { mb: 2.1, runs: 1, minutes: 2 };
  type Exceeds = Exclude<StorageCheck, { verdict: 'unread' }>;
  const STORAGES: Array<Partial<Exceeds>> = [
    {},
    { automationMB: 0.4 },
    { takenUp: true },
    { uncountedWrites: uncounted },
    { uncountedWrites: { ...uncounted, writing: 1 } },
    { uncountedWrites: { ...uncounted, runs: 3, writing: 1 } },
    { uncountedWrites: { ...uncounted, runs: 3 } },
    { estimateMB: 3.8, remainingMB: 4 },
    { estimateMB: 1.8, remainingMB: 4, uncountedWrites: uncounted, automationMB: 0.4 },
  ];
  const storage = (over: Partial<Exceeds>): StorageCheck => ({
    verdict: 'exceeds',
    estimateMB: 12.5,
    maxMB: 1024,
    remainingMB: 4,
    ...over,
  });

  it.each(STORAGES)('the storage: %o', (over) => {
    saidInEveryLanguage(storageRefusal(storage(over), 'TGT'));
    saidInEveryLanguage(fileStorageRefusal(storage(over), 'TGT'));
    const [stop] = syncGateStops(
      {
        check: { total: 12 },
        plan: { totalRows: 12 },
        storage: storage(over),
        emails: [],
        api: { verdict: 'fits', estimate: 1, max: 10, remaining: 9 },
        emailsAccepted: true,
      } as unknown as MeasuredSyncWrite,
      { policy: 'ask', org: 'TGT' },
    );
    expect(stop.code).toBe('SYNC_STORAGE_EXCEEDED');
    saidInEveryLanguage(stop.message);
  });

  const PARTS: Array<Partial<RunRequestParts>> = [
    {},
    { checkpoint: 58 },
    { mute: 6, readBack: 3 },
    { deliverability: 1, fit: 2, observe: 4, duplicates: 200 },
  ];
  it.each(PARTS)('the API requests: %o', (parts) => {
    const check: ApiBudgetCheck = {
      verdict: 'exceeds',
      estimate: 1200,
      max: 15000,
      remaining: 12,
      parts: { run: 1100, ...parts },
    };
    saidInEveryLanguage(apiBudgetRefusal(check, 'TGT'));
    saidInEveryLanguage(sourceApiBudgetRefusal(check, 'SRC'));
    saidInEveryLanguage(
      apiBudgetRefusal(
        check,
        'TGT',
        `${LOCK_RESENDS_NOT_COUNTED} ${targetReadsAgainNotCounted(2)}`,
      ),
    );
    const stops = syncGateStops(
      {
        check: { total: 12, apiRequests: { readsAgain: 2, deletionsNotCounted: true } },
        plan: { totalRows: 12 },
        storage: { verdict: 'fits', estimateMB: 1, maxMB: 10, remainingMB: 9 },
        emails: [],
        api: check,
        emailsAccepted: true,
      } as unknown as MeasuredSyncWrite,
      { policy: 'refuse', org: 'TGT' },
    );
    saidInEveryLanguage(stops[0].message);
  });

  it('the emails of the day', () => {
    const check = (over: Partial<EmailCheck>): EmailCheck => ({
      limit: 'SingleEmail',
      objects: [],
      emails: 20,
      verdict: 'exceeds',
      remaining: 5,
      max: 15,
      ...over,
    });
    for (const checks of [
      [check({})],
      [check({ emails: 1, alertsCounted: true })],
      [check({}), check({ limit: 'DailyWorkflowEmails' })],
    ]) {
      saidInEveryLanguage(`${emailRefusal(checks, 'TGT')} Nothing was written.`);
    }
  });

  it('the file storage, by the files a run copies', () => {
    const shortfall = fileStorageShortfallWords(12_900_000, 900_000);
    saidInEveryLanguage(shortfall);
    saidInEveryLanguage(fileStorageShortfallRefusal(shortfall));
  });
});

describe('the emails a run would make the org send, and its checkpoint', () => {
  const WELCOME: EmailSender = {
    kind: 'flow',
    name: 'Welcome',
    objectApiName: 'Contact',
    why: 'email',
  };
  const HIDDEN: EmailSender = { ...WELCOME, name: 'Survey', hiddenByPackage: 'acme' };
  const RUNS = ['sync', 'seed', 'autopilot', 'load', 'clone'] as const;
  const READINGS = [{ level: 'all' }, { unread: 'INSUFFICIENT_ACCESS' }] as const;

  it.each(RUNS.flatMap((run) => READINGS.map((reading) => ({ run, reading }))))(
    'said for $run, $reading',
    ({ run, reading }) => {
      for (const more of [
        {},
        { keepsAddresses: true },
        { sendersUnread: 'FLOWS_UNREAD' },
        { senders: [], sendersUnread: 'FLOWS_UNREAD' },
        { muteQuiets: [WELCOME] },
      ]) {
        const gate = deliverabilityGate({
          run,
          target: 'UAT',
          senders: [WELCOME, HIDDEN],
          accepted: false,
          reading,
          ...more,
        });
        saidByPieces('stop' in gate ? gate.stop?.message : undefined);
      }
    },
  );

  it.each([undefined, ...READINGS])(
    'said of a lease that does not hold its sets, with what lifts it: %o',
    async (reading) => {
      const stop = deliverabilityAfterLeaseStop({
        planned: [],
        held: [WELCOME],
        accepted: false,
        target: 'UAT',
        run: 'sync',
        ...(reading ? { reading } : {}),
      });
      for (const { emailsLiftedBy } of [
        syncEmailsAnswerOf('ask'),
        syncEmailsAnswerOf('refuse'),
        await withGivenAnswer({ approved: false }, async () => syncEmailsAnswerOf('refuse')),
      ]) {
        saidByPieces(emailsRefusalWords(stop?.message ?? '', 'sync', emailsLiftedBy));
      }
    },
  );

  it('said of the checkpoint a run could not take first', () => {
    saidByPieces(beforeRunFailedWords(new Error('ENOSPC')));
  });
});
