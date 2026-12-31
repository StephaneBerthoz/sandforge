/**
 * The write calls of SandForge's runs that are out in an org, each noted on
 * this machine just before it goes and forgotten once the org has answered.
 *
 * A process killed during a call, or a connection that broke, leaves the org
 * to go on with it: ten minutes at most for a REST call, to its end for a
 * Bulk API job (`callStillRunning`). A run's own file names that call, for
 * the run's own removal or resume. Another act of the same org read none of
 * those files: a rewind launched right after a Sync was killed read the
 * records as they stood before its last call, wrote what it had to, and said
 * the org was as at its checkpoint, seconds before the org wrote the rest.
 *
 * The editor and the command lines keep their runs apart, each where the
 * other does not look. The notes go in the folder both already share, where
 * the checkpoints and what runs wrote are kept (`storageWrittenDirOf`): one file per
 * call, gone with its answer. A note holds an org's id, the id of a run, an
 * object and a count; the Ids of the records a masking, a restore, an
 * emptying, its undo, a removal, a cleanup or an erasure sends, with a digest
 * of what an update writes to each: never a value. What another machine sends
 * is not known here.
 *
 * An update or a delete the network broke goes again of itself, three times
 * at most (`sameSentTwice.ts`): its note is dated by its last send.
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import * as z from 'zod';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { tellingSendsAgain } from '../../core/engine/sameSentTwice.js';
import { makeOwnerOnlyDirSync, OWNER_ONLY_FILE_MODE } from '../../core/storage/ownerOnlyFiles.js';
import { isOrganizationId } from '../audit/auditOrgKeys.js';
import { orgIdNow, storageWrittenDirOf } from '../forge/storageWritten.js';
import { JOB_KEPT_MS, type UnansweredCall } from './unansweredCalls.js';

/** The folder of the notes, in the one the editor and the command lines share. */
export const CALLS_OUT_FOLDER = 'calls-out';

/** Past this, a note is of a REST call long over, whichever clock dated it. */
const NOTE_KEPT_MS = 24 * 60 * 60_000;

/** What a run whose call is out is, by the word a refusal names it with. */
const CALLERS = {
  sync: 'a Sync',
  realtime: 'a Real-Time session',
  seed: 'a Seed run',
  empty: 'an emptying',
  masking: 'a masking',
  restore: 'a restore',
  clone: 'a clone',
  load: 'a Frozen Dataset load',
  removal: 'the deletion of what a run wrote',
  cleanup: 'a cleanup',
  erasure: 'an erasure',
  rewind: 'a rewind',
  undo: 'the undo of a rewind',
  emptyUndo: 'the undo of an emptying',
  autopilot: 'an Autopilot copy',
  users: 'a run of sandforge users',
} as const;

/** The runs that note their calls. */
export type CallerKind = keyof typeof CALLERS;

/** What a call does to the records it is sent. */
export type CallDoing = 'insert' | 'update' | 'delete' | 'undelete';

/** The most records of a call a note names. */
export const NAMED_AT_MOST = 2_000;

/** A record a call writes: the fields it was sent and a digest of their values, none when named alone. */
const sentRowSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/),
  fields: z.array(z.string().min(1).max(255)).max(800),
  digest: z.string().max(64),
});

/** See {@link sentRowSchema}. */
export type SentRow = z.infer<typeof sentRowSchema>;

const noteSchema = z.object({
  by: z.enum(Object.keys(CALLERS) as [CallerKind, ...CallerKind[]]),
  doing: z.enum(['insert', 'update', 'delete', 'undelete']),
  objectApiName: z.string().min(1).max(255),
  rows: z.number().int().positive(),
  at: z.string(),
  job: z
    .string()
    .regex(/^[A-Za-z0-9]{15,18}$/)
    .optional(),
  sent: z.array(sentRowSchema).max(NAMED_AT_MOST).optional(),
});

/** The run whose calls are noted. */
export interface CallingRun {
  /** The org it writes to, by its Organization Id wherever it is known. */
  orgId: string;
  runId: string;
  by: CallerKind;
}

/** A call about to go. */
export interface CallGoing {
  doing: CallDoing;
  objectApiName: string;
  rows: number;
  /**
   * The records it writes, by their Id, with a digest of what an update writes
   * to each. Absent, nothing tells which they are.
   */
  sent?: readonly SentRow[];
}

/** `ids` as a note names them, without what they are sent. */
export function namedRows(ids: readonly string[]): SentRow[] {
  return ids.map((id) => ({ id, fields: [], digest: '' }));
}

/** A call no answer came of. */
export interface CallOut extends CallGoing {
  /** What sent it; absent with {@link unread}. */
  by?: CallerKind;
  /** When it went, on this machine's clock. */
  at: string;
  /** The Bulk API job it is, once the org opened one. */
  job?: string;
  /** Of a note that does not read, which and why: what the call wrote is not known. */
  unread?: string;
}

/** Where the notes are kept, what dates them, and where one that cannot be written is said. */
export interface CallsOutOptions {
  /** {@link CALLS_OUT_FOLDER} of the folder both sides share, when not told. */
  dir?: string;
  /** This machine's clock. */
  now?: (() => Date) | undefined;
  log?: (line: string) => void;
}

/** Of the notes of an org, those read. */
export interface CallsRead extends CallsOutOptions {
  /** Not those of this run, whose own file tells of them. */
  notOf?: string | undefined;
  /** Those of these runs alone. */
  ofRuns?: readonly string[];
}

const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex');

/** What the notes of an org are named by: its Organization Id now, in either of its forms. */
function orgPrefixOf(orgId: string): string {
  const id = orgIdNow(orgId);
  return `${digestOf(isOrganizationId(id) ? id.slice(0, 15) : id).slice(0, 32)}-`;
}

/** What the notes of a run in an org are named by. */
const notesPrefixOf = (orgId: string, runId: string): string =>
  `${orgPrefixOf(orgId)}${digestOf(runId).slice(0, 16)}-`;

const folderOf = ({ dir }: CallsOutOptions): string =>
  dir ?? join(dirname(storageWrittenDirOf()), CALLS_OUT_FOLDER);

/** Remove a note, or leave it when the system will not: it holds a reader ten minutes at most. */
function removeQuietly(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // See above.
  }
}

/** The notes of an org, on the disk. */
function notesOf(orgId: string, options: CallsOutOptions): Array<{ file: string; stats: Stats }> {
  const folder = folderOf(options);
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const prefix = orgPrefixOf(orgId);
  return names
    .filter((name) => name.startsWith(prefix) && name.endsWith('.json'))
    .flatMap((name) => {
      const file = join(folder, name);
      const stats = statSync(file, { throwIfNoEntry: false });
      return stats ? [{ file, stats }] : [];
    });
}

/** The call a note holds; none once nothing of it can still run, its file gone with it. */
function callIn({ file, stats }: { file: string; stats: Stats }): CallOut | undefined {
  const age = Date.now() - stats.mtimeMs;
  let call: CallOut;
  try {
    call = noteSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch (err: unknown) {
    // Answered between the listing and now.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    const unread = `${file}: ${extractErrorMessage(err)}`;
    call = { doing: 'update', objectApiName: '', rows: 1, at: stats.mtime.toISOString(), unread };
  }
  if (age <= (call.job === undefined ? NOTE_KEPT_MS : JOB_KEPT_MS + NOTE_KEPT_MS)) return call;
  removeQuietly(file);
  return undefined;
}

/**
 * The calls of SandForge's runs in an org no answer came of, from the editor
 * and every command line of this machine, those still being answered among
 * them. Whether the org may still be running each is asked of it
 * (`readUnansweredCalls`).
 */
export function callsOutIn(orgId: string, options: CallsRead = {}): CallOut[] {
  const own = options.notOf === undefined ? undefined : notesPrefixOf(orgId, options.notOf);
  const asked = options.ofRuns?.map((runId) => notesPrefixOf(orgId, runId));
  return notesOf(orgId, options)
    .filter(({ file }) => {
      const name = basename(file);
      if (own !== undefined && name.startsWith(own)) return false;
      return asked === undefined || asked.some((prefix) => name.startsWith(prefix));
    })
    .flatMap((note) => callIn(note) ?? []);
}

/** A call an attempt of a run left without an answer, and what forgets its note. */
export type CallLeftOut = CallOut & Pick<CallNoted, 'answered'>;

/** Of {@link callsOutIn}, the calls of one run, for the attempt after it to say which are over. */
export function callsLeftOf(
  { orgId, runId }: Pick<CallingRun, 'orgId' | 'runId'>,
  options: CallsOutOptions = {},
): CallLeftOut[] {
  const run = notesPrefixOf(orgId, runId);
  return notesOf(orgId, options)
    .filter(({ file }) => basename(file).startsWith(run))
    .flatMap(leftIn);
}

/** The call a note holds, with what forgets it. */
function leftIn(note: { file: string; stats: Stats }): CallLeftOut[] {
  const call = callIn(note);
  return call ? [{ ...call, answered: () => removeQuietly(note.file) }] : [];
}

/** Of {@link callsOutIn}, the calls of the runs of one kind, for the run after them to say which are over. */
export function callsLeftBy(
  orgId: string,
  by: CallerKind,
  options: CallsOutOptions = {},
): CallLeftOut[] {
  return notesOf(orgId, options)
    .flatMap(leftIn)
    .filter((call) => call.by === by);
}

/** `call` as `readUnansweredCalls` takes it. */
export function unansweredCallOf(call: CallOut): UnansweredCall {
  return {
    objectApiName: call.objectApiName,
    ids: (call.sent ?? []).map(({ id }) => id),
    rows: call.rows,
    at: call.at,
    ...(call.job !== undefined ? { job: call.job } : {}),
  };
}

/** The word a refusal names the run of a call with: `a Sync`. */
export function callerWords({ by }: Pick<CallOut, 'by'>): string {
  return by === undefined ? 'a run' : CALLERS[by];
}

/** The note of one call while it is out. */
export interface CallNoted {
  /** The org opened it as the Bulk API job `job`. */
  opened(job: string): void;
  /** Send it: each time the network breaks it and it goes again, it is dated anew. */
  sent<Answer>(send: () => Promise<Answer>): Promise<Answer>;
  /** The org answered it, or never had it: the note goes. */
  answered(): void;
}

/** Send a call, noted in `callsOut` while it is out, for a run that notes its calls. */
export function sendNoted<Answer>(
  callsOut: CallsOut | undefined,
  call: CallGoing,
  send: () => Promise<Answer>,
): Promise<Answer> {
  return callsOut ? callsOut.through(call, send) : send();
}

/**
 * The calls of one run, noted as they go. A note that cannot be written is
 * said once in the log, and the run goes on: what waits for the call then
 * does not know of it.
 */
export class CallsOut {
  private unnoted = false;
  /** Per object, the note of the call under way, which one more word is awaited of. */
  private readonly going = new Map<string, CallNoted>();

  constructor(
    private readonly run: CallingRun,
    private readonly options: CallsOutOptions = {},
  ) {}

  /** A call of the run goes: a try after one that got no answer takes its place. */
  goes(call: CallGoing): void {
    this.answered(call.objectApiName);
    const noted = this.noted(call);
    if (noted) this.going.set(call.objectApiName, noted);
  }

  /** The object's call is the Bulk API job `job`, which the org has just opened. */
  opened(objectApiName: string, job: string): void {
    this.going.get(objectApiName)?.opened(job);
  }

  /** The object's call was answered, or never went. */
  answered(objectApiName: string): void {
    this.going.get(objectApiName)?.answered();
    this.going.delete(objectApiName);
  }

  /** The object's call broke once out: its note stays, whatever the run says of it next. */
  broke(objectApiName: string): void {
    this.going.delete(objectApiName);
  }

  /** Send a call, noted while it is out: its note stays when no answer says what the org did of it. */
  async through<Answer>(call: CallGoing, send: () => Promise<Answer>): Promise<Answer> {
    const noted = this.noted(call);
    try {
      const answer = await (noted ? noted.sent(send) : send());
      noted?.answered();
      return answer;
    } catch (err: unknown) {
      if (whatTheWriteLeft(err) !== 'may-have-written') noted?.answered();
      throw err;
    }
  }

  /**
   * Note a call about to go, for a run that sends several of an object at once
   * and tells them apart itself; none of a call of no record.
   */
  noted(call: CallGoing): CallNoted | undefined {
    if (call.rows <= 0) return undefined;
    const { orgId, runId, by } = this.run;
    const folder = folderOf(this.options);
    const now = (): string => (this.options.now?.() ?? new Date()).toISOString();
    const note: CallOut = { by, ...call, at: now() };
    const file = join(folder, `${notesPrefixOf(orgId, runId)}${randomUUID()}.json`);
    // Written beside it, then put in its place: a note is whole or not there.
    const write = (): void => {
      writeFileSync(`${file}.next`, JSON.stringify(note), { mode: OWNER_ONLY_FILE_MODE });
      renameSync(`${file}.next`, file);
    };
    try {
      makeOwnerOnlyDirSync(folder);
      // Those of calls long over go as another is noted.
      for (const each of notesOf(orgId, this.options)) {
        if (Date.now() - each.stats.mtimeMs > NOTE_KEPT_MS) callIn(each);
      }
      write();
    } catch (err: unknown) {
      this.say(err);
      return undefined;
    }
    const writeAgain = (said: Partial<CallOut>): void => {
      Object.assign(note, said);
      try {
        write();
      } catch (err: unknown) {
        this.say(err);
      }
    };
    return {
      opened: (job) => writeAgain({ job }),
      sent: (send) => tellingSendsAgain(() => writeAgain({ at: now() }), send),
      answered: () => removeQuietly(file),
    };
  }

  private say(err: unknown): void {
    if (this.unnoted) return;
    this.unnoted = true;
    const { by, runId } = this.run;
    this.options.log?.(
      `[WARN] ${by} ${runId}: its calls are not noted as they go (${extractErrorMessage(err)}): ` +
        'killed during one, a rewind or a restore of its records may not wait for the org to be ' +
        'done with it.',
    );
  }
}
