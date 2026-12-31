import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ForgeExecutionResult } from '@sandforge/shared';
import type { Connection } from 'jsforce';
import { fingerprintFields, rowFingerprint } from './ForgeInFlight.js';
import { nodeRunJournal, type ForgeRunJournal } from './ForgeRunJournal.js';
import type { RunsDuring } from './runsBesideCalls.js';
import { withCallsFound } from './withCallsFound.js';

const JOURNAL_ID = 'forge-run';
const USER = '005000000000001AAA';
const ACCOUNT = { source: '001000000000001AAA', target: '001000000000901AAA' };
const CONTACT = { source: '003000000000001AAA', target: '003000000000901AAA' };
const SENT = { LastName: 'Marked', Email: 'marked@example.com.invalid' };

/** No other run of this machine beside the calls. */
const alone: RunsDuring = async () => [];

describe('withCallsFound', () => {
  let dir: string;
  let journal: ForgeRunJournal;
  let path: string;
  /** The contacts the run's user created in the target since the call went. */
  let held: Array<Record<string, unknown>>;
  const connect = vi.fn(
    async () =>
      ({
        query: async () => ({ records: held, done: true, totalSize: held.length }),
        identity: async () => ({ user_id: USER }),
        soap: { getServerTimestamp: async () => ({ timestamp: new Date().toISOString() }) },
        describe: async () => ({ fields: [{ name: 'LastName', type: 'string' }] }),
      }) as unknown as Connection,
  );

  /** The run's entry in the history: the account it wrote, its contact's call left without an answer. */
  const entry = {
    forgeId: 'forge-1',
    journalId: JOURNAL_ID,
    journalPart: 0,
    idRemapTable: { [ACCOUNT.source]: ACCOUNT.target },
    idRemapExisting: [],
    idRemapCreated: [{ objectApiName: 'Account', sourceIds: [ACCOUNT.source] }],
    idRemapCount: 1,
  } as unknown as ForgeExecutionResult;

  /** Keep the journal of a run whose last part `forgeId` was, its contact's call open or `answered`. */
  function keep(forgeId = 'forge-1', answered = false): void {
    const at = '2026-10-20T10:00:00.000Z';
    const fields = fingerprintFields([SENT]);
    const lines = [
      { run: { journalId: JOURNAL_ID, targetOrgId: '00D000000000001AAA', startedAt: at } },
      { part: { n: 0, startedAt: at } },
      ['q', at, 0],
      ['c', ACCOUNT.source, ACCOUNT.target, 'Account'],
      [
        'x',
        '0.1',
        'Contact',
        at,
        fields,
        [[CONTACT.source, rowFingerprint(SENT, fields, undefined)]],
        [],
      ],
      ...(answered ? [['a', '0.1']] : []),
    ];
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(''), 'utf8');
    const end = { end: { status: 'cancelled', forgeId, at } };
    writeFileSync(path.replace(/\.ndjson$/, '.end.json'), `${JSON.stringify(end)}\n`, 'utf8');
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-calls-found-'));
    journal = nodeRunJournal(dir);
    path = journal.pathOf(JOURNAL_ID);
    held = [{ Id: CONTACT.target, CreatedDate: '2026-10-20T10:00:01.000Z', ...SENT }];
    connect.mockClear();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['holds its ids', {}],
    ['keeps them in its journal', { remapInJournal: true, idRemapTable: {}, idRemapCreated: [] }],
  ])(
    'gives an entry that %s the record the target holds of the call, and writes none of it',
    async (_what, more) => {
      keep();
      const text = readFileSync(path, 'utf8');

      const run = await withCallsFound({ ...entry, ...more } as never, journal, connect, alone);

      expect(run.idRemapTable).toEqual({
        [ACCOUNT.source]: ACCOUNT.target,
        [CONTACT.source]: CONTACT.target,
      });
      expect(run.idRemapCreated).toEqual([
        { objectApiName: 'Account', sourceIds: [ACCOUNT.source] },
        { objectApiName: 'Contact', sourceIds: [CONTACT.source] },
      ]);
      expect(run.remapInJournal).toBeUndefined();
      expect(readFileSync(path, 'utf8')).toBe(text);
      expect(journal.callsInFlight(JOURNAL_ID)).toBe(1);
    },
  );

  it.each<[string, Partial<ForgeExecutionResult>]>([
    ['holds its ids', {}],
    ['counts them, but for what its journal could not take', { remapInJournal: true }],
  ])(
    'takes an entry that %s at its word for the call, where the target changed the record it created',
    async (_what, more) => {
      keep();
      held = [{ Id: CONTACT.target, ...SENT, LastName: 'Changed' }];
      const linked = { source: '001000000000002AAA', target: '001000000000902AAA' };
      const named = {
        ...entry,
        ...more,
        idRemapTable: {
          ...(more.remapInJournal ? {} : entry.idRemapTable),
          [linked.source]: linked.target,
          [CONTACT.source]: CONTACT.target,
        },
        idRemapExisting: [linked.source],
        idRemapCreated: [
          ...(more.remapInJournal ? [] : entry.idRemapCreated!),
          { objectApiName: 'Contact', sourceIds: [CONTACT.source] },
        ],
      } as ForgeExecutionResult;

      const run = await withCallsFound(named, journal, connect, alone);

      expect(run.remapInJournal).toBeUndefined();
      expect(run.idRemapTable).toEqual({
        [ACCOUNT.source]: ACCOUNT.target,
        [linked.source]: linked.target,
        [CONTACT.source]: CONTACT.target,
      });
      expect(run.idRemapExisting).toEqual([linked.source]);
      expect(run.idRemapCreated).toEqual([
        { objectApiName: 'Account', sourceIds: [ACCOUNT.source] },
        { objectApiName: 'Contact', sourceIds: [CONTACT.source] },
      ]);
    },
  );

  it('gives the entry as it is when the target holds nothing sure of the call', async () => {
    keep();
    held.push({ Id: '003000000000902AAA', ...SENT });

    expect(await withCallsFound(entry, journal, connect, alone)).toBe(entry);
  });

  it('gives the entry as it is while another run of this machine may have written the record', async () => {
    keep();
    const named: RunsDuring = async () => [{ ids: [CONTACT.target] }];
    const untold: RunsDuring = async ({ from, to }) => [{ ids: [], idsUntold: true, from, to }];

    expect(await withCallsFound(entry, journal, connect, named)).toBe(entry);
    expect(await withCallsFound(entry, journal, connect, untold)).toBe(entry);
  });

  it.each<[string, Partial<ForgeExecutionResult>, () => void]>([
    ['whose calls were all answered', {}, () => keep('forge-1', true)],
    ['a removal took already', { undo: { removedAt: 'then' } as never }, () => keep()],
    ['another part of the run came after', {}, () => keep('forge-2')],
    ['whose journal is gone', {}, () => {}],
    ['that names no journal', { journalId: undefined }, () => keep()],
    ['recorded before runs kept what they created', { idRemapCreated: undefined }, () => keep()],
  ])('reaches no org for a run %s', async (_what, more, kept) => {
    kept();
    const run = { ...entry, ...more };

    expect(await withCallsFound(run, journal, connect, alone)).toBe(run);
    expect(connect).not.toHaveBeenCalled();
  });

  it('reaches no org without a journal, nor for one that cannot be read', async () => {
    keep();
    vi.spyOn(journal, 'callsInFlight').mockImplementation(() => {
      throw new Error('EACCES');
    });

    expect(await withCallsFound(entry, undefined, connect, alone)).toBe(entry);
    expect(await withCallsFound(entry, journal, connect, alone)).toBe(entry);
    expect(connect).not.toHaveBeenCalled();
  });

  it('says why when the target cannot be read for the call, as its removal is refused then', async () => {
    keep();
    connect.mockRejectedValueOnce(new Error('ECONNREFUSED'));

    await expect(withCallsFound(entry, journal, connect, alone)).rejects.toThrow('ECONNREFUSED');
  });
});
