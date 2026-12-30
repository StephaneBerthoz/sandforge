/**
 * What the command line says of the lookups an earlier run of a saved
 * configuration left owed on records it created: the line of each object's
 * result, as the run's end prints it, and the dry run's, from its notes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { SyncConfig, SyncExecutionResult, SyncSimulationResult } from '@sandforge/shared';
import type { SyncOrchestratorDeps } from '../src/modules/sync/SyncOrchestrator.js';
import { OrgClock } from '../src/core/common/orgClock.js';
import { SyncRunLinks } from '../src/modules/sync/syncRowPreparation.js';
import { SYNC_RUNS_DIR, readRunFile } from '../src/modules/sync/SyncRunCreations.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));

/** What each run handed the engine, and what the engine does with it. */
const engine = vi.hoisted(() => ({
  run: undefined as
    | undefined
    | ((deps: SyncOrchestratorDeps, config: SyncConfig) => Promise<SyncExecutionResult>),
}));
vi.mock('../src/modules/sync/SyncOrchestrator.js', async (original) => ({
  ...(await original<typeof import('../src/modules/sync/SyncOrchestrator.js')>()),
  SyncOrchestrator: vi.fn(function (this: unknown, deps: SyncOrchestratorDeps) {
    return {
      execute: (config: SyncConfig) => {
        if (!engine.run) throw new Error('no engine run set');
        return engine.run(deps, config);
      },
    };
  }),
}));

import { makeConn } from './sfSession.js';
import { main, objectWrittenLines, simulationLines } from './sandforge-sync.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

describe('sync — the lookups an earlier run left owed', () => {
  it('says on an object’s result those set, those left as found, and those still lacking with why', () => {
    const lines = objectWrittenLines({
      lookupsFromEarlierRuns: {
        set: 2,
        held: 1,
        gone: 1,
        kept: [
          {
            records: 1,
            reason: 'unread',
            refusal: 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
          },
        ],
        fields: ['Primary_Contact__c'],
      },
    });

    expect(lines).toEqual([
      '2 record(s) an earlier run of this configuration left without Primary_Contact__c: set now.',
      '1 record(s) an earlier run of this configuration left without Primary_Contact__c held a ' +
        'value by now: left as it was.',
      '1 record(s) an earlier run of this configuration left without Primary_Contact__c were ' +
        'no longer in the target, or hidden from the user the run writes as: owed it no longer.',
      '1 record(s) an earlier run of this configuration left without Primary_Contact__c still ' +
        'lack it: it could not be read in the target (REQUEST_LIMIT_EXCEEDED: TotalRequests ' +
        'Limit exceeded.), so nothing was set; it stays owed until a run can read it.',
    ]);
    expect(objectWrittenLines({})).toEqual([]);
  });

  it('says in a dry run what a run would set, from the simulation’s notes', () => {
    const simulation: SyncSimulationResult = {
      configId: 'cfg',
      operationId: 'sim',
      direction: 'source_to_target',
      conflictStrategy: 'source_wins',
      duration: 0,
      timestamp: '2026-12-13T00:00:00.000Z',
      objects: [
        {
          objectApiName: 'Account',
          operation: 'insert',
          read: 3,
          insert: 0,
          update: 0,
          delete: 0,
          skipped: 3,
          refused: 0,
          conflicts: 0,
          conflictFields: [],
          alreadyCopied: 3,
          lookupsFromEarlierRuns: { set: 3, held: 0, kept: [], fields: ['Primary_Contact__c'] },
          notes: [
            '3 record(s) an earlier run of this configuration left without Primary_Contact__c: ' +
              'a run would set it.',
          ],
        },
      ],
    };

    expect(simulationLines(simulation)).toContain(
      '      3 record(s) an earlier run of this configuration left without Primary_Contact__c: ' +
        'a run would set it.',
    );
  });
});

describe('sync — an insert that sets the lookups an earlier run left owed', () => {
  const PRIMARY = 'Primary_Contact__c';
  const ACCOUNT = fakeId('001', 901);
  const argv = (...args: string[]): string[] => ['node', 'sandforge-sync.ts', ...args];
  /** Accounts and their contacts, inserted, as the panel saves such a configuration. */
  const SAVED = {
    id: 'cfg-owed',
    name: 'Accounts and their primary contacts',
    description: '',
    sourceOrgId: '00D000000000001AAA',
    targetOrgId: '00D000000000002AAA',
    direction: 'source_to_target',
    mode: 'full',
    objects: ['Account', 'Contact'].map((objectApiName, insertOrder) => ({
      objectApiName,
      operation: 'insert',
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      insertOrder,
    })),
    conflictStrategy: 'source_wins',
    enableRollback: false,
  };
  let dir: string;
  let file: string;
  let store: string;
  let updated: Array<Record<string, unknown>>;
  let lockOnce: boolean;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-sync-owed-cli-'));
    file = join(dir, 'accounts.json');
    store = join(dir, 'state');
    writeFileSync(file, JSON.stringify(SAVED));
    updated = [];
    lockOnce = false;
    vi.mocked(makeConn).mockReturnValue({
      query: vi.fn(async (soql: string) => {
        // What the update writes over, read before it goes: the lookup, empty.
        if (soql.startsWith(`SELECT Id, ${PRIMARY}`) || soql.includes(` ${PRIMARY} FROM Account`)) {
          return { records: [{ Id: ACCOUNT, [PRIMARY]: null }], totalSize: 1, done: true };
        }
        return {
          records: [{ Id: '00D000000000002AAA', IsSandbox: true }],
          totalSize: 1,
          done: true,
        };
      }),
      queryMore: vi.fn(),
      identity: vi.fn(async () => ({ user_id: fakeId('005', 1) })),
      sobject: vi.fn(() => ({
        describe: async () => ({
          name: 'Account',
          fields: [
            { name: 'Name', type: 'string', createable: true, updateable: true },
            {
              name: PRIMARY,
              type: 'reference',
              referenceTo: ['Contact'],
              createable: true,
              updateable: true,
              nillable: true,
            },
          ],
        }),
        update: async (batch: Array<Record<string, unknown>>) => {
          updated.push(...batch);
          // A row the target could not lock, the first time it is sent.
          if (lockOnce) {
            lockOnce = false;
            return batch.map(() => ({
              success: false,
              errors: [
                {
                  statusCode: 'UNABLE_TO_LOCK_ROW',
                  message: 'unable to obtain exclusive access to this record',
                },
              ],
            }));
          }
          return batch.map((row) => ({ id: row.Id, success: true, errors: [] }));
        },
      })),
    } as unknown as Connection);
    vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    engine.run = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (): Promise<void> =>
    main(
      argv('--config-file', file, '--store', store, '--source', 'SRC', '--target', 'TGT', '--json'),
    );

  it('keeps first the value it writes over, and names the record in its file, for --remove to give it back', async () => {
    const orgs = { sourceOrgId: 'SRC', targetOrgId: 'TGT' };
    // The first run, stopped before its pass: the account's pair kept with its debt.
    engine.run = async (deps, config) => {
      await deps.idMap?.record(config.id, orgs, 'Account', [[fakeId('001', 1), ACCOUNT]], false, [
        { target: ACCOUNT, field: PRIMARY, parent: fakeId('003', 1) },
      ]);
      return {
        configId: config.id,
        operationId: 'op-1',
        status: 'partial',
        objectResults: [],
        totalProcessed: 0,
        totalSuccess: 0,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 1,
        timestamp: new Date().toISOString(),
      };
    };
    await run().catch(() => undefined);
    // The next: it sets the lookup, through the writer the command line gives it.
    let runId: string | undefined;
    engine.run = async (deps, config) => {
      runId = deps.creations?.runId;
      await deps.dataSync.setLookups(
        { objectApiName: 'Account', batchSize: 200 },
        [{ id: ACCOUNT, field: PRIMARY, parent: fakeId('003', 1) }],
        new SyncRunLinks(new Map([[fakeId('003', 1).slice(0, 15), fakeId('003', 901)]])),
        false,
      );
      await deps.creations?.flush();
      return {
        configId: config.id,
        operationId: 'op-2',
        status: 'success',
        objectResults: [],
        totalProcessed: 0,
        totalSuccess: 0,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 1,
        timestamp: new Date().toISOString(),
      };
    };

    await run().catch(() => undefined);

    expect(updated).toEqual([{ Id: ACCOUNT, [PRIMARY]: fakeId('003', 901) }]);
    const journal = process.env['SANDFORGE_JOURNAL_DIR'] ?? '';
    const kept = readRunFile(
      readFileSync(join(journal, SYNC_RUNS_DIR, `${runId ?? ''}.ndjson`), 'utf8'),
    );
    expect(kept?.overwritten).toEqual([
      { objectApiName: 'Account', backup: expect.any(String), ids: [ACCOUNT] },
    ]);
  });

  it('names at its end the values someone set meanwhile in the records it wrote, in its lines and its summary', async () => {
    const valuesSetSince = [
      { objectApiName: 'Account', field: PRIMARY, count: 1, recordIds: [ACCOUNT] },
    ];
    const clocks: unknown[] = [];
    engine.run = async (deps, config) => {
      clocks.push(deps.targetClock);
      return {
        configId: config.id,
        operationId: 'op-1',
        status: 'success',
        objectResults: [],
        totalProcessed: 0,
        totalSuccess: 0,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 1,
        timestamp: new Date().toISOString(),
        valuesSetSince,
      };
    };
    const out = (): string =>
      vi
        .mocked(process.stdout.write)
        .mock.calls.map(([text]) => String(text))
        .join('');

    await run().catch(() => undefined);
    const json = out();
    await main(
      argv('--config-file', file, '--store', store, '--source', 'SRC', '--target', 'TGT'),
    ).catch(() => undefined);

    expect(JSON.parse(json)).toMatchObject({ result: { valuesSetSince } });
    expect(out().slice(json.length)).toContain(
      `left as it is: Account.${PRIMARY} on 1 record(s): ${ACCOUNT}`,
    );
    // What each value it gives its own records is held to: the target's time.
    expect(clocks).toEqual([expect.any(OrgClock), expect.any(OrgClock)]);
  });

  it('sends the lookups owed once through the command line’s writer: a row it could not lock is not sent again', async () => {
    lockOnce = true;
    let answered: unknown;
    engine.run = async (deps, config) => {
      answered = await deps.dataSync.setLookups(
        { objectApiName: 'Account', batchSize: 200 },
        [{ id: ACCOUNT, field: PRIMARY, parent: fakeId('003', 1) }],
        new SyncRunLinks(new Map([[fakeId('003', 1).slice(0, 15), fakeId('003', 901)]])),
        false,
        { sendOnce: true },
      );
      return {
        configId: config.id,
        operationId: 'op-1',
        status: 'success',
        objectResults: [],
        totalProcessed: 0,
        totalSuccess: 0,
        totalFailed: 0,
        totalSkipped: 0,
        duration: 1,
        timestamp: new Date().toISOString(),
      };
    };

    await run().catch(() => undefined);

    expect(updated).toHaveLength(1);
    expect(answered).toMatchObject({
      leftOut: [
        expect.objectContaining({
          reason: 'notSet',
          refusal: expect.stringContaining('UNABLE_TO_LOCK_ROW'),
        }),
      ],
    });
  });
});
