import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Connection } from 'jsforce';
import type { ForgeUndoObjectResult } from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});
// The removal is the real one, run against an org in miniature.
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/forge/ForgeRunRemoval.js')>();
  return { ...actual, removalOrg: vi.fn() };
});

import { loadOrg, makeConn } from './sfSession.js';
import { BulkJobLostError } from '../src/modules/forge/forgeBulkWrite.js';
import {
  LastModifiedCount,
  lastModifiedLine,
  lastModifiedOf,
} from '../src/modules/forge/changedWhileWriting.js';
import { changedAsItWroteLine } from '../src/modules/forge/journalChanges.js';
import { statusSentLine } from '../src/modules/forge/statusSent.js';
import { UpdatesKept, UpdatesSentRead, type UpdateKept } from '../src/modules/forge/updatesSent.js';
import { ResumeStamps } from '../src/modules/forge/resumeStamps.js';
import { removalOrg, type RemovalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { readOrgInventory } from '../src/modules/audit/orgInventory.js';
import { removalsPath } from '../src/modules/forge/cloneRunRemovals.js';
import {
  callsInFlight,
  fingerprintFields,
  inFlightTargetOf,
  jobRowKeys,
  reconcileInFlight,
  rowFingerprint,
} from '../src/modules/forge/ForgeInFlight.js';
import { ForgeRunJournal } from '../src/modules/forge/ForgeRunJournal.js';
import { ForgeRunStore, memoryRunFile } from '../src/modules/forge/ForgeRunStore.js';
import { clockLine } from '../src/modules/forge/journalClock.js';
import {
  MEMORY_ORG_USER,
  MemoryRemovalOrg,
  type MemoryChild,
  type MemoryRow,
} from '../src/test/memoryRemovalOrg.js';
import type { CloneRemovalPreview } from './clone/remove';
import { main } from './sandforge-clone';

/*
 * Two clones cut by Ctrl-C and taken up to their end, each taken back by its
 * journal in one --remove, on scratch orgs. The first wrote cases and tasks:
 * its removal ended PARTIAL, 75 cases of 150 deleted, the others kept "for
 * records that stay (Task)" though the same removal deleted those tasks a
 * moment after. The second wrote two orders, one of which the resume put
 * back to Activated: 2 records of 14 deleted. Each part of the run was
 * removed on its own, the resume first: what of the resume the cut part's
 * records held stayed, and nothing went back for it.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** Run the command and return the exit code it stopped on: undefined when it ended on its own. */
async function run(args: string[]): Promise<number | undefined> {
  try {
    await main(['node', 'sandforge-clone.ts', ...args]);
    return undefined;
  } catch (err: unknown) {
    if (err instanceof ExitCalled) return err.code;
    throw err;
  }
}

const TARGET_ORG = '00D000000000002AAA';
const JOURNAL_ID = 'sandforge-clone-resumed';
/** The Bulk API job a call of the run goes as, when it goes as one. */
const JOB_ID = '750000000000001AAA';
/** A colleague, who writes in the target as someone other than the run's user. */
const COLLEAGUE = '005000000000077AAA';

/** A record of the run: its source id, and the one it was given in the target. */
interface Copied {
  source: string;
  target: string;
}
const copied = (prefix: string, n: number): Copied => ({
  source: `${prefix}${String(n).padStart(12, '0')}AAA`,
  target: `${prefix}${String(n + 900).padStart(12, '0')}AAA`,
});

const at = (time: string): string => `2026-12-22T${time}.000Z`;

const CHILDREN: Record<string, MemoryChild[]> = {
  Account: [
    { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Case', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Task', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Order', field: 'AccountId', cascadeDelete: true },
  ],
  Case: [{ childSObject: 'Task', field: 'WhatId', cascadeDelete: true }],
  Order: [
    { childSObject: 'OrderItem', field: 'OrderId', cascadeDelete: true },
    { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
  ],
  Pricebook2: [
    { childSObject: 'PricebookEntry', field: 'Pricebook2Id', cascadeDelete: true },
    { childSObject: 'Order', field: 'Pricebook2Id', restrictedDelete: true },
  ],
  PricebookEntry: [
    { childSObject: 'OrderItem', field: 'PricebookEntryId', restrictedDelete: true },
  ],
  Product2: [
    { childSObject: 'PricebookEntry', field: 'Product2Id', cascadeDelete: true },
    { childSObject: 'OrderItem', field: 'Product2Id', restrictedDelete: true },
  ],
};

/**
 * The target, as an org treats an order: past Draft, it lets none of its
 * items be deleted; and an item written or deleted under it has its total
 * recalculated, dated as modified by the user who wrote or deleted it.
 */
class ResumedOrg extends MemoryRemovalOrg {
  constructor(now: () => number) {
    super(CHILDREN, { now });
    for (const status of ['Draft', 'Activated']) {
      this.add('OrderStatus', { Id: `01s-${status}`, ApiName: status, StatusCode: status });
    }
  }

  override async update(
    objectApiName: string,
    records: Array<Record<string, unknown>>,
  ): Promise<unknown> {
    return records.map((record) => {
      const { Id, ...values } = record;
      this.edit(objectApiName, String(Id), values);
      return { id: Id, success: true, errors: [] };
    });
  }

  override async destroy(objectApiName: string, ids: string[]): Promise<unknown> {
    if (objectApiName !== 'OrderItem') return super.destroy(objectApiName, ids);
    this.deletes.push({ objectApiName, ids: [...ids] });
    const locked = ids.map((id) => {
      const item = this.liveRow('OrderItem', id);
      return this.liveRow('Order', String(item?.OrderId))?.Status === 'Activated';
    });
    const free = ids.filter((_, place) => !locked[place]);
    const answers = (await super.destroy(objectApiName, free)) as unknown[];
    this.deletes.pop();
    return locked.map((refused) =>
      refused
        ? {
            success: false,
            errors: [
              {
                statusCode: 'FIELD_INTEGRITY_EXCEPTION',
                message: 'unable to modify activated order',
              },
            ],
          }
        : answers.shift(),
    );
  }

  /** Write an item, as the run's user: the org recalculates its order's total. */
  addItem(row: MemoryRow): void {
    this.add('OrderItem', row);
    const order = this.liveRow('Order', String(row.OrderId));
    if (order) this.restamp(order, String(row.CreatedById));
  }

  protected override removed(objectApiName: string, row: MemoryRow): void {
    if (objectApiName !== 'OrderItem') return;
    const order = this.liveRow('Order', String(row.OrderId));
    if (order) this.restamp(order, MEMORY_ORG_USER);
  }
}

describe('sandforge-clone --remove of the journal of a run cut and taken up, in one go', () => {
  let dir: string;
  let journal: string;
  /** What the removals are given: the journal, or a summary (`keepSummary`). */
  let given: string;
  let org: ResumedOrg;
  let clock: number;
  let stdout: string[];
  /** What the command prints without --json. */
  let said: string[];
  let stderr: string[];
  let lines: unknown[];
  let calls: number;
  let part: number;
  /** Whether the journal is one 1.92.0 kept, which says nothing of how a part's writes found what they went under. */
  let journalOf192: boolean;
  /** What reads, of the part under way, how its writes find and leave the records of the one before. */
  let stamps: ResumeStamps;
  /** What the org says of the Bulk API job a call of the run went as. */
  let job: { state: string; endedAt?: string; results: Array<Record<string, unknown>> };
  /** Whether the org fails to answer a query, as a test says. */
  let unanswered: (soql: string) => boolean;

  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const targetConn = {
    query: vi.fn(async (soql: string, options?: { scanAll?: boolean }) => {
      if (unanswered(soql)) throw new Error('the org does not answer');
      if (soql.includes(' FROM Organization ')) return page([{ Id: TARGET_ORG, IsSandbox: true }]);
      // A record's date, which a run is dated by from its journal, and what
      // the run's user created as a call the run was killed during went.
      return / WHERE (?:Id = '\w+'$|CreatedById = '\w+' AND \w+ >= )/.test(soql)
        ? page((await org.query(soql, options)).records)
        : page([]);
    }),
    queryMore: vi.fn(async () => page([])),
    identity: vi.fn(async () => ({ user_id: MEMORY_ORG_USER })),
    soap: {
      getServerTimestamp: vi.fn(async () => ({ timestamp: new Date(clock).toISOString() })),
    },
    describe: vi.fn(async () => ({
      fields: [
        { name: 'LastName', type: 'string' },
        { name: 'AccountId', type: 'reference' },
        { name: 'OrderId', type: 'reference' },
      ],
    })),
    bulk2: {
      job: vi.fn(() => ({
        check: async () => ({
          state: job.state,
          numberRecordsProcessed: job.results.length,
          ...(job.endedAt ? { systemModstamp: job.endedAt } : {}),
        }),
        getAllResults: async () => ({
          successfulResults: job.results,
          failedResults: [],
          unprocessedRecords: [],
        }),
        getSuccessfulResults: async () => job.results,
        abort: async () => undefined,
      })),
    },
    tooling: { query: vi.fn(async () => page([])), queryMore: vi.fn(async () => page([])) },
    version: '66.0',
    request: vi.fn(async (request: { method: string; url: string; body?: string }) =>
      request.url.includes('/tooling/')
        ? { compositeResponse: [] }
        : await org.request({ ...request, method: request.method as 'GET' | 'POST' }),
    ),
  } as unknown as Connection;

  /** Move the clocks of this machine and of the org to `time`. */
  function setClock(time: string): void {
    clock = Date.parse(time);
    vi.setSystemTime(clock);
  }

  /** The journal's lines so far, its head first. */
  const journalText = (): string => {
    const head = {
      run: {
        journalId: JOURNAL_ID,
        targetOrgId: TARGET_ORG,
        startedAt: at('10:00:00'),
        runUserId: MEMORY_ORG_USER,
      },
    };
    return [head, ...lines].map((line) => `${JSON.stringify(line)}\n`).join('');
  };

  /** The lookups of an object to those the run writes. */
  const lookupsOf = (objectApiName: string) =>
    Object.entries(CHILDREN).flatMap(([parent, children]) =>
      children.flatMap(({ childSObject, field }) =>
        childSObject === objectApiName && field
          ? [{ name: field, isReference: true, referenceTo: [parent] }]
          : [],
      ),
    );

  /** The writes of the run to the target, as its user. */
  const writes = {
    insertRecords: async (_org: string, object: string, rows: MemoryRow[]): Promise<void> => {
      for (const row of rows) {
        if (object === 'OrderItem') org.addItem(row);
        else org.add(object, row);
      }
    },
    updateRecords: async (_org: string, object: string, rows: MemoryRow[]): Promise<void> => {
      for (const { Id, ...values } of rows) org.edit(object, String(Id), values, MEMORY_ORG_USER);
    },
  };

  /** Look in the org for the calls the journal names no answer of, and keep there what is found. */
  async function lookedFor(): Promise<void> {
    const text = journalText();
    const file = memoryRunFile(text);
    if (callsInFlight(file) === 0) return;
    await reconcileInFlight(
      file,
      inFlightTargetOf(targetConn, async () => []),
    );
    const kept = file.text().slice(text.length).split('\n');
    lines.push(...kept.filter(Boolean).map((line): unknown => JSON.parse(line)));
  }

  /**
   * Begin a part of the run at `time`: a later one looks first for the call
   * the one before was killed during, and reads what its writes go under.
   */
  async function begin(time: string): Promise<void> {
    setClock(at(time));
    await lookedFor();
    const store = ForgeRunStore.open(memoryRunFile(journalText()));
    part++;
    calls = 0;
    lines.push({ part: { n: part, startedAt: at(time) } });
    // The org's clock as the part first wrote: this machine's agrees with it.
    if (!journalOf192) lines.push(JSON.parse(clockLine({ at: at(time), ahead: 0 })));
    await stamps.begin(
      journalOf192
        ? undefined
        : {
            createdBefore: store.createdBefore,
            createdEarlier: (id) => store.createdEarlier(id),
            keepStamps: (line) => void lines.push(JSON.parse(line)),
          },
      {
        queryRecords: async (_orgId, soql) =>
          (await org.query(soql)).records as Array<Record<string, unknown>>,
        describeFields: async (_orgId, objectApiName) => lookupsOf(objectApiName),
        runningUser: async () => MEMORY_ORG_USER,
      },
      TARGET_ORG,
    );
  }

  /** End the part at `time`: `interrupted`, when the window it ran in closed, as the next one opened. */
  function end(status: 'cancelled' | 'success' | 'interrupted', time: string): void {
    setClock(at(time));
    lines.push({ end: { status, forgeId: `${JOURNAL_ID}#${part}`, at: at(time) } });
  }

  type Rows = ReadonlyArray<readonly [Copied, Record<string, unknown>]>;

  /** Keep in the journal the call that sends `rows` at `time`, before it goes; its id. */
  function sent(object: string, time: string, rows: Rows, asJob = false): string {
    setClock(at(time));
    calls++;
    const call = `${part}.${calls}`;
    const payloads = rows.map(([, values]) => values);
    const fields = fingerprintFields(payloads);
    const jobKeys = asJob ? jobRowKeys(payloads, undefined) : [];
    lines.push([
      'x',
      call,
      object,
      at(time),
      fields,
      rows.map(([record, values], n) => [
        record.source,
        rowFingerprint(values, fields, undefined),
        ...(asJob ? ['', jobKeys[n]] : []),
      ]),
      [],
    ]);
    if (asJob) lines.push(['j', call, JOB_ID]);
    return call;
  }

  /** The records `rows` make in the org, as the run's user. */
  const madeOf = (rows: Rows): MemoryRow[] =>
    rows.map(([record, values]) => ({
      Id: record.target,
      ...values,
      CreatedById: MEMORY_ORG_USER,
      LastModifiedById: MEMORY_ORG_USER,
    }));

  /** Write records of one object in one call at `time`, in the org and in the journal. */
  async function wrote(object: string, time: string, rows: Rows): Promise<void> {
    const call = sent(object, time, rows);
    await stamps.watching(writes).insertRecords(TARGET_ORG, object, madeOf(rows));
    for (const [record] of rows) lines.push(['c', record.source, record.target, object]);
    lines.push(['a', call]);
  }

  /**
   * Kill the run during a call sent at `time` that the org ends at `landed`,
   * `meanwhile` being what someone does before it does. No line says how it
   * ended: what takes the run up, or removes it, finds its rows in the org.
   * Ended in several saves, one row to each, it takes the time of each. Sent
   * as a Bulk API job, the job ends at `jobEnded`, on the org's clock.
   */
  async function killedDuring(
    object: string,
    [time, ...landed]: readonly [string, string, ...string[]],
    rows: Rows,
    meanwhile?: () => void,
    jobEnded?: string,
  ): Promise<void> {
    sent(object, time, rows, jobEnded !== undefined);
    // No line says how the call ended, as of a process that is no more.
    const killed = async (): Promise<void> => {
      throw new BulkJobLostError('', 'the process is gone');
    };
    await expect(
      stamps
        .watching({ insertRecords: killed as typeof writes.insertRecords })
        .insertRecords(TARGET_ORG, object, madeOf(rows)),
    ).rejects.toThrow('the process is gone');
    meanwhile?.();
    for (const [n, save] of landed.entries()) {
      setClock(at(save));
      const of = landed.length === 1 ? rows : rows.slice(n, n + 1);
      await writes.insertRecords(TARGET_ORG, object, madeOf(of));
    }
    if (jobEnded !== undefined) {
      const results = rows.map(([record, values]) => ({
        sf__Id: record.target,
        sf__Created: 'true',
        ...values,
      }));
      job = { state: 'JobComplete', endedAt: at(jobEnded), results };
    }
  }

  /** Write to a record of the run at `time`, as the run does. */
  async function updated(
    object: string,
    record: Copied,
    time: string,
    values: Record<string, unknown>,
  ): Promise<void> {
    setClock(at(time));
    await stamps
      .watching(writes)
      .updateRecords(TARGET_ORG, object, [{ Id: record.target, ...values }]);
  }

  /** Change a record of the run at `time`, by hand: as the user the run writes as, unless told by whom. */
  function edited(
    object: string,
    record: Copied,
    time: string,
    values: Record<string, unknown>,
    by = MEMORY_ORG_USER,
  ): void {
    setClock(at(time));
    org.edit(object, record.target, values, by);
  }

  /** Keep the journal on disk, last written when the run stopped, and its end beside it when it has one. */
  function keepJournal(): void {
    const text = journalText();
    writeFileSync(journal, text, 'utf8');
    const stopped = new Date([...text.matchAll(/"(2026-12-22T[^"]+)"/g)].at(-1)?.[1] ?? clock);
    utimesSync(journal, stopped, stopped);
    const last = lines.at(-1);
    if (typeof last !== 'object' || last === null || !('end' in last)) return;
    writeFileSync(journal.replace(/\.ndjson$/, '.end.json'), `${JSON.stringify(last)}\n`, 'utf8');
  }

  /**
   * Write the times of the journal kept as a machine the org’s clock then
   * stood `ahead` of told them, with what it read of that clock in place of
   * what the parts did; those the org gave stay.
   */
  function byAMachine(ahead: number, readings = true): void {
    const shifted = (value: unknown): unknown => {
      if (typeof value === 'string' && value.startsWith('2026-12-22T')) {
        return new Date(Date.parse(value) - ahead).toISOString();
      }
      if (Array.isArray(value)) return value.map(shifted);
      if (typeof value !== 'object' || value === null) return value;
      return Object.fromEntries(Object.entries(value).map(([key, held]) => [key, shifted(held)]));
    };
    /** Where the org's own dates stand on the lines that hold some. */
    const ofTheOrg: Record<string, number> = { m: 2, l: 2, d: 3 };
    const rewritten = (file: string): string =>
      readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => line !== '' && !line.startsWith('["q"'))
        .map((line) => {
          const value = JSON.parse(line) as unknown;
          const place = Array.isArray(value) ? ofTheOrg[String(value[0])] : undefined;
          const moved = shifted(value);
          if (place !== undefined && place < (value as unknown[]).length) {
            (moved as unknown[])[place] = (value as unknown[])[place];
          }
          return `${JSON.stringify(moved)}\n`;
        })
        .join('');
    const read = clockLine({ at: String(shifted(at('10:00:01'))), ahead });
    writeFileSync(journal, `${rewritten(journal)}${readings ? `${read}\n` : ''}`, 'utf8');
    const end = journal.replace(/\.ndjson$/, '.end.json');
    if (existsSync(end)) writeFileSync(end, rewritten(end), 'utf8');
  }

  /**
   * Give the removals the summary a part kept as it went, the last one unless
   * told, its ids read from the journal it names; `lost`, the rows it says a
   * call may have written before its answer was lost.
   */
  function keepSummary(lost: Rows = [], of = part): void {
    given = join(dir, 'summary.json');
    const summary = {
      tool: 'sandforge-clone',
      version: 1,
      source: 'SRC',
      target: 'TGT',
      targetOrgId: TARGET_ORG,
      record: copied('001', 1).source,
      dryRun: false,
      elapsedMs: 3000,
      journal,
      part: of,
      result: {
        remapTable: {},
        existingSourceIds: [],
        updatedSourceIds: [],
        createdByObject: [],
        runUserId: MEMORY_ORG_USER,
        ...(lost.length > 0
          ? {
              mayHaveBeenWritten: [
                { objectApiName: 'OrderItem', sourceIds: lost.map(([{ source }]) => source) },
              ],
            }
          : {}),
      },
    };
    writeFileSync(given, JSON.stringify(summary), 'utf8');
  }

  /** The files kept of the run, each with what it holds. */
  const filesKept = (): Array<[string, string]> =>
    [dir, join(dir, 'journal', 'forge-runs')].flatMap((folder) =>
      readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry): [string, string] => [
          entry.name,
          readFileSync(join(folder, entry.name), 'utf8'),
        ])
        .sort(([a], [b]) => a.localeCompare(b)),
    );

  /** What `--remove --preview` says a removal run now would do, having written nothing. */
  async function previewed(...more: string[]): Promise<CloneRemovalPreview> {
    stdout = [];
    const files = filesKept();
    const writing = [vi.spyOn(org, 'update'), vi.spyOn(org, 'destroy')];
    expect(
      await run(['--remove', given, '--target', 'TGT', '--preview', '--json', ...more]),
    ).toBeUndefined();
    for (const write of writing) {
      expect(write).not.toHaveBeenCalled();
      write.mockRestore();
    }
    expect(filesKept()).toEqual(files);
    return (JSON.parse(stdout.join('')) as { preview: CloneRemovalPreview }).preview;
  }

  /** Remove the run at `time`; whatever the case, its preview, read first, counts what it does. */
  async function remove(
    time: string,
    ...more: string[]
  ): Promise<{ exit: number | undefined; status: string; objects: ForgeUndoObjectResult[] }> {
    setClock(at(time));
    const preview = await previewed(...more);
    stdout = [];
    const exit = await run(['--remove', given, '--target', 'TGT', '--json', ...more]);
    const { result } = JSON.parse(stdout.join('')) as {
      result: { status: string; objects: ForgeUndoObjectResult[] };
    };
    expect(announced(preview.objects)).toEqual(counts(result.objects));
    expect(heldByAutomation(preview.objects)).toEqual(heldByAutomation(result.objects));
    expect(takenForAnUpdate(preview.objects)).toEqual(takenForAnUpdate(result.objects));
    return { exit, ...result };
  }

  /** Per object, what is said of the records taken for what an update left without an answer wrote. */
  const takenForAnUpdate = (
    objects: ReadonlyArray<{ objectApiName: string; reasons: readonly string[] }>,
  ) =>
    objects.flatMap(({ objectApiName, reasons }) =>
      reasons.flatMap((why) =>
        why.includes(' for what that update wrote') ? [[objectApiName, why]] : [],
      ),
    );

  /** Per object, of the records kept for others, those said held by what the target's automation made. */
  const heldByAutomation = (
    objects: ReadonlyArray<{ objectApiName: string; heldByAutomation?: number }>,
  ) => objects.map((o) => [o.objectApiName, o.heldByAutomation ?? 0]);

  /** What a preview says of each object, as {@link counts} says what the removal did. */
  const announced = (objects: CloneRemovalPreview['objects']) =>
    objects.map((o) => [
      o.objectApiName,
      o.planned,
      o.toDelete,
      o.keptChanged,
      o.keptDependents ?? 0,
      ...(o.heldBy ?? []),
    ]);

  /** Per object of a removal: the records planned, deleted, and kept as changed since or held, with what holds them. */
  const counts = (objects: readonly ForgeUndoObjectResult[]) =>
    objects.map((o) => [
      o.objectApiName,
      o.planned,
      o.deleted,
      o.keptChanged,
      o.keptDependents,
      ...o.heldBy,
    ]);

  /** Empty the org's recycle bin of what the removals so far deleted. */
  function binEmptied(): void {
    for (const { ids } of org.deletes) for (const id of ids) org.purge(id);
  }

  /** What is left in the target of the objects the run wrote. */
  function left(): Record<string, number> {
    const found: Record<string, number> = {};
    for (const object of new Set([
      ...Object.keys(CHILDREN),
      ...Object.values(CHILDREN).flatMap((list) => list.map((child) => child.childSObject)),
    ])) {
      const count = org.all(object).length;
      if (count > 0) found[object] = count;
    }
    return found;
  }

  /** What `sandforge audit --left` says of the runs that wrote to the target. */
  async function inventoryRows() {
    const { rows } = await readOrgInventory(
      {
        panelIds: [],
        organizationId: TARGET_ORG,
        formerOrganizationIds: [],
        names: [],
        lineAlias: 'TGT',
      },
      {
        journalRoot: join(dir, 'journal'),
        sasDirs: [],
        muteLeasesDir: join(dir, 'leases'),
        trail: [],
      },
    );
    return rows;
  }

  /** What it says the run still has there, per object. */
  async function inventoried(): Promise<Record<string, number>> {
    return Object.fromEntries(
      (await inventoryRows()).flatMap((row) =>
        row.objects.map((o) => [o.objectApiName, o.left] as const),
      ),
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-resumed-'));
    mkdirSync(join(dir, 'journal', 'forge-runs'), { recursive: true });
    journal = join(dir, 'journal', 'forge-runs', `${JOURNAL_ID}.ndjson`);
    given = journal;
    clock = Date.parse(at('10:00:00'));
    org = new ResumedOrg(() => clock);
    stdout = [];
    said = [];
    stderr = [];
    lines = [];
    calls = 0;
    part = -1;
    journalOf192 = false;
    stamps = new ResumeStamps(() => false);
    job = { state: 'InProgress', results: [] };
    unanswered = () => false;
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => void said.push(String(line)));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    });
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.mocked(makeConn).mockReturnValue(targetConn);
    vi.mocked(removalOrg).mockReturnValue(org as unknown as RemovalOrg);
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('cases the resume wrote, held by tasks of the cut part', () => {
    const ACCOUNT = copied('001', 1);
    const CASES = [1, 2].map((n) => copied('500', n));
    const TASKS = [1, 2, 3].map((n) => copied('00T', n));

    /**
     * The cut part wrote the account, a case with its task, and the task of a
     * case it had not written, owed that lookup. The resume wrote that case,
     * filled the lookup in, and wrote the case's other task.
     */
    async function casesRun(): Promise<void> {
      const account = { AccountId: ACCOUNT.target };
      await begin('10:00:00');
      await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
      await wrote('Case', '10:00:02', [[CASES[0], { ...account }]]);
      await wrote('Task', '10:00:03', [
        [TASKS[0], { ...account, WhatId: CASES[0].target }],
        [TASKS[1], { ...account, WhatId: null }],
      ]);
      lines.push(['o', 'Task', TASKS[1].target, TASKS[1].source, 'WhatId', CASES[1].source, 0]);
      end('cancelled', '10:00:05');
      await begin('10:02:00');
      await wrote('Case', '10:02:01', [[CASES[1], { ...account }]]);
      await updated('Task', TASKS[1], '10:02:02', { WhatId: CASES[1].target });
      lines.push(['p', TASKS[1].target, 'WhatId']);
      await wrote('Task', '10:02:03', [[TASKS[2], { ...account, WhatId: CASES[1].target }]]);
      end('success', '10:02:05');
      keepJournal();
    }

    it('takes the tasks of both parts before the cases of either: nothing of the run is left', async () => {
      await casesRun();

      const removed = await remove('10:05:00');

      expect(counts(removed.objects)).toEqual([
        ['Task', 3, 3, 0, 0],
        ['Case', 2, 2, 0, 0],
        ['Account', 1, 1, 0, 0],
      ]);
      expect(removed.status).toBe('success');
      expect(removed.exit).toBeUndefined();
      expect(left()).toEqual({});
    });

    it('takes the case a Bulk API job of the cut part wrote that no row was matched to, and knows it gone after', async () => {
      await casesRun();
      const unmatched = copied('500', 3);
      clock = Date.parse(at('10:00:03'));
      org.add('Case', {
        Id: unmatched.target,
        AccountId: ACCOUNT.target,
        CreatedById: MEMORY_ORG_USER,
        LastModifiedById: MEMORY_ORG_USER,
      });
      // The cut part's, before the line that says it ended.
      const ended = lines.findIndex(
        (line) => typeof line === 'object' && 'end' in (line as object),
      );
      lines.splice(ended, 0, ['n', 'Case', [unmatched.target]]);
      keepJournal();

      const removed = await remove('10:05:00');

      expect(counts(removed.objects)).toEqual([
        ['Task', 3, 3, 0, 0],
        ['Case', 3, 3, 0, 0],
        ['Account', 1, 1, 0, 0],
      ]);
      expect(removed.status).toBe('success');
      expect(left()).toEqual({});
      // What that removal took is read again by the next, under the run it names.
      const again = await remove('10:10:00');
      expect(again.objects).toEqual([]);
      expect(await inventoried()).toEqual({});
    });

    it('keeps the case a colleague changed between the parts, and what it hangs from, and takes the rest', async () => {
      await casesRun();
      edited('Case', CASES[0], '10:01:00', { Priority: 'High' }, COLLEAGUE);

      const removed = await remove('10:05:00');

      expect(counts(removed.objects)).toEqual([
        ['Task', 3, 3, 0, 0],
        ['Case', 2, 1, 1, 0],
        ['Account', 1, 0, 0, 1, 'Case'],
      ]);
      expect(removed.exit).toBe(3);
      expect(left()).toEqual({ Account: 1, Case: 1 });
    });

    it('takes the task the automation opened on the account as the resume wrote its case, and names it', async () => {
      await casesRun();
      setClock(at('10:02:01'));
      org.add('Task', {
        Id: copied('00T', 8).target,
        AccountId: ACCOUNT.target,
        WhatId: null,
        CreatedById: MEMORY_ORG_USER,
        LastModifiedById: MEMORY_ORG_USER,
      });

      const removed = await remove('10:05:00');

      expect(removed.status).toBe('success');
      expect(removed.objects.find((o) => o.objectApiName === 'Account')?.cameAlong).toEqual({
        count: 1,
        objects: ['Task'],
      });
      expect(left()).toEqual({});
    });

    it('keeps the account a task was opened on by hand between the parts, as the run’s user even', async () => {
      await casesRun();
      setClock(at('10:01:00'));
      org.add('Task', {
        Id: copied('00T', 8).target,
        AccountId: ACCOUNT.target,
        WhatId: null,
        CreatedById: MEMORY_ORG_USER,
        LastModifiedById: MEMORY_ORG_USER,
      });

      const removed = await remove('10:05:00');

      expect(counts(removed.objects)).toEqual([
        ['Task', 3, 3, 0, 0],
        ['Case', 2, 2, 0, 0],
        ['Account', 1, 0, 0, 1, 'Task'],
      ]);
      expect(left()).toEqual({ Account: 1, Task: 1 });
    });

    it('asks once, before the first delete, for the records of both parts its user may not delete', async () => {
      await casesRun();
      org.undeletable.add('Case');

      setClock(at('10:05:00'));
      expect(await run(['--remove', journal, '--target', 'TGT', '--json'])).toBe(1);

      expect(stderr.join('\n')).toContain('Case (2 records)');
      expect(left()).toEqual({ Account: 1, Case: 2, Task: 3 });

      const removed = await remove('10:06:00', '--leave-undeletable');

      expect(counts(removed.objects)).toEqual([
        ['Task', 3, 3, 0, 0],
        ['Case', 2, 0, 0, 0],
        ['Account', 1, 0, 0, 1, 'Case'],
      ]);
    });

    it('keeps the case of the resume a colleague added a task under, and takes it with --include-changed', async () => {
      await casesRun();
      setClock(at('10:03:00'));
      org.add('Task', {
        Id: copied('00T', 9).target,
        AccountId: null,
        WhatId: CASES[1].target,
        CreatedById: COLLEAGUE,
        LastModifiedById: COLLEAGUE,
      });

      const removed = await remove('10:05:00');

      expect(counts(removed.objects)).toEqual([
        ['Task', 3, 3, 0, 0],
        ['Case', 2, 1, 0, 1, 'Task'],
        ['Account', 1, 0, 0, 1, 'Case'],
      ]);
      expect(left()).toEqual({ Account: 1, Case: 1, Task: 1 });

      const again = await remove('10:06:00', '--include-changed');

      expect(again.status).toBe('success');
      expect(left()).toEqual({});
    });
  });

  describe('orders of the cut part whose items the resume wrote', () => {
    const PRICEBOOK = copied('01s', 1);
    const PRODUCTS = [1, 2].map((n) => copied('01t', n));
    const ACCOUNT = copied('001', 1);
    const ORDERS = [1, 2].map((n) => copied('801', n));
    const PRICES = [1, 2, 3, 4].map((n) => copied('01u', n));
    const ITEMS = [1, 2, 3, 4].map((n) => copied('802', n));

    /**
     * The cut part wrote the price book, its products and prices, the account
     * and two orders in Draft, those `activated` owed their status. The resume
     * wrote the items of both, then gave those orders their status back.
     * `meanwhile` is what someone does in the target at each moment. Killed
     * during its last call, the cut part has no end: it lands `late`.
     */
    async function ordersRun(
      activated: readonly number[],
      meanwhile: {
        beforeItLands?: () => void;
        betweenTheParts?: () => void;
        beforeTheItems?: () => void;
        afterTheItems?: () => void | Promise<void>;
        /** Gives the order its status back in place of the resume, whose call has no answer. */
        unanswered?: (order: Copied) => void;
      } = {},
      late?: string,
    ): Promise<void> {
      await begin('10:00:00');
      await wrote('Pricebook2', '10:00:01', [[PRICEBOOK, { Name: 'Book' }]]);
      await wrote(
        'Product2',
        '10:00:01',
        PRODUCTS.map((product) => [product, {}] as const),
      );
      await wrote('Account', '10:00:02', [[ACCOUNT, { Name: 'A' }]]);
      await wrote(
        'Order',
        '10:00:02',
        ORDERS.map(
          (order) =>
            [
              order,
              { AccountId: ACCOUNT.target, Pricebook2Id: PRICEBOOK.target, Status: 'Draft' },
            ] as const,
        ),
      );
      for (const n of activated) lines.push(['s', 'Order', ORDERS[n].target, 'Activated']);
      const prices = PRICES.map(
        (price, n) =>
          [price, { Pricebook2Id: PRICEBOOK.target, Product2Id: PRODUCTS[n % 2].target }] as const,
      );
      if (late === undefined) {
        await wrote('PricebookEntry', '10:00:03', prices);
        end('cancelled', '10:00:05');
      } else {
        await killedDuring('PricebookEntry', ['10:00:03', late], prices, meanwhile.beforeItLands);
      }
      meanwhile.betweenTheParts?.();
      await begin('10:02:00');
      meanwhile.beforeTheItems?.();
      await wrote(
        'OrderItem',
        '10:02:01',
        ITEMS.map(
          (item, n) =>
            [
              item,
              {
                OrderId: ORDERS[Math.floor(n / 2)].target,
                PricebookEntryId: PRICES[n].target,
                Product2Id: PRODUCTS[n % 2].target,
              },
            ] as const,
        ),
      );
      await meanwhile.afterTheItems?.();
      const { unanswered } = meanwhile;
      for (const n of activated) {
        if (unanswered) {
          setClock(at('10:02:03'));
          const hungUp = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
          const lost = async (): Promise<void> => {
            throw hungUp;
          };
          const call = stamps.watching({ updateRecords: lost as typeof writes.updateRecords });
          await expect(
            call.updateRecords(TARGET_ORG, 'Order', [{ Id: ORDERS[n].target }]),
          ).rejects.toBe(hungUp);
          unanswered(ORDERS[n]);
          lines.push(['k', 'Order', ORDERS[n].target, 'unknown']);
          continue;
        }
        await updated('Order', ORDERS[n], '10:02:03', { Status: 'Activated' });
        lines.push(['g', 'Order', ORDERS[n].target]);
      }
      end('success', '10:02:05');
      keepJournal();
    }

    it('sets the orders the resume activated again back to Draft before it takes their items: nothing of the run is left', async () => {
      await ordersRun([0, 1]);

      const removed = await remove('10:05:00');

      expect(counts(removed.objects)).toEqual([
        ['OrderItem', 4, 4, 0, 0],
        ['PricebookEntry', 4, 4, 0, 0],
        ['Order', 2, 2, 0, 0],
        ['Account', 1, 1, 0, 0],
        ['Product2', 2, 2, 0, 0],
        ['Pricebook2', 1, 1, 0, 0],
      ]);
      expect(removed.status).toBe('success');
      expect(removed.exit).toBeUndefined();
      expect(left()).toEqual({});
    });

    it('takes the cut part back by its summary alone, the items the resume wrote gone with the orders it activated', async () => {
      await ordersRun([0, 1]);
      const cut = part - 1;

      keepSummary([], cut);
      expect(await run(['--remove', given, '--target', 'TGT', '--preview'])).toBeUndefined();
      expect(said).toContain(
        '      would also delete 4 record(s) another part of the run wrote under them, which the org ' +
          'deletes only with them: OrderItem',
      );
      const removed = await remove('10:05:00');

      expect(removed.objects.find((o) => o.objectApiName === 'Order')).toMatchObject({
        planned: 2,
        deleted: 2,
        keptDependents: 0,
        tookOfOtherParts: { count: 4, objects: ['OrderItem'] },
      });
      expect(removed.status).toBe('success');
      expect(left()).toEqual({});

      // What this machine left in the org names them no more, the resume not taken back yet.
      expect(await inventoried()).toEqual({});

      // Nor does the resume's own removal, which has nothing left to take.
      keepSummary();
      const after = await remove('10:06:00');
      expect(after.objects).toEqual([]);
      expect(after.status).toBe('success');
      expect(after.exit).toBeUndefined();
    });

    it('takes the resume back first, its items kept for the orders that lock them, then all of the run by the summary of the cut part', async () => {
      await ordersRun([0, 1]);

      keepSummary();
      const resume = await remove('10:05:00');
      expect(counts(resume.objects)).toEqual([['OrderItem', 4, 0, 0, 4, 'Order']]);
      expect(resume.exit).toBe(3);

      keepSummary([], part - 1);
      const cut = await remove('10:06:00');
      expect(cut.objects.flatMap((o) => (o.keptChanged > 0 ? [o.objectApiName] : []))).toEqual([]);
      expect(cut.status).toBe('success');
      expect(left()).toEqual({});
    });

    describe('the resume taken back by its summary alone, before the cut part', () => {
      const UNDER = { count: 2, objects: ['Order'] };

      it('counts, in its preview and once it ran, the items that go from under an order of the cut part a colleague changed since', async () => {
        await ordersRun([]);
        edited('Order', ORDERS[0], '10:04:00', { Description: 'Call first' }, COLLEAGUE);

        keepSummary();
        expect(await run(['--remove', given, '--target', 'TGT', '--preview'])).toBeUndefined();
        expect(said).toContain(
          '      2 of them hang from record(s) of another part of the run changed since it, ' +
            'and are deleted all the same: Order',
        );
        const { objects } = await previewed();
        expect(objects.find((o) => o.objectApiName === 'OrderItem')).toMatchObject({
          toDelete: 4,
          takenUnderOtherParts: UNDER,
        });

        const removed = await remove('10:05:00');

        expect(removed.objects.find((o) => o.objectApiName === 'OrderItem')).toMatchObject({
          deleted: 4,
          takenUnderOtherParts: UNDER,
        });
        expect(org.all('Order')).toHaveLength(2);
      });

      it('says nothing of it when nobody changed what they hang from, or when the platform locks them there', async () => {
        await ordersRun([1]);
        edited('Order', ORDERS[1], '10:04:00', { Description: 'Call first' }, COLLEAGUE);

        keepSummary();
        const removed = await remove('10:05:00');

        expect(removed.objects.find((o) => o.objectApiName === 'OrderItem')).toMatchObject({
          deleted: 2,
          keptDependents: 2,
        });
        expect(removed.objects.flatMap((o) => o.takenUnderOtherParts ?? [])).toEqual([]);
      });
    });

    it('keeps, by the summary of the cut part, the order whose items a colleague changed since', async () => {
      await ordersRun([0, 1]);
      edited('OrderItem', ITEMS[2], '10:04:00', { Description: 'Two of them' }, COLLEAGUE);

      keepSummary([], part - 1);
      const removed = await remove('10:05:00');

      expect(removed.objects.find((o) => o.objectApiName === 'Order')).toMatchObject({
        planned: 2,
        deleted: 1,
        keptDependents: 1,
        heldBy: ['OrderItem'],
        tookOfOtherParts: { count: 2, objects: ['OrderItem'] },
      });
      expect(removed.exit).toBe(3);
      expect(org.all('Order').map((order) => [order.Id, order.Status])).toEqual([
        [ORDERS[1].target, 'Activated'],
      ]);
      expect(org.all('OrderItem').map((item) => item.Id)).toEqual(
        ITEMS.slice(2).map((item) => item.target),
      );
    });

    it('keeps the order a colleague changed after the resume, activated as it was, with its items and what they use', async () => {
      await ordersRun([0, 1]);
      edited('Order', ORDERS[1], '10:04:00', { Description: 'Call first' }, COLLEAGUE);

      const removed = await remove('10:05:00');

      expect(counts(removed.objects)).toEqual([
        ['OrderItem', 4, 2, 0, 2, 'Order'],
        ['PricebookEntry', 4, 2, 0, 2, 'OrderItem'],
        ['Order', 2, 1, 1, 0],
        ['Account', 1, 0, 0, 1, 'Order'],
        ['Product2', 2, 0, 0, 2, 'PricebookEntry', 'OrderItem'],
        ['Pricebook2', 1, 0, 0, 1, 'PricebookEntry', 'Order'],
      ]);
      expect(removed.exit).toBe(3);
      expect(org.all('Order').map((order) => [order.Id, order.Status])).toEqual([
        [ORDERS[1].target, 'Activated'],
      ]);
    });

    it('takes the order still in Draft too, which the org dated anew as the resume wrote its items', async () => {
      await ordersRun([1]);

      const removed = await remove('10:05:00');

      expect(removed.objects.reduce((sum, o) => sum + o.deleted, 0)).toBe(14);
      expect(removed.status).toBe('success');
      expect(removed.exit).toBeUndefined();
      expect(left()).toEqual({});
    });

    /**
     * The order `n` stays, activated, with its items and what they use; in
     * Draft, without them, which the removal says. The other one goes.
     */
    async function expectKept(n: number): Promise<void> {
      const kept = ORDERS[n].target;
      const drafted = org.all('Order').some(({ Id, Status }) => Id === kept && Status === 'Draft');
      const items = org.all('OrderItem').filter(({ OrderId }) => OrderId === kept).length;

      const removed = await remove('10:05:00');

      expect(counts(removed.objects)).toContainEqual(['Order', 2, 1, 1, 0]);
      expect(removed.objects.find((o) => o.objectApiName === 'Order')?.takenUnderKept).toEqual(
        drafted ? { count: items, objects: ['OrderItem'] } : undefined,
      );
      expect(org.all('OrderItem')).toHaveLength(drafted ? 0 : items);
      expect(org.all('Order').map((order) => order.Id)).toEqual([ORDERS[n].target]);
      expect(removed.exit).toBe(3);

      expect((await remove('10:06:00', '--include-changed')).status).toBe('success');
      expect(left()).toEqual({});
    }

    it.each([
      ['a colleague', COLLEAGUE],
      ['the user the run writes as', MEMORY_ORG_USER],
    ])(
      'keeps the order in Draft %s changed before the resume wrote its items, until told to take it',
      async (_who, by) => {
        await ordersRun([1], {
          betweenTheParts: () =>
            edited('Order', ORDERS[0], '10:01:00', { Description: 'Call first' }, by),
        });

        await expectKept(0);
      },
    );

    it('keeps the order a colleague changed before the resume gave it its status back', async () => {
      await ordersRun([1], {
        betweenTheParts: () =>
          edited('Order', ORDERS[1], '10:01:00', { Description: 'Call first' }, COLLEAGUE),
      });

      await expectKept(1);
    });

    it.each([
      ['a colleague', COLLEAGUE],
      ['the user the run writes as', MEMORY_ORG_USER],
    ])(
      'keeps the order in Draft %s changed as the resume ran, before it wrote its items, and does not count it to delete',
      async (_who, by) => {
        await ordersRun([1], {
          beforeTheItems: () =>
            edited('Order', ORDERS[0], '10:02:00', { Description: 'Call first' }, by),
        });

        setClock(at('10:04:00'));
        await run(['--remove', journal, '--target', 'TGT', '--preview', '--json']);
        const { preview } = JSON.parse(stdout.join('')) as { preview: CloneRemovalPreview };
        expect(preview.objects.find((o) => o.objectApiName === 'Order')).toMatchObject({
          planned: 2,
          toDelete: 1,
          changedSince: 1,
        });

        await expectKept(0);
      },
    );

    it('says before it, object by object, what it would keep for an order someone changed after the run', async () => {
      await ordersRun([0, 1]);
      edited('Order', ORDERS[0], '10:04:00', { Description: 'Call first' }, COLLEAGUE);

      expect(await run(['--remove', journal, '--target', 'TGT', '--preview'])).toBeUndefined();

      expect(said).toEqual(
        expect.arrayContaining([
          '  OrderItem: 2 to delete, 2 kept for records that stay (Order) of 4',
          '  PricebookEntry: 2 to delete, 2 kept for records that stay (OrderItem) of 4',
          '  Product2: 2 kept for records that stay (PricebookEntry, OrderItem) of 2',
          '  Order: 1 to delete, 1 kept, changed since the run of 2',
          '  Pricebook2: 1 kept for records that stay (PricebookEntry, Order) of 1',
          '  Account: 1 kept for records that stay (Order) of 1',
        ]),
      );
      // Activated, the order keeps its items: nothing goes from under it.
      expect(said.join('\n')).not.toContain('goes all the same');
      // The same numbers from the removal itself: see `remove`.
      await expectKept(0);
    });

    it('keeps the order in Draft a colleague changed as the resume ran, once it had written its items', async () => {
      await ordersRun([1], {
        afterTheItems: () =>
          edited('Order', ORDERS[0], '10:02:02', { Description: 'Call first' }, COLLEAGUE),
      });

      await expectKept(0);
    });

    it.each([
      ['a colleague', COLLEAGUE],
      ['the user the run writes as', MEMORY_ORG_USER],
    ])(
      'keeps the order in Draft %s changed between two calls of the resume that wrote under it',
      async (_who, by) => {
        const last = {
          OrderId: ORDERS[0].target,
          PricebookEntryId: PRICES[0].target,
          Product2Id: PRODUCTS[0].target,
        };
        await ordersRun([1], {
          afterTheItems: async () => {
            edited('Order', ORDERS[0], '10:02:02', { Description: 'Call first' }, by);
            await wrote('OrderItem', '10:02:03', [[copied('802', 5), last]]);
          },
        });

        // Dated by the resume's own call, and as its user: what it found first tells.
        expect(org.all('Order')[0]).toMatchObject({ LastModifiedById: MEMORY_ORG_USER });
        await expectKept(0);
      },
    );

    it('keeps the order in Draft the run’s user changed seconds after the resume ended', async () => {
      await ordersRun([1]);
      edited('Order', ORDERS[0], '10:02:13', { Description: 'Call first' });

      await expectKept(0);
    });

    it('keeps the order in Draft of a journal that does not say how the resume found and left it', async () => {
      journalOf192 = true;
      await ordersRun([1]);

      await expectKept(0);
    });

    describe.each([
      ['a journal of today', false],
      ['a journal kept by 1.92.0', true],
    ])('a status the resume gave back whose answer was lost, by %s', (_which, old) => {
      const activatedBy = (by: string) => (order: Copied) =>
        edited('Order', order, '10:02:04', { Status: 'Activated' }, by);

      it('takes the order, whose status the call did give', async () => {
        journalOf192 = old;
        // Both, of a version that does not say how it left one it wrote under.
        await ordersRun([0, 1], { unanswered: activatedBy(MEMORY_ORG_USER) });

        const removed = await remove('10:05:00');

        expect(removed.objects.reduce((sum, o) => sum + o.deleted, 0)).toBe(14);
        expect(removed.status).toBe('success');
        expect(left()).toEqual({});
      });

      it('keeps the order a colleague gave its status, the call having come to nothing', async () => {
        journalOf192 = old;
        await ordersRun([0, 1], {
          unanswered: (order) =>
            activatedBy(order === ORDERS[1] ? COLLEAGUE : MEMORY_ORG_USER)(order),
        });

        await expectKept(1);
      });

      it('keeps the order someone changed after the resume, as the run’s user even', async () => {
        journalOf192 = old;
        await ordersRun([0, 1], { unanswered: activatedBy(MEMORY_ORG_USER) });
        edited('Order', ORDERS[1], '10:04:00', { Description: 'Call first' });

        await expectKept(1);
      });
    });

    it('keeps the order in Draft a resume of 1.92.0 looked at and wrote nothing to, someone having changed it since', async () => {
      journalOf192 = true;
      await ordersRun([], {
        afterTheItems: () => {
          lines.push(['k', 'Order', ORDERS[0].target, 'unknown']);
          lines.push(['k', 'Order', ORDERS[0].target, 'past']);
          edited('Order', ORDERS[0], '10:02:02', { Status: 'Activated' });
        },
      });

      await remove('10:05:00');

      expect(org.all('Order').map((order) => order.Id)).toContain(ORDERS[0].target);
    });

    describe('the cut part killed during a call the org ended long after', () => {
      it('takes everything of the run, what that call wrote dated after the part’s last line', async () => {
        await ordersRun([1], {}, '10:00:43');

        const removed = await remove('10:05:00');

        expect(removed.objects.flatMap((o) => o.takenUnderKept ?? [])).toEqual([]);
        expect(removed.objects.reduce((sum, o) => sum + o.deleted, 0)).toBe(14);
        expect(removed.status).toBe('success');
        expect(left()).toEqual({});
      });

      it.each([
        ['a colleague changed before it landed', '10:00:30', COLLEAGUE],
        ['the run’s own user changed by hand before it landed', '10:00:30', MEMORY_ORG_USER],
        ['a colleague changed as it landed', '10:00:43', COLLEAGUE],
        ['the run’s own user changed by hand after it landed', '10:01:00', MEMORY_ORG_USER],
      ])('keeps the account %s, and takes what the run wrote', async (_what, time, by) => {
        const change = () => edited('Account', ACCOUNT, time, { Phone: '1' }, by);
        const before = time < '10:00:43';
        await ordersRun(
          [1],
          before ? { beforeItLands: change } : { betweenTheParts: change },
          '10:00:43',
        );

        const removed = await remove('10:05:00');

        expect(removed.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
          deleted: 0,
          keptChanged: 1,
        });
        expect(removed.exit).toBe(3);
        expect(left()).toEqual({ Account: 1 });
      });

      it.each([
        ['a colleague', COLLEAGUE],
        ['the user the run writes as', MEMORY_ORG_USER],
      ])('keeps the price %s changed seconds after it landed', async (_who, by) => {
        await ordersRun(
          [1],
          {
            betweenTheParts: () =>
              edited('PricebookEntry', PRICES[0], '10:00:48', { UnitPrice: 2 }, by),
          },
          '10:00:43',
        );

        const removed = await remove('10:05:00');

        expect(removed.objects.find((o) => o.objectApiName === 'PricebookEntry')).toMatchObject({
          planned: 4,
          deleted: 3,
          keptChanged: 1,
        });
        expect(org.all('PricebookEntry').map((price) => price.Id)).toEqual([PRICES[0].target]);
      });

      it.each([
        ['the platform made as it landed, as the run’s user', '10:00:43', MEMORY_ORG_USER, {}],
        ['a colleague made as it landed', '10:00:43', COLLEAGUE, { Account: 1, Task: 1 }],
        [
          'the run’s own user made by hand before it landed',
          '10:00:30',
          MEMORY_ORG_USER,
          { Account: 1, Task: 1 },
        ],
        [
          'the platform made as it landed and a colleague changed in the same second',
          '10:00:43',
          MEMORY_ORG_USER,
          { Account: 1, Task: 1 },
          [COLLEAGUE, '10:00:43'],
        ],
        [
          'the platform made as it landed and the run’s own user changed by hand five seconds after',
          '10:00:43',
          MEMORY_ORG_USER,
          { Account: 1, Task: 1 },
          [MEMORY_ORG_USER, '10:00:48'],
        ],
        [
          'the platform made as it landed and its automation changed in the same save, as the run’s user',
          '10:00:43',
          MEMORY_ORG_USER,
          {},
          [MEMORY_ORG_USER, '10:00:44'],
        ],
        [
          'the run’s own user made by hand five seconds after it landed',
          '10:00:48',
          MEMORY_ORG_USER,
          { Account: 1, Task: 1 },
        ],
      ])('reads the task %s under the account for what it is', async (...made) => {
        const [, time, by, stays, [changedBy, changedAt] = []] = made;
        const task = copied('00T', 8);
        await ordersRun(
          [1],
          {
            betweenTheParts: () => {
              setClock(at(time));
              org.add('Task', {
                Id: task.target,
                AccountId: ACCOUNT.target,
                WhatId: null,
                CreatedById: by,
                LastModifiedById: by,
              });
              if (changedBy && changedAt) {
                edited('Task', task, changedAt, { Subject: 'Call first' }, changedBy);
              }
            },
          },
          '10:00:43',
        );

        await remove('10:05:00');

        expect(left()).toEqual(stays);
      });

      it.each([
        ['the run’s own user opened by hand a minute after its save', '10:02:00', 1, false],
        ['the platform made with the first of its batches, minutes apart', '10:00:43', 0, true],
        ['the platform made with the last of its batches, minutes apart', '10:05:00', 0, true],
      ])('reads the task %s, for what it is', async (_what, time, stays, asJob) => {
        await begin('10:00:00');
        await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
        // One save, or a Bulk API job, which saves its records in batches and names them itself.
        await killedDuring(
          'Order',
          ['10:00:03', '10:00:43', ...(asJob ? ['10:05:00'] : [])],
          ORDERS.map((order) => [order, { AccountId: ACCOUNT.target, Status: 'Draft' }] as const),
          undefined,
          asJob ? '10:05:01' : undefined,
        );
        setClock(at(time));
        const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
        const under = { AccountId: ACCOUNT.target, WhatId: null };
        org.add('Task', { Id: copied('00T', 8).target, ...under, ...by });
        await begin('10:12:00');
        end('success', '10:12:05');
        keepJournal();

        const removed = await remove('10:20:00');

        expect(counts(removed.objects)[0]).toEqual(['Order', 2, 2, 0, 0]);
        expect(removed.exit).toBe(stays ? 3 : undefined);
        expect(left()).toEqual(stays ? { Account: 1, Task: 1 } : {});
      });

      /** The words a removal and its preview have for records the org dated anew as the run's user. */
      const REDATED =
        '      the org dated 2 of them anew as the user the run wrote as, as a call or an ' +
        'automation that ends late does: whether someone changed them too cannot be told, and ' +
        '--include-changed deletes them';

      /** The account and two orders in Draft, written by a part cut then taken up, or killed. */
      async function ordersInDraft(): Promise<void> {
        await begin('10:00:00');
        await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
        await wrote(
          'Order',
          '10:00:02',
          ORDERS.map((order) => [order, { AccountId: ACCOUNT.target, Status: 'Draft' }] as const),
        );
      }
      const twoItems = ITEMS.slice(0, 2).map(
        (item, n) => [item, { OrderId: ORDERS[n].target }] as const,
      );

      /** The orders stay, said to be dated anew, with their account; the items go. */
      async function expectOrdersKept(changedByAColleague = 0): Promise<void> {
        setClock(at('10:05:00'));
        expect(await run(['--remove', journal, '--target', 'TGT', '--preview'])).toBeUndefined();
        const redated = 2 - changedByAColleague;
        expect(said).toEqual(
          expect.arrayContaining([
            changedByAColleague > 0
              ? '  Order: 1 kept, changed since the run, 1 kept, dated anew since the run of 2'
              : '  Order: 2 kept, dated anew since the run of 2',
            ...(redated === 2 ? [REDATED] : []),
            '      what the run wrote under them is deleted all the same: 2 record(s) (OrderItem)',
          ]),
        );

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual([
          ['OrderItem', 2, 2, 0, 0],
          ['Order', 2, 0, 2, 0],
          ['Account', 1, 0, 0, 1, 'Order'],
        ]);
        expect(removed.objects[1]?.keptRedated).toBe(redated);
        expect(removed.objects[1]?.takenUnderKept).toEqual({ count: 2, objects: ['OrderItem'] });
        expect(removed.exit).toBe(3);

        expect((await remove('10:06:00', '--include-changed')).status).toBe('success');
        expect(left()).toEqual({});
      }

      describe('while it gave the orders their status back', () => {
        /** Give both orders the status of the call the clone was killed during, as the org ends it at `time`. */
        function activated(time: string, by = MEMORY_ORG_USER, status = 'Activated'): void {
          for (const order of ORDERS) {
            edited(
              'Order',
              order,
              time,
              { Status: status, ActivatedDate: at(time), ActivatedById: by },
              by,
            );
          }
        }

        /** Both orders and their items written, then a clone killed as it sent their status. */
        async function killedAsItGaveThem(lands: () => void, takenUp: boolean): Promise<void> {
          await ordersInDraft();
          for (const order of ORDERS) lines.push(['s', 'Order', order.target, 'Activated']);
          await wrote('OrderItem', '10:00:03', twoItems);
          setClock(at('10:00:04'));
          const statuses = ORDERS.map(({ target }) => ({ id: target, status: 'Activated' }));
          lines.push(JSON.parse(statusSentLine('Order', statuses, new Date(at('10:00:04')))));
          lands();
          if (takenUp) {
            await begin('10:02:00');
            for (const order of ORDERS) lines.push(['k', 'Order', order.target, 'past']);
            end('success', '10:02:05');
          }
          keepJournal();
        }

        it.each([
          ['never taken up', false],
          ['taken up', true],
        ])(
          'takes them with their account, activated by that call long after it was killed, %s',
          async (_how, takenUp) => {
            await killedAsItGaveThem(() => activated('10:00:43'), takenUp);

            const removed = await remove('10:05:00');

            expect(counts(removed.objects)).toEqual([
              ['OrderItem', 2, 2, 0, 0],
              ['Order', 2, 2, 0, 0],
              ['Account', 1, 1, 0, 0],
            ]);
            expect(removed.status).toBe('success');
            expect(removed.exit).toBeUndefined();
            expect(left()).toEqual({});
          },
        );

        it.each<[string, () => void]>([
          [
            'changed by hand after it landed, as the user the clone wrote as',
            () => {
              activated('10:00:43');
              for (const order of ORDERS) {
                edited('Order', order, '10:01:30', { Description: 'Call first' });
              }
            },
          ],
          ['activated by a colleague', () => activated('10:00:43', COLLEAGUE)],
          ['activated by hand long after that call could last', () => activated('10:15:00')],
          ['given another status', () => activated('10:00:43', MEMORY_ORG_USER, 'Closed')],
        ])('keeps them, and their account, %s', async (_what, lands) => {
          org.add('OrderStatus', { Id: '01s-Closed', ApiName: 'Closed', StatusCode: 'Activated' });
          await killedAsItGaveThem(lands, false);

          const removed = await remove('10:20:00');

          expect(removed.objects.find((o) => o.objectApiName === 'Order')).toMatchObject({
            deleted: 0,
            keptChanged: 2,
          });
          expect(removed.exit).toBe(3);
          expect(left()).toMatchObject({ Account: 1, Order: 2 });
        });
      });

      describe('while it filled in whom the contacts report to', () => {
        const CONTACTS = [1, 2, 3, 4].map((n) => copied('003', n));
        const [MANAGER, ...REPORTS] = CONTACTS;
        const managed = REPORTS.map(({ target }) => ({
          Id: target,
          ReportsToId: MANAGER?.target,
        }));
        /** The first of them alone. */
        const lone = managed.slice(0, 1);

        /** What answers the call the clone was killed during, for one it had an answer of. */
        let answered: UpdateKept | undefined;

        /** The lookups of `rows`, sent at `time`, kept in the journal as they go: what answers them. */
        function sending(
          time: string,
          rows: ReadonlyArray<Record<string, unknown>> = managed,
        ): UpdateKept {
          setClock(at(time));
          const call = `${part}.${++calls}`;
          const kept = new UpdatesKept((line) => void lines.push(JSON.parse(line)));
          return kept.goes(call, 'Contact', rows);
        }

        /** The org ends that call at `time`: each contact holds what it was sent. */
        const filled = (
          time: string,
          value = MANAGER?.target,
          by = MEMORY_ORG_USER,
          contacts = REPORTS,
        ): void => {
          for (const contact of contacts) {
            edited('Contact', contact, time, { ReportsToId: value }, by);
          }
        };

        /** What a removal says of the three it takes for what that call wrote. */
        const OF_THREE =
          "3 record(s) the run's user last changed after an update of the run that got no answer, " +
          'while the org could still run it, are taken for what that update wrote, not for a ' +
          'change made since.';

        /** The account and its contacts, then a clone killed as it filled in the lookup of three, or of `rows`. */
        async function killedAsItFilledThem(
          lands: () => void,
          takenUp = false,
          rows: ReadonlyArray<Record<string, unknown>> = managed,
        ): Promise<void> {
          await begin('10:00:00');
          await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
          await wrote(
            'Contact',
            '10:00:02',
            CONTACTS.map((contact) => [contact, { AccountId: ACCOUNT.target }] as const),
          );
          answered = sending('10:00:03', rows);
          lands();
          if (takenUp) {
            await begin('10:20:00');
            end('success', '10:20:05');
          }
          keepJournal();
        }

        it.each([
          ['never taken up, the call landed two seconds after', false, '10:00:05'],
          ['never taken up, the call landed a quarter of a minute after', false, '10:00:18'],
          ['taken up', true, '10:00:18'],
        ])('takes them with their account, %s', async (_how, takenUp, landed) => {
          await killedAsItFilledThem(() => filled(landed), takenUp);

          const removed = await remove('10:30:00');

          expect(counts(removed.objects)).toEqual([
            ['Contact', 4, 4, 0, 0],
            ['Account', 1, 1, 0, 0],
          ]);
          expect(removed.status).toBe('success');
          expect(removed.exit).toBeUndefined();
          expect(takenForAnUpdate(removed.objects)).toEqual([['Contact', OF_THREE]]);
          expect(left()).toEqual({});
        });

        it.each<[string, () => void]>([
          ['who report to someone else since', () => filled('10:00:05', copied('003', 9).target)],
          ['filled in by a colleague', () => filled('10:00:05', MANAGER?.target, COLLEAGUE)],
          ['filled in by hand long after that call could last', () => filled('10:15:00')],
          // Which it may be, or that call held on a lock: nothing tells.
          ['filled in minutes after that call went', () => filled('10:02:43')],
          [
            'changed by a colleague after it landed',
            () => {
              filled('10:00:05');
              for (const one of REPORTS) {
                edited('Contact', one, '10:00:12', { Phone: '1' }, COLLEAGUE);
              }
            },
          ],
          [
            'its own user came back to once it had landed',
            () => {
              filled('10:00:05');
              for (const one of REPORTS) edited('Contact', one, '10:05:30', { Phone: '1' });
            },
          ],
        ])('keeps those %s, and their account', async (_what, lands) => {
          await killedAsItFilledThem(lands);

          const removed = await remove('10:30:00');

          expect(counts(removed.objects)).toEqual([
            ['Contact', 4, 1, 3, 0],
            ['Account', 1, 0, 0, 1, 'Contact'],
          ]);
          expect(removed.exit).toBe(3);
          expect(takenForAnUpdate(removed.objects)).toEqual([]);
          expect(left()).toEqual({ Account: 1, Contact: 3 });
        });

        it.each<[string, ReadonlyArray<Record<string, unknown>>, () => void]>([
          ['of the three it wrote', managed, () => filled('10:00:05')],
          [
            'alone in that call',
            lone,
            () => filled('10:00:05', undefined, undefined, REPORTS.slice(0, 1)),
          ],
          [
            'of a call the network broke, sent again',
            managed,
            () => {
              setClock(at('10:00:07'));
              answered?.again();
              filled('10:00:08');
            },
          ],
        ])(
          'keeps the one its own user changed by hand once it had landed, %s, until told to take it',
          async (_which, rows, lands) => {
            await killedAsItFilledThem(
              () => {
                lands();
                edited('Contact', REPORTS[0] ?? ACCOUNT, '10:05:30', { Phone: '1' });
              },
              false,
              rows,
            );

            const removed = await remove('10:30:00');

            expect(counts(removed.objects)).toEqual([
              ['Contact', 4, 3, 1, 0],
              ['Account', 1, 0, 0, 1, 'Contact'],
            ]);
            expect(removed.exit).toBe(3);
            const others = rows.length - 1;
            expect(takenForAnUpdate(removed.objects)).toEqual(
              others > 0 ? [['Contact', OF_THREE.replace('3', String(others))]] : [],
            );
            expect(left()).toEqual({ Account: 1, Contact: 1 });

            const all = await remove('10:31:00', '--include-changed');
            expect(all.status).toBe('success');
            expect(takenForAnUpdate(all.objects)).toEqual([]);
            expect(left()).toEqual({});
          },
        );

        it.each([
          ['never taken up', false],
          ['taken up', true],
        ])(
          'takes those it had filled in for a minute before that call too, %s',
          async (_how, takenUp) => {
            await killedAsItFilledThem(() => {
              // Answered, a minute on, and followed by the one it was killed during.
              filled('10:00:50');
              setClock(at('10:00:51'));
              answered?.answered(REPORTS.at(-1)?.target);
              sending('10:01:02', [{ Id: MANAGER?.target ?? '', ReportsToId: null }]);
              edited('Contact', MANAGER ?? ACCOUNT, '10:01:04', { ReportsToId: null });
            }, takenUp);

            const removed = await remove('10:30:00');

            expect(counts(removed.objects)).toEqual([
              ['Contact', 4, 4, 0, 0],
              ['Account', 1, 1, 0, 0],
            ]);
            expect(left()).toEqual({});
          },
        );

        it('takes them by the summary of a run that ended, the answer of that call lost', async () => {
          await killedAsItFilledThem(() => {
            end('success', '10:00:10');
            filled('10:00:21');
          });
          keepSummary();
          const window = { first: at('10:00:01'), last: at('10:00:02') };
          const summary = JSON.parse(readFileSync(given, 'utf8')) as {
            result: Record<string, unknown>;
          };
          const said = new UpdatesSentRead();
          for (const line of journalText().split('\n')) said.take(line);
          summary.result.writtenBetween = { ...window, ...said.unanswered };
          writeFileSync(given, JSON.stringify(summary), 'utf8');

          expect((await remove('10:30:00')).status).toBe('success');
          expect(left()).toEqual({});
        });
      });

      it.each<[string, (() => void) | undefined]>([
        [
          'a colleague having changed one before it landed',
          () => edited('Order', ORDERS[1], '10:00:20', { Description: 'Call first' }, COLLEAGUE),
        ],
        ['nobody having changed any', undefined],
      ])(
        'keeps the orders whose items it was writing, dated anew as it landed, and says so, %s',
        async (_what, meanwhile) => {
          await ordersInDraft();
          await killedDuring('OrderItem', ['10:00:03', '10:00:43'], twoItems, meanwhile);
          await begin('10:02:00');
          end('success', '10:02:05');
          keepJournal();

          await expectOrdersKept();
        },
      );

      it.each<[string, string | undefined, number]>([
        ['nobody having changed any', undefined, 0],
        ['a colleague having changed one before that call went', '10:02:01', 0],
        ['a colleague having changed one before it landed', '10:02:20', 0],
        ['a colleague having changed one once it had landed', '10:02:50', 1],
      ])(
        'keeps the orders whose items a resume killed so was writing, and says so, %s',
        async (_what, time, changedLast) => {
          const change = (): void => {
            if (time) edited('Order', ORDERS[1], time, { Description: 'Call first' }, COLLEAGUE);
          };
          await ordersInDraft();
          end('cancelled', '10:00:05');
          await begin('10:02:00');
          if (time === '10:02:01') change();
          await killedDuring('OrderItem', ['10:02:03', '10:02:43'], twoItems, () => {
            if (time === '10:02:20') change();
          });
          if (time === '10:02:50') change();
          await begin('10:04:00');
          end('success', '10:04:05');
          keepJournal();

          await expectOrdersKept(changedLast);
        },
      );
    });

    describe('killed during a call the org ended long after, and never taken up', () => {
      const TASK = copied('00T', 8);

      /** The account, an order and the task a flow opened on it, then the order's two items, landed late. */
      async function killed(beforeItLands?: () => void, landed = '10:00:43'): Promise<void> {
        await begin('10:00:00');
        await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
        await wrote('Order', '10:00:02', [
          [ORDERS[0], { AccountId: ACCOUNT.target, Status: 'Draft' }],
        ]);
        org.add('Task', {
          Id: TASK.target,
          AccountId: ACCOUNT.target,
          WhatId: null,
          CreatedById: MEMORY_ORG_USER,
          LastModifiedById: MEMORY_ORG_USER,
        });
        await killedDuring(
          'OrderItem',
          ['10:00:03', landed],
          ITEMS.slice(0, 2).map((item, n) => [
            item,
            { OrderId: ORDERS[0].target, Quantity: n + 1 },
          ]),
          beforeItLands,
        );
        keepJournal();
      }

      it.each<[string, (() => void) | undefined]>([
        [
          'a colleague having changed it before',
          () => edited('Order', ORDERS[0], '10:00:20', { Description: 'Call first' }, COLLEAGUE),
        ],
        ['nobody having changed it', undefined],
      ])(
        'keeps the order dated anew as its items landed, and says so, until told to take it, %s',
        async (_what, meanwhile) => {
          await killed(meanwhile);
          // Dated by the call, and as the run's user: who changed it before is not told.
          expect(org.all('Order')[0]).toMatchObject({ LastModifiedById: MEMORY_ORG_USER });

          setClock(at('10:05:00'));
          expect(await run(['--remove', journal, '--target', 'TGT', '--preview'])).toBeUndefined();
          expect(said).toEqual(
            expect.arrayContaining([
              '  Order: 1 kept, dated anew since the run of 1',
              expect.stringContaining('whether someone changed it too cannot be told'),
            ]),
          );
          const removed = await remove('10:05:00');

          expect(counts(removed.objects)).toEqual([
            ['OrderItem', 2, 2, 0, 0],
            ['Order', 1, 0, 1, 0],
            ['Account', 1, 0, 0, 1, 'Order'],
          ]);
          expect(removed.objects[1]?.keptRedated).toBe(1);
          expect(removed.exit).toBe(3);
          expect(left()).toEqual({ Account: 1, Order: 1, Task: 1 });

          expect((await remove('10:06:00', '--include-changed')).status).toBe('success');
          expect(left()).toEqual({});
        },
      );

      it('goes whole when the call it was killed during ended with it', async () => {
        await killed(undefined, '10:00:05');

        expect((await remove('10:05:00')).status).toBe('success');
        expect(left()).toEqual({});
      });

      it('goes whole, its last records and their dates copied from the source, when that call wrote under none it had', async () => {
        await begin('10:00:00');
        await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
        await wrote('Product2', '10:00:02', [[PRODUCTS[0], { Name: 'P' }]]);
        await killedDuring(
          'Contact',
          ['10:00:03', '10:00:43'],
          [1, 2].map((n) => [
            copied('003', n),
            { LastName: `Contact ${n}`, CreatedDate: '2019-05-01T08:00:00.000+0000' },
          ]),
        );
        keepJournal();

        expect((await remove('10:05:00')).status).toBe('success');
        expect(left()).toEqual({});
      });

      it('leaves the one record found of its call when it came long after: a person may have typed it in, told of the stop', async () => {
        await begin('10:00:00');
        await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
        await killedDuring(
          'Contact',
          ['10:00:03', '10:00:43'],
          [[copied('003', 1), { LastName: 'Marked', AccountId: ACCOUNT.target }]],
        );
        keepJournal();

        const removed = await remove('10:05:00');

        // Kept with the account it hangs from, and named by its Id.
        expect(removed.exit).toBe(3);
        expect(left()).toEqual({ Account: 1, Contact: 1 });
        expect(await run(['--remove', journal, '--target', 'TGT', '--preview'])).toBeUndefined();
        expect(said.join('\n')).toContain(
          `kept as no record of the run, ${copied('003', 1).target}`,
        );
      });

      it('leaves the account a colleague changed before it landed, until told to take it', async () => {
        await killed(() => edited('Account', ACCOUNT, '10:00:20', { Phone: '1' }, COLLEAGUE));

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual([
          ['OrderItem', 2, 2, 0, 0],
          ['Order', 1, 0, 1, 0],
          ['Account', 1, 0, 1, 0],
        ]);
        expect(removed.objects.map((o) => o.keptRedated)).toEqual([undefined, 1, undefined]);
        expect(removed.exit).toBe(3);
        expect(left()).toEqual({ Account: 1, Order: 1, Task: 1 });

        expect((await remove('10:06:00', '--include-changed')).status).toBe('success');
        expect(left()).toEqual({});
      });

      it('leaves the task made with its account that a colleague changed before it landed, and the account', async () => {
        await killed(() => edited('Task', TASK, '10:00:20', { Subject: 'Call first' }, COLLEAGUE));

        const removed = await remove('10:05:00');

        expect(counts(removed.objects).at(-1)).toEqual(['Account', 1, 0, 0, 1, 'Task', 'Order']);
        expect(left()).toEqual({ Account: 1, Order: 1, Task: 1 });
      });

      describe.each([
        ['behind', 3_600_000],
        ['ahead of', -3_600_000],
      ])('by a machine then an hour %s the org’s clock, set right since', (_way, ahead) => {
        it('goes whole when its last call ended with it', async () => {
          await killed(undefined, '10:00:05');
          byAMachine(ahead);

          expect((await remove('13:00:00')).status).toBe('success');
          expect(left()).toEqual({});
        });

        it('keeps the order dated anew as its items landed long after', async () => {
          await killed(() =>
            edited('Order', ORDERS[0], '10:00:20', { Description: 'Call first' }, COLLEAGUE),
          );
          byAMachine(ahead);

          const removed = await remove('13:00:00');

          expect(removed.objects[1]).toMatchObject({ objectApiName: 'Order', keptRedated: 1 });
          expect(left()).toEqual({ Account: 1, Order: 1, Task: 1 });
        });

        it('keeps the account a colleague changed minutes after', async () => {
          await killed(undefined, '10:00:05');
          byAMachine(ahead);
          edited('Account', ACCOUNT, '10:10:00', { Phone: '1' }, COLLEAGUE);

          const removed = await remove('13:00:00');

          expect(counts(removed.objects)).toEqual([
            ['OrderItem', 2, 2, 0, 0],
            ['Order', 1, 1, 0, 0],
            ['Account', 1, 0, 1, 0],
          ]);
          expect(removed.exit).toBe(3);
          expect(left()).toEqual({ Account: 1, Task: 1 });
        });
      });

      it('finds nothing of that call by the gap now, from a journal that kept no reading of the clock', async () => {
        await killed(undefined, '10:00:05');
        byAMachine(3_600_000, false);

        setClock(at('13:00:00'));
        expect(await run(['--remove', journal, '--target', 'TGT', '--json'])).toBe(3);
        expect(left()).toMatchObject({ Account: 1, Order: 1, OrderItem: 2 });
      });
    });

    it('says of the orders an automation dated anew once the resume had its answer that nobody may have changed them', async () => {
      await ordersRun([], {
        afterTheItems: () => {
          for (const order of ORDERS) edited('Order', order, '10:02:03', { Total: 1 });
        },
      });

      const removed = await remove('10:05:00');

      expect(removed.objects.find((o) => o.objectApiName === 'Order')).toMatchObject({
        deleted: 0,
        keptChanged: 2,
        keptRedated: 2,
      });
      expect(await run(['--remove', journal, '--target', 'TGT'])).toBe(3);
      expect(said).toEqual(
        expect.arrayContaining([
          expect.stringContaining('Order: 2 kept, dated anew since the run'),
          expect.stringContaining('whether someone changed them too cannot be told'),
        ]),
      );
    });

    describe('the resume killed as it wrote to the records of the part before, minutes after its last call', () => {
      /**
       * What someone does at 10:06, the resume having written its order at
       * 10:02 and updating another at 10:08, killed before the answer when
       * told so.
       */
      async function killedInItsUpdates(
        at1006: () => void,
        again: boolean,
        beforeTheAnswer = false,
      ): Promise<void> {
        const draft = { AccountId: ACCOUNT.target, Status: 'Draft' };
        await begin('10:00:00');
        await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
        await wrote('Order', '10:00:02', [[ORDERS[0], draft]]);
        setClock(at('10:00:02'));
        org.add('Task', {
          Id: copied('00T', 7).target,
          AccountId: ACCOUNT.target,
          WhatId: null,
          CreatedById: MEMORY_ORG_USER,
          LastModifiedById: MEMORY_ORG_USER,
        });
        end('cancelled', '10:00:05');
        await begin('10:02:00');
        await wrote('Order', '10:02:01', [[ORDERS[1], draft]]);
        // Linked to, as made by the target when the part before wrote.
        lines.push(['e', copied('00T', 7).source, copied('00T', 7).target, 'Task']);
        at1006();
        await updated('Order', ORDERS[0], '10:08:00', { Status: 'Draft' });
        if (beforeTheAnswer) lines.pop();
        else lines.push(['p', ORDERS[0].target, 'Pricebook2Id']);
        if (again) {
          await begin('10:10:00');
          end('success', '10:10:05');
        }
        keepJournal();
      }

      it.each([
        ['removed as it stands', false],
        ['taken up again', true],
      ])(
        'keeps the order it had written, a colleague having changed it since, %s',
        async (_what, again) => {
          await killedInItsUpdates(
            () => edited('Order', ORDERS[1], '10:06:00', { Description: 'Call first' }, COLLEAGUE),
            again,
          );

          const removed = await remove('10:15:00');

          expect(counts(removed.objects)).toEqual([
            ['Order', 2, 1, 1, 0],
            ['Account', 1, 0, 0, 1, 'Order'],
          ]);
          expect(removed.exit).toBe(3);
          expect(org.all('Order').map((order) => order.Description)).toEqual(['Call first']);
        },
      );

      it('keeps the task it had linked to, a colleague having changed it since, and the account', async () => {
        await killedInItsUpdates(() => {
          setClock(at('10:06:00'));
          org.edit('Task', copied('00T', 7).target, { Subject: 'Call first' }, COLLEAGUE);
        }, false);

        await remove('10:15:00');

        expect(left()).toEqual({ Account: 1, Task: 1 });
      });

      it.each([
        ['removed as it stands', false, false],
        ['taken up again', true, false],
        ['killed before the answer', false, true],
        ['killed before the answer and taken up again', true, true],
      ])(
        'takes all of it, its last update included, when nobody changed anything, %s',
        async (_what, again, beforeTheAnswer) => {
          await killedInItsUpdates(() => undefined, again, beforeTheAnswer);

          expect((await remove('10:15:00')).status).toBe('success');
          expect(left()).toEqual({});
        },
      );

      describe.each([
        ['behind', 3_600_000],
        ['ahead of', -3_600_000],
      ])('by a machine then an hour %s the org’s clock, set right since', (_way, ahead) => {
        it('takes all of it, its last update included, when nobody changed anything', async () => {
          await killedInItsUpdates(() => undefined, false, true);
          byAMachine(ahead);

          expect((await remove('13:00:00')).status).toBe('success');
          expect(left()).toEqual({});
        });

        it('keeps the orders someone changed once it was killed, as the run’s user even', async () => {
          await killedInItsUpdates(() => undefined, false, true);
          byAMachine(ahead);
          edited('Order', ORDERS[0], '10:30:00', { Description: 'Call first' });
          edited('Order', ORDERS[1], '10:30:00', { Description: 'Call first' }, COLLEAGUE);

          const removed = await remove('13:00:00');

          expect(counts(removed.objects)[0]).toEqual(['Order', 2, 0, 2, 0]);
          expect(left()).toMatchObject({ Order: 2 });
        });
      });
    });

    it('leaves nothing of the run in the inventory once the items went with an order it kept', async () => {
      await ordersRun([0, 1]);
      edited('Order', ORDERS[1], '10:04:00', { Description: 'Call first' }, COLLEAGUE);
      await remove('10:05:00');
      expect(await inventoried()).toMatchObject({ Order: 1, OrderItem: 2 });

      // By hand, the order, which takes its items along.
      edited('Order', ORDERS[1], '10:06:00', { Status: 'Draft' }, COLLEAGUE);
      await org.destroy('Order', [ORDERS[1].target]);
      expect(left()).not.toHaveProperty('OrderItem');
      const again = await remove('10:07:00');

      expect(again.status).toBe('success');
      expect(again.objects.find((o) => o.objectApiName === 'OrderItem')).toMatchObject({
        planned: 2,
        alreadyGone: 2,
        keptDependents: 0,
      });
      expect(await inventoried()).toEqual({});
    });

    it('leaves nothing of the run in the inventory once --include-changed took what a removal had kept', async () => {
      await ordersRun([0, 1]);
      edited('Order', ORDERS[1], '10:04:00', { Description: 'Call first' }, COLLEAGUE);
      await remove('10:05:00');

      const again = await remove('10:06:00', '--include-changed');

      expect(again.status).toBe('success');
      expect(again.exit).toBeUndefined();
      expect(await inventoried()).toEqual({});
    });
  });

  /*
   * A retry sets the order of the run it retries back to Draft for the items
   * that run was refused; the org kept it activated, and the journal of the
   * retry said it had given the order its status back: a write of the run's,
   * which its window ran on to. What someone changed in between, signed in as
   * the user of the run, passed for the run's, and went.
   */
  it('keeps what someone changed since a run was killed, before they changed an order the org had refused it', async () => {
    const ACCOUNT = copied('001', 1);
    const CONTACTS = [1, 2].map((n) => copied('003', n));
    const ORDER = copied('801', 1);
    setClock(at('09:00:00'));
    org.add('Order', { Id: ORDER.target, Status: 'Activated' });
    await begin('10:00:00');
    await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
    await wrote(
      'Contact',
      '10:00:02',
      CONTACTS.map((contact) => [contact, { AccountId: ACCOUNT.target }]),
    );
    const before = journalText();
    const file = memoryRunFile(before);
    const store = ForgeRunStore.open(file);
    store.oweStatus('Order', ORDER.target, 'Activated');
    store.noteHeldAs('Order', ORDER.target, 'unknown');
    store.keptStatus('Order', ORDER.target);
    store.close();
    const said = file.text().slice(before.length).split('\n').filter(Boolean);
    lines.push(...said.map((line): unknown => JSON.parse(line)));
    keepJournal();

    edited('Contact', CONTACTS[0], '10:04:00', { Phone: '1' });
    edited('Order', ORDER, '10:05:00', { Description: 'Call first' });

    const removed = await remove('10:15:00');

    expect(counts(removed.objects)).toEqual([
      ['Contact', 2, 1, 1, 0],
      ['Account', 1, 0, 0, 1, 'Contact'],
    ]);
    expect(removed.exit).toBe(3);
  });

  /*
   * `sandforge audit --left` went on naming four prices of a run nothing was
   * left of: its removal had been given a copy of its journal, and the one of
   * the journals folder said nothing of it; asked of that one, it found the
   * prices nowhere and exited 3, each time.
   */
  describe('what the journals folder says is left of a run', () => {
    const ACCOUNT = copied('001', 1);
    const CONTACTS = [1, 2].map((n) => copied('003', n));
    const contacts: Rows = CONTACTS.map((contact) => [contact, { AccountId: ACCOUNT.target }]);

    /** An account and its two contacts, written in one part or two, and a copy of their journal elsewhere. */
    async function aRun(inParts: boolean): Promise<string> {
      await begin('10:00:00');
      await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
      if (inParts) {
        end('cancelled', '10:00:02');
        await begin('10:02:00');
      }
      await wrote('Contact', '10:02:01', contacts);
      end('success', '10:02:05');
      keepJournal();
      const copy = join(dir, 'copy of the run.ndjson');
      copyFileSync(journal, copy);
      return copy;
    }

    it.each([
      ['written in one go', false],
      ['cut and taken up', true],
    ])('is nothing once a copy of its journal took it back, the run %s', async (_what, inParts) => {
      given = await aRun(inParts);
      expect(await inventoried()).toEqual({ Account: 1, Contact: 2 });

      expect((await remove('10:05:00')).status).toBe('success');

      expect(await inventoried()).toEqual({});
      given = journal;
      expect((await remove('10:06:00')).objects).toEqual([]);
    });

    it.each([
      ['written in one go', false],
      ['cut and taken up', true],
    ])('is what that copy left, which either then takes, the run %s', async (_what, inParts) => {
      const copy = await aRun(inParts);
      given = copy;
      edited('Contact', CONTACTS[0], '10:04:00', { Phone: '1' }, COLLEAGUE);

      expect((await remove('10:05:00')).exit).toBe(3);
      expect(await inventoried()).toEqual({ Account: 1, Contact: 1 });

      // By the journal itself, what that removal deleted is planned no more.
      given = journal;
      const rest = await remove('10:06:00', '--include-changed');
      expect(rest.objects.map((o) => o.planned)).toEqual([1, 1]);
      expect(rest.status).toBe('success');
      expect(await inventoried()).toEqual({});
      // And by the copy, what the journal's removal took.
      given = copy;
      expect((await remove('10:07:00')).objects).toEqual([]);
    });

    it('is nothing once a copy of its journal took it back, the run killed during a call', async () => {
      await begin('10:00:00');
      await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
      await killedDuring('Contact', ['10:00:03', '10:00:05'], contacts);
      keepJournal();
      given = join(dir, 'copy of the run.ndjson');
      copyFileSync(journal, given);
      expect(await inventoryRows()).toMatchObject([{ inFlightCall: { rows: 2 } }]);

      expect((await remove('10:05:00')).status).toBe('success');

      expect(left()).toEqual({});
      expect(await inventoryRows()).toEqual([]);
    });

    describe('the run killed during a call, that call looked for once from a copy of its journal alone', () => {
      const NAMED: Rows = CONTACTS.map((contact, n) => [contact, { LastName: `Contact ${n}` }]);
      beforeEach(async () => {
        await begin('10:00:00');
        await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
        await killedDuring('Contact', ['10:00:03', '10:00:05'], NAMED);
        keepJournal();
        given = join(dir, 'copy of the run.ndjson');
        copyFileSync(journal, given);
      });

      it('names the contact a colleague changed, and no other record, once the next removal has read it for the call too', async () => {
        edited('Contact', CONTACTS[0], '10:04:00', { Phone: '1' }, COLLEAGUE);
        let reads = 0;
        unanswered = (soql) => / FROM Contact WHERE CreatedById = /.test(soql) && ++reads === 2;
        setClock(at('10:15:00'));
        expect(await run(['--remove', given, '--target', 'TGT', '--json'])).toBe(3);
        expect(reads).toBe(2);
        expect(left()).toEqual({ Contact: 1 });
        expect(await inventoryRows()).toMatchObject([{ inFlightCall: { rows: 2 } }]);

        expect((await remove('10:16:00')).exit).toBe(3);
        expect(await inventoried()).toEqual({ Contact: 1 });

        expect((await remove('10:17:00', '--include-changed')).status).toBe('success');
        expect(left()).toEqual({});
        expect(await inventoryRows()).toEqual([]);
      });

      it('lets a removal by the copy take the contact it does not name, a colleague having changed the name it is told by', async () => {
        const reconcileAt = ForgeRunJournal.prototype.reconcileAt;
        let failed = false;
        vi.spyOn(ForgeRunJournal.prototype, 'reconcileAt').mockImplementation(async function (
          this: ForgeRunJournal,
          filePath,
          target,
        ) {
          if (filePath === journal && !failed) {
            failed = true;
            throw new Error('the org does not answer');
          }
          return await reconcileAt.call(this, filePath, target);
        });
        setClock(at('10:03:00'));
        await expect(run(['--remove', given, '--target', 'TGT'])).rejects.toThrow(
          'the org does not answer',
        );
        expect(left()).toEqual({ Account: 1, Contact: 2 });
        edited('Contact', CONTACTS[0], '10:04:00', { LastName: 'Typed' }, COLLEAGUE);

        expect((await remove('10:15:00')).exit).toBe(3);
        expect(left()).toEqual({ Contact: 1 });
        expect(existsSync(removalsPath(journal))).toBe(true);

        const rest = await remove('10:16:00', '--include-changed');
        expect(counts(rest.objects)).toEqual([['Contact', 1, 1, 0, 0]]);
        expect(rest.status).toBe('success');
        expect(left()).toEqual({});

        // Its call is still one to look for, the name it is told by changed,
        // until the next removal finds nothing of it left.
        expect(await inventoryRows()).toMatchObject([{ inFlightCall: { rows: 1 } }]);
        await remove('10:17:00');
        expect(await inventoryRows()).toEqual([]);
      });
    });

    /*
     * A clone killed one second after it sent ten contacts, the org holding
     * the call on a lock, and removed at once: its look found none of them,
     * the call was closed, and the ten the org wrote a moment later were no
     * one's any more.
     */
    describe('the run killed during a call the org is still running', () => {
      const NAMED: Rows = CONTACTS.map((contact, n) => [contact, { LastName: `Contact ${n}` }]);
      const UNDERWAY = {
        objectApiName: 'Contact',
        rows: 2,
        sentAt: at('10:00:03'),
        until: '2026-12-22T10:10:03Z',
      };

      beforeEach(async () => {
        await begin('10:00:00');
        await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
        sent('Contact', '10:00:03', NAMED);
        keepJournal();
      });

      afterEach(() => {
        process.exitCode = undefined;
      });

      it('takes what is there, ends partial with the call named, and the next one takes what it wrote', async () => {
        setClock(at('10:01:00'));
        const preview = await previewed();
        expect(preview.callsUnderway).toEqual([UNDERWAY]);
        expect(process.exitCode).toBe(3);

        stdout = [];
        expect(await run(['--remove', given, '--target', 'TGT', '--json'])).toBe(3);

        const { result } = JSON.parse(stdout.join('')) as {
          result: { status: string; callsUnderway?: unknown[]; mayHaveBeenWritten?: number };
        };
        expect(result).toMatchObject({ status: 'partial', callsUnderway: [UNDERWAY] });
        // Not among the rows no removal reaches: the next one does.
        expect(result.mayHaveBeenWritten ?? 0).toBe(0);
        expect(left()).toEqual({});
        expect(await inventoryRows()).toMatchObject([{ inFlightCall: { rows: 2 } }]);

        // The org ends the call, its rows written after the removal.
        setClock(at('10:01:30'));
        await writes.insertRecords(TARGET_ORG, 'Contact', madeOf(NAMED));

        const rest = await remove('10:12:00');
        expect(rest).toMatchObject({ exit: undefined, status: 'success' });
        expect(rest).not.toHaveProperty('callsUnderway');
        expect(counts(rest.objects)).toEqual([['Contact', 2, 2, 0, 0]]);
        expect(left()).toEqual({});
        expect(await inventoryRows()).toEqual([]);
      });

      it('says so in words, with the time the same line takes what the call wrote', async () => {
        setClock(at('10:01:00'));

        expect(await run(['--remove', given, '--target', 'TGT'])).toBe(3);

        expect(said).toContain(
          '2 Contact row(s) went in a call sent at 2026-12-22T10:00:03.000Z, which TGT may still ' +
            'be running: run this line again from 2026-12-22T10:10:03Z, in about 10 minute(s), ' +
            'which deletes what it wrote.',
        );
      });

      it('has nothing more to say once the call is over with nothing written', async () => {
        const removed = await remove('10:12:00');

        expect(removed).toMatchObject({ exit: undefined, status: 'success' });
        expect(removed).not.toHaveProperty('callsUnderway');
        expect(left()).toEqual({});
        expect(await inventoryRows()).toEqual([]);
      });

      it('is no success either of a run that wrote nothing else yet', async () => {
        lines = lines.filter((line) => !JSON.stringify(line).includes(ACCOUNT.source));
        lines = lines.filter((line) => !JSON.stringify(line).startsWith('["a"'));
        keepJournal();
        setClock(at('10:01:00'));

        expect(await run(['--remove', given, '--target', 'TGT'])).toBe(3);

        expect(said.join('\n')).toContain('run this line again from 2026-12-22T10:10:03Z');
        expect(said.join('\n')).not.toContain('there is nothing of it to remove');
      });
    });

    it('is left to the journal of another run that has the name of the copy’s', async () => {
      given = await aRun(false);
      writeFileSync(
        journal,
        readFileSync(journal, 'utf8').replace(
          `"targetOrgId":"${TARGET_ORG}"`,
          '"targetOrgId":"00D000000000009AAA"',
        ),
        'utf8',
      );

      expect((await remove('10:05:00')).status).toBe('success');

      expect(existsSync(removalsPath(journal))).toBe(false);
    });

    describe('one contact of it found nowhere', () => {
      const REMOVE = () => ['--remove', given, '--target', 'TGT'];
      const settle = (...more: string[]) => run([...REMOVE(), '--accept-not-visible', ...more]);
      beforeEach(async () => {
        await aRun(false);
        await org.destroy('Contact', [CONTACTS[1].target]);
        org.purge(CONTACTS[1].target);
        setClock(at('10:05:00'));
      });

      it('names what settles it, and stays left until it is given', async () => {
        for (const time of ['10:05:00', '10:06:00']) {
          said = [];
          setClock(at(time));
          expect(await run(REMOVE())).toBe(3);
          expect(said).toContainEqual(expect.stringMatching(/--accept-not-visible/));
          expect(await inventoried()).toEqual({ Contact: 1 });
        }
        expect(left()).toEqual({});
      });

      it('is settled as gone at the word of who removes the run, noted so, and left no more', async () => {
        expect(await run(REMOVE())).toBe(3);
        stdout = [];
        setClock(at('10:06:00'));

        expect(await settle('--json')).toBeUndefined();

        const { result } = JSON.parse(stdout.join('')) as {
          result: { status: string; objects: ForgeUndoObjectResult[] };
        };
        expect(result.status).toBe('success');
        expect(result.objects).toEqual([
          expect.objectContaining({
            objectApiName: 'Contact',
            planned: 1,
            deleted: 0,
            acceptedGone: 1,
          }),
        ]);
        expect(result.objects[0]).not.toHaveProperty('notVisible');
        expect(JSON.parse(readFileSync(removalsPath(journal), 'utf8'))).toMatchObject({
          removalLeft: [],
          acceptedGone: [{ at: at('10:06:00'), objects: [{ objectApiName: 'Contact', count: 1 }] }],
        });
        expect(await inventoried()).toEqual({});

        // Said by the next removal no more, and still noted after it.
        said = [];
        expect(await run(REMOVE())).toBeUndefined();
        expect(said).toContain('nothing left of the run to delete');
      });

      it('is settled by the removal that takes the rest, which says it apart', async () => {
        expect(await settle()).toBeUndefined();

        expect(said).toContainEqual(
          expect.stringContaining(
            'Contact: 1 deleted, 1 found nowhere, settled as gone at your word (--accept-not-visible) of 2',
          ),
        );
        expect(left()).toEqual({});
        expect(await inventoried()).toEqual({});
      });

      it('is not settled for a user who may not see it: nothing is deleted', async () => {
        org.add('UserPermissionAccess', { Id: '', PermissionsViewAllData: false });

        expect(await settle('--json')).toBe(1);

        expect(stderr.join('\n')).toContain('refused (NOT_VISIBLE_UNPROVEN)');
        expect(stderr.join('\n')).toContain('no View All Data');
        expect(JSON.parse(stdout.join(''))).toMatchObject({
          refused: { code: 'NOT_VISIBLE_UNPROVEN' },
        });
        expect(org.deletes.length).toBe(1);
        expect(await inventoried()).toEqual({ Account: 1, Contact: 2 });
      });

      it('is not settled while the recycle bin cannot be read', async () => {
        vi.spyOn(org, 'queryDeleted').mockRejectedValue(new Error('the bin does not answer'));

        expect(await settle()).toBe(3);

        expect(said.join('\n')).toContain('Not visible: 1 record(s)');
        expect(said.join('\n')).toContain('the bin does not answer');
        // Not said to be out of a bin no one read, nor sent back to the option just given.
        expect(said).toContain(
          '1 record(s) of the run not found in TGT count as left: its recycle bin, where they ' +
            'may be, could not be read. Run the removal again once it answers',
        );
        expect(said).toContainEqual(
          expect.stringContaining(
            '1 not visible to this user (not found, and the recycle bin could not be read)',
          ),
        );
        expect(said.join('\n')).not.toMatch(/nor in (?:its|the) recycle bin|settles them/);
        expect(await inventoried()).toEqual({ Contact: 1 });
      });
    });
  });

  /*
   * A preview once counted as kept, or left out, what the removal run next
   * deleted: it said what it found of the call a killed run had under way, and
   * planned without it. Each story is told to the end of the command: the
   * preview, then the removal it announced, object by object (`remove`), as
   * the run was left and once it was taken up; asked again, then asked to take
   * what changed since too.
   */
  describe('counted by its preview as it is then done, whatever happened to the run', () => {
    const ACCOUNT = copied('001', 1);
    const ORDERS = [1, 2].map((n) => copied('801', n));
    const ITEMS = [1, 2, 3, 4].map((n) => copied('802', n));
    const TASK = copied('00T', 8);
    /** The platform's own user, who writes as a flow does on its own time. */
    const ROBOT = '005000000000088AAA';
    const OWNER = MEMORY_ORG_USER;

    const orders: Rows = ORDERS.map((order, n) => [
      order,
      { AccountId: ACCOUNT.target, Status: 'Draft', Name: `Order ${n}` },
    ]);
    const items: Rows = ITEMS.slice(0, 2).map((item, n) => [
      item,
      { OrderId: ORDERS[n].target, Quantity: n + 1 },
    ]);
    const typed = { Description: 'Call first' };

    /** Open a task on the account at `time`, as `by`. */
    function opened(time: string, by = OWNER): void {
      setClock(at(time));
      org.add('Task', {
        Id: TASK.target,
        AccountId: ACCOUNT.target,
        WhatId: null,
        CreatedById: by,
        LastModifiedById: by,
      });
    }

    async function accountWritten(): Promise<void> {
      await begin('10:00:00');
      await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
    }
    async function ordersWritten(): Promise<void> {
      await accountWritten();
      await wrote('Order', '10:00:02', orders);
    }
    /** The run killed as it wrote its orders, landed forty seconds later. */
    async function killedInItsOrders(...landed: string[]): Promise<void> {
      await accountWritten();
      const [first = '10:00:43', ...others] = landed;
      await killedDuring('Order', ['10:00:03', first, ...others], orders);
    }
    /** The run killed as it wrote the items of its orders, landed so, `meanwhile` before that. */
    async function killedInItsItems(meanwhile?: () => void): Promise<void> {
      await ordersWritten();
      await killedDuring('OrderItem', ['10:00:03', '10:00:43'], items, meanwhile);
    }
    /** The same through a Bulk API job, which goes on for minutes. */
    async function killedInItsJob(meanwhile?: () => void): Promise<void> {
      await ordersWritten();
      const landed = ['10:00:03', '10:03:00', '10:05:00'] as const;
      await killedDuring('OrderItem', landed, items, meanwhile, '10:08:00');
    }

    /**
     * The run writes a product first, then its orders, is killed as `then`
     * says, and the product goes from the org and its recycle bin: nothing
     * there dates the run any more.
     */
    async function undatedOnceKilled(then: () => Promise<void>): Promise<void> {
      const product = copied('01t', 1);
      await begin('10:00:00');
      await wrote('Product2', '10:00:01', [[product, { Name: 'P' }]]);
      await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
      await wrote('Order', '10:00:02', orders);
      await then();
      await org.destroy('Product2', [product.target]);
      org.purge(product.target);
    }
    const itsItems = (): Promise<void> =>
      killedDuring('OrderItem', ['10:00:03', '10:00:43'], items);
    /** Stories of a run its first record is gone for good of. */
    const UNDATED: Array<[string, () => Promise<void>]> = [
      [
        'its first record gone for good, nobody touching anything',
        () => undatedOnceKilled(itsItems),
      ],
      [
        'its first record gone for good, a colleague changing an order since',
        () =>
          undatedOnceKilled(async () => {
            await itsItems();
            edited('Order', ORDERS[1], '10:01:20', typed, COLLEAGUE);
          }),
      ],
      [
        'its first record gone for good, the run’s own user changing the account since',
        () =>
          undatedOnceKilled(async () => {
            await itsItems();
            edited('Account', ACCOUNT, '10:01:20', { Phone: '1' });
          }),
      ],
      [
        'its first record gone for good, a colleague changing an order as a job goes on and one since',
        () =>
          undatedOnceKilled(async () => {
            const landed = ['10:00:03', '10:03:00', '10:05:00'] as const;
            await killedDuring('OrderItem', landed, items, undefined, '10:08:00');
            edited('Order', ORDERS[0], '10:06:00', typed, COLLEAGUE);
            edited('Order', ORDERS[1], '10:09:00', typed, COLLEAGUE);
          }),
      ],
      [
        'its first record gone for good, a colleague changing an order before its window opens again',
        () =>
          undatedOnceKilled(async () => {
            await itsItems();
            edited('Order', ORDERS[1], '10:05:00', typed, COLLEAGUE);
            end('interrupted', '10:10:00');
          }),
      ],
      [
        'its first record gone for good, its journal of a version that kept no time of its calls, a colleague changing an order since',
        () =>
          undatedOnceKilled(async () => {
            await wrote('OrderItem', '10:00:03', items);
            edited('Order', ORDERS[1], '10:01:20', typed, COLLEAGUE);
            lines = lines.filter((line) => !Array.isArray(line) || line[0] === 'c');
          }),
      ],
    ];

    const KILLED: Array<[string, () => Promise<void>]> = [
      ['nobody touching anything', () => killedInItsItems()],
      [
        'the run’s own user changing an order and the account by hand before it lands',
        () =>
          killedInItsItems(() => {
            edited('Order', ORDERS[1], '10:00:20', typed);
            edited('Account', ACCOUNT, '10:00:25', { Phone: '1' });
          }),
      ],
      [
        'its items on prices it wrote, an order changed by hand before they land',
        async () => {
          const [book, product, price] = [copied('01s', 1), copied('01t', 1), copied('01u', 1)];
          await begin('10:00:00');
          await wrote('Product2', '10:00:01', [[product, { Name: 'P' }]]);
          await wrote('Pricebook2', '10:00:01', [[book, { Name: 'B' }]]);
          const priced = { Pricebook2Id: book.target, Product2Id: product.target };
          await wrote('PricebookEntry', '10:00:01', [[price, priced]]);
          await wrote('Account', '10:00:01', [[ACCOUNT, { Name: 'A' }]]);
          await wrote('Order', '10:00:02', orders);
          const onPrices: Rows = items.map(([item, values]) => [
            item,
            { ...values, PricebookEntryId: price.target, Product2Id: product.target },
          ]);
          await killedDuring('OrderItem', ['10:00:03', '10:00:43'], onPrices, () =>
            edited('Order', ORDERS[1], '10:00:20', typed),
          );
        },
      ],
      [
        'a colleague changing an order before its item lands',
        () => killedInItsItems(() => edited('Order', ORDERS[1], '10:00:20', typed, COLLEAGUE)),
      ],
      [
        'a colleague changing the account before it lands',
        () =>
          killedInItsItems(() => edited('Account', ACCOUNT, '10:00:20', { Phone: '1' }, COLLEAGUE)),
      ],
      [
        'a colleague changing an order whose item was written before, the other’s landing',
        async () => {
          await ordersWritten();
          await wrote('OrderItem', '10:00:02', [items[1]]);
          await killedDuring('OrderItem', ['10:00:03', '10:00:43'], [items[0]], () =>
            edited('Order', ORDERS[1], '10:00:20', typed, COLLEAGUE),
          );
        },
      ],
      [
        'a colleague changing the task a flow made as the run wrote, before it lands',
        async () => {
          await ordersWritten();
          opened('10:00:02');
          await killedDuring('OrderItem', ['10:00:03', '10:00:43'], items, () =>
            edited('Task', TASK, '10:00:20', { Subject: 'Call first' }, COLLEAGUE),
          );
        },
      ],
      [
        'the run’s own user changing the task a flow made as the run wrote, before it lands',
        async () => {
          await ordersWritten();
          opened('10:00:02');
          await killedDuring('OrderItem', ['10:00:03', '10:00:43'], items, () =>
            edited('Task', TASK, '10:00:20', { Subject: 'Call first' }),
          );
        },
      ],
      [
        'a colleague changing the task a flow made as it landed',
        async () => {
          await killedInItsItems();
          opened('10:00:43');
          edited('Task', TASK, '10:00:48', { Subject: 'Call first' }, COLLEAGUE);
        },
      ],
      [
        'the run’s own user changing an order by hand once it has landed',
        async () => {
          await killedInItsItems();
          edited('Order', ORDERS[1], '10:00:48', typed);
        },
      ],
      [
        'a colleague changing an order once it has landed',
        async () => {
          await killedInItsItems();
          edited('Order', ORDERS[1], '10:01:20', typed, COLLEAGUE);
        },
      ],
      ...(
        [
          ['the run’s own user', '10:00:48', OWNER],
          ['the run’s own user', '10:01:13', OWNER],
          ['a colleague', '10:00:48', COLLEAGUE],
        ] as const
      ).map(([who, time, by]): [string, () => Promise<void>] => [
        `${who} changing at ${time} an order it wrote`,
        async () => {
          await killedInItsOrders();
          edited('Order', ORDERS[1], time, typed, by);
        },
      ]),
      [
        'the run’s own user changing the task a flow made as it landed',
        async () => {
          await killedInItsOrders();
          opened('10:00:43');
          edited('Task', TASK, '10:00:48', { Subject: 'Call first' });
        },
      ],
      ...(['10:00:44', '10:00:48'] as const).map((time): [string, () => Promise<void>] => [
        `a task opened under the account at ${time}`,
        async () => {
          await killedInItsOrders();
          opened(time);
        },
      ]),
      ...([1, 2, 3, 5, 9] as const).map((late): [string, () => Promise<void>] => [
        `its automation changing the orders ${late} s after they were created`,
        async () => {
          await killedInItsOrders();
          for (const order of ORDERS) edited('Order', order, `10:00:${43 + late}`, { Total: 1 });
        },
      ]),
      ['its rows created in two saves', () => killedInItsOrders('10:00:43', '10:01:20')],
      [
        'the run’s own user opening a task between two of its saves, minutes apart',
        async () => {
          await killedInItsOrders('10:00:43', '10:05:00');
          opened('10:02:00');
        },
      ],
      [
        'its rows dated as in the source',
        async () => {
          await accountWritten();
          const dated: Rows = orders.map(([order, values]) => [
            order,
            { ...values, CreatedDate: '2019-05-01T08:00:00.000+0000' },
          ]);
          await killedDuring('Order', ['10:00:03', '10:00:43'], dated);
        },
      ],
      [
        'the platform’s user dating the account before it lands',
        () => killedInItsItems(() => edited('Account', ACCOUNT, '10:00:20', { Score: 1 }, ROBOT)),
      ],
      [
        'the platform’s user dating every record as it lands',
        async () => {
          await killedInItsItems();
          for (const [item] of items) edited('OrderItem', item, '10:00:43', { Synced: 1 }, ROBOT);
          for (const order of ORDERS) edited('Order', order, '10:00:43', { Synced: 1 }, ROBOT);
          edited('Account', ACCOUNT, '10:00:43', { Synced: 1 }, ROBOT);
        },
      ],
      ['a Bulk API job going on to its end, nobody touching anything', () => killedInItsJob()],
      [
        'a Bulk API job going on, the platform’s user dating the orders meanwhile',
        async () => {
          await killedInItsJob();
          for (const order of ORDERS) edited('Order', order, '10:06:00', { Synced: 1 }, ROBOT);
        },
      ],
      [
        'a Bulk API job going on, a colleague changing an order before it writes its item',
        () => killedInItsJob(() => edited('Order', ORDERS[1], '10:02:00', typed, COLLEAGUE)),
      ],
      [
        'a Bulk API job going on, the run’s own user changing an order by hand meanwhile',
        async () => {
          await killedInItsJob();
          edited('Order', ORDERS[1], '10:06:00', typed);
        },
      ],
      [
        'a Bulk API job going on, the run’s own user opening a task between two of its saves',
        async () => {
          await accountWritten();
          const landed = ['10:00:03', '10:00:43', '10:05:00'] as const;
          await killedDuring('Order', landed, orders, undefined, '10:08:00');
          opened('10:02:00');
        },
      ],
      ...UNDATED,
      [
        'that call’s answer alone lost, the run going on to its end',
        async () => {
          await killedInItsItems();
          end('success', '10:00:50');
        },
      ],
      [
        'the resume killed so in its turn, a colleague changing an order before its item lands',
        async () => {
          await ordersWritten();
          end('cancelled', '10:00:05');
          await begin('10:02:00');
          await killedDuring('OrderItem', ['10:02:03', '10:02:43'], items, () =>
            edited('Order', ORDERS[1], '10:02:20', typed, COLLEAGUE),
          );
        },
      ],
    ];

    /** The run cut, or never: no call of it left without an answer. */
    const ANSWERED: Array<[string, () => Promise<void>]> = [
      [
        'cut then taken up, nobody touching anything',
        async () => {
          await ordersWritten();
          end('cancelled', '10:00:05');
          await begin('10:02:00');
          await wrote('OrderItem', '10:02:01', items);
        },
      ],
      [
        'taken up, a colleague changing an order of the resume before it writes its items',
        async () => {
          await accountWritten();
          end('cancelled', '10:00:05');
          await begin('10:02:00');
          await wrote('Order', '10:02:01', orders);
          edited('Order', ORDERS[1], '10:02:10', typed, COLLEAGUE);
          await wrote('OrderItem', '10:02:20', items);
        },
      ],
      [
        'taken up, an automation dating the orders again a moment after each answer',
        async () => {
          await ordersWritten();
          end('cancelled', '10:00:05');
          await begin('10:02:00');
          await wrote('OrderItem', '10:02:01', items);
          for (const order of ORDERS) edited('Order', order, '10:02:03', { Total: 1 });
        },
      ],
      [
        'taken up, a colleague changing an order between two writes of the resume',
        async () => {
          await ordersWritten();
          end('cancelled', '10:00:05');
          await begin('10:02:00');
          await wrote('OrderItem', '10:02:01', items);
          edited('Order', ORDERS[1], '10:02:30', typed, COLLEAGUE);
          const more = ITEMS.slice(2).map(
            (item, n) => [item, { OrderId: ORDERS[n].target }] as const,
          );
          await wrote('OrderItem', '10:03:01', more);
        },
      ],
      [
        'killed as it gave an order its status, which lands later',
        async () => {
          await ordersWritten();
          await wrote('OrderItem', '10:00:03', items);
          lines.push(['s', 'Order', ORDERS[1].target, 'Activated']);
          edited('Order', ORDERS[1], '10:00:44', { Status: 'Activated' });
        },
      ],
      [
        'the resume killed minutes later, in its updates, a colleague having changed its order',
        async () => {
          await accountWritten();
          await wrote('Order', '10:00:02', [orders[0]]);
          end('cancelled', '10:00:05');
          await begin('10:02:00');
          await wrote('Order', '10:02:01', [orders[1]]);
          edited('Order', ORDERS[1], '10:06:00', typed, COLLEAGUE);
          await updated('Order', ORDERS[0], '10:08:00', { Status: 'Draft' });
          lines.push(['p', ORDERS[0].target, 'Pricebook2Id']);
        },
      ],
      [
        'the resume killed so, a colleague having changed the task it had linked to',
        async () => {
          await ordersWritten();
          opened('10:00:02');
          end('cancelled', '10:00:05');
          await begin('10:02:00');
          await wrote('OrderItem', '10:02:01', items);
          lines.push(['e', TASK.source, TASK.target, 'Task']);
          edited('Task', TASK, '10:06:00', { Subject: 'Call first' }, COLLEAGUE);
          await updated('Order', ORDERS[0], '10:08:00', { Status: 'Draft' });
          lines.push(['p', ORDERS[0].target, 'Pricebook2Id']);
        },
      ],
      [
        'never cut, the platform’s user dating the account as it writes',
        async () => {
          await accountWritten();
          edited('Account', ACCOUNT, '10:00:01', { Score: 1 }, ROBOT);
          await wrote('Order', '10:00:02', orders);
          await wrote('OrderItem', '10:00:43', items);
          end('success', '10:00:45');
        },
      ],
      [
        'never cut, a colleague changing an order in Draft after it',
        async () => {
          await ordersWritten();
          await wrote('OrderItem', '10:00:03', items);
          end('success', '10:00:05');
          edited('Order', ORDERS[1], '10:10:00', typed, COLLEAGUE);
        },
      ],
    ];

    describe.each([
      ['removed as it was left', false, false],
      ['removed as it was left, by the summary it kept as it went', false, true],
      ['removed once taken up', true, false],
    ])('%s', (_how, takenUp, bySummary) => {
      it.each([
        ...KILLED.map(([what, play]) => [`killed during a call, ${what}`, play, true] as const),
        // Written under again by the run itself, what someone had typed is not told.
        ...ANSWERED.map(([what, play]) => [what, play, false] as const),
      ])('%s', async (_what, play, told) => {
        org.add('User', { Id: ROBOT, UserType: 'AutomatedProcess', Name: 'Automated Process' });
        await play();
        if (takenUp) {
          await begin('10:12:00');
          end('success', '10:12:05');
        }
        keepJournal();
        if (bySummary) keepSummary();
        /** What someone typed and is still there, and what they opened. */
        const theirs = () => [
          ...org.all('Order').filter((order) => order.Description !== undefined),
          ...org
            .all('Task')
            .filter((task) => task.LastModifiedById === COLLEAGUE || task.Subject !== undefined),
        ];

        const there = () => ['Account', 'Order', 'Task'].flatMap((object) => org.all(object));
        /** What a colleague was the last to change, of what the run wrote. */
        const changedByThem = there().flatMap((row) =>
          row.LastModifiedById === COLLEAGUE ? [row.Id] : [],
        );

        const typedIn = theirs().map((row) => row.Id);

        const removed = await remove('10:20:00');

        expect(removed.objects.map((o) => o.planned)).not.toContain(0);
        const stayed = theirs().map((row) => row.Id);
        if (told) expect(stayed).toEqual(typedIn);
        expect(there().map((row) => row.Id)).toEqual(expect.arrayContaining(changedByThem));
        // Asked again, it takes none of what it had kept of a person's, whether
        // the org can still date the run by what the first one deleted or not.
        await remove('10:25:00');
        expect(theirs().map((row) => row.Id)).toEqual(stayed);
        binEmptied();
        await remove('10:27:00');
        expect(theirs().map((row) => row.Id)).toEqual(stayed);
        await remove('10:30:00', '--include-changed');
      });
    });

    it.each([
      ['its journal, then by it', false, false, false],
      ['its summary, then by it', false, true, true],
      ['its journal, then by its summary', false, false, true],
      ['its journal, the run cut and taken up before, then by it', true, false, false],
      ['its journal, the run cut and taken up before, then by its last summary', true, false, true],
    ])(
      'reads on what an earlier removal took and wrote once the job the run was killed during has ended: by %s',
      async (_what, takenUp, firstBySummary, thenBySummary) => {
        await ordersWritten();
        if (takenUp) end('cancelled', '10:00:05');
        edited('Order', ORDERS[1], '10:00:20', typed, COLLEAGUE);
        if (takenUp) await begin('10:01:00');
        sent('OrderItem', '10:01:03', items, true);
        keepJournal();
        if (firstBySummary) keepSummary();

        // The job under way still: the order nobody changed goes.
        const first = await remove('10:02:00');
        expect(counts(first.objects)).toEqual([
          ['Order', 2, 1, 1, 0],
          ['Account', 1, 0, 0, 1, 'Order'],
        ]);
        // The job ends once that removal has, the item of the order it kept written.
        setClock(at('10:05:00'));
        org.addItem(madeOf([items[1]])[0]);
        const [{ target }, values] = items[1];
        job = {
          state: 'JobComplete',
          endedAt: at('10:05:10'),
          results: [{ sf__Id: target, sf__Created: 'true', ...values }],
        };
        if (thenBySummary) keepSummary();

        const second = await remove('10:20:00');

        expect(
          second.objects.map(({ objectApiName, planned }) => [objectApiName, planned]),
        ).toEqual([
          ['OrderItem', 1],
          ['Order', 1],
          ['Account', 1],
        ]);
      },
    );

    it.each([
      ['no window having opened since', undefined],
      ['a window having found it interrupted', '10:15:00'],
    ])(
      'keeps an order changed since the run once the org can no longer date it, and says which others the call dated anew, %s',
      async (_what, found) => {
        await undatedOnceKilled(async () => {
          await itsItems();
          edited('Order', ORDERS[1], '10:01:20', typed, COLLEAGUE);
          if (found) end('interrupted', found);
        });
        keepJournal();
        setClock(at('10:20:00'));

        expect(await run(['--remove', given, '--target', 'TGT', '--preview'])).toBeUndefined();
        const announcedLines = said;
        said = [];
        expect(await run(['--remove', given, '--target', 'TGT'])).toBe(3);

        const why = [
          '  Order: 1 kept, changed since the run, 1 kept, dated anew since the run of 2',
          '      the org dated it anew as the user the run wrote as, as a call or an automation that ' +
            'ends late does: whether someone changed it too cannot be told, and --include-changed ' +
            'deletes it',
        ];
        expect(announcedLines).toEqual(expect.arrayContaining(why));
        expect(said).toEqual(expect.arrayContaining(why));
        expect(left()).toEqual({ Account: 1, Order: 2 });
        await remove('10:25:00', '--include-changed');
        expect(left()).toEqual({});
      },
    );

    it.each([
      ['its journal', false],
      ['a copy of its journal, dated of the copy', true],
    ])(
      'keeps again what someone changed since the run once the bin is emptied of what it took: by %s',
      async (_what, copy) => {
        await killedInItsItems();
        edited('Order', ORDERS[1], '10:01:20', typed, COLLEAGUE);
        keepJournal();
        if (copy) {
          given = join(dir, 'copy.ndjson');
          copyFileSync(journal, given);
        }

        const first = await remove('10:20:00');
        binEmptied();
        const second = await remove('10:25:00');

        expect(first).toMatchObject({ exit: 3, status: 'partial' });
        // One changed by its colleague, the other dated anew as its item landed.
        expect(counts(first.objects)).toEqual([
          ['OrderItem', 2, 2, 0, 0],
          ['Order', 2, 0, 2, 0],
          ['Account', 1, 0, 0, 1, 'Order'],
        ]);
        // It takes nothing: all that is left is kept.
        expect(second).toMatchObject({ exit: 3, status: 'failure' });
        expect(counts(second.objects)).toEqual([
          ['Order', 2, 0, 2, 0],
          ['Account', 1, 0, 0, 1, 'Order'],
        ]);
        // Its items gone for good, nothing says any more when that call landed.
        expect(first.objects[1]?.keptRedated).toBe(1);
        expect(second.objects[0]?.keptRedated).toBeUndefined();
        expect(left()).toEqual({ Account: 1, Order: 2 });
      },
    );

    it.each<[string, (line: unknown) => boolean, (text: string) => string]>([
      [
        'when each part began alone',
        (line) => !Array.isArray(line) || line[0] === 'c',
        (text) => text,
      ],
      [
        'when the run began alone',
        (line) => Array.isArray(line) && line[0] === 'c',
        (text) => text,
      ],
      [
        'no time that reads',
        (line) => Array.isArray(line) && line[0] === 'c',
        (text) => text.replace(/"startedAt":"[^"]+"/, '"startedAt":"some time"'),
      ],
    ])(
      'keeps what is dated since the run began when its journal says %s, and nothing dates it in the org',
      async (_what, kept, dated) => {
        await undatedOnceKilled(async () => {
          await wrote('OrderItem', '10:00:20', items);
          edited('Order', ORDERS[1], '10:01:20', typed, COLLEAGUE);
        });
        lines = lines.filter(kept);
        keepJournal();
        writeFileSync(journal, dated(readFileSync(journal, 'utf8')), 'utf8');

        const removed = await remove('10:20:00');

        // The orders: one its colleague changed, one its item dated anew. The
        // items: written later than ten seconds after the run began.
        expect(removed.exit).toBe(3);
        expect(left()).toEqual({ Account: 1, Order: 2, OrderItem: 2 });
        await remove('10:25:00', '--include-changed');
        expect(left()).toEqual({});
      },
    );

    const PRICED: Rows = [[ITEMS[2], { OrderId: ORDERS[0].target, Quantity: 3 }]];
    it.each<[string, Rows, () => Promise<void>, string | undefined]>([
      ['found and counted, all of them', items, () => killedInItsItems(), undefined],
      [
        'found and counted, but for one sent by a call no journal kept',
        [...items, ...PRICED],
        () => killedInItsItems(),
        '1 record(s) a call of the run may have written',
      ],
      [
        'which a job goes on writing, taken once it has ended',
        items,
        async () => {
          await ordersWritten();
          sent('OrderItem', '10:00:03', items, true);
        },
        undefined,
      ],
      [
        // Neither: the one left matched is alone, and may be a person's too.
        'one of them like a record made beside it',
        items,
        () =>
          killedInItsItems(() => {
            setClock(at('10:00:20'));
            const [, values] = items[0];
            org.addItem(madeOf([[ITEMS[3], values]])[0]);
          }),
        '2 record(s) a call of the run may have written',
      ],
    ])(
      'says no removal reaches the rows of an answer lost only when none does: %s',
      async (_what, lost, play, unreached) => {
        await play();
        end('success', '10:08:30');
        keepJournal();
        keepSummary(lost);
        setClock(at('10:20:00'));

        const noted = async (): Promise<string[]> => {
          await previewed();
          const { notes } = JSON.parse(stdout.join('')) as { notes: string[] };
          return notes.filter((note) => note.includes('no removal reaches them'));
        };
        const reported = async (): Promise<string[]> => {
          said = [];
          await run(['--remove', given, '--target', 'TGT']);
          return said.filter((line) => line.startsWith('not reachable: '));
        };
        const expected = unreached ? [expect.stringContaining(unreached)] : [];
        expect(await noted()).toEqual(expected);
        expect(await reported()).toEqual(expected);
        // Asked again, what the first one found is in the journal, and gone.
        const still = unreached ?? '1 record(s)';
        expect((await noted()).filter((note) => !note.startsWith(still))).toEqual([]);
        expect((await reported()).filter((line) => !line.includes(`: ${still}`))).toEqual([]);
      },
    );
  });

  describe('someone else changing its records while the clone still writes', () => {
    /** Whom an integration connects as, in an org that has one work on what is created there. */
    const INTEGRATION = '005000000000066AAA';
    /** The platform's own user, who writes as a flow does on its own time. */
    const PLATFORM = '005000000000088AAA';
    const ACCOUNT = copied('001', 1);
    const ORDERS = [1, 2, 3].map((n) => copied('801', n));
    const TASKS = [1, 2, 3, 4, 5].map((n) => copied('00T', n));
    const FLOW_TASK = copied('00T', 8);
    const typed = { Description: 'Call first' };
    const inAccount = { AccountId: ACCOUNT.target };

    /** What someone does after each write of the run, told its second and what it wrote. */
    type Meanwhile = (object: string, second: number, records: readonly Copied[]) => void;
    /** Whether each part keeps, as it ends, who last modified its records: a version before kept nothing. */
    let counted: boolean;
    /** The records the part under way wrote. */
    let ofThePart: Array<[object: string, record: Copied]>;

    /** `second` of the run, on the clock. */
    const sec = (second: number): string =>
      new Date((36_000 + second) * 1000).toISOString().slice(11, 19);

    /** Write `rows` at `second`, then let someone do something. */
    async function step(
      object: string,
      second: number,
      rows: Rows,
      meanwhile: Meanwhile,
    ): Promise<void> {
      await wrote(object, sec(second), rows);
      const records = rows.map(([record]) => record);
      ofThePart.push(...records.map((record): [string, Copied] => [object, record]));
      meanwhile(object, second, records);
    }

    /** End the part, as a run does: once it has read back the dates of what it wrote. */
    function ended(status: 'cancelled' | 'success', second: number): void {
      const count = new LastModifiedCount();
      for (const [object, { target }] of ofThePart) {
        const row = org.all(object).find(({ Id }) => Id === target);
        if (row) count.row(object, row, Date.parse(at('09:00:00')));
      }
      const { lastModified } = count.kept;
      if (counted && lastModified) lines.push(JSON.parse(lastModifiedLine(lastModified)));
      ofThePart = [];
      end(status, sec(second));
    }

    const orders: Rows = ORDERS.map((order) => [order, { ...inAccount, Status: 'Draft' }]);

    /**
     * A clone that is never cut, a minute long: an account, its orders, a task
     * on each, and two on the account.
     */
    async function cloned(meanwhile: Meanwhile = () => {}): Promise<void> {
      await begin(sec(0));
      await step('Account', 1, [[ACCOUNT, { Name: 'A' }]], meanwhile);
      await step('Order', 5, orders, meanwhile);
      await step(
        'Task',
        40,
        TASKS.map((task, n) => [task, { ...inAccount, WhatId: ORDERS[n]?.target ?? null }]),
        meanwhile,
      );
      ended('success', 60);
      keepJournal();
    }

    /** An integration that writes to every record `after` seconds after the run created it. */
    const integrated =
      (after: number, also: Meanwhile = () => {}): Meanwhile =>
      (object, second, records) => {
        for (const record of records) {
          edited(object, record, sec(second + after), { Synced: second }, INTEGRATION);
        }
        also(object, second, records);
      };
    /** Whom `by` stands for changes the second order, `second` seconds into the run. */
    const orderChanged =
      (second: number, by = COLLEAGUE): Meanwhile =>
      (object) => {
        if (object === 'Order') edited('Order', ORDERS[1], sec(second), typed, by);
      };

    const NOTHING_LEFT = [
      ['Task', 5, 5, 0, 0],
      ['Order', 3, 3, 0, 0],
      ['Account', 1, 1, 0, 0],
    ];
    const ITS_ORDER_LEFT = [
      ['Task', 5, 5, 0, 0],
      ['Order', 3, 2, 1, 0],
      ['Account', 1, 0, 0, 1, 'Order'],
    ];

    beforeEach(() => {
      counted = true;
      ofThePart = [];
      for (const [Id, UserType, Name] of [
        [MEMORY_ORG_USER, 'Standard', 'Run'],
        [COLLEAGUE, 'Standard', 'Colleague'],
        [INTEGRATION, 'Standard', 'Integration'],
        [PLATFORM, 'AutomatedProcess', 'Automated Process'],
      ]) {
        org.add('User', { Id, UserType, Name });
      }
    });

    describe.each([
      ['by a run that counted who last modified its records as it ended', true],
      ['by a run of a version that counted nothing', false],
    ])('%s', (_what, counts_) => {
      beforeEach(() => {
        counted = counts_;
      });

      it('keeps the order a colleague changed as it wrote, with its account, and takes the rest', async () => {
        await cloned(orderChanged(20));

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual(ITS_ORDER_LEFT);
        expect(removed.objects[1]?.keptChangedDuring).toBe(1);
        expect(removed.status).toBe('partial');
        expect(removed.exit).toBe(3);
        expect(left()).toEqual({ Account: 1, Order: 1 });
        expect(org.all('Order')[0]).toMatchObject({ Id: ORDERS[1].target, ...typed });
        // Asked again, it is still theirs; told to take it, the removal does.
        const again = await remove('10:06:00');
        expect(again.objects.map((o) => [o.objectApiName, o.keptChangedDuring ?? 0])).toEqual([
          ['Order', 1],
          ['Account', 0],
        ]);
        await remove('10:07:00', '--include-changed');
        expect(left()).toEqual({});
      });

      it('takes everything of an org whose integration writes to each record it is given', async () => {
        await cloned(integrated(3));

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual(NOTHING_LEFT);
        // The last ones it wrote were changed once it had ended, and are said so.
        expect(removed.objects.map((o) => o.redatedByAutomation)).toEqual([
          { count: 5, users: [INTEGRATION], afterRun: 5 },
          { count: 3, users: [INTEGRATION] },
          { count: 1, users: [INTEGRATION] },
        ]);
        expect(removed.exit).toBeUndefined();
        expect(left()).toEqual({});
      });

      it('keeps of that org the order whose reader changed it again, as the preview says to', async () => {
        await cloned(integrated(3));
        setClock(at('10:05:00'));
        await run(['--remove', given, '--target', 'TGT', '--preview']);
        expect(said).toContain('  Order: 3 to delete of 3');
        expect(said).toContain(
          "to keep a record read as the target's automation's, change any field of it before the " +
            'removal: a record changed since the run stays, whoever changed it',
        );

        edited('Order', ORDERS[1], '10:05:10', typed);
        const removed = await remove('10:05:20');

        expect(counts(removed.objects)).toEqual(ITS_ORDER_LEFT);
        expect(removed.objects[1]).toMatchObject({ redatedByAutomation: { count: 2 } });
        expect(removed.exit).toBe(3);
        expect(left()).toEqual({ Account: 1, Order: 1 });
      });

      it('keeps of that org the order a colleague changed after the integration', async () => {
        await cloned(integrated(3, orderChanged(20)));

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual(ITS_ORDER_LEFT);
        expect(org.all('Order')[0]).toMatchObject({ Id: ORDERS[1].target, ...typed });
      });

      it('keeps the order an integration that writes to tasks alone changed long after, as a colleague’s', async () => {
        const tasks: Rows = TASKS.map((task) => [task, inAccount]);
        await begin(sec(0));
        await step('Account', 1, [[ACCOUNT, { Name: 'A' }]], () => {});
        await step('Order', 5, orders, () => {});
        await step('Task', 10, tasks.slice(1), integrated(3));
        edited('Order', ORDERS[1], sec(30), typed, INTEGRATION);
        await step('Task', 40, tasks.slice(0, 1), integrated(3));
        ended('success', 60);
        keepJournal();

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual(ITS_ORDER_LEFT);
        expect(removed.objects[0]?.redatedByAutomation).toEqual({
          count: 5,
          users: [INTEGRATION],
          afterRun: 1,
        });
      });

      it.each([
        ['had changed nothing', () => {}],
        ['had changed an order', orderChanged(20)],
      ])(
        'keeps the tasks a colleague changed seconds after they were created, once it had ended, who %s as it wrote',
        async (_what, meanwhile) => {
          await cloned(meanwhile);
          for (const task of TASKS) edited('Task', task, sec(45), typed, COLLEAGUE);

          const removed = await remove('10:05:00');

          expect(removed.objects[0]).toMatchObject({
            objectApiName: 'Task',
            deleted: 0,
            keptChanged: 5,
          });
          expect(removed.objects.some((o) => o.redatedByAutomation)).toBe(false);
          expect(removed.exit).toBe(3);
          expect(org.all('Task').every((task) => task.Description === typed.Description)).toBe(
            true,
          );
        },
      );

      it('takes the order the platform’s own user changed, as a flow does on its own time', async () => {
        await cloned(orderChanged(30, PLATFORM));

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual(NOTHING_LEFT);
        expect(removed.objects[1]?.redatedByAutomation).toBeUndefined();
        expect(left()).toEqual({});
      });

      it('keeps the order whoever changed it when the org does not say what kind of user that is', async () => {
        await cloned(orderChanged(30, PLATFORM));
        org.refuseRead.set('User', { errorCode: 'INVALID_TYPE', message: 'no' });

        expect(counts((await remove('10:05:00')).objects)).toEqual(ITS_ORDER_LEFT);
      });

      it('keeps the task a flow opened as it wrote that a colleague changed before it ended, with the account', async () => {
        await cloned((object) => {
          if (object !== 'Order') return;
          setClock(at(sec(5)));
          const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
          org.add('Task', { Id: FLOW_TASK.target, ...inAccount, WhatId: null, ...by });
          edited('Task', FLOW_TASK, sec(20), typed, COLLEAGUE);
        });

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual([
          ['Task', 5, 5, 0, 0],
          ['Order', 3, 3, 0, 0],
          ['Account', 1, 0, 0, 1, 'Task'],
        ]);
        expect(removed.objects[2]?.heldByAutomation).toBeUndefined();
        expect(left()).toEqual({ Account: 1, Task: 1 });
      });

      it('takes that task when it is the integration that changed it', async () => {
        await cloned(
          integrated(3, (object) => {
            if (object !== 'Order') return;
            setClock(at(sec(9)));
            const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
            org.add('Task', { Id: FLOW_TASK.target, ...inAccount, WhatId: null, ...by });
            edited('Task', FLOW_TASK, sec(12), { Synced: 1 }, INTEGRATION);
          }),
        );

        expect(counts((await remove('10:05:00')).objects)).toEqual(NOTHING_LEFT);
        expect(left()).toEqual({});
      });

      it('keeps that task when the integration changed it once the clone had ended, with the account', async () => {
        await cloned(
          integrated(3, (object) => {
            if (object !== 'Task') return;
            setClock(at(sec(40)));
            const by = { CreatedById: MEMORY_ORG_USER, LastModifiedById: MEMORY_ORG_USER };
            org.add('Task', { Id: FLOW_TASK.target, ...inAccount, WhatId: null, ...by });
            edited('Task', FLOW_TASK, sec(45), { Synced: 1 }, INTEGRATION);
          }),
        );

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual([
          ['Task', 5, 5, 0, 0],
          ['Order', 3, 3, 0, 0],
          ['Account', 1, 0, 0, 1, 'Task'],
        ]);
        expect(left()).toEqual({ Account: 1, Task: 1 });
      });

      it('keeps the order a colleague changed before the clone was cut, though the resume had it dated anew', async () => {
        const items: Rows = ORDERS.map((order, n) => [
          copied('802', n + 1),
          { OrderId: order.target, Quantity: 1 },
        ]);
        await begin(sec(0));
        await step('Account', 1, [[ACCOUNT, { Name: 'A' }]], () => {});
        await step('Order', 5, orders, orderChanged(20));
        await step('Task', 25, [[TASKS[0], inAccount]], () => {});
        ended('cancelled', 30);
        await begin(sec(120));
        await step('OrderItem', 121, items, () => {});
        ended('success', 130);
        keepJournal();

        const removed = await remove('10:05:00');

        const order = removed.objects.find((o) => o.objectApiName === 'Order');
        expect(order).toMatchObject({ deleted: 2, keptChanged: 1, keptChangedDuring: 1 });
        expect(order?.keptRedated).toBeUndefined();
        expect(left()).toEqual({ Account: 1, Order: 1 });
        expect(org.all('Order')[0]).toMatchObject(typed);
      });
    });

    /** An account and `n` cases under it, then `last` more: `meanwhile`, what someone does after each write but that one. */
    async function clonedCases(n: number, meanwhile: Meanwhile, last = 1): Promise<void> {
      const cases = Array.from({ length: n }, (_, at_) => copied('500', at_ + 1));
      await begin(sec(0));
      await step('Account', 1, [[ACCOUNT, { Name: 'A' }]], meanwhile);
      await step(
        'Case',
        5,
        cases.map((one) => [one, inAccount]),
        meanwhile,
      );
      const after = Array.from({ length: last }, (_, at_) => copied('500', n + 1 + at_));
      await step(
        'Case',
        120,
        after.map((one) => [one, inAccount]),
        () => {},
      );
      ended('success', 121);
      keepJournal();
    }

    it.each([true, false])(
      'takes a clone of two objects its integration wrote to half a minute after, and names that user (counted by the run: %s)',
      async (counts_) => {
        counted = counts_;
        await clonedCases(29, integrated(30));

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual([
          ['Case', 30, 30, 0, 0],
          ['Account', 1, 1, 0, 0],
        ]);
        expect(removed.objects.map((o) => o.redatedByAutomation)).toEqual(
          [29, 1].map((count) => ({ count, users: [INTEGRATION] })),
        );
        expect(removed.exit).toBeUndefined();
        expect(left()).toEqual({});
      },
    );

    it('takes them too when the last ones were written to once the clone had ended, which stay as changed since', async () => {
      await clonedCases(29, integrated(30), 10);
      for (let n = 30; n < 40; n++) {
        edited('Case', copied('500', n), sec(150), { Synced: 1 }, INTEGRATION);
      }

      const removed = await remove('10:05:00');

      expect(removed.objects[0]).toMatchObject({ planned: 39, deleted: 29, keptChanged: 10 });
      expect(removed.objects[0]?.keptChangedDuring).toBeUndefined();
      expect(removed.objects[0]?.redatedByAutomation).toEqual({ count: 29, users: [INTEGRATION] });
    });

    it('keeps the records of such a clone a colleague changed, one in ten of them', async () => {
      await clonedCases(29, (object, second, records) => {
        for (const record of records.slice(0, 3)) {
          edited(object, record, sec(second + 30), typed, COLLEAGUE);
        }
      });

      const removed = await remove('10:05:00');

      expect(counts(removed.objects)).toEqual([
        ['Case', 30, 27, 3, 0],
        ['Account', 1, 0, 1, 0],
      ]);
    });

    it.each([true, false])(
      'keeps again, removed twice, the four cases a colleague changed seconds after they were created (counted by the run: %s)',
      async (counts_) => {
        counted = counts_;
        await clonedCases(29, (object, second, records) => {
          if (object !== 'Case') return;
          for (const record of records.slice(0, 4)) {
            edited(object, record, sec(second + 5), typed, COLLEAGUE);
          }
        });

        const first = await remove('10:05:00');
        expect(first.objects[0]).toMatchObject({ deleted: 26, keptChangedDuring: 4 });

        const second = await remove('10:06:00');
        expect(second.objects[0]).toMatchObject({ planned: 4, deleted: 0, keptChangedDuring: 4 });
        expect(left()).toEqual({ Account: 1, Case: 4 });
      },
    );

    describe('a clone killed, then taken up for its last six records', () => {
      const SMALL = {
        Case: [30, 31].map((n) => copied('500', n)),
        Order: [copied('801', 30)],
        Task: [30, 31, 32].map((n) => copied('00T', n)),
      };
      const rowsOf = (records: readonly Copied[], under: object = inAccount): Rows =>
        records.map((record) => [record, { ...under }]);

      /** The killed part counted nothing; a colleague then went through all the resume wrote, and `also`. */
      async function killedThenShort(
        also: readonly Copied[],
        under: Record<string, unknown> = inAccount,
      ): Promise<void> {
        await begin(sec(0));
        await step('Account', 1, [[ACCOUNT, { Name: 'A' }]], () => {});
        const cases = Array.from({ length: 29 }, (_, n) => copied('500', n + 1));
        await step('Case', 5, rowsOf(cases), () => {});
        for (const record of also) edited('Case', record, sec(30), typed, COLLEAGUE);
        await step('Task', 55, rowsOf([copied('00T', 1)]), () => {});
        ofThePart = [];
        await begin(sec(300));
        let second = 301;
        for (const [object, records] of Object.entries(SMALL)) {
          await step(object, second++, rowsOf(records, under), () => {});
        }
        for (const [object, records] of Object.entries(SMALL)) {
          for (const record of records) edited(object, record, sec(330), typed, COLLEAGUE);
        }
        ended('success', 340);
        keepJournal();
      }

      it.each([
        ['and of what the killed part had written', [copied('500', 1), copied('500', 2)]],
        ['and nothing of what the killed part had written', []],
      ])('keeps what a colleague changed of them, %s, removed twice', async (_what, also) => {
        await killedThenShort(also);
        const theirs = { Case: 2 + also.length, Order: 1, Task: 3 };

        const first = await remove('10:15:00');

        expect(
          Object.fromEntries(first.objects.map((o) => [o.objectApiName, o.keptChangedDuring ?? 0])),
        ).toEqual({ ...theirs, Account: 0 });
        expect(first.objects.every((o) => o.redatedByAutomation === undefined)).toBe(true);
        expect(left()).toEqual({ Account: 1, ...theirs });

        await remove('10:16:00');
        expect(left()).toEqual({ Account: 1, ...theirs });
      });

      it.each([true, false])(
        'keeps them again once they are all that is left, a part no removal took any of (counted by the resume: %s)',
        async (counts_) => {
          counted = counts_;
          await killedThenShort([], {});
          const theirs = { Case: 2, Order: 1, Task: 3 };

          for (const time of ['10:15:00', '10:16:00', '10:17:00']) {
            await remove(time);
            expect(left()).toEqual(theirs);
          }
          await remove('10:18:00', '--include-changed');
          expect(left()).toEqual({});
        },
      );
    });

    it.each([
      ['by what the run counted', true],
      ['by what the removal before counted', false],
    ])('takes the account a removal left, its integration’s, %s', async (_what, counts_) => {
      counted = counts_;
      await cloned(integrated(3));
      org.refuse.set(ACCOUNT.target, 'It is locked for now');
      expect((await run(['--remove', given, '--target', 'TGT'])) ?? 0).toBe(3);
      expect(left()).toEqual({ Account: 1 });
      org.refuse.clear();

      await remove('10:06:00');

      expect(left()).toEqual({});
    });

    it('keeps it where neither the run nor the removal before kept a count, until told to take it', async () => {
      counted = false;
      await cloned(integrated(3));
      org.refuse.set(ACCOUNT.target, 'It is locked for now');
      await run(['--remove', given, '--target', 'TGT']);
      org.refuse.clear();
      const kept = journal.replace(/\.ndjson$/, '.ndjson.removals.json');
      const removals = JSON.parse(readFileSync(kept, 'utf8')) as {
        removalSpans: Array<{ counted?: unknown }>;
      };
      expect(removals.removalSpans).toHaveLength(1);
      for (const span of removals.removalSpans) delete span.counted;
      writeFileSync(kept, JSON.stringify(removals), 'utf8');

      await remove('10:06:00');
      expect(left()).toEqual({ Account: 1 });

      await remove('10:07:00', '--include-changed');
      expect(left()).toEqual({});
    });

    describe('a clone that counted nothing, its integration having written to each of its records', () => {
      const CASES = Array.from({ length: 50 }, (_, n) => copied('500', n + 1));
      const LOCKED = CASES[6];
      const THEIRS = CASES[1];
      const TASKS_OF = (from: number, n: number): Rows =>
        Array.from({ length: n }, (_, at_) => [copied('00T', from + at_), inAccount]);

      /** An account, fifty cases and their tasks, cut and taken up before most of these when `cut` says how. */
      async function noisyClone(after: number, cut?: 'cut' | 'killed'): Promise<void> {
        const meanwhile = integrated(after);
        await begin(sec(0));
        await step('Account', 1, [[ACCOUNT, { Name: 'A' }]], meanwhile);
        await step(
          'Case',
          5,
          CASES.map((one) => [one, inAccount]),
          meanwhile,
        );
        if (cut) {
          await step('Task', 80, TASKS_OF(90, 1), () => {});
          if (cut === 'cut') ended('cancelled', 90);
          ofThePart = [];
          await begin(sec(120));
        }
        await step('Task', 125, TASKS_OF(1, 40), meanwhile);
        await step('Task', 190, TASKS_OF(91, 1), () => {});
        // The colleague, last of all as it wrote.
        edited('Case', THEIRS, sec(195), typed, COLLEAGUE);
        await step('Task', 200, TASKS_OF(92, 1), () => {});
        ended('success', 210);
        keepJournal();
      }
      /** What stays of it: the case the colleague changed, and its account. */
      const THEIRS_LEFT = { Account: 1, Case: 1 };

      /** A removal at `time` the org refuses some of, which its preview cannot tell. */
      async function refused(time: string, records: readonly Copied[]): Promise<void> {
        for (const { target } of records) org.refuse.set(target, 'UNABLE_TO_LOCK_ROW');
        setClock(at(time));
        await run(['--remove', given, '--target', 'TGT']);
        org.refuse.clear();
      }

      beforeEach(() => {
        counted = false;
      });

      it.each(
        [3, 30].flatMap((after) =>
          (['its journal', 'its summary'] as const).map((by) => [after, by] as const),
        ),
      )(
        'goes but for the case a colleague changed, a case locked twice, %i s after each was made, by %s',
        async (after, by) => {
          await noisyClone(after);
          if (by === 'its summary') keepSummary();

          for (const time of ['10:31:00', '10:41:00']) {
            await refused(time, [LOCKED]);
            expect(left()).toEqual({ Account: 1, Case: 2 });
          }

          const third = await remove('10:51:00');
          expect(third.objects[0]).toMatchObject({
            objectApiName: 'Case',
            deleted: 1,
            keptChangedDuring: 1,
            redatedByAutomation: { count: 1, users: [INTEGRATION] },
          });
          expect(left()).toEqual(THEIRS_LEFT);
          await remove('10:55:00');
          expect(left()).toEqual(THEIRS_LEFT);
          await remove('10:56:00', '--include-changed');
          expect(left()).toEqual({});
        },
      );

      it('keeps the five records a colleague changed as it wrote, though they changed all the others later', async () => {
        const contacts = Array.from({ length: 11 }, (_, n) => copied('003', n + 1));
        const cases = CASES.slice(0, 11);
        const during = [...cases.slice(0, 4), contacts[0]];
        await begin(sec(0));
        await wrote('Account', sec(1), [[ACCOUNT, { Name: 'A' }]]);
        await wrote(
          'Contact',
          sec(2),
          contacts.map((one) => [one, inAccount]),
        );
        await wrote(
          'Case',
          sec(5),
          cases.map((one) => [one, inAccount]),
        );
        const changedAt = (records: readonly Copied[], time: string) => {
          for (const record of records) {
            const object = record.target.startsWith('500') ? 'Case' : 'Contact';
            edited(object, record, time, typed, COLLEAGUE);
          }
        };
        changedAt(during, sec(60));
        await wrote('Task', sec(200), TASKS_OF(1, 1));
        end('success', sec(210));
        changedAt(
          [...contacts, ...cases].filter((record) => !during.includes(record)),
          '10:23:30',
        );
        edited('Task', TASKS_OF(1, 1)[0][0], '10:23:30', typed, COLLEAGUE);
        edited('Account', ACCOUNT, '10:23:30', typed, COLLEAGUE);
        keepJournal();

        const removed = await remove('10:31:00');

        expect(removed.objects.reduce((sum, o) => sum + o.deleted, 0)).toBe(0);
        expect(removed.objects.find((o) => o.objectApiName === 'Case')).toMatchObject({
          keptChanged: 11,
          keptChangedDuring: 4,
        });
        expect(removed.exit).toBe(3);
        expect(left()).toEqual({ Account: 1, Contact: 11, Case: 11, Task: 1 });
      });

      it('goes but for that case once its removal was stopped, its tasks gone', async () => {
        await noisyClone(30);
        const once = vi.spyOn(process, 'once');
        const destroy = org.destroy.bind(org);
        const stopping = vi.spyOn(org, 'destroy').mockImplementation(async (name, ids) => {
          const answered = await destroy(name, ids);
          const stop = once.mock.calls.filter(([event]) => event === 'SIGINT').at(-1)?.[1];
          (stop as () => void)();
          return answered;
        });
        await run(['--remove', given, '--target', 'TGT']);
        stopping.mockRestore();
        once.mockRestore();
        expect(left()).toEqual({ Account: 1, Case: 50 });

        await remove('10:41:00');

        expect(left()).toEqual(THEIRS_LEFT);
      });

      it('goes but for that case where the removal before could delete nothing', async () => {
        await noisyClone(30);
        const everything = [
          ACCOUNT,
          ...CASES,
          ...[...TASKS_OF(1, 40), ...TASKS_OF(91, 2)].map(([task]) => task),
        ];
        await refused('10:31:00', everything);
        expect(left()).toEqual({ Account: 1, Case: 50, Task: 42 });

        await remove('10:41:00');

        expect(left()).toEqual(THEIRS_LEFT);
      });

      it.each(['cut', 'killed'] as const)(
        'goes but for that case, %s and taken up, a case locked',
        async (cut) => {
          await noisyClone(30, cut);
          await refused('10:31:00', [LOCKED]);
          expect(left()).toEqual({ Account: 1, Case: 2 });

          await remove('10:41:00');

          expect(left()).toEqual(THEIRS_LEFT);
        },
      );

      it('goes but for that case, its last part removed whole by its summary, then the rest by its journal', async () => {
        await noisyClone(30, 'cut');
        keepSummary();
        await remove('10:31:00');
        expect(left()).toEqual({ Account: 1, Case: 50, Task: 1 });
        given = journal;

        await remove('10:41:00');

        expect(left()).toEqual(THEIRS_LEFT);
      });
    });

    it('takes the account a removal left, its integration’s, by the summary the run printed, its journal gone', async () => {
      await cloned(integrated(3));
      const kept = lines.flatMap((line) => lastModifiedOf(JSON.stringify(line)) ?? []);
      keepSummary();
      const summary = JSON.parse(readFileSync(given, 'utf8')) as { result: object };
      Object.assign(summary.result, {
        remapTable: Object.fromEntries(
          [ACCOUNT, ...ORDERS, ...TASKS].map(({ source, target }) => [source, target]),
        ),
        createdByObject: [
          { objectApiName: 'Account', sourceIds: [ACCOUNT.source] },
          { objectApiName: 'Order', sourceIds: ORDERS.map(({ source }) => source) },
          { objectApiName: 'Task', sourceIds: TASKS.map(({ source }) => source) },
        ],
        writtenBetween: { first: at(sec(1)), last: at(sec(43)), lastModified: kept },
      });
      writeFileSync(given, JSON.stringify(summary), 'utf8');
      rmSync(journal);
      org.refuse.set(ACCOUNT.target, 'It is locked for now');
      expect((await run(['--remove', given, '--target', 'TGT'])) ?? 0).toBe(3);
      expect(left()).toEqual({ Account: 1 });
      org.refuse.clear();

      await remove('10:06:00');

      expect(left()).toEqual({});
    });

    describe('the change made in another window by the user it writes as, while a call of it waited', () => {
      /** The clone, told of that change of its second order or not. */
      async function clonedAs(told: boolean): Promise<void> {
        await cloned(orderChanged(20, MEMORY_ORG_USER));
        if (!told) return;
        lines.splice(-1, 0, JSON.parse(changedAsItWroteLine([ORDERS[1].target])));
        keepJournal();
      }
      /** The summary the clone printed, its journal gone: with the change among its `dates`, or on its own. */
      function byItsSummary(dates: Record<string, unknown>): void {
        keepSummary();
        const summary = JSON.parse(readFileSync(given, 'utf8')) as { result: object };
        Object.assign(summary.result, {
          remapTable: Object.fromEntries(
            [ACCOUNT, ...ORDERS, ...TASKS].map(({ source, target }) => [source, target]),
          ),
          createdByObject: [
            { objectApiName: 'Account', sourceIds: [ACCOUNT.source] },
            { objectApiName: 'Order', sourceIds: ORDERS.map(({ source }) => source) },
            { objectApiName: 'Task', sourceIds: TASKS.map(({ source }) => source) },
          ],
          ...dates,
        });
        Object.assign(summary, { elapsedMs: 60_000, finishedAt: at(sec(60)) });
        writeFileSync(given, JSON.stringify(summary), 'utf8');
        rmSync(journal);
      }

      it('goes with the order when nothing told it from the clone’s own', async () => {
        await clonedAs(false);
        expect(counts((await remove('10:05:00')).objects)).toEqual(NOTHING_LEFT);
      });

      it('stays with the order, and the account under it, by the journal', async () => {
        await clonedAs(true);

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual(ITS_ORDER_LEFT);
        expect(org.all('Order')).toMatchObject([{ Id: ORDERS[1].target, ...typed }]);
        await remove('10:06:00', '--include-changed');
        expect(left()).toEqual({});
      });

      it.each([
        ['which dates the clone', true],
        ['which could not date it', false],
      ])('stays with the order by the summary alone, %s', async (_, dated) => {
        await clonedAs(false);
        const changedAsItWrote = [ORDERS[1].target];
        byItsSummary(
          dated
            ? { writtenBetween: { first: at(sec(1)), last: at(sec(43)), changedAsItWrote } }
            : { changedAsItWrote },
        );

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual(ITS_ORDER_LEFT);
      });
    });

    describe('the clone then writing to the record they changed', () => {
      /** The clone gives each order its status at `second`, as the target takes it: its user the last to modify it. */
      function statusesGiven(second: number, found: readonly string[]): void {
        const before = found.flatMap((id) => {
          const row = org.all('Order').find(({ Id }) => Id === id);
          return [{ id, at: String(row?.LastModifiedDate), by: String(row?.LastModifiedById) }];
        });
        lines.push(
          JSON.parse(lastModifiedLine([{ objectApiName: 'Order', records: 0, by: [], before }])),
        );
        for (const order of ORDERS) {
          edited('Order', order, sec(second), { Status: 'Activated' }, MEMORY_ORG_USER);
          lines.push(['g', 'Order', order.target, 'Activated']);
        }
      }
      const tasks: Rows = TASKS.map((task, n) => [
        task,
        { ...inAccount, WhatId: ORDERS[n]?.target ?? null },
      ]);
      async function clonedWithStatuses(changes: Meanwhile, found: readonly string[]) {
        await begin(sec(0));
        await step('Account', 1, [[ACCOUNT, { Name: 'A' }]], changes);
        await step('Order', 5, orders, changes);
        await step('Task', 40, tasks, changes);
        statusesGiven(56, found);
      }

      it.each([
        ['by its journal', () => ended('success', 60)],
        ['by the journal of one killed', () => {}],
        [
          'by its summary, which names its journal for its ids',
          () => {
            ended('success', 60);
            keepJournal();
            keepSummary();
            const summary = JSON.parse(readFileSync(given, 'utf8')) as { result: object };
            Object.assign(summary.result, {
              remapInJournal: true,
              writtenBetween: { first: at(sec(1)), last: at(sec(56)) },
            });
            writeFileSync(given, JSON.stringify(summary), 'utf8');
          },
        ],
      ])('keeps the order a colleague had changed, removed %s', async (_what, end) => {
        await clonedWithStatuses(orderChanged(20), [ORDERS[1].target]);
        end();
        if (given === journal) keepJournal();

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual(ITS_ORDER_LEFT);
        expect(removed.objects[1]?.keptChangedDuring).toBe(1);
        expect(removed.exit).toBe(3);
        // Asked again, it is still theirs; told to take it, the removal does.
        await remove('10:06:00');
        expect(left()).toEqual({ Account: 1, Order: 1 });
        await remove('10:07:00', '--include-changed');
        expect(left()).toEqual({});
      });

      it('takes those an integration had changed, as all it was given, and says whose they are', async () => {
        const given = ORDERS.map(({ target }) => target);
        await clonedWithStatuses(integrated(12), given);
        ended('success', 60);
        keepJournal();

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual(NOTHING_LEFT);
        expect(removed.objects[1]?.redatedByAutomation).toEqual({ count: 3, users: [INTEGRATION] });
      });
    });

    it('leaves the account it linked to as a colleague changed it while the clone wrote under it', async () => {
      setClock(at('09:00:00'));
      org.add('Account', {
        Id: ACCOUNT.target,
        Name: 'A',
        CreatedById: COLLEAGUE,
        LastModifiedById: COLLEAGUE,
      });
      await begin(sec(0));
      lines.push(['e', ACCOUNT.source, ACCOUNT.target, 'Account']);
      await step('Order', 5, orders, () => {
        edited('Account', ACCOUNT, sec(20), typed, COLLEAGUE);
      });
      await step('Task', 40, [[TASKS[0], inAccount]], () => {});
      ended('success', 60);
      keepJournal();
      const before = structuredClone(org.all('Account'));

      const removed = await remove('10:05:00');

      expect(counts(removed.objects)).toEqual([
        ['Task', 1, 1, 0, 0],
        ['Order', 3, 3, 0, 0],
      ]);
      expect(org.all('Account')).toEqual(before);
      expect(before[0]).toMatchObject({ ...typed, LastModifiedById: COLLEAGUE });
      // Nor when told to take what changed: it was never the run's.
      await remove('10:06:00', '--include-changed');
      expect(org.all('Account')).toEqual(before);
    });

    it('leaves the order a colleague activated as it wrote activated, with its items', async () => {
      await begin(sec(0));
      await step('Account', 1, [[ACCOUNT, { Name: 'A' }]], () => {});
      await step('Order', 5, orders, () => {});
      await step(
        'OrderItem',
        10,
        ORDERS.map((order, n) => [copied('802', n + 1), { OrderId: order.target, Quantity: 1 }]),
        () => edited('Order', ORDERS[1], sec(20), { Status: 'Activated' }, COLLEAGUE),
      );
      await step('Task', 40, [[TASKS[0], inAccount]], () => {});
      ended('success', 60);
      keepJournal();

      const removed = await remove('10:05:00');

      expect(removed.objects.find((o) => o.objectApiName === 'Order')?.keptChangedDuring).toBe(1);
      expect(counts(removed.objects).filter(([object]) => object !== 'Task')).toEqual([
        ['OrderItem', 3, 2, 0, 1, 'Order'],
        ['Order', 3, 2, 1, 0],
        ['Account', 1, 0, 0, 1, 'Order'],
      ]);
      expect(org.all('Order')[0]).toMatchObject({ Id: ORDERS[1].target, Status: 'Activated' });
      expect(left()).toEqual({ Account: 1, Order: 1, OrderItem: 1 });
    });

    describe('its orders and tasks carrying the dates of their source', () => {
      /** The dates of a record written at `second` with those of its source, its system stamp the org's. */
      const dated = (second: number) => ({
        CreatedDate: '2019-05-01T08:00:00.000Z',
        LastModifiedDate: '2019-06-01T08:00:00.000Z',
        SystemModstamp: at(sec(second)),
      });

      it.each([
        ['keeps the order a colleague changed', orderChanged(20), ITS_ORDER_LEFT],
        ['takes everything an integration changed, over every object', integrated(3), NOTHING_LEFT],
      ])('%s', async (_what, meanwhile, after) => {
        await begin(sec(0));
        await step('Account', 1, [[ACCOUNT, { Name: 'A' }]], meanwhile);
        await step(
          'Order',
          5,
          orders.map(([order, values]) => [order, { ...values, ...dated(5) }]),
          meanwhile,
        );
        await step(
          'Task',
          40,
          TASKS.map((task) => [task, { ...inAccount, ...dated(40) }]),
          meanwhile,
        );
        ended('success', 60);
        keepJournal();

        expect(counts((await remove('10:05:00')).objects)).toEqual(after);
      });
    });

    it('takes the order with the rest, and says why, where the org does not say who changed it', async () => {
      for (const object of ['Order', 'Task']) {
        org.missingFields.set(object, new Set(['LastModifiedById']));
      }
      await cloned(orderChanged(20));

      setClock(at('10:05:00'));
      await run(['--remove', given, '--target', 'TGT', '--preview']);
      const unsaid = 'Who last modified them could not be read';
      // Of the orders alone: no task was modified once it was created.
      expect(said.filter((line) => line.includes(unsaid))).toHaveLength(1);

      const removed = await remove('10:05:00');

      expect(counts(removed.objects)).toEqual(NOTHING_LEFT);
      expect(JSON.stringify(removed.objects[1])).toContain(unsaid);
      expect(removed.exit).toBeUndefined();
    });

    it('keeps the orders of a colleague who changed two of three, seconds after they were created', async () => {
      await cloned((object) => {
        if (object !== 'Order') return;
        for (const order of ORDERS.slice(0, 2)) {
          edited('Order', order, sec(20), typed, COLLEAGUE);
        }
      });

      expect(counts((await remove('10:05:00')).objects)).toEqual([
        ['Task', 5, 5, 0, 0],
        ['Order', 3, 1, 2, 0],
        ['Account', 1, 0, 0, 1, 'Order'],
      ]);
    });

    describe('a run that did not keep whom it wrote as', () => {
      const forgotten = (): void => {
        const text = readFileSync(journal, 'utf8');
        writeFileSync(journal, text.replace(`,"runUserId":"${MEMORY_ORG_USER}"`, ''), 'utf8');
      };

      it('keeps the order a colleague changed, told by who created its records', async () => {
        await cloned(orderChanged(20));
        forgotten();

        const removed = await remove('10:05:00');

        expect(counts(removed.objects)).toEqual(ITS_ORDER_LEFT);
      });

      it('keeps the task its own user typed in five seconds after it was created, once it had ended', async () => {
        await cloned();
        edited('Task', TASKS[1], sec(45), typed);
        forgotten();

        const removed = await remove('10:05:00');

        expect(removed.objects[0]).toMatchObject({ planned: 5, deleted: 4, keptChanged: 1 });
        expect(removed.objects[0]).not.toHaveProperty('redatedByAutomation');
        expect(org.all('Task')).toMatchObject([typed]);
      });
    });

    it('says who changed what it keeps and what it takes for the automation’s, before and after', async () => {
      await cloned(integrated(3, orderChanged(20)));

      setClock(at('10:05:00'));
      await run(['--remove', given, '--target', 'TGT', '--preview']);
      const kept = '1 kept, changed by someone else while the run was still writing';
      const automation = (n: number, when: string): string =>
        `      ${n} last changed ${when} by Integration, who changed nearly all it wrote, or ` +
        "nearly all of one object as it wrote it: read as the target's automation, and not kept for it";
      const wrote = [
        automation(2, 'as the run wrote'),
        automation(5, 'as the run wrote, or within 10 s of being created once it had ended,'),
      ];
      expect(said).toContain(`  Order: 2 to delete, ${kept} of 3`);
      expect(said).toContain('      last changed by: Colleague 1');
      expect(said).toEqual(expect.arrayContaining(wrote));

      said = [];
      expect(await run(['--remove', given, '--target', 'TGT'])).toBe(3);
      expect(said).toContain(`  Order: 2 deleted, ${kept} of 3`);
      expect(said).toEqual(expect.arrayContaining(wrote));
    });
  });
});
