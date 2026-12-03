import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  auditCliRun,
  auditSyncRun,
  commandLineSurface,
  setCommandLineSurface,
  shareCommandLineRuns,
} from './auditTrail.js';
import { fileConfigStore } from './fileConfigStore.js';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';
import { emptyCounts, recordWriteRun, type WriteRun } from '../src/modules/audit/auditTrail.js';
import { diskAuditTrail, sharedSurfaceOf } from '../src/modules/audit/diskAuditTrail.js';

const TARGET = '00D000000000001AAA';
const SOURCE = '00D000000000002AAA';

const run = (over: Partial<WriteRun> = {}): WriteRun => ({
  action: 'seed_execute',
  module: 'seed',
  operationId: 'run-1',
  orgId: TARGET,
  outcome: 'success',
  objects: [{ ...emptyCounts('Contact'), created: 9 }],
  ...over,
});

const saved = { ...process.env };
const made: string[] = [];

/** A journal folder of the test's own, as `SANDFORGE_JOURNAL_DIR` names it. */
function journal(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-cli-audit-'));
  made.push(dir);
  process.env['SANDFORGE_JOURNAL_DIR'] = dir;
  return dir;
}

/** What the trail of `dir` holds. */
const trailOf = (dir: string) => diskAuditTrail(join(dir, 'audit'), () => undefined).read();

afterEach(() => {
  process.env = { ...saved };
  setCommandLineSurface(undefined);
  vi.restoreAllMocks();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('auditCliRun', () => {
  it("adds a run's entry to this machine's trail, naming the orgs by alias and the user by a hash", () => {
    const dir = journal();
    auditCliRun(run({ source: { origin: 'org', orgId: SOURCE } }), {
      target: { alias: 'target-sandbox', username: 'someone@example.test' },
      source: { alias: 'source-uat', username: 'someone@example.test' },
    });

    const [entry] = trailOf(dir);
    expect(entry).toMatchObject({
      action: 'seed_execute',
      module: 'seed',
      orgId: TARGET,
      orgAlias: 'target-sandbox',
      sourceOrgAlias: 'source-uat',
      outcome: 'success',
      surface: 'cli',
      objects: [{ objectApiName: 'Contact', created: 9 }],
    });
    expect(entry?.userId).toMatch(/^sha256:[0-9a-f]{12}$/);
    expect(JSON.stringify(entry)).not.toContain('someone@example.test');
  });

  it('finds an org of a map by its id given in fifteen letters or eighteen', () => {
    const dir = journal();
    auditCliRun(
      run({ orgId: TARGET.slice(0, 15) }),
      new Map([[TARGET, { alias: 'target-sandbox', username: 'u@example.test' }]]),
    );

    expect(trailOf(dir)[0]?.orgAlias).toBe('target-sandbox');
  });

  it('says on stderr a trail it cannot write, and does not throw', () => {
    const dir = journal();
    writeFileSync(join(dir, 'audit'), '');
    const said: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      said.push(chunk);
      return true;
    }) as never);

    expect(() => auditCliRun(run())).not.toThrow();
    expect(said.join('')).toMatch(/could not be added to this machine's audit trail/);
  });
});

describe('auditSyncRun', () => {
  const target = { alias: 'target-sandbox', username: 'u@example.test' };

  it('records a Sync run stopped before it wrote under the code of a cancel, as the panel does: it named no reason', () => {
    const dir = journal();
    auditSyncRun(
      'sync-1',
      TARGET,
      { status: 'partial', cancelled: true, objectResults: [] },
      target,
    );

    expect(trailOf(dir).map((e) => [e.action, e.outcome, e.details['code']])).toEqual([
      ['sync_execute', 'stopped', 'RUN_CANCELLED'],
    ]);
  });

  it('records one that ended with no code', () => {
    const dir = journal();
    auditSyncRun('sync-2', TARGET, { status: 'success', objectResults: [] }, target);

    expect(trailOf(dir)[0]?.details).toEqual({});
  });
});

describe('commandLineSurface', () => {
  it('is a command line, a tool of the MCP server when the server relays the script, or what the process set', () => {
    delete process.env[RELAYED_BY_VARIABLE];
    expect(commandLineSurface()).toBe('cli');
    process.env[RELAYED_BY_VARIABLE] = 'sandforge env apply';
    expect(commandLineSurface()).toBe('cli');
    process.env[RELAYED_BY_VARIABLE] = 'sandforge mcp clone_org';
    expect(commandLineSurface()).toBe('mcp');
    process.env[RELAYED_BY_VARIABLE] = 'sandforge env apply, relayed by sandforge mcp';
    expect(commandLineSurface()).toBe('mcp');
    setCommandLineSurface('pipeline');
    expect(commandLineSurface()).toBe('pipeline');
  });
});

describe('a command line’s store', () => {
  it('has the runs a handler records into it added to the trail on disk, as started from this process', () => {
    const dir = journal();
    const store = fileConfigStore(join(dir, 'configStore.json'));
    setCommandLineSurface('pipeline');

    recordWriteRun(
      {
        configStore: store,
        orgManager: { getOrg: () => ({ alias: 'target-sandbox', username: 'u@example.test' }) },
        log: () => undefined,
      },
      run({ action: 'frozen_load', module: 'frozen' }),
    );

    expect(trailOf(dir).map((e) => [e.action, e.surface, e.orgAlias])).toEqual([
      ['frozen_load', 'pipeline', 'target-sandbox'],
    ]);
  });

  it('is shared only when made so', () => {
    const store = {};
    expect(sharedSurfaceOf(store)).toBeUndefined();
    shareCommandLineRuns(store);
    expect(sharedSurfaceOf(store)).toBe('cli');
  });
});
