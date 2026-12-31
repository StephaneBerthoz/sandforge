/**
 * The relations of emails a Sync is about to write: each tied to a record the
 * target holds, linked to one the target ties already, or left to the
 * platform, which writes one to each address of an email as it takes it.
 *
 * Sent as read, a relation whose contact the target does not hold was refused,
 * then sent again without it and refused for want of one; and every relation
 * by address alone was refused with it. See `core/common/emailRelations.ts`.
 */

import type { SyncObjectConfig, SyncObjectResult } from '@sandforge/shared';
import {
  EMAIL_RELATION,
  RELATION_ADDRESS as ADDRESS,
  TIED_TO,
  settleEmailRelations,
  untiedRelations,
} from '../../core/common/emailRelations.js';
import type { EmailsAsSent } from '../../core/common/emailsAsSent.js';
import type {
  LeftToThePlatform,
  RowsLeftToThePlatform,
  SoqlQuery,
} from '../../core/common/platformRecords.js';
import type { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import { withoutTaken } from './directRelations.js';
import { neutralizeSyncRows } from './syncContactPoints.js';
import type { SyncRunLinks } from './syncRowPreparation.js';
import type { TargetWriteFields } from './targetWriteFields.js';

/** The lookup of a relation at its email. */
const EMAIL = 'EmailMessageId';

/** The rows a write is handed, as `SyncOrchestrator` prepares them. */
interface PreparedRows {
  records: Record<string, unknown>[];
  sourceIds: Array<string | undefined>;
  sources: Record<string, unknown>[];
  unsettled: Record<string, unknown>[];
}

/** What became of the relations not sent, beside those left to the platform. */
export interface EmailRelationsSaid {
  /** Those the target ties already, linked to it. */
  linked: number;
  /** Why the relations the target holds were not looked up, when they could not be. */
  unread?: string;
}

/** The same of the rows of an object that says it in its own words: the posts of a feed. */
export type LinkedSaid = EmailRelationsSaid | { linked: number; notes: string[] };

/** Whether the write of `config` creates relations of emails. */
export function writesEmailRelations(
  config: Pick<SyncObjectConfig, 'objectApiName' | 'operation'>,
): boolean {
  return (
    config.objectApiName === EMAIL_RELATION &&
    (config.operation === 'insert' || config.operation === 'upsert')
  );
}

/** Whether a run leaves out the address of the relations it creates: it looks for theirs by whom they name. */
export function leavesOutTheirAddress(
  config: Pick<SyncObjectConfig, 'objectApiName' | 'operation' | 'excludedFields'>,
): boolean {
  return writesEmailRelations(config) && config.excludedFields.includes(ADDRESS);
}

/**
 * The relations to send of `prepared`, once those tied to nobody the target
 * holds are left to the platform, noted in `leftOut`, and those the target
 * ties already are linked to its own, by `links` and in `linked`. The others
 * go with the address as the target's email holds it, which the platform then
 * ties; one whose address it does not hold is not sent, noted in `leftOut`.
 *
 * @param input.asSent - Of a simulation, the emails and the people it would
 *   write: the target holds none of them.
 * @param input.delta - Set when the configuration reads only what its source
 *   changed, whatever this run reads: what is said of a relation not sent has
 *   the next one read everything.
 * @param input.contactPoints - What makes the addresses of the run
 *   unreachable: the target's email holds those of its list so made.
 */
export async function tieEmailRelations<P extends PreparedRows>(input: {
  config: Pick<SyncObjectConfig, 'objectApiName' | 'operation'>;
  prepared: P;
  links: Pick<SyncRunLinks, 'targetOf' | 'noteWritten'>;
  leftOut: Pick<RowsLeftToThePlatform, 'leaveOutAs'>;
  target?: Pick<TargetWriteFields, 'creatable' | 'fields'> | null;
  query?: (soql: string) => Promise<readonly unknown[]>;
  contactPoints?: ContactPointNeutralizer;
  asSent?: EmailsAsSent;
  delta?: boolean;
}): Promise<{ prepared: P; linked: Map<string, string>; said?: EmailRelationsSaid }> {
  const { config, prepared, links, leftOut, target, contactPoints } = input;
  const linked = new Map<string, string>();
  if (!writesEmailRelations(config) || prepared.records.length === 0) return { prepared, linked };
  const rowsOf = input.query;
  const query: SoqlQuery | undefined = rowsOf
    ? async (soql) => (await rowsOf(soql)) as Array<Record<string, unknown>>
    : undefined;
  const carried =
    prepared.records.some((record) => TIED_TO in record) &&
    (target ? target.creatable.has(TIED_TO) : true);
  const copyOf = (value: unknown): string | undefined =>
    typeof value === 'string' && value !== '' ? links.targetOf(value) : undefined;
  const sent = prepared.records.map((record): Record<string, unknown> => ({
    ...record,
    [EMAIL]: copyOf(record[EMAIL]) ?? record[EMAIL],
    [TIED_TO]: copyOf(record[TIED_TO]),
  }));
  // One whose record has a copy is tied. In a simulation that copy goes by
  // the source's own id, which the target is not to be asked about.
  const toAsk = sent.flatMap((row, at) => (carried && row[TIED_TO] !== undefined ? [] : [at]));
  const untied = await untiedRelations(
    toAsk.map((at) => ({ sent: sent[at], read: prepared.records[at][TIED_TO] })),
    query,
    carried,
  );
  const taken = new Set<number>();
  const leave = (at: number, why: LeftToThePlatform): void => {
    taken.add(at);
    leftOut.leaveOutAs(EMAIL_RELATION, prepared.sourceIds[at] ?? `row ${at}`, why);
  };
  for (const [k, why] of untied) leave(toAsk[k], why);
  const places = sent.flatMap((_, at) => (taken.has(at) ? [] : [at]));
  const records = [...prepared.records];
  let said: EmailRelationsSaid | undefined;
  if (query && places.length > 0) {
    if (contactPoints && target?.fields) {
      neutralizeSyncRows(contactPoints, EMAIL_RELATION, target.fields, sent);
    }
    const asSent = sent.map((row) => row[ADDRESS]);
    try {
      const settled = await settleEmailRelations(
        query,
        places.map((at) => sent[at]),
        input.asSent,
      );
      for (const [k, why] of settled.untied) {
        leave(places[k], input.delta ? { ...why, again: 'full' } : why);
      }
      for (const [k, id] of settled.held) {
        const at = places[k];
        const sourceId = prepared.sourceIds[at];
        // An upsert finds the relation of its own id itself.
        if (sourceId === undefined || sourceId.slice(0, 15) === id.slice(0, 15)) continue;
        taken.add(at);
        links.noteWritten(sourceId, id);
        linked.set(sourceId, id);
      }
      for (const at of places) {
        if (sent[at][ADDRESS] === asSent[at]) continue;
        records[at] = { ...records[at], [ADDRESS]: sent[at][ADDRESS] };
      }
      if (linked.size > 0) said = { linked: linked.size };
    } catch (err: unknown) {
      said = { linked: 0, unread: err instanceof Error ? err.message : String(err) };
    }
  }
  return {
    prepared: withoutTaken({ ...prepared, records }, taken),
    linked,
    ...(said ? { said } : {}),
  };
}

/** What a run or a simulation says of {@link LinkedSaid}. */
export function emailRelationNotes(said: LinkedSaid | undefined): string[] {
  if (!said) return [];
  if ('notes' in said) return said.notes;
  const { linked, unread } = said;
  return [
    ...(linked > 0
      ? [
          `${linked} email relation${linked === 1 ? '' : 's'} the target ties already, ` +
            'linked to it and not sent',
        ]
      : []),
    ...(unread !== undefined
      ? [
          'The relations the target holds of these emails were not looked up, so each goes as ' +
            `read, and the target may refuse one of an address its email does not hold: ${unread}`,
        ]
      : []),
  ];
}

/** An object's result, with the relations the target ties already, or its posts, counted as skipped, and said. */
export function withEmailRelations(
  result: SyncObjectResult,
  said: LinkedSaid | undefined,
): SyncObjectResult {
  if (!said) return result;
  return {
    ...result,
    skipped: result.skipped + said.linked,
    errors: [...result.errors, ...emailRelationNotes(said)],
  };
}
