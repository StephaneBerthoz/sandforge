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

import type {
  AuditObjectCounts,
  ForgeRelationFilled,
  ForgeRelationsGivenBack,
  ForgeUndoStatus,
} from '@sandforge/shared';
import { isFilled } from '../../core/common/directRelations.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { ACCOUNT_CONTACT_RELATION } from '../../core/common/platformRecords.js';
import {
  describeError,
  writeResultSchema,
  type DeletionOrg,
} from '../../core/removal/deleteRecords.js';
import { emptyCounts } from '../audit/auditTrail.js';
import { readRecordsById, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';

/** The words of the org kept of a removal's refusals. */
const REASONS_KEPT = 5;

/** What a run filled of the relations it did not make, for its removal to empty. */
export interface RelationsFilled {
  relations: readonly ForgeRelationFilled[];
  /**
   * When the run was recorded, or stopped, on this machine's clock: it writes
   * to relations after the last record it creates, which its span ends with.
   */
  recordedAt?: Date;
}

/** What tells a relation the run was the last to write to. */
export interface LeftByTheRun {
  /** The run's end on the org's clock; one not known tells of no relation. */
  end: number;
  /** The user it wrote as, by the first fifteen letters of the id, where it kept it. */
  user?: string;
  /** Whether what changed since the run goes too. */
  includeChanged: boolean;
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

/**
 * Read the relations a run filled, two hundred a query, and set apart those
 * to empty from those someone wrote to since. Nothing is written here.
 */
export async function relationsToGiveBack(
  org: Pick<DeletionOrg, 'query' | 'update'>,
  filled: readonly ForgeRelationFilled[],
  run: LeftByTheRun,
  stopped: () => boolean,
): Promise<RelationsToGiveBack> {
  /** Filled twice, by the run and the part that took it up, a relation is read once. */
  const fieldsOf = new Map<string, { id: string; fields: Set<string> }>();
  for (const { id, fields } of filled) {
    const known = fieldsOf.get(id.slice(0, 15)) ?? { id, fields: new Set<string>() };
    for (const field of fields) known.fields.add(field);
    fieldsOf.set(id.slice(0, 15), known);
  }
  const relations = [...fieldsOf.values()];
  const reasons = new Set<string>();
  const counts = { alreadyEmpty: 0, keptChanged: 0, refused: 0, notReached: 0 };
  let given: number | undefined;
  const updates: Array<Record<string, unknown>> = [];
  const refuse = (records: number, reason: string): void => {
    counts.refused += records;
    if (reasons.size < REASONS_KEPT) reasons.add(reason);
  };
  const theRunsOwn = (row: Readonly<Record<string, unknown>>): boolean => {
    if (run.includeChanged) return true;
    const by = row['LastModifiedById'];
    if (run.user !== undefined && typeof by === 'string' && by.slice(0, 15) !== run.user) {
      return false;
    }
    return Date.parse(String(row['LastModifiedDate'])) <= run.end;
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
    for (const { id, fields } of some) {
      const row = byId.get(id.slice(0, 15));
      const held = row ? heldStill(row, [...fields]) : [];
      if (!row || held.length === 0) counts.alreadyEmpty++;
      else if (!theRunsOwn(row)) counts.keptChanged++;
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

/** The relations a removal left with what the run filled: what the next one sets out to empty. */
export function relationsLeftOf(said: ForgeRelationsGivenBack): number {
  return said.keptChanged + said.refused + (said.notReached ?? 0);
}

/** How a removal ended once they are counted: one that left some is no success. */
export function removalStatusWithRelations(
  status: ForgeUndoStatus,
  said: ForgeRelationsGivenBack | undefined,
): ForgeUndoStatus {
  return status === 'success' && said && relationsLeftOf(said) > 0 ? 'partial' : status;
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
    ...((said.notReached ?? 0) > 0 ? [`${said.notReached ?? 0} not reached`] : []),
  ];
  return [
    `  ${ACCOUNT_CONTACT_RELATION}: ${counted.join(', ')}, of ${said.planned} relation(s) of ` +
      'contacts the target held whose empty fields the run had filled',
    ...said.reasons.map((reason) => `      ${reason}`),
  ];
}
