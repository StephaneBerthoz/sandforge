import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});
// What runs on the target's own side is not what these tests are about.
vi.mock('./sandforge-clone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({
    read: async () => ({
      objectsRead: [],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  }),
}));

import { callsOutIn, type CallOut } from '../src/modules/sync/callsOut.js';
import { countingConnection, largeOrg } from '../src/test/largeOrg';
import { limitTriggerOrg } from '../src/test/limitTriggerOrg';
import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-autopilot';

const TARGET_ORG = '00D000000000001AAA';

/**
 * A source of accounts and their contacts, and a target whose connection
 * breaks during the insert of the contacts: what was noted out as each insert
 * was sent.
 */
function orgs(): Array<{ objectApiName: string; noted: CallOut[] }> {
  const org = largeOrg({ customObjects: 0 });
  const source = countingConnection(org);
  const target = countingConnection(org);
  const written = limitTriggerOrg({ above: 200 });
  const sent: ReturnType<typeof orgs> = [];
  const request = async () => ({
    DataStorageMB: { Max: 200, Remaining: 150 },
    DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
    SingleEmail: { Max: 15, Remaining: 15 },
  });
  const targetConn = {
    ...target.conn,
    query: async (soql: string) =>
      soql.includes('FROM Organization')
        ? { records: [{ Id: TARGET_ORG, IsSandbox: true }], totalSize: 1, done: true as const }
        : target.conn.query(soql),
    request,
    sobject: (name: string) => {
      const { create, update } = written.connection.sobject(name);
      return {
        ...target.conn.sobject(name),
        update,
        create: async (...rows: Parameters<typeof create>) => {
          sent.push({ objectApiName: name, noted: callsOutIn(TARGET_ORG) });
          if (name === 'Contact') throw new Error('socket hang up');
          return create(...rows);
        },
      };
    },
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    ({ alias }) => (alias === 'SRC' ? { ...source.conn, request } : targetConn) as never,
  );
  return sent;
}

describe('sandforge-autopilot — the calls of a run, for a rewind of its target', () => {
  beforeEach(() => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it('are noted while they are out, and the one no answer came of is kept', async () => {
    const sent = orgs();
    const flags = '--source SRC --target TGT --object Contact --compliance none --json';

    await main(['node', 'sandforge-autopilot.ts', ...flags.split(' ')]);

    const call = (objectApiName: string): CallOut =>
      expect.objectContaining({ by: 'autopilot', doing: 'insert', objectApiName }) as CallOut;
    expect(sent.map(({ objectApiName }) => objectApiName)).toEqual(['Account', 'Contact']);
    expect(sent.map(({ noted }) => noted)).toEqual([[call('Account')], [call('Contact')]]);
    expect(callsOutIn(TARGET_ORG)).toEqual([call('Contact')]);
  });
});
