/**
 * The relations of the emails of a run, as they are about to be sent: each
 * tied to a record the target holds, or left to the platform and said so.
 */

import {
  EMAIL_RELATION,
  TIED_TO,
  settleEmailRelations,
  untiedRelations,
  type RelationToTie,
} from '../../../core/common/emailRelations.js';
import { EmailsAsSent } from '../../../core/common/emailsAsSent.js';
import type {
  LeftToThePlatform,
  RowsLeftToThePlatform,
  SoqlQuery,
} from '../../../core/common/platformRecords.js';
import type { ForgeExecutorDeps } from '../ForgeExecutor.js';
import type { OwnersInTarget } from '../ownersInTarget.js';
import type { CleanedRecord } from './RecordCleaner.js';

/** What the run knows of the rows it leaves to the platform. */
export interface RelationsLeft {
  readonly leftToThePlatform: Pick<RowsLeftToThePlatform, 'leaveOutAs'>;
  /** The rows the run clones, by object: those left out are out of it. */
  readonly readByObject: Map<string, number>;
}

/** A row's list of lookups without the one the relation is tied by. */
const without = (fields: readonly string[] | undefined): string[] | undefined =>
  fields?.filter((field) => field !== TIED_TO);

/** A row that goes with the lookup the cleaning had left empty: nothing of it is owed or reported. */
function asTied(row: CleanedRecord): void {
  row.nullifiedFks = row.nullifiedFks.filter(({ field }) => field !== TIED_TO);
  row.lookupsNotCarried = without(row.lookupsNotCarried);
  row.lookupsOutsideTheRun = without(row.lookupsOutsideTheRun);
  row.lookupsOutsideTheSample = without(row.lookupsOutsideTheSample);
  row.lookupsHeldBack = without(row.lookupsHeldBack);
  if (row.userLookups && row.userLookups.leftEmpty > 0) {
    row.userLookups = { kept: row.userLookups.kept + 1, leftEmpty: row.userLookups.leftEmpty - 1 };
  }
}

/** How the run reads its target, and which fields its write sends. */
export interface RelationsWrite {
  readonly query: SoqlQuery;
  readonly carries: (field: string) => boolean;
  /** The source's users found the same in the target, of a run that keeps the owners. */
  readonly sameUsers?: Pick<OwnersInTarget, 'learn' | 'userId'>;
  /**
   * Whether an id is that of a record the run read and did not write: a
   * relation naming one is tied to nobody, never to the record a target that
   * shares its ids holds by it.
   */
  readonly readNotWritten?: (id: string) => boolean;
}

/** The first characters of a user's id. */
const USER_KEY_PREFIX = '005';

/**
 * Tie the relations of `untied` that name a user to the same user of the
 * target, as the run's other lookups at a user go: the target holds nobody of
 * their id, and may hold them under another, with the same username.
 */
export async function tieToTheSameUsers(
  relations: readonly RelationToTie[],
  untied: Map<number, LeftToThePlatform>,
  sameUsers: NonNullable<RelationsWrite['sameUsers']>,
): Promise<void> {
  const named = [...untied].flatMap(([index, { untied: missing }]) => {
    const id = String(relations[index].read);
    return missing === 'target' && id.startsWith(USER_KEY_PREFIX) ? [{ index, id }] : [];
  });
  if (named.length === 0) return;
  await sameUsers.learn(
    named.map(({ id }) => id),
    { absentById: true },
  );
  for (const { index, id } of named) {
    const user = sameUsers.userId(id);
    if (user === undefined) continue;
    relations[index].sent[TIED_TO] = user;
    untied.delete(index);
  }
}

/**
 * Take out of `rows` the relations tied to nobody the target holds, and tie
 * the others: see `untiedRelations`. The rows of another object are left as
 * they are. A clone of a case left out every relation of its email, and the
 * contacts it cloned showed the email no more.
 */
export async function leaveUntied(
  objectApiName: string,
  rows: CleanedRecord[],
  run: RelationsLeft,
  { query, carries, sameUsers, readNotWritten }: RelationsWrite,
): Promise<void> {
  if (objectApiName !== EMAIL_RELATION) return;
  const empty = rows.map(({ cleaned }) => cleaned[TIED_TO] === undefined);
  const relations = rows.map(({ cleaned, source }) => {
    const named = source[TIED_TO];
    const refused = typeof named === 'string' && readNotWritten?.(named) === true;
    return { sent: cleaned, read: refused ? undefined : named };
  });
  const untied = await untiedRelations(relations, query, carries(TIED_TO));
  if (sameUsers) await tieToTheSameUsers(relations, untied, sameUsers);
  rows.forEach((row, index) => {
    if (empty[index] && !untied.has(index)) asTied(row);
  });
  leaveOut(rows, [rows], untied, run);
}

/**
 * Take out of a round of the write the relations the target could not take,
 * found once their emails are in: see `settleEmailRelations`.
 */
export function leaveUntiedOfTheRound(
  round: { readonly records: unknown[]; readonly cleaned: CleanedRecord[] },
  untied: ReadonlyMap<number, LeftToThePlatform>,
  run: RelationsLeft,
): void {
  leaveOut(round.cleaned, [round.cleaned, round.records], untied, run);
}

/** Of a simulation: the emails it would write, and what the run would do of the relations of each. */
export class SimulatedEmailRelations {
  private readonly emails = new EmailsAsSent();

  constructor(private readonly query?: ForgeExecutorDeps['queryRecords']) {}

  /** Remember the addresses of a record the run would create: see `EmailsAsSent.note`. */
  wrote(...record: Parameters<EmailsAsSent['note']>): void {
    this.emails.note(...record);
  }

  /**
   * Take out of a round the relations the run would leave out as it writes
   * them, by what it would send of their emails: see
   * {@link leaveUntiedOfTheRound}.
   *
   * @returns The relations the target holds already of an email it has, by the
   *   index of each in the round once those are out: the run links them.
   */
  async simulated(
    { objectApiName }: { readonly objectApiName: string },
    round: { readonly records: Record<string, unknown>[]; readonly cleaned: CleanedRecord[] },
    run: RelationsLeft & { readonly targetOrgId: string },
  ): Promise<ReadonlyMap<number, 'held'> | undefined> {
    if (objectApiName !== EMAIL_RELATION) return undefined;
    const query: SoqlQuery = async (soql) => (await this.query?.(run.targetOrgId, soql)) ?? [];
    const { held, untied } = await settleEmailRelations(query, round.records, this.emails);
    const linked = new Set([...held.keys()].map((index) => round.records[index]));
    leaveUntiedOfTheRound(round, untied, run);
    return new Map(
      round.records.flatMap((row, index) => (linked.has(row) ? [[index, 'held'] as const] : [])),
    );
  }
}

/** Leave to the platform the relations of `untied`, say why, and take them out of `lists`, aligned with `rows`. */
function leaveOut(
  rows: readonly CleanedRecord[],
  lists: ReadonlyArray<unknown[]>,
  untied: ReadonlyMap<number, LeftToThePlatform>,
  run: RelationsLeft,
): void {
  if (untied.size === 0) return;
  for (const [index, why] of untied) {
    run.leftToThePlatform.leaveOutAs(EMAIL_RELATION, String(rows[index].source['Id']), why);
  }
  for (const list of lists) {
    const kept = list.filter((_, index) => !untied.has(index));
    list.length = 0;
    for (const row of kept) list.push(row);
  }
  const read = run.readByObject.get(EMAIL_RELATION);
  if (read !== undefined) run.readByObject.set(EMAIL_RELATION, read - untied.size);
}
