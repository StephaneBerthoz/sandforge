import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});
// What the target runs, as the reader Forge's clone command reads it with
// would answer: nothing.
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

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-autopilot';
import { AutopilotOrchestrator } from '../src/modules/autopilot/AutopilotOrchestrator.js';
import { countingConnection, largeOrg } from '../src/test/largeOrg';
import { auditTrailFolderOf, diskAuditTrail } from '../src/modules/audit/diskAuditTrail.js';
import {
  noteStorageBegun,
  noteStorageSaid,
  storageWrittenDirOf,
  uncountedWritesOf,
} from '../src/modules/forge/storageWritten.js';

/** The target's own id, as its Organization record gives it. */
const ORG_ID = '00D000000000001AAA';
/** 2 KB a record, as the gate sizes a lead. */
const bytesOf = (_object: string, rows: number): number => rows * 2 * 1024;

/** The command line, after the script's own two words. */
const argv = (...rest: string[]) => [
  'node',
  'sandforge-autopilot.ts',
  '--source',
  'SRC',
  '--target',
  'TGT',
  ...rest,
];

/**
 * A source and a sandbox target over the same large org, the target with
 * 150 MB of data storage left of 200; `onCreate` is told of each write.
 */
function orgs(onCreate: () => void = () => {}) {
  const org = largeOrg();
  const source = countingConnection(org);
  const target = countingConnection(org);
  const conn = {
    ...target.conn,
    query: async (soql: string) =>
      soql.includes('FROM Organization')
        ? { records: [{ Id: ORG_ID, IsSandbox: true }], totalSize: 1, done: true as const }
        : target.conn.query(soql),
    request: async () => ({ DataStorageMB: { Max: 200, Remaining: 150 } }),
    sobject: (name: string) => ({
      ...target.conn.sobject(name),
      create: async (records: unknown[]) => {
        onCreate();
        return records.map((_, i) => ({ id: `new-${i}`, success: true, errors: [] }));
      },
    }),
  };
  // The org's id as `sf org display` gives it: what a plan-only run, which
  // does not ask the target what it is, reads the registry by.
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
    ...(alias === 'TGT' ? { orgId: ORG_ID } : {}),
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source.conn : conn) as never,
  );
}

/** The notes of the target's file, as the registry keeps them. */
function notesOfTheTarget(): Array<Record<string, unknown>> {
  return readFileSync(join(storageWrittenDirOf(), `${ORG_ID.slice(0, 15)}.ndjson`), 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('sandforge-autopilot — what a run is still writing, for the storage gates of its target', () => {
  let out: string[];

  beforeEach(() => {
    out = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it("adds its entry to this machine's audit trail, which Reports lists, and a plan alone adds none", async () => {
    // An Autopilot copy from a terminal left no entry anywhere: Reports and
    // Home said nothing of what it wrote.
    orgs();
    const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
    const before = trail().length;

    await main(argv('--object', 'Lead', '--plan-only'));
    const asked = Date.now();
    await main(argv('--object', 'Lead', '--json'));

    const added = trail().slice(before);
    expect(
      added.map((e) => [e.action, e.module, e.outcome, e.surface, e.orgId, e.orgAlias]),
    ).toEqual([['autopilot_execute', 'autopilot', 'success', 'cli', ORG_ID, 'TGT']]);
    expect(added[0]?.objects?.find((o) => o.objectApiName === 'Lead')?.created).toBeGreaterThan(0);
    expect(added[0]?.userId).toMatch(/^sha256:/);
    // When it began to write, for the sweep of a run it wrote beside.
    const began = Date.parse(String(added[0]?.details['startedAt']));
    expect(began).toBeGreaterThanOrEqual(asked);
    expect(began).toBeLessThanOrEqual(Date.parse(added[0]?.timestamp ?? ''));
  });

  it('records a run stopped before its first write as stopped, under the code of a cancel, and one stopped once it wrote as cancelled', async () => {
    // Both were recorded cancelled, which says the run wrote: the panel
    // records the first stopped, as the contract of the outcomes says.
    const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
    const executePlan = AutopilotOrchestrator.prototype.executePlan;
    const stopFirst = vi
      .spyOn(AutopilotOrchestrator.prototype, 'executePlan')
      .mockImplementation(function (
        this: AutopilotOrchestrator,
        ...given: Parameters<AutopilotOrchestrator['executePlan']>
      ) {
        process.emit('SIGINT');
        return executePlan.apply(this, given);
      });
    orgs();
    const before = trail().length;

    await main(argv('--object', 'Lead', '--json'));
    stopFirst.mockRestore();
    let stopped = false;
    orgs(() => {
      if (!stopped) process.emit('SIGINT');
      stopped = true;
    });
    await main(argv('--object', 'Lead', '--object', 'Obj004__c', '--json'));

    expect(
      trail()
        .slice(before)
        .map((e) => [e.outcome, e.details['code']]),
    ).toEqual([
      ['stopped', 'RUN_CANCELLED'],
      ['cancelled', undefined],
    ]);
  });

  it('notes before its first write what its gate let it through to write, under its run, and its end closes it', async () => {
    // Two runs into one org at once did not see each other: the second's
    // gate read the room the first was about to take. The command's note
    // was wired with no test of its own.
    let whileWriting: ReturnType<typeof uncountedWritesOf>;
    orgs(() => {
      whileWriting ??= uncountedWritesOf(ORG_ID, 150, bytesOf);
    });

    await main(argv('--object', 'Lead', '--json'));

    expect(whileWriting).toMatchObject({ runs: 1, writing: 1 });
    expect(whileWriting?.mb).toBeGreaterThan(0);
    const notes = notesOfTheTarget();
    const begun = notes.find((note) => note.begunMB !== undefined);
    expect(begun).toMatchObject({ run: expect.stringMatching(/^sandforge-autopilot-\d+$/) });
    expect(begun?.pid).toBe(process.pid);
    // With what its gate weighed a record of each object at, which its end
    // is weighed by: a plan of person accounts was taken off once ended as
    // one of any accounts.
    expect(begun?.rowBytes).toEqual(expect.objectContaining({ Lead: 2048 }));
    // Its end, under the same run, after it began: no longer still writing.
    const ended = notes.filter((note) => note.run === begun?.run && note.begunMB === undefined);
    expect(ended).toHaveLength(1);
    expect(notes.indexOf(ended[0] as Record<string, unknown>)).toBeGreaterThan(
      notes.indexOf(begun as Record<string, unknown>),
    );
    expect(uncountedWritesOf(ORG_ID, 150, bytesOf)).not.toHaveProperty('writing');
  });

  it('takes off, at its gate, what another run from this machine is still writing to the same org', async () => {
    orgs();
    noteStorageSaid(ORG_ID, 150);
    noteStorageBegun(ORG_ID, 'another-run', 3);

    await main(argv('--object', 'Lead', '--plan-only'));

    expect(out.join('')).toContain(
      'TGT: 150 MB left of 200 MB (about 3 MB of it taken by what a run from this machine is ' +
        'still writing to TGT, begun 1 minute(s) ago, which Salesforce has not counted yet)',
    );
  });
});
