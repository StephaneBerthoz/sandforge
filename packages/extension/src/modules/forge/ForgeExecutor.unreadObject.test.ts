import { describe, expect, it, vi } from 'vitest';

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

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The network goes as an object is read, and comes back for the ones after
 * it. The run went on without that object, and ended with nothing for a run
 * that takes it up to do: its rows were neither written nor owed.
 */

const ACCOUNT = '001000000000001AAA';
const CONTACT = '003000000000001AAA';

function threeObjects() {
  return keptTargetOrg(
    {
      Account: [idField, textField('Name')],
      Contact: [idField, textField('LastName'), lookupField('AccountId', 'Account')],
      Case: [idField, textField('Subject'), lookupField('AccountId', 'Account')],
    },
    {
      Account: [{ Id: ACCOUNT, Name: 'Acme' }],
      Contact: [{ Id: CONTACT, LastName: 'Key', AccountId: ACCOUNT }],
      Case: [{ Id: '500000000000001AAA', Subject: 'One', AccountId: ACCOUNT }],
    },
  );
}

type Org = ReturnType<typeof threeObjects>;

const graph = () =>
  graphOf(
    [graphNode('Account', 0), graphNode('Contact', 1), graphNode('Case', 1)],
    [graphEdge('Account', 'Contact'), graphEdge('Account', 'Case')],
  );

async function run(org: Org, file: RunFile, options: ExecuteOptions, part: 'first' | 'takesUp') {
  const store = ForgeRunStore.open(file);
  if (part === 'takesUp') store.beginPart(new Date());
  return new ForgeExecutor(org.deps).execute(graph(), 'src', 'tgt', () => undefined, {
    ...options,
    stream: { store },
  });
}

/** The run whose reads of the contacts fail with `err`, then the one that takes it up. */
async function contactsUnread(options: ExecuteOptions, err: Error) {
  const org = threeObjects();
  const { queryRecords } = org.deps;
  org.deps.queryRecords = async (orgId, soql) => {
    if (/\bFROM Contact\b/.test(soql)) throw err;
    return queryRecords(orgId, soql);
  };
  const file = memoryRunFile();
  const first = await run(org, file, options, 'first');
  org.deps.queryRecords = queryRecords;
  return { org, file, first };
}

describe.each<readonly [string, ExecuteOptions]>([
  ['from a record', { rootRecordId: ACCOUNT, rootObjectApiName: 'Account' }],
  ['of whole tables', {}],
])('ForgeExecutor, a clone %s that could not read an object', (_, options) => {
  it('leaves the object the network broke the read of to the run that takes it up', async () => {
    const lost = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const { org, file, first } = await contactsUnread(options, lost);

    expect(first.cutShort).toEqual(['Contact']);
    expect(org.rowsOf('Contact')).toEqual([]);
    expect(org.rowsOf('Case')).toHaveLength(1);

    const second = await run(org, file, options, 'takesUp');
    expect(second.errors.filter(({ failedCount }) => failedCount > 0)).toEqual([]);
    expect(org.rowsOf('Contact')).toEqual([
      expect.objectContaining({ LastName: 'Key', AccountId: org.rowsOf('Account')[0]?.['Id'] }),
    ]);
    expect([org.rowsOf('Account'), org.rowsOf('Case')].map((rows) => rows.length)).toEqual([1, 1]);
  });

  it('leaves nothing to it of an object the org would not give', async () => {
    const refused = Object.assign(new Error("sObject type 'Contact' is not supported"), {
      errorCode: 'INVALID_TYPE',
    });
    const { first } = await contactsUnread(options, refused);

    expect(first.cutShort).toBeUndefined();
    expect(first.failedReads).toEqual(['Contact']);
  });
});
