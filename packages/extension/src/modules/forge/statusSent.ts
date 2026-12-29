/**
 * What tells a status a killed run was giving back from a change someone made.
 *
 * An order goes in as a draft and takes its status back at the end of the run.
 * Killed during that call, a run leaves the org to end it: the order is
 * activated, dated after the run's last line, and no line says whose doing it
 * is. Its removal read it as changed since the run, and kept it with its
 * account.
 *
 * So each status is kept in the journal right before its call goes, and the
 * removal takes the record for the run's own when the org says the same: it
 * holds that status, given by the run's user soon after the call went, and it
 * was modified no later than the save that gave it. One modified since, or
 * whose activation the org does not date, stays as someone's change.
 */
import type { ForgeStatusSent } from '@sandforge/shared';
import * as z from 'zod';

import { readRecordsById, type OrgSession } from '../dataops/RecordRemoval.js';
import { SAME_SAVE_MS } from './sweepTies.js';

/** The tag of the line that keeps the statuses a call is about to give. */
const STATUS_SENT_TAG = 'r';

/** How long after a status call went the org may still end it: what a transaction may last. */
const LANDS_WITHIN_MS = 10 * 60_000;

/** The drift of one clock from the other, and the second the org rounds its dates to. */
const CLOCK_DRIFT_MS = 10_000;

const idSchema = z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/);
const lineSchema = z.tuple([
  z.literal(STATUS_SENT_TAG),
  z.string().min(1),
  z.array(z.tuple([idSchema, z.string().min(1)])),
  z.string().refine((at) => Number.isFinite(Date.parse(at))),
]);

const keyOf = (id: string): string => id.slice(0, 15);

/** The line that keeps the statuses of the call about to go, and when, on this machine's clock. */
export function statusSentLine(
  objectApiName: string,
  statuses: ReadonlyArray<{ readonly id: string; readonly status: string }>,
  at: Date,
): string {
  return JSON.stringify([
    STATUS_SENT_TAG,
    objectApiName,
    statuses.map(({ id, status }) => [id, status]),
    at.toISOString(),
  ]);
}

/**
 * Reads, line by line, the statuses a part of a run sent that no line says the
 * answer of. The calls go one after the other: one followed by another, or by
 * the end of the run, was answered, and what it did not give was refused.
 */
export class StatusesSentRead {
  private readonly sent = new Map<string, ForgeStatusSent & { lost?: true }>();

  /** Take `line`; false for one that others read too, or that says nothing of it. */
  take(line: string): boolean {
    if (line.startsWith(`["${STATUS_SENT_TAG}"`)) {
      const read = lineSchema.safeParse(parsed(line));
      if (!read.success) return true;
      const [, objectApiName, statuses, at] = read.data;
      this.answered();
      for (const [id, status] of statuses) {
        this.sent.set(keyOf(id), { objectApiName, id, status, at });
      }
      return true;
    }
    if (this.sent.size === 0) return false;
    if (/^\["[gk]"/.test(line)) {
      const [tag, , id, how] = (parsed(line) ?? []) as unknown[];
      const one = typeof id === 'string' ? this.sent.get(keyOf(id)) : undefined;
      if (one && tag === 'g') this.sent.delete(keyOf(one.id));
      // Its answer was lost: the org may end the call after the run.
      else if (one && how === 'unknown') one.lost = true;
    } else if (line.startsWith('{"end":') && !line.includes('"status":"interrupted"')) {
      this.answered();
    }
    return false;
  }

  /** The last call was answered: of its statuses, those whose answer was lost alone may still land. */
  private answered(): void {
    for (const [key, { lost }] of this.sent) if (!lost) this.sent.delete(key);
  }

  /** Those statuses; undefined when there is none. */
  get unanswered(): ForgeStatusSent[] | undefined {
    if (this.sent.size === 0) return undefined;
    return [...this.sent.values()].map(({ objectApiName, id, status, at }) => ({
      objectApiName,
      id,
      status,
      at,
    }));
  }
}

/** A status a run sent and had no answer of, on the org's clock. */
export interface StatusUnanswered {
  status: string;
  at: number;
}

/** `sent`, by record key, each with when it went on the org's clock, `aheadMs` ahead of the run's. */
export function unansweredByRecord(
  parts: ReadonlyArray<{ sent: readonly ForgeStatusSent[] | undefined; aheadMs: number }>,
): Map<string, StatusUnanswered[]> {
  const byRecord = new Map<string, StatusUnanswered[]>();
  for (const { sent, aheadMs } of parts) {
    for (const { id, status, at } of sent ?? []) {
      const of = byRecord.get(keyOf(id)) ?? [];
      of.push({ status, at: Date.parse(at) + aheadMs });
      byRecord.set(keyOf(id), of);
    }
  }
  return byRecord;
}

/**
 * Of `records`, of one object, the keys of those whose last change is the
 * status the run was giving them as it was killed: see the head of this file.
 * An object whose records do not date their activation, or that the org does
 * not let be read, gives none.
 *
 * @param user - The key of the user the run wrote as.
 */
export async function statusesLanded(
  org: Pick<OrgSession, 'query'>,
  objectApiName: string,
  records: ReadonlyArray<{ id: string; statusSent: readonly StatusUnanswered[] }>,
  user: string,
): Promise<Set<string>> {
  const landed = new Set<string>();
  if (records.length === 0) return landed;
  const sentOf = new Map(records.map(({ id, statusSent }) => [keyOf(id), statusSent]));
  try {
    const rows = await readRecordsById(
      org,
      objectApiName,
      ['Status', 'ActivatedDate', 'ActivatedById', 'LastModifiedDate', 'LastModifiedById'],
      records.map(({ id }) => id),
    );
    for (const row of rows) {
      const by = [row.ActivatedById, row.LastModifiedById];
      if (!by.every((one) => typeof one === 'string' && keyOf(one) === user)) continue;
      const activated = Date.parse(String(row.ActivatedDate));
      const modified = Date.parse(String(row.LastModifiedDate));
      if (!(Math.abs(modified - activated) <= SAME_SAVE_MS)) continue;
      const key = keyOf(String(row.Id));
      const given = sentOf
        .get(key)
        ?.some(
          ({ status, at }) =>
            status === row.Status &&
            activated >= at - CLOCK_DRIFT_MS &&
            activated <= at + LANDS_WITHIN_MS,
        );
      if (given) landed.add(key);
    }
  } catch {
    // Unread, a record is kept as changed since the run.
  }
  return landed;
}

/** A line of a journal, read; nothing for one cut as it was written. */
function parsed(line: string): unknown[] | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
