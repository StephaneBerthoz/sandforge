/**
 * The relations of contacts the target held before a run whose empty fields
 * it filled (`stages/DirectRelations.ts`), emptied again as the run is taken
 * back.
 *
 * The run made none of them, nor their contacts: its removal deletes neither.
 * It only filled what they held empty, so giving back is emptying those
 * fields, which the run named and whose values it kept nowhere. One that
 * someone wrote to since is left as it is, and said so, unless the removal
 * takes what changed too. One that holds none of the fields any more needs
 * nothing: a removal played again writes nothing twice.
 */

import {
  relationsLeftOf,
  type AuditObjectCounts,
  type ForgeRelationFilled,
  type ForgeRelationsGivenBack,
  type ForgeUndoStatus,
} from '@sandforge/shared';
import { isFilled } from '../../core/common/directRelations.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { ACCOUNT_CONTACT_RELATION } from '../../core/common/platformRecords.js';
import {
  describeError,
  writeResultSchema,
  type DeletionOrg,
} from '../../core/removal/deleteRecords.js';
import { recycleBinOf } from '../../core/removal/recycleBin.js';
import { emptyCounts } from '../audit/auditTrail.js';
import { readRecordsById, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';

/** The words of the org kept of a removal's refusals. */
const REASONS_KEPT = 5;

/**
 * What a run filled of the relations it did not make, for its removal to
 * empty: all of it, or, of one cut and taken up, what one of its parts did.
 */
export interface RelationsFilled {
  relations: readonly ForgeRelationFilled[];
  /**
   * When the run, or that part, was recorded, or stopped, on this machine's
   * clock: it writes to relations after the last record it creates, which its
   * span ends with. Absent, it ends as that span does.
   */
  recordedAt?: Date;
  /** How far the org's clock stood ahead of this machine's then, where the run kept it. */
  recordedAheadMs?: number;
}

/** What a part of the run filled, on the org's clock. */
export interface FilledByAPart {
  relations: readonly ForgeRelationFilled[];
  /** When it last may have written to one; an end not known tells of no relation. */
  end: number;
  /** Set on a part this removal does not take: what it filled is only read as the run's doing. */
  left?: true;
}

/** What tells a relation the run was the last to write to. */
export interface LeftByTheRun {
  /** The user it wrote as, by the first fifteen letters of the id, where it kept it. */
  user?: string;
  /** Whether what changed since the run goes too. */
  includeChanged: boolean;
  /** Whether those found neither in the org nor in its recycle bin are gone, at the word of who asks. */
  acceptNotVisible?: boolean;
  /** When the earlier removals of the run ran on the org's clock, and as whom: they empty relations too. */
  removals?: ReadonlyArray<{ start: number; end: number; user: string }>;
}

/** The relations to give back, read; `give` writes, and `said` counts what came of it. */
export interface RelationsToGiveBack {
  /** What giving them back would do, and, once `give` ran, what it did. */
  said(): ForgeRelationsGivenBack;
  give(stopped: () => boolean): Promise<void>;
}

/** Of the fields the run filled of a relation, those that still hold something. */
function heldStill(row: Readonly<Record<string, unknown>>, fields: readonly string[]): string[] {
  return fields.filter((field) => isFilled(row[field]));
}

/** A relation the run filled: the fields to empty again, and each time a part of the run filled it. */
interface RelationOfTheRun {
  id: string;
  fields: Set<string>;
  fills: Array<ForgeRelationFilled & { end: number }>;
}

/**
 * The relations to give back, each once whatever parts of the run filled it,
 * in the order the parts wrote.
 */
function relationsOfTheRun(parts: readonly FilledByAPart[]): RelationOfTheRun[] {
  const byKey = new Map<string, RelationOfTheRun>();
  for (const { relations, end, left } of parts) {
    for (const relation of relations) {
      const key = relation.id.slice(0, 15);
      const known = byKey.get(key) ?? { id: relation.id, fields: new Set<string>(), fills: [] };
      if (!left) for (const field of relation.fields) known.fields.add(field);
      known.fills.push({ ...relation, end });
      byKey.set(key, known);
    }
  }
  return [...byKey.values()].filter(({ fields }) => fields.size > 0);
}

/** When a relation was last modified, and by whom, as the org says. */
interface LastWrite {
  at: unknown;
  by: unknown;
}

/**
 * Whether the run was the last to write to a relation, and nobody did between
 * two of its parts: `now` no later than the end of the last part that filled
 * it, and what each of them found no later than the end of the one before.
 * Read against the last part's end alone, a role its user corrected by hand
 * between two parts was emptied as the run's.
 */
function leftByTheRun(
  fills: RelationOfTheRun['fills'],
  now: LastWrite,
  { user, removals = [] }: LeftByTheRun,
): boolean {
  const writtenBy = ({ at, by }: LastWrite, end: number): boolean => {
    const when = Date.parse(String(at));
    const whom = typeof by === 'string' ? by.slice(0, 15) : undefined;
    return (
      (when <= end && (user === undefined || whom === undefined || whom === user)) ||
      // The org dates a write by the second it falls in.
      removals.some((ran) => whom === ran.user && when > ran.start - 1000 && when <= ran.end)
    );
  };
  // A part whose every field a later one filled again had written none of
  // them: found empty then, whoever wrote to the relation in between.
  const wrote = fills.filter(({ fields }, at) => {
    const later = fills.slice(at + 1).flatMap((fill) => fill.fields);
    return !fields.every((field) => later.includes(field));
  });
  return wrote.every(({ end }, at) => {
    const next = at + 1 < wrote.length ? wrote[at + 1].found : now;
    return next !== undefined && writtenBy(next, end);
  });
}

/**
 * Read the relations a run filled, two hundred a query, and set apart those
 * to empty from those someone wrote to since. Nothing is written here.
 *
 * @param parts - What each part of the run filled, the first first.
 */
export async function relationsToGiveBack(
  org: Pick<DeletionOrg, 'query' | 'queryDeleted' | 'update'>,
  parts: readonly FilledByAPart[],
  run: LeftByTheRun,
  stopped: () => boolean,
): Promise<RelationsToGiveBack> {
  const relations = relationsOfTheRun(parts);
  const reasons = new Set<string>();
  const counts = { alreadyEmpty: 0, keptChanged: 0, refused: 0, notVisible: 0, notReached: 0 };
  let binUnread = false;
  let given: number | undefined;
  const updates: Array<Record<string, unknown>> = [];
  const refuse = (records: number, reason: string): void => {
    counts.refused += records;
    if (reasons.size < REASONS_KEPT) reasons.add(reason);
  };
  for (let from = 0; from < relations.length; from += RECORDS_PER_CALL) {
    const some = relations.slice(from, from + RECORDS_PER_CALL);
    if (stopped()) {
      counts.notReached += some.length;
      continue;
    }
    let rows: Array<Record<string, unknown>>;
    try {
      rows = await readRecordsById(
        org,
        ACCOUNT_CONTACT_RELATION,
        [
          'LastModifiedDate',
          'LastModifiedById',
          ...new Set(some.flatMap(({ fields }) => [...fields])),
        ],
        some.map(({ id }) => id),
      );
    } catch (err: unknown) {
      refuse(some.length, extractErrorMessage(err));
      continue;
    }
    const byId = new Map(rows.map((row) => [String(row['Id']).slice(0, 15), row]));
    // One the read does not find may be deleted, or kept from this user by
    // the org's sharing: only the recycle bin tells, as for the run's records.
    const missing = some.map(({ id }) => id).filter((id) => !byId.has(id.slice(0, 15)));
    const bin =
      missing.length > 0
        ? await recycleBinOf(org, ACCOUNT_CONTACT_RELATION, missing)
        : { deleted: new Set<string>() };
    binUnread ||= 'error' in bin;
    for (const { id, fields, fills } of some) {
      const row = byId.get(id.slice(0, 15));
      if (!row) {
        const gone =
          !('error' in bin) && (run.acceptNotVisible === true || bin.deleted.has(id.slice(0, 15)));
        counts[gone ? 'alreadyEmpty' : 'notVisible']++;
        continue;
      }
      const held = heldStill(row, [...fields]);
      const now = { at: row['LastModifiedDate'], by: row['LastModifiedById'] };
      if (held.length === 0) counts.alreadyEmpty++;
      else if (!run.includeChanged && !leftByTheRun(fills, now, run)) counts.keptChanged++;
      else updates.push({ Id: id, ...Object.fromEntries(held.map((field) => [field, null])) });
    }
  }
  return {
    said: () => ({
      planned: relations.length,
      givenBack: given ?? updates.length,
      alreadyEmpty: counts.alreadyEmpty,
      keptChanged: counts.keptChanged,
      refused: counts.refused,
      ...(counts.notVisible > 0 ? { notVisible: counts.notVisible } : {}),
      ...(binUnread ? { binUnread: true as const } : {}),
      ...(counts.notReached > 0 ? { notReached: counts.notReached } : {}),
      reasons: [...reasons],
    }),
    give: async (stop) => {
      given = 0;
      for (let from = 0; from < updates.length; from += RECORDS_PER_CALL) {
        const call = updates.slice(from, from + RECORDS_PER_CALL);
        if (stop()) {
          counts.notReached += call.length;
          continue;
        }
        let answer: unknown;
        try {
          answer = await org.update(ACCOUNT_CONTACT_RELATION, call);
        } catch (err: unknown) {
          refuse(call.length, extractErrorMessage(err));
          continue;
        }
        const answers = Array.isArray(answer) ? answer : [answer];
        for (const at of call.keys()) {
          const row = writeResultSchema.safeParse(answers[at]);
          if (row.success && row.data.success) {
            given++;
            continue;
          }
          const [error] = row.success ? (row.data.errors ?? []) : [];
          refuse(1, error === undefined ? 'The org gave no reason.' : describeError(error));
        }
      }
    },
  };
}

/**
 * How a removal ended once they are counted: one that left some is no
 * success, and one that emptied some is no failure, whatever became of the
 * run's records.
 */
export function removalStatusWithRelations(
  status: ForgeUndoStatus,
  said: ForgeRelationsGivenBack | undefined,
): ForgeUndoStatus {
  if (!said) return status;
  const partial = status === 'success' ? relationsLeftOf(said) > 0 : said.givenBack > 0;
  return partial && status !== 'cancelled' ? 'partial' : status;
}

/** What a removal gave back and what the org refused of them, for the audit trail. */
export function relationsAuditObjects(
  said: ForgeRelationsGivenBack | undefined,
): AuditObjectCounts[] {
  if (!said || said.givenBack + said.refused + (said.notReached ?? 0) === 0) return [];
  return [
    {
      ...emptyCounts(ACCOUNT_CONTACT_RELATION),
      updated: said.givenBack,
      failed: said.refused,
      ...((said.notReached ?? 0) > 0 ? { notSent: said.notReached } : {}),
    },
  ];
}

/** What the command line says a removal did with them, or, in a preview, would do. */
export function relationsGivenBackWords(
  said: ForgeRelationsGivenBack | undefined,
  what: 'removal' | 'preview' = 'removal',
): string[] {
  if (!said || said.planned === 0) return [];
  const counted = [
    `${said.givenBack} ${what === 'preview' ? 'to give' : 'given'} back empty`,
    ...(said.alreadyEmpty > 0 ? [`${said.alreadyEmpty} empty already or gone`] : []),
    ...(said.keptChanged > 0 ? [`${said.keptChanged} kept, changed since the run`] : []),
    ...(said.refused > 0 ? [`${said.refused} refused`] : []),
    ...((said.notVisible ?? 0) > 0
      ? [
          `${said.notVisible ?? 0} not visible to this user (${
            said.binUnread
              ? 'not found, and the recycle bin could not be read'
              : 'neither found nor in the recycle bin'
          })`,
        ]
      : []),
    ...((said.notReached ?? 0) > 0 ? [`${said.notReached ?? 0} not reached`] : []),
  ];
  return [
    `  ${ACCOUNT_CONTACT_RELATION}: ${counted.join(', ')}, of ${said.planned} relation(s) of ` +
      'contacts the target held whose empty fields the run had filled',
    ...said.reasons.map((reason) => `      ${reason}`),
  ];
}
