import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Connection } from 'jsforce';
import {
  backupShortWords,
  dataOpsRefusalWordings,
  dataOpsRefusalWords,
  emptyingRefusalWordings,
  emptyingRefusalWords,
  neverMaskedRefusal,
  restoreHeldWords,
  type DataOpsAct,
  type SyncNoteWords,
} from '@sandforge/shared';

import { RequestBoundError } from '../../core/connection/requestTally.js';
import { tlsNotOpened } from '../../core/common/tlsNotOpened.js';
import type { ConfigStore } from '../../core/storage/ConfigStore.js';
import { writtenEarlier } from '../../test/writtenBy.js';
import { ARTICLES_NOT_CLEANED } from '../seed/articleRemoval.js';
import { CALLS_OUT_FOLDER } from '../sync/callsOut.js';
import { nodeSyncRunCreations } from '../sync/SyncRunCreations.js';
import { syncRunOfBackup } from '../sync/syncRunOfBackup.js';
import { NO_FIELD_FOUND, NO_FIELD_LISTED } from '../../core/precheck/fieldDefinitions.js';
import { shortfallSentence } from './backupShortfall.js';
import { countGaveUp } from './countRefusal.js';
import { dataOpsEmailsRefusal, dataOpsSaid, type DataOpsEmailsMute } from './dataOpsAutomation.js';
import { changedWhileStoppedRefusal } from './empty/changedWhileStopped.js';
import { noUndoRefusal } from './empty/emptyAct.js';
import { callsUnderway } from './empty/emptyCalls.js';
import { guardEmpty, hardDeleteRefusal, peopleActiveRefusal } from './empty/emptyGuard.js';
import { encryptedNotKept } from './encryptedMasked.js';
import { MaskingCalls } from './maskingCallsUnderway.js';
import { maskingUnderWay } from './maskingElsewhere.js';
import { historyNotDeletableMessage } from './maskingHistory.js';
import { EMAIL_NEVER_CHANGED } from './neverChanged.js';
import { recordsGoneRefusal, type GoneAsked, type SnapshotFiles } from './recordsGone.js';
import type { BackupSet } from './slices/backupSet.js';
import { restoreOfSet } from './slices/restoreOfSet.js';
import { templateInUseMessage } from './slices/templateInUse.js';

const AT = '2026-10-05T10:20:30.000Z';
const WAYS = { resume: 'Resume', abandon: 'Abandon' };
/** The ways a template's delete names, which holds a set of any view of the page. */
const EVERY_WAY = {
  resume: 'Resume on the DataOps panel, or sandforge dataops anonymize --resume',
  abandon: 'Abandon on the DataOps panel, or sandforge dataops anonymize --abandon',
};

/** A set of two slices of one object, `restored` or not. */
const setOf = (state: 'open' | 'closed', restoredAt?: string): BackupSet =>
  ({
    setId: 'set-1',
    orgId: 'org-1',
    kind: 'masking',
    state,
    startedAt: AT,
    lastActivityAt: AT,
    objects: [
      {
        objectApiName: 'Contact',
        slices: [1, 2].map((index) => ({
          index,
          snapshotId: `set-1-s000${index}`,
          rows: 10,
          ...(restoredAt === undefined ? {} : { restoredAt }),
        })),
      },
    ],
  }) as unknown as BackupSet;

/** What a restore of the set, or of a backup that is none, is refused with. */
function restoreRefused(
  payload: { slices?: number[] },
  set?: BackupSet,
  kept?: { origin?: string },
): string {
  const answer = restoreOfSet({ orgId: 'org-1', operationId: 'set-1', ...payload }, kept, {
    sets: { get: () => set },
    ways: () => WAYS,
    rewriteAll: 'Write every row back',
  });
  return 'refused' in answer ? answer.refused.message : '';
}

/** What a read of records kept on another host is refused with, `here` the snapshots that are not. */
async function goneSaid(
  asked: Pick<GoneAsked, 'act' | 'parts' | 'set'>,
  here: readonly string[] = [],
): Promise<string> {
  const list = { has: () => false } as Pick<ConfigStore, 'has'>;
  const files: SnapshotFiles = {
    names: async () => new Set(here),
    namesOf: (id) => [id],
  };
  const refusal = await recordsGoneRefusal(list, files, { id: 'b-1', ...asked });
  return refusal?.message ?? '';
}
const PART = { snapshotId: 'set-1-s0001', objectApiName: 'Contact', recordCount: 10 };

/** What a masking that would keep a mask as the value is refused with. */
async function encryptedSaid(view: () => Promise<Array<Record<string, unknown>>>): Promise<string> {
  const refusal = await encryptedNotKept(
    view,
    async () => ({ fields: [{ name: 'Secret__c', type: 'encryptedstring' }] }),
    [{ objectApiName: 'Contact', fields: ['Secret__c'] }],
    true,
  );
  return refusal?.message ?? '';
}

const CONTACT = '003000000000001AAA';
const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();
const soap = { getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }) };

/** What the restore of a Sync run's backup is refused with, a file of the run not read. */
async function syncUnread(what: 'removals' | 'run' | 'machine'): Promise<string> {
  const runId = 'sandforge-sync-44ecec1b-b6ab-48f8-bbcb-e5cd61e2ebb3';
  const dir = mkdtempSync(path.join(tmpdir(), 'sf-refusal-words-'));
  try {
    const at = (name: string): string => path.join(dir, 'sync-runs', name);
    mkdirSync(at(what === 'machine' ? `${runId}.ndjson` : ''), { recursive: true });
    if (what === 'run') writeFileSync(at(`${runId}.ndjson`), '{"run":7}\n');
    if (what === 'removals') {
      copyFileSync(writtenEarlier('syncRun'), at(`${runId}.ndjson`));
      writeFileSync(at(`${runId}.removal.json`), '{"version":1,');
    }
    const runs = nodeSyncRunCreations(dir);
    const conn = {} as Parameters<typeof syncRunOfBackup>[2];
    return (await syncRunOfBackup(runs, { origin: 'sync', runId }, conn)).unread ?? '';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** What the restore of a Sync run's backup waits with, each update a REST call or a job in its state. */
async function syncWaits(
  states: ReadonlyArray<string | undefined>,
  sentAt = minutesAgo(1),
): Promise<string> {
  const job = (_kind: string, { id }: { id: string }) => ({
    check: async () => {
      const state = states[Number(id)];
      if (state === 'unread') throw new Error('socket hang up');
      return { id, state, createdDate: minutesAgo(1) };
    },
  });
  const kept = {
    runId: 'run-1',
    startedAt: minutesAgo(6),
    lastWriteAt: minutesAgo(5),
    created: [],
    overwritesOpen: states.map((state, at) => ({
      objectApiName: 'Contact',
      ids: [CONTACT],
      at: sentAt,
      ...(state === undefined ? {} : { job: String(at) }),
    })),
  };
  const { wait } = await syncRunOfBackup(
    { get: async () => kept } as unknown as Parameters<typeof syncRunOfBackup>[0],
    { origin: 'sync', runId: 'run-1' },
    { soap, bulk2: { job } } as unknown as Parameters<typeof syncRunOfBackup>[2],
  );
  return wait?.message ?? '';
}

/**
 * What the restore of a record a masking stopped as it wrote waits with, the
 * call named by its checkpoint, or by a note that does not read.
 */
async function maskingWaits(noted = false): Promise<string> {
  const unconfirmed = [{ id: CONTACT, digest: 'a'.repeat(64) }];
  const calls = new MaskingCalls({
    checkpoints: () => ({ templatesOf: () => (noted ? [] : ['tpl-1']) }),
    journals: {
      adopted: () => ({
        points: () => [
          {
            checkpoint: {
              savedAt: minutesAgo(1),
              objects: [{ objectApiName: 'Contact', unconfirmed }],
            },
          },
        ],
      }),
    },
    log: () => undefined,
  } as unknown as ConstructorParameters<typeof MaskingCalls>[0]);
  const notes = path.join(process.env['SANDFORGE_JOURNAL_DIR'] as string, CALLS_OUT_FOLDER);
  if (noted) {
    // Killed during the call, its note cut short.
    const rows = [{ Id: CONTACT, Email: 'masked@example.invalid' }];
    const call = { orgId: 'org-1', runId: 'run-1', objectApiName: 'Contact', rows };
    void calls.through(call, () => new Promise<never>(() => undefined));
    for (const name of readdirSync(notes)) writeFileSync(path.join(notes, name), '{"at":');
  }
  const none = async () => ({ records: [], done: true, totalSize: 0 });
  const conn = { soap, query: none, queryMore: none };
  const wait = await calls.waitBefore(
    'org-1',
    conn as unknown as Parameters<typeof calls.waitBefore>[1],
    {
      parts: [PART],
      batches: async () => ({
        async *[Symbol.asyncIterator]() {
          yield [{ Id: CONTACT }];
        },
      }),
    },
  );
  if (noted) for (const name of readdirSync(notes)) rmSync(path.join(notes, name));
  return wait?.message ?? '';
}

/** What the undo of an emptying cut off as it deleted waits with, or as it set records to Draft. */
async function undoWaits(...cut: Array<'call' | 'draftCall'>): Promise<string> {
  const lines = async function* (): AsyncGenerator<unknown> {
    for (const call of cut) {
      yield {
        kind: 'settled',
        objectApiName: 'Order',
        deleted: [],
        gone: [],
        [call]: { at: minutesAgo(1), ids: [CONTACT] },
      };
    }
  };
  const refusal = await callsUnderway(
    { head: { runId: 'e-1' }, lines } as unknown as Parameters<typeof callsUnderway>[0],
    { serverTime: async () => new Date().toISOString() },
    () => new Date(),
  );
  return refusal?.message ?? '';
}

/** What an emptying whose Undo would not bring all of it back is refused with. */
const noUndoSaid = (
  undoLostRecords: { records: number; atLeast?: true; atMost?: true },
  reason: 'notRestorable' | 'relatedToOtherAccounts' = 'notRestorable',
): string =>
  noUndoRefusal({
    deleteMode: 'recycle',
    undoLost: [{ objectApiName: 'Case', records: { records: 3 }, reason }],
    undoLostRecords,
  } as unknown as Parameters<typeof noUndoRefusal>[0])?.message ?? '';

/** What the emptying of an org whose kind could not be read is refused with. */
async function untypedSaid(failure: Error): Promise<string> {
  const conn = {
    query: async () => {
      throw failure;
    },
  } as unknown as Pick<Connection, 'query'>;
  const answer = await guardEmpty(conn, {
    orgName: 'Acme UAT',
    registered: { orgType: 'Sandbox' },
    mode: 'org',
  });
  return answer.allowed ? '' : answer.refusal.message;
}

/** What the emptying of the whole of a sandbox marked Staging is refused with on the page. */
async function stagingSaid(): Promise<string> {
  const org = { Id: '00D000000000001AAA', IsSandbox: true, OrganizationType: 'Enterprise Edition' };
  const conn = { query: async () => ({ records: [org], done: true, totalSize: 1 }) };
  const answer = await guardEmpty(conn as unknown as Pick<Connection, 'query'>, {
    orgName: 'Acme UAT',
    registered: { orgType: 'Sandbox', staging: true },
    mode: 'org',
  });
  return answer.allowed ? '' : answer.refusal.message;
}

const workAt = (atLeast: boolean, last: boolean, named: boolean): string =>
  peopleActiveRefusal(
    'Acme UAT',
    {
      people: ['005000000000001', '005000000000002'],
      ...(atLeast ? { atLeast: true as const } : {}),
      who: last ? [{ userId: '005000000000001', records: 3, lastChangedAt: AT }] : [],
    },
    { voice: 'page', ...(named ? { accepted: ['005000000000009'] } : {}) },
  )?.message ?? '';

/** An emptying taken up over the work of others, and of its own user when `own`. */
const workSince = (atLeast: boolean, hard: boolean, own: boolean): string =>
  changedWhileStoppedRefusal(
    'Acme UAT',
    {
      people: ['005000000000001', '005000000000002'],
      ...(atLeast ? { atLeast: true as const } : {}),
      who: hard ? [] : [{ userId: '005000000000001', records: 3, lastChangedAt: AT }],
      unread: [],
      since: AT,
      own,
    },
    { hard, voice: 'page' },
  )?.message ?? '';

/** What an act past the day's emails is refused with on the page, by what the mute would do. */
const emailsSaid = (act: DataOpsAct, mute?: DataOpsEmailsMute): string =>
  dataOpsSaid(
    dataOpsEmailsRefusal(
      act,
      (['SingleEmail', 'DailyWorkflowEmails'] as const).map((limit) => ({
        limit,
        emails: 1200,
        objects: [
          {
            objectApiName: 'Contact',
            write: 'update' as const,
            records: 600,
            perRecord: 2,
            sentBy: ['Flow A'],
          },
          {
            objectApiName: 'Lead',
            write: 'update' as const,
            records: 600,
            perRecord: 1,
            sentBy: ['Flow B'],
          },
        ],
        remaining: 5,
        max: 15,
        verdict: 'exceeds' as const,
        ...(limit === 'DailyWorkflowEmails' ? { alertsCounted: true as const } : {}),
      })),
      'Acme UAT',
      mute,
    ) ?? '',
    'page',
  );

/** The keys a refusal is said by, in their order. */
const keysOf = (words: readonly { key: string }[] | undefined): string[] | undefined =>
  words?.map(({ key }) =>
    key.replace(
      /^(?:dataops(?:Empty)?\.refused|common\.(?:callsRunning|stoppedMasking\.refused))\./,
      '',
    ),
  );

/** A history a user may not delete the lines of. */
const KEPT = {
  ...{ objectApiName: 'Contact', historyObject: 'ContactHistory' },
  ...{ trackedFields: ['Email'], deletable: false },
};

/** Each refusal a function of the extension writes, with the keys the panel says it by. */
type Written = readonly [string, () => string | Promise<string>, readonly string[]];
const WRITTEN: readonly Written[] = [
  [
    'a call past the requests a run was given',
    () => new RequestBoundError(40).message,
    ['pastRequests'],
  ],
  ['an erasure of an email no one may change', () => EMAIL_NEVER_CHANGED, ['emailNeverChanged']],
  ['an object the org listed no field of', () => NO_FIELD_LISTED, ['noFieldListed']],
  ['a search that found no field of any object', () => NO_FIELD_FOUND, ['noFieldFound']],
  [
    'a backup taken whole, asked by slice',
    () => restoreRefused({ slices: [1] }, undefined, {}),
    ['notASet'],
  ],
  ['a set still open', () => restoreRefused({}, setOf('open')), ['setOpen']],
  [
    'a slice the set does not hold',
    () => restoreRefused({ slices: [7] }, setOf('closed')),
    ['sliceUnknown'],
  ],
  [
    'users, whom no masking writes',
    () => neverMaskedRefusal(['User']) ?? '',
    ['neverMaskedUsers', 'neverMaskedWay', 'nothingDone'],
  ],
  [
    'what sets up the org, which none writes either',
    () => neverMaskedRefusal(['Group', 'Profile']) ?? '',
    ['neverMaskedSetup', 'neverMaskedWay', 'nothingDone'],
  ],
  ['a set restored already', () => restoreRefused({}, setOf('closed', AT)), ['allRestored']],
  [
    'a backup of another host',
    () => goneSaid({ act: 'restore', parts: [PART] }),
    ['restoreElsewhere'],
  ],
  [
    'an export of another host',
    () => goneSaid({ act: 'export', parts: [PART] }),
    ['exportElsewhere'],
  ],
  [
    'a slice of another host',
    () => goneSaid({ act: 'restore', parts: [PART], set: setOf('closed') }, ['set-1-s0002']),
    ['slicesElsewhere'],
  ],
  [
    'the lines, the posts and the names elsewhere a user may not delete',
    () =>
      historyNotDeletableMessage([
        KEPT,
        { ...KEPT, historyObject: 'ContactFeed', feed: true, rows: 3 },
        { ...KEPT, objectApiName: 'Case', historyObject: 'CaseHistory', elsewhere: true, rows: 1 },
      ]),
    ['historyKept', 'historyWay', 'feedWay', 'historyLeft'],
  ],
  [
    'a call of the Sync run without its answer',
    () => syncWaits([undefined]),
    ['restoreSync', 'nothingRestored', 'noAnswer'],
  ],
  [
    'the Bulk API jobs of the Sync run, one still writing, one never closed, one not read, and a call',
    () => syncWaits(['InProgress', 'Open', 'unread', undefined]),
    ['restoreSync', 'nothingRestored', 'jobWorking', 'jobOpen', 'jobUnreadUntil', 'noAnswer'],
  ],
  [
    'a job not read whose run does not say when it began',
    () => syncWaits(['unread'], 'undated'),
    ['restoreSync', 'nothingRestored', 'jobUnread'],
  ],
  [
    'a Sync run whose file of what its removals did does not read',
    () => syncUnread('removals'),
    ['syncRemovalsUnread'],
  ],
  [
    'why such a file does not read',
    async () => /does not read \((.+?)\)/.exec(await syncUnread('removals'))?.[1] ?? '',
    ['notJson'],
  ],
  ['a Sync run whose own file does not read', () => syncUnread('run'), ['syncRunUnread']],
  [
    'a Sync run whose file the machine refuses to read',
    () => syncUnread('machine'),
    ['syncRunNotRead'],
  ],
  [
    'a call of a masking without its answer',
    () => maskingWaits(),
    ['restoreMasking', 'nothingRestored', 'noAnswer'],
  ],
  [
    'a call whose note does not read, of any run then',
    () => maskingWaits(true),
    ['restoreRun', 'nothingRestored', 'noteUnread'],
  ],
  [
    'an undo the org may still be deleting under',
    () => undoWaits('call'),
    ['undoWaits', 'nothingBack'],
  ],
  [
    'an undo the org may still be setting orders to Draft under',
    () => undoWaits('draftCall'),
    ['undoWaitsDraft', 'nothingBack'],
  ],
  [
    'an undo the org may still be doing both under',
    () => undoWaits('draftCall', 'call'),
    ['undoWaitsBoth', 'nothingBack'],
  ],
  ['records no undo brings back', () => noUndoSaid({ records: 3 }), ['noUndo', 'nothingDeleted']],
  [
    'as many of them at least',
    () => noUndoSaid({ records: 1200, atLeast: true }),
    ['noUndoAtLeast', 'nothingDeleted'],
  ],
  [
    'as many of them at most, among them the relations of contacts',
    () => noUndoSaid({ records: 3, atMost: true }, 'relatedToOtherAccounts'),
    ['noUndoUpTo', 'noUndoAccount', 'nothingDeleted'],
  ],
  [
    'about as many of them',
    () => noUndoSaid({ records: 3, atLeast: true, atMost: true }),
    ['noUndoAbout', 'nothingDeleted'],
  ],
  ['a sandbox marked Staging', stagingSaid, ['staging', 'nothingRead']],
  [
    'a count the org gave up',
    () =>
      countGaveUp(
        Object.assign(new Error('QUERY_TIMEOUT: Your query request was running for too long.'), {
          errorCode: 'QUERY_TIMEOUT',
        }),
        { orgId: 'org-1', objectApiName: 'Contact', onCommandLine: false },
      ).message,
    ['countHeavy'],
  ],
  [
    'a field read masked',
    () => encryptedSaid(async () => [{ PermissionsViewEncryptedData: false }]),
    ['encrypted'],
  ],
  [
    'a field whose reading is not known',
    () =>
      encryptedSaid(async () => {
        throw new Error('the org did not answer');
      }),
    ['encryptedUnread'],
  ],
  [
    'another masking',
    () => maskingUnderWay([{ runId: 'run-2', startedAt: AT, pid: 4242 }], 'Acme UAT', 'page'),
    ['otherMasking'],
  ],
  [
    'a template whose set is open',
    () => templateInUseMessage('Payroll', { setId: 'set-1', orgName: 'Acme UAT' }, EVERY_WAY),
    ['templateInUse'],
  ],
  ['a hard delete', () => hardDeleteRefusal({}).message, ['hardDelete', 'nothingDeleted']],
  [
    'a hard delete whose permission was not read',
    () => hardDeleteRefusal({ unread: 'the org did not answer' }).message,
    ['hardDeleteUnread', 'nothingDeleted'],
  ],
  [
    'an org that did not answer',
    () => untypedSaid(Object.assign(new Error('read ETIMEDOUT'), { code: 'ETIMEDOUT' })),
    ['untypedNoAnswer', 'untyped', 'nothingRead'],
  ],
  ...(
    [
      [{ code: 'CERTIFICATE_NOT_TRUSTED', system: 'CERT_UNTRUSTED' }, 'certificateNotTrusted'],
      [{ code: 'CERTIFICATE_EXPIRED', system: 'CERT_HAS_EXPIRED' }, 'certificateExpired'],
      [
        { code: 'CERTIFICATE_WRONG_NAME', system: 'ERR_TLS_CERT_ALTNAME_INVALID' },
        'certificateWrongName',
      ],
      [{ code: 'TLS_FAILED', system: 'EPROTO' }, 'tlsFailed'],
    ] as const
  ).map(([refused, key]): (typeof WRITTEN)[number] => [
    `an org whose connection was not opened, ${refused.code}`,
    () => untypedSaid(tlsNotOpened(refused, 'acme-uat.example')),
    [`errors.${key}.named`, `errors.${key}.action`, 'untyped', 'nothingRead'],
  ]),
  [
    'a proxy called with https:// that does not speak TLS',
    () =>
      untypedSaid(
        tlsNotOpened({ code: 'TLS_FAILED', system: 'EPROTO' }, 'acme-uat.example', {
          namedBy: 'HTTPS_PROXY',
          address: 'https://proxy.example:8080',
          signsIn: false,
        }),
      ),
    ['errors.proxyNotTls.explanation', 'errors.proxyNotTls.action', 'untyped', 'nothingRead'],
  ],
  [
    'an org whose session ended',
    () =>
      untypedSaid(
        Object.assign(new Error('Session expired or invalid'), { errorCode: 'INVALID_SESSION_ID' }),
      ),
    ['untypedSession', 'untyped', 'nothingRead'],
  ],
  [
    'an org that hides its own record',
    () =>
      untypedSaid(
        Object.assign(new Error("sObject type 'Organization' is not supported."), {
          errorCode: 'INVALID_TYPE',
        }),
      ),
    ['untypedRefused', 'untyped', 'nothingRead'],
  ],
  ['emails past the day', () => emailsSaid('masking'), ['emailsPast', 'emailsWay', 'nothingDone']],
  [
    'emails past the day, which the mute would keep quiet',
    () => emailsSaid('restore', { kind: 'enough', sets: ['Bypass_A', 'Bypass_B'] }),
    ['emailsPast', 'emailsMuteWay', 'nothingDone'],
  ],
  [
    'emails past the day, sent under the mute',
    () => emailsSaid('cleanup', { kind: 'muting' }),
    ['emailsPast', 'emailsWay', 'emailsUnderMute', 'nothingDone'],
  ],
  [
    'emails past the day, too many for the mute',
    () => emailsSaid('empty', { kind: 'notEnough' }),
    ['emailsPast', 'emailsWay', 'emailsMuteShort', 'nothingDone'],
  ],
  ...[true, false].flatMap((atLeast) =>
    [true, false].map((hard): Written => [
      `work done while an emptying${hard ? ' for good' : ''} was stopped${atLeast ? ', maybe more' : ''}`,
      () => workSince(atLeast, hard, hard),
      [
        atLeast ? 'sinceAtLeast' : 'since',
        ...(hard ? ['sinceOwn', 'sinceLostForGood', 'sinceWay'] : []),
        ...(hard ? [] : ['sinceLast', 'sinceLost', 'sinceWayUndo']),
        'nothingDeleted',
      ],
    ]),
  ),
  ...[true, false].flatMap((atLeast) =>
    [true, false].flatMap((named) =>
      [true, false].map((last): Written => [
        `people at work${atLeast ? ', maybe more' : ''}${named ? ', not named' : ''}${last ? ', and when' : ''}`,
        () => workAt(atLeast, last, named),
        [
          atLeast ? 'peopleAtLeast' : 'people',
          ...(named ? ['peopleUnnamed'] : []),
          ...(last ? ['peopleLast'] : []),
          'peopleWay',
          'nothingDeleted',
        ],
      ]),
    ),
  ),
];

/** A refusal a handler writes in one piece, as its panel is sent it, and what of it stands in its source. */
const IN_PLACE: ReadonlyArray<readonly [string, string[], string[]]> = [
  [
    'The lock of the org cannot be kept in /home/me/.sandforge. Nothing was read or deleted.',
    ['lockNotKept', 'nothingRead'],
    ['The lock of the org cannot be kept in ', '. Nothing was read or deleted.'],
  ],
  ...(
    [
      ['and the restore into the org it is now was not confirmed.', 'orgReplaced'],
      ['and nothing here can ask whether to restore into the org it is now.', 'orgReplacedUnasked'],
    ] as const
  ).map(([end, key]): readonly [string, string[], string[]] => [
    'Restore not run: Acme UAT answers as org 00D000000000002AAA, not as org 00D000000000001AAA, ' +
      `which backup b-1 was taken from, ${end}`,
    [key],
    ['Restore not run: ', ' answers as org ', ', not as org ', ' was taken from, ', end],
  ]),
  [
    'A masking run in slices (set set-1) writes to org org-1 now, and holds its backups and ' +
      'restores until it ends: wait for it, or stop it; once stopped, Resume masks the rest, and ' +
      'Abandon gives the set up.',
    ['busySlices'],
    [
      ' now, and holds its backups and restores until it ends: wait for it, or stop it; once stopped, ',
      'Resume masks the rest, and Abandon gives the set up',
    ],
  ],
  [
    'A masking run of this template in slices is still open on Acme UAT (set set-1, slices 1 to 3 ' +
      `of 8, last moved ${AT}): a new run would mask its rows again and write over where it ` +
      'stopped. Resume it (Resume), or give it up (Abandon), which masks nothing more and keeps ' +
      'its slices to restore. Nothing was masked.',
    ['runOpen'],
    [
      '): a new run would mask its rows again and write over where it stopped. Resume it (',
      '), which masks nothing more and keeps its slices to restore. Nothing was masked.',
    ],
  ],
  ...(
    [
      ['.', 'wayInSlices', 'each backed up just before it is masked'],
      [
        '; or raise sandforge.backup.maxRecordsPerObject in Settings (this run held 10000, ' +
          '1,000,000 at most).',
        'wayInSlicesOrCap',
        '; or raise sandforge.backup.maxRecordsPerObject in Settings (this run held ',
      ],
    ] as const
  ).map(([end, key, piece]): readonly [string, string[], string[]] => [
    'Nothing was masked: Contact holds 12000 record(s), Lead holds 11000 record(s), more than ' +
      'the 10000 a snapshot holds of one object. Tick "Mask in slices" in the confirmation: ' +
      `Contact, Lead is then masked in 2 slices, each backed up just before it is masked${end}`,
    ['pastOneBackup', key],
    [' a snapshot holds of one object. ', 'Tick "Mask in slices" in the confirmation: ', piece],
  ]),
  [
    'Nothing was masked: Contact (9001 slices) would take more than the 9000 slices a set holds, ' +
      'at 200 records a slice. Raise sandforge.backup.maxRecordsPerObject in Settings, up to ' +
      '1,000,000, so that a slice holds more.',
    ['tooManySlices'],
    [
      ' would take more than the ',
      ' records a slice. ',
      'Raise sandforge.backup.maxRecordsPerObject in Settings, up to 1,000,000, so that a slice holds more.',
    ],
  ],
  [
    "Nothing was masked: the slices' snapshots take about 2.5 GB, and /home/me/backups has 1 GB " +
      'free. To make room, delete the backups no longer needed in the Backups tab, or keep ' +
      'backups fewer days (sandforge.backup.maxAgeDays).',
    ['diskShort'],
    [
      ": the slices' snapshots take about ",
      ' free. To make room, ',
      'delete the backups no longer needed in the Backups tab, or keep backups fewer days (sandforge.backup.maxAgeDays)',
    ],
  ],
  [
    'Cannot open the record in "Acme UAT": its instance URL must use HTTPS, got "http:".',
    ['recordAddress'],
    ['Cannot open the record in "', 'its instance URL must use HTTPS, got "'],
  ],
  [
    'Cannot open the record in "Acme UAT": its instance URL is not a valid URL.',
    ['recordAddress'],
    ['its instance URL is not a valid URL'],
  ],
  [
    'Cannot open the record in "Acme UAT": the record is not one an address can be built for.',
    ['recordNoPage'],
    ['the record is not one an address can be built for'],
  ],
  [
    'No more records were put back: a masking left stopped on this org would leave them unmasked ' +
      'once resumed. Where it stopped could not be kept (ENOSPC): free room on the disk. Then ' +
      'start this again.',
    ['maskingNotToldAny', 'placeNotKept', 'startAgain'],
    [
      ' records were put back: a masking left stopped on this org would leave them unmasked once resumed. ',
      'free room on the disk',
      '. Then start this again.',
    ],
  ],
  [
    'A SandForge run is writing to Acme UAT: empty it once it has ended. Nothing was deleted.',
    ['writingRun', 'nothingDeleted'],
    ['A SandForge run is writing to ', ' once it has ended. '],
  ],
  [
    'A checkpoint of Acme UAT is being taken (process 4242 on laptop): empty once it has ended. ' +
      'Nothing was deleted.',
    ['writingCheckpoint', 'nothingDeleted'],
    [' is being taken', '): empty once it has ended. Nothing was deleted.'],
  ],
];

/** The other refusals, whose words stand whole in the sources: a sample of those that hold a list or a reason. */
const SAMPLES: ReadonlyArray<readonly [string, string[]]> = [
  [ARTICLES_NOT_CLEANED, ['articlesNotCleaned']],
  [
    'CRUD_FLS_DENIED: nothing was written, as the connected user may not write all it would: ' +
      "fields [Email, Phone] of 'Contact' are not updateable; User lacks 'update' permission on 'Lead'.",
    ['access'],
  ],
  [
    'The last emptying of Acme UAT (e-1) stopped part way: resume it, or undo it, before another ' +
      'one starts, so that its Undo still reaches the org as it was. Nothing was deleted.',
    ['openRun', 'nothingDeleted'],
  ],
  [
    'Acme UAT changed since the simulation, beyond what was confirmed: the emptying would now ' +
      'empty Case too; Lead could not be counted again (QUERY_TIMEOUT); the emptying would now ' +
      'delete 1,200 Task record(s) too, where the simulation counted 12; the Event record(s) the ' +
      'emptying would delete too could not be counted again; more records would stay deleted ' +
      'after Undo than the simulation said; …. Simulate the emptying again. Nothing was deleted.',
    ['changed', 'nothingDeleted'],
  ],
  [
    'at least 1,200 record(s) would stay deleted after Undo (Task, which Salesforce does not ' +
      'bring back, Contact before Account, …): some are deleted before a record they name, as ' +
      'Salesforce requires, and once both are deleted, Undo cannot bring them back. Accept it to ' +
      'empty all the same, or leave those objects out. Nothing was deleted.',
    ['noUndoAtLeast', 'nothingDeleted'],
  ],
  [
    'The backup of Contact is damaged at line 1,204 of its file: it holds no record there.',
    ['backupDamaged'],
  ],
  [
    'The masking wrote nothing: that it goes on could not be kept with snapshot b-1 (ENOSPC: no ' +
      'space left on device, write), whose verification would take what it leaves for masked. ' +
      'Resume it once this machine can write its store again.',
    ['goingOnNotKept'],
  ],
  [
    'What 1,204 Contact record(s) hold since snapshot b-1 read them could not be kept (ENOSPC: no ' +
      'space left on device, write), and nothing could give it back once written over: the ' +
      'masking stopped before it wrote them. Resume it once this machine can write its store again.',
    ['changedNotKept'],
  ],
  [
    'What this masking writes on 200 Contact record(s) could not be noted beside snapshot b-1 ' +
      '(ENOSPC: no space left on device, write), and nothing could tell a copy of it from what ' +
      'someone types: the masking stopped before it wrote them. Resume it once this machine can ' +
      'write its store again.',
    ['sentNotNoted'],
  ],
  [
    'Masking run run-1 wrote nothing: that it writes org-1 could not be noted before its first ' +
      'write (EACCES: permission denied), and without it a resume could carry on a run before it ' +
      'over what this one masks. Nothing was masked.',
    ['runNotNoted'],
  ],
  [
    'Nothing was given up: the journal of the run, /home/me/journals/a.jsonl, could not be ' +
      'deleted (EPERM: operation not permitted). Close what holds it, or give yourself the right ' +
      'to write in its folder, and give the run up again.',
    ['journalHeld'],
  ],
  [
    'No more Contact records were put back: a masking left stopped on this org would leave them ' +
      'unmasked once resumed. Its journal, /home/me/journals/a.jsonl, could not be opened ' +
      '(EACCES: permission denied): close what holds it, or give yourself the right to read it. ' +
      'Then start this again.',
    ['maskingNotTold', 'journalUnopened', 'startAgain'],
  ],
  [
    'No more records were put back: a masking left stopped on this org would leave them unmasked ' +
      'once resumed. Its journal was not read (EIO: i/o error). Then start this again.',
    ['maskingNotToldAny', 'journalUnread', 'startAgain'],
  ],
  [
    'No more Contact records were put back: the masking in slices set-1 is still open, and those ' +
      'it has to mask again could not be noted — ENOSPC: no space left on device, write. Free ' +
      'room on the disk and restore again, or give that masking up first.',
    ['setNotTold'],
  ],
  [
    'QUERY_TIMEOUT: Your query request was running for too long. — the backup keeps the 1,200 ' +
      'record(s) read before it stopped, listed as partial: Contact (1200 of 5000 records, the ' +
      'read failed); Lead (0 records, not reached).',
    ['backupKeptPart'],
  ],
  [
    'Primary Contact is filled on fewer than 50% of Case records that are person accounts: the ' +
      'business does not rely on it, and a record without it is no orphan.',
    ['cleanupLookupUnused'],
  ],
  [
    'Production Guard refused the emptying: the org is staging. Nothing was deleted.',
    ['guardRefused', 'nothingDeleted'],
  ],
  [
    'The journal of this emptying is not on this machine. Nothing was brought back.',
    ['journalGone', 'nothingBack'],
  ],
  [
    'Backup was cancelled before it finished. Nothing was saved — run it again to take a ' +
      'complete snapshot.',
    ['backupCancelled'],
  ],
  ['The backup could not be written to disk: EACCES: permission denied', ['backupNotWritten']],
  [
    'The org stopped answering the read of Contact after 1,200 record(s), before it said the ' +
      'read was done: no snapshot was kept.',
    ['readCutShort'],
  ],
  ['Contact has no field Region__c the org can group records by.', ['noGroupField']],
  [
    'Acme UAT could not be reached as what it runs was read (ENOTFOUND), so the masking was not ' +
      'started. Nothing was written. Check the network, then try again.',
    ['orgUnreached'],
  ],
  ['the org could not be reached (ECONNRESET)', ['orgNotReached']],
  ['which fields its history tracks was not read: INSUFFICIENT_ACCESS', ['dataops.history.unread']],
  ['ContactHistory was not read: INVALID_TYPE', ['dataops.history.notRead']],
  ['its lines were not counted: QUERY_TIMEOUT', ['dataops.history.linesNotCounted']],
  ['its posts were not counted: QUERY_TIMEOUT', ['dataops.history.postsNotCounted']],
  ['PII Detector not available.', ['detectorMissing']],
  ['Invalid payload — orgId: Invalid input', ['invalidRequest']],
];

const SRC = path.join(__dirname, '../..');

/** What stands for a name or an id in a sentence. */
const HOLE = '\u0000';

/** The sources these refusals are written in, a sentence cut over several lines in one piece, its constants in their place. */
function sources(): string {
  const under = (dir: string, recursive: boolean): string[] =>
    readdirSync(path.join(SRC, dir), { recursive, encoding: 'utf8' }).map((f) => path.join(dir, f));
  const files = [
    ...under('modules/dataops', true),
    ...under('core', true),
    'modules/sync/settledJobs.ts',
    'modules/sync/unansweredCalls.ts',
    'modules/seed/articleRemoval.ts',
    'bridge/validatePayload.ts',
    ...under('bridge/handlers', false).filter((f) =>
      /^(?:DataOps|HandlerTypes|guardedRemoval|Checkpoint|piiScan)/.test(path.basename(f)),
    ),
  ].filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  const read = files.map((f) =>
    readFileSync(path.join(SRC, f), 'utf8')
      .replace(/\\(['"`])/g, '$1')
      .replace(/['"`]\s*\+\s*(?:\/\/.*\n\s*)*['"`]/g, ''),
  );
  const constants = new Map(
    read.flatMap((text) =>
      [...text.matchAll(/const ([A-Z][A-Z_]+) =\s*['"`](.*?)['"`];/gs)].map(
        ([, name, said]) => [name, said] as const,
      ),
    ),
  );
  const inPlace = (whole: string, name: string): string => constants.get(name) ?? whole;
  return read
    .map((text) =>
      text
        .replace(/\$\{([A-Z][A-Z_]+)\}/g, inPlace)
        .replace(/['"`] \+\s*([A-Z][A-Z_]+)(?: \+\s*['"`])?/g, inPlace)
        .replace(/\$\{([A-Z][A-Z_]+)\}/g, inPlace),
    )
    .join('\n');
}

/** What the handler of a restore does before its first write, as its source has it. */
function beforeRestoring(): string {
  const handler = readFileSync(path.join(SRC, 'bridge/handlers/DataOpsHandler.ts'), 'utf8');
  const from = handler.indexOf('private async handleRollback(');
  const to = handler.indexOf('sendOperationStarted(this.deps, rollbackOpId', from);
  expect(from).toBeGreaterThan(0);
  expect(to).toBeGreaterThan(from);
  return (
    handler
      .slice(from, to)
      .replace(/^\s*(?:\/\/|\/?\*).*$/gm, '')
      .replace(/\\(['"`])/g, '$1')
      .replace(/['"`]\s*\+\s*['"`]/g, '')
      // What goes to the log is not told to the page.
      .replace(/this\.deps\.log\([^;]*;/g, '')
  );
}

/** Each sentence it refuses the restore with in its own words, the names and ids left out. */
function restoreRefusals(): string[] {
  return [...beforeRestoring().matchAll(/(['`])((?:(?!\1).)*)\1/gs)]
    .map(([, , said]) => said.replace(/\$\{[^}]*\}/g, HOLE))
    .filter((said) => said.split(HOLE).join('').trim().split(/\s+/).length > 3);
}

/** Errors no act of the page ends with: another sentence is said in their place, or none asks for it. */
const NOT_OF_THE_PAGE: readonly string[] = [
  // Caught where they are thrown: a count or a copy then reads as not known.
  'a part of the copy is not on this machine',
  'out of time',
  'its snapshot could not be read again',
  'the run was stopped first',
  'the run had sent the ',
  // Handed to what counts the people not read, which keeps its code.
  'The user does not see the first or the last name.',
  // An object no one could describe: its records are then read for their names, and told as not read.
  `${HOLE} was not described.`,
  // The org's clock then reads as not told, and the records are read again before each write.
  'The run may send no request more.',
  `the statuses of ${HOLE} could not be read`,
  'A checkpoint keeps at most ',
  'Not sent: the journal could not be written ',
  // What the page never asks for.
  'A staleness threshold is a whole number of days',
  'An emptying acts on the simulation it was confirmed on',
  `No field of ${HOLE} was named for the snapshot`,
  'Not an object name',
  "Not a preview's id",
  'Not a set id',
  'Not a record id',
  'Not a slice size',
  'Not a statement a cleanup holds to a condition',
  // Of the code to itself, and of a pipeline.
  'The inventory of the copies reads a store, and writes none.',
  'an estimate sends no job',
  'The masking run ended without a result.',
];

/** The handlers that answer the page. */
const HANDLERS = readdirSync(path.join(SRC, 'bridge/handlers'))
  .filter((f) => /^(?:DataOps|piiScan|backupExport)\w*\.ts$/.test(f))
  .map((f) => path.join('bridge/handlers', f));

/** Each sentence of an error the page's modules and handlers make, the names and ids left out. */
function thrown(): string[] {
  const modules = readdirSync(path.join(SRC, 'modules/dataops'), {
    recursive: true,
    encoding: 'utf8',
  })
    .filter((f) => f.endsWith('.ts') && !/\.(?:test|fixtures)\.ts$/.test(f))
    .map((f) => path.join('modules/dataops', f));
  return [...modules, ...HANDLERS].flatMap((f) => {
    const text = readFileSync(path.join(SRC, f), 'utf8')
      .replace(/\\(['"`])/g, '$1')
      .replace(/\$\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}/g, HOLE)
      .replace(/['"`]\s*\+\s*(?:\/\/.*\n\s*)*['"`]/g, '');
    return [...text.matchAll(/new Error\(\s*['"`](.*?)['"`]\s*(?:,|\))/gs)].map(([, said]) => said);
  });
}

/** As the page reads it: by its own words, then by those of a call the org may still be running. */
const wordsOf = (text: string) =>
  dataOpsRefusalWords(text) ?? emptyingRefusalWords(text) ?? restoreHeldWords(text);
const words = (text: string): string[] | undefined => keysOf(wordsOf(text));

/** The keys of a refusal, those of the lists it holds among them. */
const everyKey = (said: readonly SyncNoteWords[]): string[] =>
  said.flatMap(({ key, params }) => [
    key,
    ...Object.values(params).flatMap((held) => (typeof held === 'object' ? everyKey(held) : [])),
  ]);

/** What a sentence of what a backup holds of an object holds. */
const held = (object: string, rows: string, of?: string | number): Record<string, unknown> => ({
  object,
  held: rows,
  ...(of === undefined ? {} : { of }),
});

describe('what the DataOps page is refused, as the page is told it', () => {
  it.each(WRITTEN)('recognizes %s', async (_what, write, keys) => {
    const said = await write();
    expect(said).not.toBe('');
    expect(words(said)).toEqual(keys);
  });

  it.each(IN_PLACE)('recognizes %s', (said, keys, pieces) => {
    expect(words(said)).toEqual(keys);
    const written = sources();
    for (const piece of pieces) {
      expect(said).toContain(piece);
      expect(written).toContain(piece);
    }
  });

  it.each(SAMPLES)('recognizes %s', (said, keys) => {
    expect(words(said)).toEqual(keys);
  });

  it('recognizes what a backup holds of each object it is short of', () => {
    const said = shortfallSentence([
      { objectApiName: 'Contact', held: 450, of: 1200, why: 'not_found' },
      { objectApiName: 'Lead', held: 0, why: 'not_reached' },
      { objectApiName: 'Case', held: 5000, of: 12345, why: 'cap' },
      { objectApiName: 'Task', held: 5000, why: 'cap' },
      { objectApiName: 'Order', held: 200, of: 800, why: 'failure' },
      { objectApiName: 'Event', held: 200, why: 'failure' },
    ]);
    expect(backupShortWords(said)).toEqual([
      { key: 'common.restoreEnded.shortNotFound', params: held('Contact', '450', '1200') },
      { key: 'common.restoreEnded.shortNotReached', params: { object: 'Lead' } },
      { key: 'common.restoreEnded.shortCap', params: held('Case', '5000', '12345') },
      { key: 'common.restoreEnded.shortCapUncounted', params: held('Task', '5000') },
      { key: 'common.restoreEnded.shortFailure', params: held('Order', '200', '800') },
      { key: 'common.restoreEnded.shortFailureUncounted', params: held('Event', '200') },
    ]);
    expect(backupShortWords('INVALID_FIELD: No such column, on Contact')).toBeUndefined();
  });

  it('takes no sentence for part of a name or a folder the one before it holds', async () => {
    const written = await Promise.all(WRITTEN.map(([, write]) => write()));
    const sentences = [...written, ...IN_PLACE.map(([said]) => said), ...SAMPLES.map(([s]) => s)];
    const ranOver = sentences
      .flatMap((said) => wordsOf(said) ?? [])
      .flatMap(({ key, params }) =>
        Object.entries(params)
          // The words of the org are whole, whatever they hold.
          .filter(([name, held]) => name !== 'why' && /\. [A-Z]/.test(String(held)))
          .map(([name, held]) => `${key} ${name}: ${String(held)}`),
      );
    expect(ranOver).toEqual([]);
  });

  it('has words for every sentence a restore is refused with before it writes', () => {
    const refusals = restoreRefusals();
    // Read from the handler: the count falls to none if it is written another way.
    expect(refusals.length).toBeGreaterThan(5);
    const known = dataOpsRefusalWordings().map(({ said }) => said.replace(/\{\{\w+\}\}/g, HOLE));
    const unworded = refusals.filter(
      (refusal) =>
        !known.some((said) => refusal.split(HOLE).every((piece) => said.includes(piece))),
    );
    expect(unworded).toEqual([]);
  });

  it('has words for every error its modules end an act with', () => {
    const errors = thrown();
    // Read from the sources: the count falls if they are written another way.
    expect(errors.length).toBeGreaterThan(30);
    const known = [...dataOpsRefusalWordings(), ...emptyingRefusalWordings()].map(({ said }) =>
      said.replace(/\{\{\w+\??(?::\w+)?\}\}|\[[^\]]*\]/g, HOLE),
    );
    const unworded = errors.filter(
      (error) =>
        !NOT_OF_THE_PAGE.some((said) => error.startsWith(said)) &&
        !error
          .split(HOLE)
          // What a hole ends, or a sentence after it begins on.
          .map((piece) => piece.replace(/^[.:]? /, '').trim())
          .filter((piece) => piece.length > 3)
          .every((piece) => known.some((said) => said.includes(piece))),
    );
    expect(unworded.map((error) => error.replaceAll(HOLE, '…'))).toEqual([]);
  });

  it('is refused a restore by no other part than those read above', () => {
    // Their sentences are not in the handler: one more is to be written there too.
    const asked = [...beforeRestoring().matchAll(/refuseBeforeWrite\(([\w.]+),/g)];
    expect(asked.map(([, code]) => code)).toEqual([
      'RESTORE_RUN_UNREAD',
      'RESTORE_CALL_UNDERWAY',
      'gateRefused.code',
      'holding.refused.code',
    ]);
  });

  it('knows no sentence that nothing writes', async () => {
    const met = new Set<string>();
    for (const [, write] of WRITTEN) {
      for (const key of everyKey(wordsOf(await write()) ?? [])) met.add(key);
    }
    for (const [said] of IN_PLACE) for (const key of everyKey(wordsOf(said) ?? [])) met.add(key);
    const written = sources();
    const unwritten = [...dataOpsRefusalWordings(), ...emptyingRefusalWordings()].filter(
      ({ keys, said }) =>
        !keys.every((key) => met.has(key)) &&
        said
          .split(/\{\{\w+\??(?::\w+)?\}\}|\[[^\]]*\]/)
          .some((piece) => piece.trim().length > 3 && !written.includes(piece.replace(/\.$/, ''))),
    );
    expect(unwritten.map(({ said }) => said)).toEqual([]);
  });
});
