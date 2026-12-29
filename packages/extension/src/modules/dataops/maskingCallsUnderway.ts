/**
 * The call a masking had under way as it stopped, and whether the org may
 * still be running it as the records it sent are put back from a backup.
 *
 * A process killed during an update, or a connection that broke, leaves the
 * org to go on with it, ten minutes at most (`callStillRunning`). The backup
 * of such a run, restored at once, found the values from before still there,
 * said the org held them already and ended on a success: the org then masked
 * the records.
 *
 * What a masking keeps of where it stopped (`MaskingCheckpointStore`,
 * `maskingWriteAhead.ts`) names the rows of that call for its resume alone. It
 * goes as the run is given up, resumed, or another takes its place, while the
 * org runs the call all the same; and a run in slices names them once it has
 * ended, never when it is killed. So each call is noted here too, in a file of
 * its run, just before it goes, and the note goes once the org has answered.
 * It holds Ids, field names and digests: no value read from the org or sent
 * to it.
 */

import { createHash } from 'node:crypto';
import {
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import * as path from 'node:path';

import type { Connection } from 'jsforce';
import * as z from 'zod';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { PagedReads } from '../../core/common/soqlQueryHelper.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { makeOwnerOnlyDirSync, OWNER_ONLY_FILE_MODE } from '../../core/storage/ownerOnlyFiles.js';
import { idKey } from '../forge/sample/sampleRank.js';
import { readUnansweredCalls, type UnansweredCall } from '../sync/unansweredCalls.js';
import { rowsById } from './archivedActivities.js';
import {
  unconfirmedRowOf,
  unconfirmedSchema,
  type MaskingCheckpointStore,
  type UnconfirmedRow,
} from './MaskingCheckpointStore.js';
import { heldInOrg } from './maskingResume.js';
import type { MaskingJournals } from './maskingWriteAhead.js';

/** The folder of the notes, beside the backups' and the journals'. */
const CALLS_FOLDER = 'masking-calls';

/** Past this, a note is of a call long over, and goes with the next one. */
const NOTE_KEPT_MS = 24 * 60 * 60_000;

const noteSchema = z.object({
  objectApiName: z.string().min(1).max(255),
  at: z.string(),
  rows: z.array(unconfirmedSchema).max(2_000),
});

/** A call of a masking no answer came of. */
interface CallLeft {
  objectApiName: string;
  /** When it went, or when its run stopped, on this machine's clock. */
  at: string;
  rows: readonly UnconfirmedRow[];
  /** Of a note that does not read, which and why: its records are not known. */
  unread?: string;
}

/** An update a masking is about to send. */
export interface MaskingCall {
  orgId: string;
  runId: string;
  objectApiName: string;
  rows: ReadonlyArray<Record<string, unknown>>;
}

/** What the calls of the maskings are noted and read through. */
export interface MaskingCallsDeps {
  /** The backups' folder, when the host keeps backups on its disk: the notes go beside it. */
  backups: () => string | undefined;
  checkpoints: () => MaskingCheckpointStore;
  /** That of a run killed outright is adopted first: it names the call the run was killed during. */
  journals: Pick<MaskingJournals, 'adopted'>;
  log: (line: string) => void;
}

/** The records a restore is about to put back, as its backup holds them. */
export interface RecordsToPutBack {
  parts: ReadonlyArray<{ snapshotId: string; objectApiName: string }>;
  batches: (
    snapshotId: string,
    objectApiName: string,
  ) => Promise<AsyncIterable<ReadonlyArray<Record<string, unknown>>>>;
}

const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Remove a note, or leave it when the system will not: it stops no masking. */
function removeQuietly(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // Read again, its rows hold what the call sent, or ten minutes have gone by.
  }
}

/** The calls of the maskings of one handler, and those left by the runs before it. */
export class MaskingCalls {
  /** The runs whose calls could not be noted, each said once in the log. */
  private readonly unnoted = new Set<string>();

  constructor(private readonly deps: MaskingCallsDeps) {}

  private folder(): string | undefined {
    const backups = this.deps.backups();
    return backups === undefined ? undefined : path.join(path.dirname(backups), CALLS_FOLDER);
  }

  /** The notes of an org, by the beginning of their names. */
  private notesOf(orgId: string): Array<{ file: string; stats: Stats }> {
    const folder = this.folder();
    if (folder === undefined) return [];
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const prefix = `${digestOf(orgId).slice(0, 32)}-`;
    return names
      .filter((name) => name.startsWith(prefix) && name.endsWith('.json'))
      .flatMap((name) => {
        const file = path.join(folder, name);
        const stats = statSync(file, { throwIfNoEntry: false });
        return stats ? [{ file, stats }] : [];
      });
  }

  /**
   * Send an update of a masking, noted while it is out. The note stays when
   * the process is killed, or when no answer says what the org did of it. One
   * that cannot be written is said in the log, and the masking goes on.
   *
   * @param call - The operation of the run, which sends one call at a time,
   *   and what this one sends: each row's Id and the masked values.
   */
  async through<Answer>(call: MaskingCall, send: () => Promise<Answer>): Promise<Answer> {
    const file = this.note(call);
    try {
      const answer = await send();
      if (file !== undefined) removeQuietly(file);
      return answer;
    } catch (err: unknown) {
      if (file !== undefined && whatTheWriteLeft(err) !== 'may-have-written') removeQuietly(file);
      throw err;
    }
  }

  private note({ orgId, runId, objectApiName, rows }: MaskingCall): string | undefined {
    const folder = this.folder();
    if (folder === undefined) return undefined;
    const name = `${digestOf(orgId).slice(0, 32)}-${digestOf(runId).slice(0, 16)}.json`;
    const file = path.join(folder, name);
    const note = {
      objectApiName,
      at: new Date().toISOString(),
      rows: rows.flatMap(unconfirmedRowOf),
    };
    try {
      makeOwnerOnlyDirSync(folder);
      for (const old of this.notesOf(orgId)) {
        if (Date.now() - old.stats.mtimeMs > NOTE_KEPT_MS) removeQuietly(old.file);
      }
      // Written beside it, then put in its place: a note is whole or not there.
      writeFileSync(`${file}.next`, JSON.stringify(note), { mode: OWNER_ONLY_FILE_MODE });
      renameSync(`${file}.next`, file);
      return file;
    } catch (err: unknown) {
      if (!this.unnoted.has(runId)) {
        this.unnoted.add(runId);
        this.deps.log(
          `[WARN] dataops:anonymize ${runId}: its calls are not noted as they go ` +
            `(${extractErrorMessage(err)}): killed during one, a restore of its records may not ` +
            'wait for the org to be done with it.',
        );
      }
      return undefined;
    }
  }

  /**
   * Why a restore must wait, in words, for a call of a masking the org may
   * still be running over records it puts back; undefined when nothing holds
   * it. A call whose every row holds what it sent is over: the org ran it.
   *
   * @param conn - The org the records are put back in: its clock, and its rows.
   */
  async waitBefore(
    orgId: string,
    conn: PagedReads & { soap: Pick<Connection['soap'], 'getServerTimestamp'> },
    { parts, batches }: RecordsToPutBack,
  ): Promise<string | undefined> {
    const left = this.left(orgId);
    if (left.length === 0) return undefined;
    const rowsOf = new Map<UnansweredCall, CallLeft>(
      left.map((call) => [
        { objectApiName: call.objectApiName, ids: call.rows.map(({ id }) => id), at: call.at },
        call,
      ]),
    );
    const { running } = await readUnansweredCalls([...rowsOf.keys()], 'update', {
      serverTime: async () => (await conn.soap.getServerTimestamp()).timestamp,
    });
    const waits: string[] = [];
    for (const { call, why } of running) {
      const { objectApiName, unread, rows } = rowsOf.get(call) as CallLeft;
      if (unread !== undefined) {
        waits.push(
          `Records not known, the note of the call that names them not read (${unread}): ${why}`,
        );
        continue;
      }
      const sent = new Set(rows.map(({ id }) => idKey(id)));
      let held = 0;
      for (const part of parts) {
        if (part.objectApiName.toLowerCase() !== objectApiName.toLowerCase()) continue;
        for await (const batch of await batches(part.snapshotId, part.objectApiName)) {
          // Each record once, whatever the calls or the parts that keep it.
          for (const { Id } of batch) if (sent.delete(idKey(String(Id)))) held++;
        }
      }
      if (held === 0) continue;
      const read = (soql: string) => rowsById(conn, objectApiName, soql);
      if ((await heldInOrg(read, objectApiName, rows)) === rows.length) continue;
      waits.push(`${held} ${objectApiName} record(s): ${why}`);
    }
    if (waits.length === 0) return undefined;
    return (
      'A masking of this org stopped as it was writing over records this backup holds, and the ' +
      'org may still be writing them, which would mask them again over the restored values. ' +
      `Nothing was restored. ${waits.join('. ')}`
    );
  }

  /** The calls of the maskings of an org no answer came of: those noted, then those a checkpoint alone names. */
  private left(orgId: string): CallLeft[] {
    const noted = this.notesOf(orgId).flatMap(({ file, stats }): CallLeft[] => {
      if (Date.now() - stats.mtimeMs > NOTE_KEPT_MS) return [];
      try {
        return [noteSchema.parse(JSON.parse(readFileSync(file, 'utf8')))];
      } catch (err: unknown) {
        // Which records the call sent is not known: it may be of any.
        const unread = `${file}: ${extractErrorMessage(err)}`;
        return [{ objectApiName: '', at: stats.mtime.toISOString(), rows: [], unread }];
      }
    });
    const keyOf = ({ id, digest }: UnconfirmedRow): string => `${idKey(id)} ${digest}`;
    const known = new Set(noted.flatMap(({ rows }) => rows.map(keyOf)));
    const checkpoints = this.deps.checkpoints();
    // Several of a template may have stopped, each of its own objects and filter.
    const points = checkpoints
      .templatesOf(orgId)
      .flatMap((templateId) =>
        this.deps.journals.adopted(orgId, templateId).points(orgId, templateId),
      );
    const stopped = points.flatMap(({ checkpoint }): CallLeft[] =>
      checkpoint.objects.flatMap(({ objectApiName, unconfirmed = [] }) => {
        const rows = unconfirmed.filter((row) => !known.has(keyOf(row)));
        return rows.length > 0 ? [{ objectApiName, at: checkpoint.savedAt, rows }] : [];
      }),
    );
    return [...noted, ...stopped];
  }
}
