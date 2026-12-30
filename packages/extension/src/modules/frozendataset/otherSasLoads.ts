/**
 * The loads another sas wrote into an org, as the sweep of a load's removal
 * or reload is told of them: runs of the window, which refuse
 * `--sweep-untied`, as any other run of this machine does.
 *
 * A sas knows only its own loads, from its mapping, and the sweep of one of
 * them read no other: a load from a second sas into the same org, writing in
 * the window of the first, was no other run of it, and what that load's flows
 * created tied to nothing was the first sweep's to take. Its user is the same,
 * its records are no one's the first knows: only the window tells.
 *
 * Told by the mark a load leaves where every load of this machine is
 * recorded — the audit trail in the editor, an index of the command line's
 * loads in its journal folder — the mark of the sas it wrote to. An entry
 * recorded before loads left one is told by when it ended: within the span of
 * a load the sas recorded, it is that load's.
 */

import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import type { AuditAction, AuditLogEntry, ForgeUnendedRun } from '@sandforge/shared';
import type { LocalRun } from '../../bridge/handlers/removalSweep.js';
import { isOfTheOtherSide, runsNotedIn } from '../forge/storageWritten.js';
import {
  OWNER_ONLY_DIR_MODE,
  OWNER_ONLY_FILE_MODE,
  shutOwnerOnlySync,
} from '../../core/storage/ownerOnlyFiles.js';

/** How far after a load recorded in the sas an entry left without a mark is still taken for it. */
export const UNMARKED_ENTRY_MARGIN_MS = 15 * 60_000;

/**
 * The runs of the audit trail that wrote what a sas names: a Frozen load, and
 * a replay of a checkpoint, a load of a folder of its own. The sweep of one is
 * told of the others by the sas each wrote to ({@link otherSasRunsOf}), and
 * the sweep of another module's run, which reads no sas, as runs whose records
 * nothing names (`auditedRunsOf`).
 */
export const LOADS_OF_A_SAS: readonly AuditAction[] = ['frozen_load', 'checkpoint_replay'];

/**
 * What names a sas in the records of its loads: `sha256:` and the first
 * sixteen hex characters of the SHA-256 of its resolved folder. Never the
 * folder, which often carries a user's name.
 */
export function sasMarkOf(sasDir: string): string {
  return `sha256:${createHash('sha256').update(path.resolve(sasDir)).digest('hex').slice(0, 16)}`;
}

/** A load as the sas keeps it: when it began, on this machine's clock, and when it wrote its last record. */
export interface OwnLoad {
  startedAt?: string;
  endedAt: string;
}

/** A load of this machine into an org, wherever it is recorded: its sas's mark, when it began and ended. */
export interface MarkedLoad {
  /** Absent from an entry recorded before loads left one. */
  sas?: string;
  /** What it was, a load or a replay (`LOADS_OF_A_SAS`); absent from the index of a command line. */
  action?: string;
  startedAt?: string;
  endedAt: string;
  /**
   * When the target dated its last write, read back from its records as it
   * ended (`lastWriteOfLoad`). Absent from an entry recorded before loads left
   * it, and for a load whose dates could not all be read: it is then dated by
   * when it ended.
   */
  lastWriteAt?: string;
  /** Of one that never said it ended, what a refusal names it by; `endedAt` is then up to when it counts. */
  unended?: ForgeUnendedRun;
}

/**
 * When a load the sas has just recorded wrote its last record, on the
 * target's clock, for the mark it leaves (`MarkedLoad.lastWriteAt`): the last
 * write the mapping keeps, when the mapping's last load is this one — recorded
 * since this load began, on this machine's clock. Undefined otherwise, and
 * when the mapping keeps no date of its writes.
 *
 * @param recorded - The last load the mapping records.
 * @param startedAt - When this load began, on this machine's clock.
 */
export function lastWriteOfLoad(
  recorded: { endedAt: string; writtenBetween?: { first: string; last: string } } | undefined,
  startedAt: string,
): string | undefined {
  if (!recorded?.writtenBetween) return undefined;
  const ended = Date.parse(recorded.endedAt);
  const began = Date.parse(startedAt);
  if (!Number.isFinite(ended) || !Number.isFinite(began) || ended < began) return undefined;
  const first = Date.parse(recorded.writtenBetween.first);
  const last = Date.parse(recorded.writtenBetween.last);
  if (!Number.isFinite(first) || !Number.isFinite(last)) return undefined;
  return new Date(Math.max(first, last)).toISOString();
}

/** Whether a load with no mark is one the sas recorded: it ended within one of their spans. */
function isOwnUnmarked(endedAt: number, own: readonly OwnLoad[]): boolean {
  return own.some((load) => {
    const end = Date.parse(load.endedAt);
    const start = Date.parse(load.startedAt ?? load.endedAt);
    return (
      Number.isFinite(end) &&
      endedAt >= (Number.isFinite(start) ? start : end) - 60_000 &&
      endedAt <= end + UNMARKED_ENTRY_MARGIN_MS
    );
  });
}

/**
 * The loads of `loads` another sas than `sasMark` wrote, each a run of its
 * span whose records are not named here, to its last write where that was
 * recorded. One the sas recorded itself is left out: its mapping names it.
 *
 * Dated by when it ended, a load is a run of the window some seconds past its
 * last write, its checks after it: run for real on the trap org, a load of
 * another sas that ended 3 seconds after its last write was counted in the
 * window of a load whose first write came 64 seconds after that last write,
 * and refused --sweep-untied by 1.1 seconds. A load recorded with no date of
 * its last write is still dated by when it ended.
 */
export function otherSasRunsOf(
  loads: readonly MarkedLoad[],
  input: { sasMark: string | undefined; own: readonly OwnLoad[] },
): LocalRun[] {
  const runs: LocalRun[] = [];
  for (const load of loads) {
    const ended = Date.parse(load.endedAt);
    if (!Number.isFinite(ended)) continue;
    if (load.sas !== undefined ? load.sas === input.sasMark : isOwnUnmarked(ended, input.own)) {
      continue;
    }
    const wrote = Date.parse(load.lastWriteAt ?? '');
    const to = Number.isFinite(wrote) ? wrote : ended;
    const from = Date.parse(load.startedAt ?? load.endedAt);
    runs.push({
      ids: [],
      idsUntold: true,
      action: load.action ?? 'frozen_load',
      // Recorded as it ended, not how: its last call may have run on.
      ...(load.unended ? {} : { lastCallUntold: true as const }),
      from: Number.isFinite(from) ? Math.min(from, to) : to,
      to,
      ...(load.unended ? { unended: load.unended } : {}),
    });
  }
  return runs;
}

/**
 * The file of the journal folder the command line keeps its loads in, one
 * line each, whichever sas they wrote to: its store is the sas's own
 * (`cli-store.json`), and no other sas reads it.
 */
export const LOADS_INDEX_FILE = 'frozen-loads.ndjson';

/** A line of the index: a load, and the org it wrote to by its Organization id. */
interface IndexedLoad extends MarkedLoad {
  organizationId: string;
}

/**
 * Add a load the command line ran to the index of `journalDir`: its owner's
 * alone, where the platform keeps such modes (`ownerOnlyFiles`), as it names
 * the orgs this machine loaded into. One an earlier version made as the
 * umask left it is shut before the line is added; the journal folder, which
 * holds more than the index, keeps its mode.
 */
export function indexLoad(journalDir: string, load: IndexedLoad): void {
  mkdirSync(journalDir, { recursive: true, mode: OWNER_ONLY_DIR_MODE });
  const index = path.join(journalDir, LOADS_INDEX_FILE);
  shutOwnerOnlySync(index, OWNER_ONLY_FILE_MODE);
  appendFileSync(index, `${JSON.stringify(load)}\n`, {
    encoding: 'utf8',
    mode: OWNER_ONLY_FILE_MODE,
  });
}

/** Two ids of one org: the 15 characters both forms of an id begin with. */
function sameOrg(a: string, b: string): boolean {
  return a.slice(0, 15) === b.slice(0, 15);
}

/**
 * The loads the index of `journalDir` holds into an org, a line that does not
 * read passed over; none when there is no index.
 */
export function indexedLoadsOf(journalDir: string, organizationId: string): MarkedLoad[] {
  let text: string;
  try {
    text = readFileSync(path.join(journalDir, LOADS_INDEX_FILE), 'utf8');
  } catch {
    return [];
  }
  const loads: MarkedLoad[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const {
      organizationId: org,
      sas,
      startedAt,
      endedAt,
      lastWriteAt,
    } = (parsed ?? {}) as Record<string, unknown>;
    if (typeof org !== 'string' || typeof endedAt !== 'string') continue;
    if (!sameOrg(org, organizationId)) continue;
    loads.push({
      endedAt,
      ...(typeof sas === 'string' ? { sas } : {}),
      ...(typeof startedAt === 'string' ? { startedAt } : {}),
      ...(typeof lastWriteAt === 'string' ? { lastWriteAt } : {}),
    });
  }
  return loads;
}

/**
 * The loads the audit trail records into an org that wrote: Frozen loads
 * and replays of a checkpoint, which load as they do, whose run went on past
 * their checks, with the mark, the start and the last write they left. A
 * load stopped before it wrote is no run of any window.
 */
export function auditedLoadsOf(
  entries: ReadonlyArray<Pick<AuditLogEntry, 'action' | 'outcome' | 'timestamp' | 'details'>>,
): MarkedLoad[] {
  return entries
    .filter((entry) => LOADS_OF_A_SAS.includes(entry.action) && entry.outcome !== 'stopped')
    .map((entry) => {
      const sas = entry.details?.sas;
      const startedAt = entry.details?.startedAt;
      const lastWriteAt = entry.details?.lastWriteAt;
      return {
        endedAt: entry.timestamp,
        action: entry.action,
        ...(typeof sas === 'string' ? { sas } : {}),
        ...(typeof startedAt === 'string' ? { startedAt } : {}),
        ...(typeof lastWriteAt === 'string' ? { lastWriteAt } : {}),
      };
    });
}

/**
 * The loads into an org that neither the audit trail nor the index this side
 * reads names, as each was noted with the mark of its sas where the extension
 * and the command lines both read it (`noteRunBegun`): those still writing, up
 * to now, those killed, up to when they were seen gone, and those of the
 * other side.
 */
export function notedLoadsInto(orgId: string): MarkedLoad[] {
  return runsNotedIn(orgId).flatMap((run) =>
    run.sas !== undefined &&
    LOADS_OF_A_SAS.some((load) => load === run.action) &&
    (run.ended !== true || isOfTheOtherSide(run))
      ? [
          {
            sas: run.sas,
            action: run.action,
            startedAt: new Date(run.from).toISOString(),
            endedAt: new Date(run.to).toISOString(),
            ...(run.unended ? { unended: run.unended } : {}),
          },
        ]
      : [],
  );
}
