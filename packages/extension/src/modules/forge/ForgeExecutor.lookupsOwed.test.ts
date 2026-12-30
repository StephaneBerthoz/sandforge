import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  graphEdge,
  graphNode,
  graphOf,
  idField,
  keptTargetOrg,
  lookupField,
  textField,
} from '../../test/keptTargetOrg.js';
import { ForgeExecutor, type ExecuteOptions } from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile, type RunFile } from './ForgeRunStore.js';
import { partialSummaryOf } from './interruptedRun.js';
import { finishedRunStatus } from './runResult.js';
import { lookupsOwedIn } from './stages/lookupsOwed.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The network goes between the insert of an account's contacts and the update
 * that gives the account its key contact, and does not come back in time. The
 * run said `0/1 resolved`, named no record, and its journal, which held the
 * lookup, was refused as one with nothing to take up.
 */

const ACCOUNT = '001000000000001AAA';
const CONTACT = '003000000000001AAA';
const OTHER = '003000000000099AAA';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  vi.setTimerTickMode('nextTimerAsync');
});
afterEach(() => void vi.useRealTimers());

/** An account whose key contact is one of its own, written after it, and a case of the contact. */
function pair() {
  return keptTargetOrg(
    {
      Account: [idField, textField('Name'), lookupField('Key_Contact__c', 'Contact')],
      Contact: [idField, textField('LastName'), lookupField('AccountId', 'Account')],
      Case: [idField, textField('Subject'), lookupField('ContactId', 'Contact')],
    },
    {
      Account: [{ Id: ACCOUNT, Name: 'Acme', Key_Contact__c: CONTACT }],
      Contact: [{ Id: CONTACT, LastName: 'Key', AccountId: ACCOUNT }],
      Case: [{ Id: '500000000000001AAA', Subject: 'One', ContactId: CONTACT }],
    },
  );
}

type Org = ReturnType<typeof pair>;

const graph = () =>
  graphOf(
    [graphNode('Account', 0), graphNode('Contact', 1), graphNode('Case', 2)],
    [graphEdge('Account', 'Contact'), graphEdge('Contact', 'Case')],
  );

/**
 * How each run reads its records, and the passes that send the lookup: from a
 * record, all of them first, and a pass after each object the account's
 * contact goes before; or whole tables, each as it is written, and one pass.
 */
const READS: ReadonlyArray<readonly [string, ExecuteOptions, number]> = [
  ['from a record', { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' }, 3],
  ['of whole tables', {}, 1],
];

const cut = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });

/** Run the clone against `org`, going on in the journal `file`. */
async function run(org: Org, file: RunFile, options: ExecuteOptions, part: 'first' | 'takesUp') {
  const store = ForgeRunStore.open(file);
  if (part === 'takesUp') store.beginPart(new Date());
  const said: string[] = [];
  const summary = await new ForgeExecutor(org.deps).execute(
    graph(),
    'src',
    'tgt',
    ({ message }) => said.push(message),
    { ...options, stream: { store } },
  );
  return { summary, said };
}

/**
 * A run no update of which has an answer; `applied`, the target having taken
 * them all the same. What it left, and its journal.
 */
async function updatesCut(options: ExecuteOptions, applied = false) {
  const org = pair();
  const { updateRecords } = org.deps;
  org.deps.updateRecords = async (...args) => {
    if (applied) await updateRecords(...args);
    throw cut();
  };
  const file = memoryRunFile();
  const first = await run(org, file, options, 'first');
  org.deps.updateRecords = updateRecords;
  org.sent.length = 0;
  return { org, file, first };
}

/** What stops a run part way, told of each call that writes. */
type Stop = (call: { op: 'insert' | 'update'; object: string; abort: () => void }) => void;
const stops: ReadonlyArray<readonly [string, Stop]> = [
  [
    'by the person as the network cuts the call',
    ({ op, abort }) => {
      if (op !== 'update') return;
      abort();
      throw cut();
    },
  ],
  [
    'by the person before the call goes',
    ({ op, object, abort }) => {
      if (op === 'insert' && object === 'Contact') abort();
    },
  ],
  [
    'its session over',
    ({ op }) => {
      if (op === 'update')
        throw Object.assign(new Error('Session expired'), { errorCode: 'INVALID_SESSION_ID' });
    },
  ],
];

const accountOf = (org: Org) => org.rowsOf('Account')[0] ?? {};
const contactOf = (org: Org) => org.rowsOf('Contact')[0]?.['Id'];

describe.each(READS)(
  'ForgeExecutor, a clone %s the network leaves short of a lookup',
  (_, options, passes) => {
    it('waits before each send, ends partial, and names the record, the lookup and why', async () => {
      const { org, first } = await updatesCut(options);

      expect(finishedRunStatus(first.summary)).toBe('partial');
      expect(first.summary.successCount).toBe(3);
      // The target answers every read: each pass waits for it again.
      const waits = first.said.filter((line) => line.startsWith('[waiting] Account: '));
      expect(waits).toHaveLength(3 * passes);
      const id = String(accountOf(org)['Id']);
      expect(first.summary.errors).toEqual([
        expect.objectContaining({
          objectApiName: '__pass2__',
          failedCount: 1,
          attemptedCount: 1,
          samples: [
            {
              recordSummary: `Account ${id}: Key_Contact__c not set`,
              messages: ['socket hang up'],
            },
          ],
          lookupsOwed: [
            { objectApiName: 'Account', field: 'Key_Contact__c', count: 1, recordIds: [id] },
          ],
        }),
      ]);
    });

    it.each(stops)('names it when the run is stopped %s, and is given it once', async (_, stop) => {
      const org = pair();
      const { insertRecords, updateRecords } = org.deps;
      const file = memoryRunFile();
      const executor = new ForgeExecutor({
        ...org.deps,
        insertRecords: async (at, object, rows) => {
          stop({ op: 'insert', object, abort: () => executor.abort() });
          return insertRecords(at, object, rows);
        },
        updateRecords: async (at, object, rows) => {
          stop({ op: 'update', object, abort: () => executor.abort() });
          return updateRecords(at, object, rows);
        },
      });

      const thrown: unknown = await executor
        .execute(graph(), 'src', 'tgt', () => {}, {
          ...options,
          stream: { store: ForgeRunStore.open(file) },
        })
        .catch((err: unknown) => err);

      const left = {
        objectApiName: 'Account',
        field: 'Key_Contact__c',
        count: 1,
        recordIds: [accountOf(org)['Id']],
      };
      expect(lookupsOwedIn(partialSummaryOf(thrown)?.errors)).toEqual([left]);
      org.sent.length = 0;
      const { summary } = await run(org, file, options, 'takesUp');
      expect(org.sent.filter(({ op }) => op === 'update')).toEqual([
        {
          op: 'update',
          objectApiName: 'Account',
          rows: [{ Id: accountOf(org)['Id'], Key_Contact__c: contactOf(org) }],
        },
      ]);
      expect(lookupsOwedIn(summary.errors)).toEqual([]);
    });

    it('is given it by the part that takes the run up, which writes nothing else', async () => {
      const { org, file } = await updatesCut(options);

      const { summary } = await run(org, file, options, 'takesUp');

      expect(org.sent).toEqual([
        {
          op: 'update',
          objectApiName: 'Account',
          rows: [{ Id: accountOf(org)['Id'], Key_Contact__c: contactOf(org) }],
        },
      ]);
      expect(summary.errors).toEqual([]);
      expect(finishedRunStatus(summary)).toBe('success');
    });

    it('is sent nothing by the part that takes it up when the target had set it', async () => {
      const { org, file } = await updatesCut(options, true);

      const { summary } = await run(org, file, options, 'takesUp');

      expect(org.sent).toEqual([]);
      expect(summary.errors).toEqual([]);
    });

    it('keeps the contact someone gave the account since, and says so', async () => {
      const { org, file } = await updatesCut(options);
      accountOf(org)['Key_Contact__c'] = OTHER;

      const { summary } = await run(org, file, options, 'takesUp');

      expect(org.sent).toEqual([]);
      expect(accountOf(org)['Key_Contact__c']).toBe(OTHER);
      expect(summary.errors).toEqual([
        expect.objectContaining({
          objectApiName: 'Account',
          stage: 'scope',
          failedCount: 0,
          samples: [
            {
              recordSummary: `${String(accountOf(org)['Id'])}: Key_Contact__c`,
              messages: ['Set to another record since the run left it empty: left as it is.'],
            },
          ],
        }),
      ]);
    });

    it('stays owed when the target will not say whether it is still empty', async () => {
      const { org, file } = await updatesCut(options);
      const { queryRecords } = org.deps;
      org.deps.queryRecords = async (at, soql) => {
        if (at === 'tgt' && soql.includes('Key_Contact__c')) throw cut();
        return queryRecords(at, soql);
      };

      const second = await run(org, file, options, 'takesUp');

      expect(org.sent).toEqual([]);
      expect(finishedRunStatus(second.summary)).not.toBe('success');
      expect(second.summary.errors).toEqual([
        expect.objectContaining({
          failedCount: 1,
          lookupsOwed: [expect.objectContaining({ field: 'Key_Contact__c', count: 1 })],
        }),
      ]);
      org.deps.queryRecords = queryRecords;
      await run(org, file, options, 'takesUp');
      expect(accountOf(org)['Key_Contact__c']).toBe(contactOf(org));
    });
  },
);

describe('ForgeExecutor, a lookup the network cut as its object was written', () => {
  it('is set before the run ends, once the target answers again', async () => {
    const org = pair();
    const { updateRecords } = org.deps;
    let calls = 0;
    org.deps.updateRecords = async (...args) => {
      calls++;
      if (calls <= 4) throw cut();
      return updateRecords(...args);
    };

    const { summary } = await run(org, memoryRunFile(), READS[0][1], 'first');

    expect(summary.errors).toEqual([]);
    expect(accountOf(org)['Key_Contact__c']).toBe(contactOf(org));
  });

  it('is left as someone set it before the target answered again, and said so', async () => {
    const org = pair();
    const { updateRecords } = org.deps;
    let calls = 0;
    org.deps.updateRecords = async (...args) => {
      calls++;
      if (calls === 4) accountOf(org)['Key_Contact__c'] = OTHER;
      if (calls <= 4) throw cut();
      return updateRecords(...args);
    };

    const { summary } = await run(org, memoryRunFile(), READS[0][1], 'first');

    expect(accountOf(org)['Key_Contact__c']).toBe(OTHER);
    expect(calls).toBe(4);
    expect(summary.errors).toEqual([
      expect.objectContaining({
        objectApiName: 'Account',
        stage: 'scope',
        samples: [
          {
            recordSummary: `${String(accountOf(org)['Id'])}: Key_Contact__c`,
            messages: ['Set to another record since the run left it empty: left as it is.'],
          },
        ],
      }),
    ]);
  });

  it('waits for the pass after the next object when the target does not say it is still empty', async () => {
    const org = pair();
    const { updateRecords, queryRecords } = org.deps;
    let [calls, unread] = [0, 0];
    org.deps.updateRecords = async (...args) => {
      calls++;
      if (calls <= 4) throw cut();
      return updateRecords(...args);
    };
    org.deps.queryRecords = async (at, soql) => {
      if (at === 'tgt' && calls === 4 && soql.includes('Key_Contact__c') && ++unread === 1) {
        throw cut();
      }
      return queryRecords(at, soql);
    };

    const { summary } = await run(org, memoryRunFile(), READS[0][1], 'first');

    expect(unread).toBeGreaterThan(1);
    expect(summary.errors).toEqual([]);
    expect(accountOf(org)['Key_Contact__c']).toBe(contactOf(org));
  });
});
