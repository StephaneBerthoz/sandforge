/**
 * The journal of an emptying: what it was confirmed to delete, the ids each
 * pass read, and what the org answered for each delete, on disk as it goes —
 * so that a run stopped part way is taken up where it stopped, and its Undo
 * knows what to bring back.
 *
 * One run keeps one folder, `<root>/<org>/<runId>/`, its owner's alone to
 * read, as a rewind keeps its journal beside its checkpoint:
 *
 * ```
 * journal.ndjson      one line per step, each flushed to the disk as written
 * ids/<n>-<object>/   the ids of each pass, read from the org at its turn (`spoolTableIds`)
 * ```
 *
 * Its lines:
 *
 * - `head`: what was confirmed — the request, whether to the recycle bin or
 *   for good (`hard`), the passes in their order with the records the
 *   preview counted of each, the pairs whose records go before the record
 *   they name (`beforeParent`), what it said no undo would bring back
 *   (`undoLost`), and when the preview read the org: the run never deletes a
 *   record made after that;
 * - `attempt`: the run, or a resume of it, starting;
 * - `spooled`: a pass's ids read, before any of them is deleted;
 * - `settled`: what the org answered for a delete — the ids it deleted, and
 *   those it said were gone (`ENTITY_IS_DELETED`), which a parent deleted
 *   before took along or someone deleted since. Written once the org
 *   answered: a stop of the process in between leaves those deletes unnamed,
 *   and its Undo then reads them back from the pass's ids (`undoIdsOf`).
 *   One that names no id carries the records about to be set back to Draft,
 *   which the org deletes in no other status, each with the status it had:
 *   its Undo gives it back; or a delete call (`call`): the records it is sent,
 *   before it goes, the Bulk API job it is once the org opened one, and that
 *   it broke; or the call that sets records to Draft (`draftCall`), the same
 *   way. A call no line answers may still be running in the org, and
 *   its Undo waits for it (`emptyCalls.ts`). All are kept on a line of this
 *   kind, which a SandForge from before them reads as nothing deleted, as
 *   all keep their journals in one folder;
 * - `end`: an attempt ended, with its status and what each pass did;
 * - `undo`: its Undo ended.
 *
 * A run whose last attempt did not end through — stopped, failed, its
 * process gone — is open: the org's next emptying takes it up, or its Undo
 * takes it back, before any other may start. The org's lock is held
 * whenever a journal is written: one emptying or undo of an org at a time.
 * A line a stop cut short, the last one, is dropped as the journal is read;
 * any other line that does not read is damage, and the journal is not used.
 */

import { randomBytes } from 'node:crypto';
import { open, readdir, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import * as z from 'zod';
import { sanitizeSoqlObjectName, type DataOpsEmptyPassResult } from '@sandforge/shared';
import { fileLines } from '../../../core/common/fileLines.js';
import type { Drafted } from '../../../core/removal/recordsToDraft.js';
import {
  CHECKPOINT_FILE_MODE,
  makePrivateDir,
  organizationKey,
} from '../../checkpoint/OrgCheckpointStore.js';
import { JournaledCalls } from './emptyCalls.js';

/** The file of a journal's lines, in its run's folder. */
export const JOURNAL_FILE = 'journal.ndjson';

/** Ids one line names at most: a line of a few tens of kilobytes, a million ids in some five hundred. */
export const IDS_PER_LINE = 2_000;

/** A run's id: `em-20261112-140512-a1b2`, from this machine's clock in UTC, sorting in the order runs began. */
const RUN_ID = /^em-\d{8}-\d{6}-[a-z0-9]{4}$/;

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** A new run's id. */
export function newEmptyRunId(now: Date = new Date()): string {
  const iso = now.toISOString();
  const day = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}`;
  const time = `${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}`;
  const tail = Array.from(randomBytes(4), (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join(
    '',
  );
  return `em-${day}-${time}-${tail}`;
}

/** Whether `runId` names a run, as {@link newEmptyRunId} makes them. */
export function isEmptyRunId(runId: string): boolean {
  return RUN_ID.test(runId);
}

/**
 * Where the journals of emptyings are kept: `~/.sandforge/empty`, or the
 * folder `SANDFORGE_JOURNAL_DIR` names — where the checkpoints and the runs'
 * journals are kept too.
 */
export function defaultEmptyRoot(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env['SANDFORGE_JOURNAL_DIR'];
  const home =
    dir !== undefined && dir.trim() !== '' ? resolve(dir) : join(homedir(), '.sandforge');
  return join(home, 'empty');
}

// ─── Lines ───────────────────────────────────────────────────────────────────

const idSchema = z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/, 'Not a record id');
const objectSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/, 'Not an API name')
  .max(80);
const instantSchema = z.iso.datetime({ offset: true });
const idsSchema = z.array(idSchema).max(IDS_PER_LINE);
const statusSchema = z.enum(['success', 'partial', 'failure', 'cancelled']);
const changeColumnSchema = z.enum(['SystemModstamp', 'LastModifiedDate']);

const headSchema = z.object({
  v: z.literal(1),
  kind: z.literal('head'),
  runId: z.string().regex(RUN_ID),
  organizationId: z.string().min(15).max(18),
  orgName: z.string(),
  startedAt: instantSchema,
  /** When the preview read the org, on its clock. */
  readAt: instantSchema,
  previewId: z.string(),
  mode: z.enum(['objects', 'org']),
  deleteMode: z.enum(['recycle', 'hard']),
  request: z
    .object({
      mode: z.enum(['objects', 'org']),
      objects: z.array(z.string()).optional(),
      excluded: z.array(z.string()).optional(),
      customSettings: z.boolean().optional(),
      files: z.boolean().optional(),
      managedPackages: z.boolean().optional(),
      unrestorable: z.boolean().optional(),
    })
    .strict(),
  passes: z.array(
    z.object({
      objectApiName: objectSchema,
      /** The records the preview counted of it, every pass together; absent when it could not. */
      records: z.number().int().nonnegative().optional(),
      /** Of them, those its own pass sends: what its deletes go by, a job or calls. */
      sent: z.number().int().nonnegative().optional(),
      /**
       * The condition its pass reads its records by, leaving out what it never
       * sends — the standard price book, a person account's contact; absent
       * when it sends every record it finds.
       */
      rows: z.string().max(200).optional(),
      /**
       * The change stamp its pass reads its records by, where they have no
       * creation date; absent when they have one, and from a journal begun
       * before it was kept.
       */
      datedBy: changeColumnSchema.optional(),
    }),
  ),
  /**
   * The objects whose records go along with those its passes delete: who
   * changed them is asked too as it is taken up. Absent from a journal begun
   * before it was kept.
   */
  along: z.array(objectSchema).optional(),
  /** Of the objects going along, those whose records past Draft are set back to Draft first. */
  toDraftAlong: z.array(
    z.object({ objectApiName: objectSchema, condition: z.string().optional() }),
  ),
  beforeParent: z.array(
    z.object({
      objectApiName: objectSchema,
      field: z.string(),
      parent: objectSchema,
      reason: z.enum(['restricted', 'customPrices']),
    }),
  ),
  /**
   * That the relations of contacts to other accounts go before the accounts
   * the org refuses for them, and what else keeps accounts, which keep theirs
   * (`relatedAccounts.ts`): absent where the org has none, and from a journal
   * begun before they did, whose preview did not say it.
   */
  relationsFirst: z
    .object({
      heldBy: z.array(
        z.object({
          objectApiName: objectSchema,
          field: objectSchema,
          parent: objectSchema,
          rows: z.string().max(200).optional(),
        }),
      ),
    })
    .optional(),
  /** That the journal keeps the status of each record set back to Draft: absent from one begun before it did. */
  keepsStatuses: z.literal(true).optional(),
  /**
   * What the preview said no undo would bring back, as it counted it: its
   * Undo names them. Absent from a journal begun before it was kept.
   */
  undoLost: z
    .array(
      z.object({
        objectApiName: objectSchema,
        field: z.string().optional(),
        parent: objectSchema.optional(),
        reason: z.enum(['restricted', 'unordered', 'notRestorable', 'relatedToOtherAccounts']),
        /** Absent when the preview could not count them. */
        records: z.number().int().nonnegative().optional(),
        atLeast: z.literal(true).optional(),
        /** Absent from a journal begun before it was kept. */
        atMost: z.literal(true).optional(),
      }),
    )
    .optional(),
});

const attemptSchema = z.object({
  kind: z.literal('attempt'),
  at: instantSchema,
  resumed: z.boolean(),
});

const spooledSchema = z.object({
  kind: z.literal('spooled'),
  objectApiName: objectSchema,
  /** The pass's place, which names its folder of ids. */
  place: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
  /**
   * Whether its read left out what was made after the preview: an earlier
   * version read whole an object with no CreatedDate.
   */
  sinceRead: z.boolean(),
  /** The change stamp it was read by, where its records have no creation date. */
  datedBy: changeColumnSchema.optional(),
  /**
   * Read by its change stamp, the records it left, counted as it was read:
   * what the run deletes next stamps records of its own.
   */
  madeSince: z.number().int().nonnegative().optional(),
});

/** What a line says of a delete call: see the module's comment. */
const callSchema = z.object({
  /** When it goes, on this machine's clock: a call of its own begins here. */
  at: instantSchema.optional(),
  /** The records it is sent, a line per {@link IDS_PER_LINE}: those after the first say no `at`. */
  ids: idsSchema.optional(),
  /** The Bulk API job it is. */
  job: idSchema.optional(),
  /** It broke once it was out: the org never answered it. */
  broke: z.literal(true).optional(),
  /** The calls before it are settled: what they deleted is on this line, or on those just before it. */
  settled: z.literal(true).optional(),
});

/** What a line says of a call that sets records to Draft, one line a call at least. */
const draftCallSchema = z.object({
  /** When it goes, on this machine's clock. */
  at: instantSchema.optional(),
  /** The records it is sent. */
  ids: idsSchema.optional(),
  /** It broke once it was out: the org never answered it. */
  broke: z.literal(true).optional(),
  /** The org answered it, or never had it. */
  answered: z.literal(true).optional(),
});

const settledSchema = z.object({
  kind: z.literal('settled'),
  objectApiName: objectSchema,
  deleted: idsSchema,
  gone: idsSchema,
  call: callSchema.optional(),
  draftCall: draftCallSchema.optional(),
  drafted: z
    .object({
      /** The Draft status they are set to. */
      draft: z.string(),
      records: z.array(z.object({ id: idSchema, status: z.string() })).max(IDS_PER_LINE),
    })
    .optional(),
});

const passResultSchema = z.object({
  objectApiName: objectSchema,
  planned: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
  gone: z.number().int().nonnegative(),
  refused: z.number().int().nonnegative(),
  notReached: z.number().int().nonnegative().optional(),
  madeSince: z.number().int().nonnegative().optional(),
  datedBy: changeColumnSchema.optional(),
  reasons: z.array(z.string()),
});

const endSchema = z.object({
  kind: z.literal('end'),
  at: instantSchema,
  status: statusSchema,
  hardRefused: z.string().optional(),
  passes: z.array(passResultSchema),
});

const undoSchema = z.object({ kind: z.literal('undo'), at: instantSchema, status: statusSchema });

const lineSchema = z.discriminatedUnion('kind', [
  headSchema,
  attemptSchema,
  spooledSchema,
  settledSchema,
  endSchema,
  undoSchema,
]);

/** What a line of the journal says of a delete call. */
export type EmptyDeleteCall = z.infer<typeof callSchema>;
/** What a line of the journal says of a call that sets records to Draft. */
export type EmptyDraftCall = z.infer<typeof draftCallSchema>;
/** What an emptying was confirmed to do. */
export type EmptyJournalHead = z.infer<typeof headSchema>;
/** One line of the journal. */
export type EmptyJournalLine = z.infer<typeof lineSchema>;
type Line<K extends EmptyJournalLine['kind']> = Extract<EmptyJournalLine, { kind: K }>;

/** A journal that does not read as one: not used. */
export class EmptyJournalDamaged extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmptyJournalDamaged';
  }
}

/** Where a run stands, as its journal says. */
export interface EmptyRunState {
  head: EmptyJournalHead;
  attempts: number;
  /** The last attempt's end, when it ended. */
  lastEnd?: Line<'end'>;
  /**
   * Whether the run is still to be taken up, or taken back: its last attempt
   * did not end — stopped, its process gone — or failed once it had deleted.
   */
  open: boolean;
  /** Whether its Undo ended through. */
  undone: boolean;
  /** Each pass whose ids were read, by object: its place and how many. */
  spooled: Map<string, Line<'spooled'>>;
  /**
   * Whether any delete of it was answered deleted, or got no answer the
   * journal holds; or a call that sets records to Draft got none.
   */
  deletedAny: boolean;
}

/** Whether a status says an attempt ended through: what it could do, it did. */
function endedThrough(status: z.infer<typeof statusSchema>): boolean {
  return status === 'success' || status === 'partial';
}

/** The journal of one run, in its folder. */
export class EmptyJournal {
  private constructor(
    readonly dir: string,
    readonly head: EmptyJournalHead,
  ) {}

  /** Begin a run's journal: its folder, and its head, flushed. */
  static async begin(
    dir: string,
    head: Omit<EmptyJournalHead, 'v' | 'kind' | 'keepsStatuses'>,
  ): Promise<EmptyJournal> {
    const line = headSchema.parse({ v: 1, kind: 'head', keepsStatuses: true, ...head });
    await makePrivateDir(dir);
    const journal = new EmptyJournal(dir, line);
    await journal.write(line, 'wx');
    return journal;
  }

  /**
   * The journal kept in `dir`.
   *
   * @throws {EmptyJournalDamaged} When it holds no head, or a line that does
   *   not read but the last one.
   */
  static async open(dir: string): Promise<EmptyJournal> {
    let head: EmptyJournalHead | undefined;
    for await (const line of readLines(join(dir, JOURNAL_FILE))) {
      if (line.kind === 'head') head = line;
      break;
    }
    if (head === undefined) {
      throw new EmptyJournalDamaged('The journal of this emptying names nothing it was to do.');
    }
    return new EmptyJournal(dir, head);
  }

  /** The folder a pass's ids are read into. */
  idsDirOf(place: number, objectApiName: string): string {
    return join(this.dir, 'ids', `${place}-${sanitizeSoqlObjectName(objectApiName)}`);
  }

  private async write(line: EmptyJournalLine, flag: 'a' | 'wx' = 'a'): Promise<void> {
    const file = join(this.dir, JOURNAL_FILE);
    const handle = await open(file, flag, CHECKPOINT_FILE_MODE);
    try {
      await handle.appendFile(`${JSON.stringify(line)}\n`, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  /** An attempt of the run starting. */
  attempt(resumed: boolean, at: Date): Promise<void> {
    return this.write({ kind: 'attempt', at: at.toISOString(), resumed });
  }

  /** A pass's ids read, before any is deleted. */
  spooled(line: Omit<Line<'spooled'>, 'kind'>): Promise<void> {
    return this.write(spooledSchema.parse({ kind: 'spooled', ...line }));
  }

  /**
   * What the org answered for a delete of `objectApiName`, a line per
   * {@link IDS_PER_LINE} ids; the last says its calls are settled.
   */
  async settled(
    objectApiName: string,
    deleted: readonly string[],
    gone: readonly string[],
  ): Promise<void> {
    const most = Math.max(1, deleted.length, gone.length);
    for (let at = 0; at < most; at += IDS_PER_LINE) {
      await this.write({
        kind: 'settled',
        objectApiName,
        deleted: deleted.slice(at, at + IDS_PER_LINE),
        gone: gone.slice(at, at + IDS_PER_LINE),
        ...(at + IDS_PER_LINE >= most ? { call: { settled: true as const } } : {}),
      });
    }
  }

  /** What is said of a delete call of `objectApiName`, its records a line per {@link IDS_PER_LINE}. */
  async call(objectApiName: string, call: EmptyDeleteCall): Promise<void> {
    const { ids = [], ...rest } = call;
    for (let at = 0; at < Math.max(1, ids.length); at += IDS_PER_LINE) {
      await this.write({
        kind: 'settled',
        objectApiName,
        deleted: [],
        gone: [],
        call: {
          ...(at === 0 ? rest : {}),
          ...(ids.length > 0 ? { ids: ids.slice(at, at + IDS_PER_LINE) } : {}),
        },
      });
    }
  }

  /** Records about to be set back to Draft, with the status each has: written before the org is asked. */
  async drafting(records: readonly Drafted[]): Promise<void> {
    for (let at = 0; at < records.length; at += IDS_PER_LINE) {
      const line = records.slice(at, at + IDS_PER_LINE);
      await this.write({
        kind: 'settled',
        objectApiName: line[0].objectApiName,
        deleted: [],
        gone: [],
        drafted: {
          draft: line[0].draft,
          records: line.map(({ id, status }) => ({ id, status })),
        },
      });
    }
  }

  /** What is said of the call that sets records of `objectApiName` to Draft: 200 of them at most. */
  draftCall(objectApiName: string, draftCall: EmptyDraftCall): Promise<void> {
    return this.write({ kind: 'settled', objectApiName, deleted: [], gone: [], draftCall });
  }

  /** The records the run set back to Draft, each once, with the last status it had before. */
  async drafted(): Promise<Drafted[]> {
    const records = new Map<string, Drafted>();
    for await (const line of this.lines()) {
      if (line.kind !== 'settled' || !line.drafted) continue;
      const { objectApiName, drafted } = line;
      for (const record of drafted.records) {
        records.set(record.id, { objectApiName, draft: drafted.draft, ...record });
      }
    }
    return [...records.values()];
  }

  /** An attempt ended. */
  ended(
    status: z.infer<typeof statusSchema>,
    passes: readonly DataOpsEmptyPassResult[],
    at: Date,
    hardRefused?: string,
  ): Promise<void> {
    return this.write(
      endSchema.parse({
        kind: 'end',
        at: at.toISOString(),
        status,
        ...(hardRefused !== undefined ? { hardRefused } : {}),
        passes,
      }),
    );
  }

  /** Its Undo ended. */
  undone(status: z.infer<typeof statusSchema>, at: Date): Promise<void> {
    return this.write({ kind: 'undo', at: at.toISOString(), status });
  }

  /** Every line, the head first, in the order written. */
  lines(): AsyncGenerator<EmptyJournalLine> {
    return readLines(join(this.dir, JOURNAL_FILE));
  }

  /** Where the run stands: see {@link EmptyRunState}. */
  async state(): Promise<EmptyRunState> {
    let attempts = 0;
    let lastEnd: Line<'end'> | undefined;
    let endedLast: Line<'end'> | undefined;
    let undone = false;
    let deletedAny = false;
    const spooled = new Map<string, Line<'spooled'>>();
    const calls = new JournaledCalls();
    for await (const line of this.lines()) {
      calls.read(line);
      switch (line.kind) {
        case 'attempt':
          attempts++;
          endedLast = undefined;
          break;
        case 'spooled':
          spooled.set(line.objectApiName, line);
          break;
        case 'settled':
          if (line.deleted.length > 0) deletedAny = true;
          break;
        case 'end':
          lastEnd = line;
          endedLast = line;
          break;
        case 'undo':
          if (endedThrough(line.status)) undone = true;
          break;
        default:
          break;
      }
    }
    if (calls.left().length > 0 || calls.drafting().length > 0) deletedAny = true;
    return {
      head: this.head,
      attempts,
      ...(lastEnd ? { lastEnd } : {}),
      open:
        attempts > 0 &&
        !undone &&
        (endedLast === undefined ||
          endedLast.status === 'cancelled' ||
          (endedLast.status === 'failure' && deletedAny)),
      undone,
      spooled,
      deletedAny,
    };
  }

  /**
   * The ids of `objectApiName` the run deleted, and those the org said were
   * gone, as the journal names them, a line at a time.
   */
  async *settledOf(objectApiName: string): AsyncGenerator<Line<'settled'>> {
    for await (const line of this.lines()) {
      if (line.kind === 'settled' && line.objectApiName === objectApiName) yield line;
    }
  }
}

/** The lines of a journal file; one cut short at its end is dropped. */
async function* readLines(file: string): AsyncGenerator<EmptyJournalLine> {
  let pending: { raw: string; number: number } | undefined;
  let number = 0;
  const parse = (raw: string, at: number): EmptyJournalLine => {
    try {
      return lineSchema.parse(JSON.parse(raw));
    } catch {
      throw new EmptyJournalDamaged(
        `Line ${at} of the journal of this emptying does not read: the journal is not used.`,
      );
    }
  };
  try {
    for await (const raw of fileLines(file)) {
      number++;
      if (raw.trim() === '') continue;
      if (pending) yield parse(pending.raw, pending.number);
      pending = { raw, number };
    }
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new EmptyJournalDamaged('The journal of this emptying is not on this machine.');
    }
    throw err;
  }
  if (!pending) return;
  // The last line, alone, may have been cut short by a stop of the process:
  // no write followed it, and it is dropped.
  try {
    yield lineSchema.parse(JSON.parse(pending.raw));
  } catch {
    return;
  }
}

/** A run of an org, as its folder lists it. */
export interface EmptyRunListed {
  runId: string;
  dir: string;
}

/** The journals of the emptyings of each org, under one root. */
export class EmptyJournalStore {
  constructor(readonly root: string) {}

  private orgDir(organizationId: string): string {
    return join(this.root, organizationKey(organizationId));
  }

  /** Begin the journal of a new run of the org. */
  begin(
    organizationId: string,
    head: Omit<EmptyJournalHead, 'v' | 'kind' | 'keepsStatuses' | 'organizationId'>,
  ): Promise<EmptyJournal> {
    return EmptyJournal.begin(join(this.orgDir(organizationId), head.runId), {
      ...head,
      organizationId,
    });
  }

  /** The runs of the org kept on this machine, the first begun first. */
  async runsOf(organizationId: string): Promise<EmptyRunListed[]> {
    const dir = this.orgDir(organizationId);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    return names
      .filter(isEmptyRunId)
      .sort()
      .map((runId) => ({ runId, dir: join(dir, runId) }));
  }

  /** The org's last run, when there is one. */
  async lastOf(organizationId: string): Promise<EmptyRunListed | undefined> {
    return (await this.runsOf(organizationId)).at(-1);
  }

  /**
   * The journal of `runId`, of the org.
   *
   * @throws {EmptyJournalDamaged} When no such run is kept, or its journal does not read.
   */
  async open(organizationId: string, runId: string): Promise<EmptyJournal> {
    if (!isEmptyRunId(runId)) throw new EmptyJournalDamaged(`Not an emptying's id: ${runId}`);
    const dir = join(this.orgDir(organizationId), runId);
    try {
      await stat(dir);
    } catch {
      throw new EmptyJournalDamaged(`No journal of the emptying ${runId} is on this machine.`);
    }
    return EmptyJournal.open(dir);
  }

  /** Delete a run's journal and its ids. */
  async remove(organizationId: string, runId: string): Promise<void> {
    if (!isEmptyRunId(runId)) return;
    await rm(join(this.orgDir(organizationId), runId), { recursive: true, force: true });
  }
}
