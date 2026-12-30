import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  graphEdge,
  graphNode,
  graphOf,
  idField,
  keptTargetOrg,
  lookupField,
  textField,
} from '../../test/keptTargetOrg.js';
import { shortWaits } from '../../test/droppingOrg.js';
import { CallsOut, callsOutIn, type CallOut } from '../sync/callsOut.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import { UpdatesSentRead } from './updatesSent.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The updates a clone sends after its inserts are calls as its inserts are:
 * killed during one, a rewind of the target asked right after waits for the
 * org to be done with it, and reads the note kept of it while it is out.
 */

const TARGET = '00D000000000002AAA';
const ACCOUNT = '001000000000001AAA';

/** An account, with a contact that reports to another, or an activated order. */
function orgOf(child: 'Contact' | 'Order') {
  const rows =
    child === 'Contact'
      ? [
          { Id: '003000000000001AAA', LastName: 'Report', ReportsToId: '003000000000002AAA' },
          { Id: '003000000000002AAA', LastName: 'Boss', ReportsToId: null },
        ]
      : [{ Id: '801000000000001AAA', Name: 'Order', Status: 'Activated' }];
  return keptTargetOrg(
    {
      Account: [idField, textField('Name')],
      [child]: [
        idField,
        textField(child === 'Contact' ? 'LastName' : 'Name'),
        lookupField('AccountId', 'Account'),
        child === 'Contact'
          ? lookupField('ReportsToId', 'Contact')
          : textField('Status', { nillable: false }),
      ],
    },
    {
      Account: [{ Id: ACCOUNT, Name: 'Example' }],
      [child]: rows.map((row) => ({ ...row, AccountId: ACCOUNT })),
    },
  );
}

describe('ForgeExecutor, the calls it notes while they are out', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['the lookups set once every record is in', 'Contact'],
    ['the statuses given back', 'Order'],
  ] as const)('notes the update of %s, for a rewind of the org', async (_what, child) => {
    const org = orgOf(child);
    const store = ForgeRunStore.open(memoryRunFile());
    store.noteCalls(new CallsOut({ orgId: TARGET, runId: 'journal', by: 'clone' }));
    const seen: CallOut[][] = [];
    const deps = {
      ...org.deps,
      updateRecords: async (...args: Parameters<typeof org.deps.updateRecords>) => {
        seen.push(callsOutIn(TARGET));
        return org.deps.updateRecords(...args);
      },
    };

    const summary = await new ForgeExecutor(deps).execute(
      graphOf([graphNode('Account', 0), graphNode(child, 1)], [graphEdge('Account', child)]),
      'src',
      'tgt',
      () => undefined,
      { rootRecordId: ACCOUNT, rootObjectApiName: 'Account', stream: { store } },
    );

    expect(summary.errors).toEqual([]);
    expect(seen).toEqual([
      [expect.objectContaining({ by: 'clone', doing: 'update', objectApiName: child, rows: 1 })],
    ]);
    expect(callsOutIn(TARGET)).toEqual([]);
  });

  it.each([
    ['answered', false],
    ['whose answer is lost', true],
  ])(
    'keeps the lookups it sets in its journal before they go, for its removal, %s',
    async (_what, lost) => {
      vi.stubGlobal('setTimeout', shortWaits());
      const org = orgOf('Contact');
      const file = memoryRunFile();
      const store = ForgeRunStore.open(file);
      const asSent: unknown[] = [];
      const deps = {
        ...org.deps,
        updateRecords: async (...args: Parameters<typeof org.deps.updateRecords>) => {
          asSent.push(readUpdates(file.text()).updatesSent);
          const answer = await org.deps.updateRecords(...args);
          if (!lost) return answer;
          throw Object.assign(new Error('The answer is unknown'), { code: 'ETIMEDOUT' });
        },
      };

      await new ForgeExecutor(deps).execute(
        graphOf(
          [graphNode('Account', 0), graphNode('Contact', 1)],
          [graphEdge('Account', 'Contact')],
        ),
        'src',
        'tgt',
        () => undefined,
        { rootRecordId: ACCOUNT, rootObjectApiName: 'Account', stream: { store } },
      );

      const update = [
        expect.objectContaining({
          objectApiName: 'Contact',
          rows: [{ fields: ['ReportsToId'], records: [[expect.any(String), expect.any(String)]] }],
        }),
      ];
      expect(asSent[0]).toEqual(update);
      expect(readUpdates(file.text()).updatesSent).toEqual(lost ? update : undefined);
    },
  );
});

/** The updates the journal `text` keeps no answer of. */
function readUpdates(text: string): UpdatesSentRead['unanswered'] {
  const read = new UpdatesSentRead();
  for (const line of text.split('\n')) read.take(line);
  return read.unanswered;
}
