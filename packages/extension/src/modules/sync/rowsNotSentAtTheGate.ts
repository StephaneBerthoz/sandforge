/**
 * The rows of a Sync's objects its gate does not count, as the run reads them
 * and does not send them: those the platform writes itself — a tracked change,
 * the relation of a task or of an event to its what, the relation of an email
 * by address alone, an event's copy in an invitee's calendar —, the series
 * whose occurrences are rows of their own, and the relations of emails the run
 * can tie to nobody (`rowsLeftOutOf`, `tieEmailRelations`).
 *
 * Counted with the rest, they were in the total of the gate, in the question
 * it asks, in the storage it holds the run to and in its `--json`: three
 * relations to write, of an email the run then wrote one for.
 *
 * Never fewer than the run writes: what an org does not say, and what the rows
 * cannot tell before the run, stays counted, and is said.
 */

import type {
  EventInvitesNobody,
  SyncLeftToThePlatform,
  SyncObjectConfig,
  SyncWriteCheck,
} from '@sandforge/shared';
import {
  COPIES_FOR_INVITEES,
  SERIES,
  relationsOfNoSeries,
} from '../../core/common/calendarRows.js';
import {
  EMAIL_RELATION,
  EMAIL_RELATION_UNTIED,
  RECIPIENTS,
  RELATION_ADDRESS,
  TIED_TO,
  emailRelationUntied,
  untiedRelations,
} from '../../core/common/emailRelations.js';
import {
  ACTIVITY_OF_RELATION,
  CONTACT,
  EMAIL_MESSAGE,
  LEAD,
  PLATFORM_WRITTEN_ROWS,
  leftToThePlatformNote,
  rowsNotThePlatforms,
  type LeftToThePlatform,
  type RowsLeftOut,
  type SoqlQuery,
} from '../../core/common/platformRecords.js';
import type { WriteConfirmation } from '../../core/precheck/ProductionGuard.js';
import { leavesRowsOut } from './rowsLeftOut.js';
import type { TargetWriteFields } from './targetWriteFields.js';

type Row = Readonly<Record<string, unknown>>;

/** What the gate of a run finds it does not send. */
export interface RowsNotSent {
  /** Per object, how many of its rows, for each reason. */
  readonly left: ReadonlyMap<string, readonly RowsLeftOut[]>;
  /** Of the relations of emails counted, how many may be tied to nobody the target holds, at most. */
  readonly mayBeUntied?: number;
}

/** What the gate knows of the run, and how it asks the two orgs. */
export interface RunAtTheGate {
  readonly ordered: readonly SyncObjectConfig[];
  /** How many rows of an object the run reads. */
  readonly rows: (objectApiName: string) => number;
  /** Whether the target takes none of an object's records. */
  readonly refused: (objectApiName: string) => boolean;
  /** The records of an object an earlier run copied, by the first fifteen characters of their id. */
  readonly copied: (objectApiName: string) => ReadonlySet<string> | undefined;
  /** What earlier runs of the configuration wrote, by the same of each source id. */
  readonly earlier?: ReadonlyMap<string, string>;
  /** Why the run invites no user in the target, when it does not. */
  readonly invitesNobody?: EventInvitesNobody;
  /** Set of a configuration that reads only what its source changed. */
  readonly delta: boolean;
  /** Whether an account the run writes may be a person account, whose contact comes with it. */
  readonly personAccounts: boolean;
  /** How many of the rows of an object the run reads meet every condition, none counted past its bound. */
  readonly count: (object: SyncObjectConfig, conditions: readonly string[]) => Promise<number>;
  readonly describe?: (objectApiName: string) => Promise<TargetWriteFields | undefined>;
  /** The fields the source lets the run read of an object; none where it does not say. */
  readonly sourceFields?: (objectApiName: string) => Promise<readonly string[] | undefined>;
  readonly queryTarget?: SoqlQuery;
  /** The rows of an object, which the run then takes; absent where the gate reads none. */
  readonly read?: (object: SyncObjectConfig) => Promise<readonly Row[]>;
  /** Of the records of `ids`, those the run reads of an object. */
  readonly among?: (object: SyncObjectConfig, ids: readonly string[]) => Promise<readonly Row[]>;
}

/** A kind of rows a run does not send, and the condition of the others. */
interface Rule {
  readonly why: LeftToThePlatform;
  readonly sent: string;
}

const keyOf = (id: unknown): string => String(id ?? '').slice(0, 15);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const creates = ({ operation }: SyncObjectConfig): boolean =>
  operation === 'insert' || operation === 'upsert';

/** Whether an object goes as its source holds it, no mapping, rule nor add-on changing what is sent. */
const sendsAsRead = (object: SyncObjectConfig): boolean =>
  object.fieldMappings.length === 0 &&
  object.addOnFields.length === 0 &&
  object.transformRules.length === 0;

/** The rows of an object no run sends, in the order a run tells them. */
function rulesOf(object: SyncObjectConfig, run: RunAtTheGate): Rule[] {
  const { objectApiName } = object;
  const { invitesNobody } = run;
  const rules: Rule[] = (PLATFORM_WRITTEN_ROWS[objectApiName] ?? []).map((rows, at) => ({
    why: { rows, ...(rows === COPIES_FOR_INVITEES && invitesNobody ? { invitesNobody } : {}) },
    sent: rowsNotThePlatforms(objectApiName)[at],
  }));
  // Of an update, the copies of events alone: the target says the rest.
  if (!creates(object)) return rules;
  const [series] = SERIES[objectApiName] ?? [];
  if (series) rules.push({ why: { rows: series }, sent: `${series.field} = false` });
  // The relations of a series, which the run leaves out where it leaves the series.
  const through = ACTIVITY_OF_RELATION[objectApiName];
  const ofNoSeries = relationsOfNoSeries(objectApiName);
  const activity = objectApiName.replace(/Relation$/, '');
  const [ofSeries] = SERIES[activity] ?? [];
  const leavesTheSeries = run.ordered.some((o) => o.objectApiName === activity && creates(o));
  if (through && ofNoSeries && ofSeries && leavesTheSeries) {
    rules.push({ why: { rows: ofSeries, through }, sent: ofNoSeries });
  }
  return rules;
}

/** `rows`, less what each rule leaves of them, counted by the source. */
async function countedOut(
  object: SyncObjectConfig,
  rows: number,
  rules: readonly Rule[],
  run: RunAtTheGate,
): Promise<RowsLeftOut[]> {
  const { objectApiName } = object;
  const left: RowsLeftOut[] = [];
  const conditions: string[] = [];
  let sent = rows;
  for (const { why, sent: condition } of rules) {
    if (sent <= 0) break;
    conditions.push(condition);
    let others: number;
    try {
      others = await run.count(object, conditions);
    } catch {
      // Not answered, they stay counted, and the run says them as it reads them.
      break;
    }
    if (!Number.isFinite(others) || others < 0) break;
    if (others < sent) left.push({ objectApiName, why, count: sent - others });
    sent = Math.min(sent, others);
  }
  return left;
}

/** The lists of addresses every email of the run goes in without; none where that is not known. */
async function listsLeftOut(run: RunAtTheGate): Promise<string[]> {
  const emails = run.ordered.find(({ objectApiName }) => objectApiName === EMAIL_MESSAGE);
  // An upsert may meet an email the target holds with its addresses.
  if (emails?.operation !== 'insert' || !sendsAsRead(emails) || run.refused(EMAIL_MESSAGE)) {
    return [];
  }
  const takes = (await run.describe?.(EMAIL_MESSAGE).catch(() => undefined))?.creatable;
  const read = await run.sourceFields?.(EMAIL_MESSAGE);
  return RECIPIENTS.filter(
    (list) =>
      emails.excludedFields.includes(list) ||
      (takes !== undefined && takes.size > 0 && !takes.has(list)) ||
      (read !== undefined && !read.includes(list)),
  );
}

/** Of the contacts and the leads of `ids`, those the run writes, by the key of each. */
async function peopleWritten(ids: readonly string[], run: RunAtTheGate): Promise<Set<string>> {
  const written = new Set<string>();
  for (const [prefix, name] of [
    ['003', CONTACT],
    ['00Q', LEAD],
  ] as const) {
    const object = run.ordered.find((one) => one.objectApiName === name && creates(one));
    const named = ids.filter((id) => id.startsWith(prefix));
    if (!object || run.refused(name) || named.length === 0) continue;
    for (const row of (await run.among?.(object, named)) ?? []) written.add(keyOf(row['Id']));
  }
  return written;
}

/** The relations of emails the run does not send, told from the rows it then takes. */
async function relationsNotSent(
  object: SyncObjectConfig,
  carried: boolean,
  lists: readonly string[],
  run: RunAtTheGate,
): Promise<{ left: RowsLeftOut[]; mayBeUntied: number } | undefined> {
  if (!run.read || !run.among || !sendsAsRead(object)) return undefined;
  const copied = run.copied(EMAIL_RELATION);
  const rows = (await run.read(object)).filter((row) => copied?.has(keyOf(row['Id'])) !== true);
  const [own] = PLATFORM_WRITTEN_ROWS[EMAIL_RELATION];
  const named = rows.filter((row) => text(row[TIED_TO]) !== '');
  const { earlier } = run;
  const people = await peopleWritten(
    [...new Set(named.map((row) => String(row[TIED_TO])))].filter((id) => !earlier?.has(keyOf(id))),
    run,
  );
  const toTie = named.map((row) => {
    const read = String(row[TIED_TO]);
    const copy =
      earlier?.get(keyOf(read)) ?? (people.has(keyOf(read)) ? 'written by the run' : undefined);
    return { sent: { [TIED_TO]: copy } as Record<string, unknown>, read };
  });
  const untied = await untiedRelations(toTie, run.queryTarget, carried);
  const counts = new Map<LeftToThePlatform, number>();
  const leave = (why: LeftToThePlatform): void => {
    counts.set(why, (counts.get(why) ?? 0) + 1);
  };
  const itself: LeftToThePlatform = { rows: own };
  const address: LeftToThePlatform = {
    ...emailRelationUntied('address'),
    ...(run.delta ? { again: 'full' } : {}),
  };
  for (let at = named.length; at < rows.length; at++) leave(itself);
  let mayBeUntied = 0;
  named.forEach((row, at) => {
    const why = untied.get(at);
    // The contact of a person account comes with its account, which only the run tells.
    if (why?.untied !== undefined && run.personAccounts && toTie[at].read.startsWith('003')) {
      mayBeUntied++;
    } else if (why) {
      leave(why.untied === undefined ? itself : EMAIL_RELATION_UNTIED);
    } else if (
      lists.includes(text(row['RelationType'])) &&
      text(row[RELATION_ADDRESS]) !== '' &&
      earlier?.has(keyOf(row['EmailMessageId'])) !== true
    ) {
      leave(address);
    }
  });
  const left = [...counts].map(([why, count]) => ({ objectApiName: EMAIL_RELATION, why, count }));
  return { left, mayBeUntied };
}

/** Of the relations of emails, the ones the run does not send: from their rows, or counted by the source. */
async function relationsLeftOut(
  object: SyncObjectConfig,
  rows: number,
  run: RunAtTheGate,
): Promise<{ left: RowsLeftOut[]; mayBeUntied: number }> {
  const takes = (await run.describe?.(EMAIL_RELATION).catch(() => undefined))?.creatable;
  const carried = !(
    (sendsAsRead(object) && object.excludedFields.includes(TIED_TO)) ||
    (takes !== undefined && takes.size > 0 && !takes.has(TIED_TO))
  );
  const lists = await listsLeftOut(run);
  const told = await relationsNotSent(object, carried, lists, run).catch(() => undefined);
  if (told) return told;
  const copied = run.copied(EMAIL_RELATION)?.size ?? 0;
  if (!carried) {
    const why: LeftToThePlatform = { rows: EMAIL_RELATION_UNTIED.rows };
    const count = Math.max(0, rows - copied);
    return {
      left: count > 0 ? [{ objectApiName: EMAIL_RELATION, why, count }] : [],
      mayBeUntied: 0,
    };
  }
  const rules = rulesOf(object, run);
  // One an earlier run sent, or of an email it copied, is told by no count.
  if (lists.length > 0 && (run.earlier?.size ?? 0) === 0) {
    const quoted = lists.map((list) => `'${list}'`).join(', ');
    rules.push({
      why: { ...emailRelationUntied('address'), ...(run.delta ? { again: 'full' } : {}) },
      sent: `RelationType NOT IN (${quoted})`,
    });
  }
  const left = await countedOut(object, rows, rules, run);
  const out = left.reduce((sum, { count }) => sum + count, 0);
  return { left, mayBeUntied: Math.max(0, rows - out - copied) };
}

/** The rows the run reads and does not send, by object, as its gate tells them before it writes. */
export async function rowsNotSentAtTheGate(run: RunAtTheGate): Promise<RowsNotSent> {
  const left = new Map<string, readonly RowsLeftOut[]>();
  let mayBeUntied = 0;
  for (const object of run.ordered) {
    const { objectApiName } = object;
    const rows = run.rows(objectApiName);
    if (rows <= 0 || run.refused(objectApiName) || !leavesRowsOut(object)) continue;
    let found: readonly RowsLeftOut[];
    if (objectApiName === EMAIL_RELATION) {
      const relations = await relationsLeftOut(object, rows, run);
      found = relations.left;
      ({ mayBeUntied } = relations);
    } else {
      found = await countedOut(object, rows, rulesOf(object, run), run);
    }
    if (found.length > 0) left.set(objectApiName, found);
  }
  return { left, ...(mayBeUntied > 0 ? { mayBeUntied } : {}) };
}

/**
 * `left`, less as many rows as are held back for a record left out: they may
 * be the same, and are counted apart already.
 */
export function lessHeldBack(left: readonly RowsLeftOut[], held: number): RowsLeftOut[] {
  let apart = held;
  return left.flatMap((group) => {
    const same = Math.min(apart, group.count);
    apart -= same;
    return group.count > same ? [{ ...group, count: group.count - same }] : [];
  });
}

/** How many rows `left` counts. */
export const rowsIn = (left: readonly RowsLeftOut[]): number =>
  left.reduce((sum, { count }) => sum + count, 0);

/** Of the relations of emails not sent, those the run asks the target of first. */
export const askedAndNotSent = (left: readonly RowsLeftOut[]): number =>
  rowsIn(left.filter(({ why }) => why.untied !== undefined));

/** The same as a gate says them. */
export function leftToThePlatformSaid(left: readonly RowsLeftOut[]): SyncLeftToThePlatform[] {
  return left.map(({ objectApiName, why, count }) => ({
    objectApiName,
    rows: count,
    ...(why.rows === COPIES_FOR_INVITEES
      ? { kind: 'eventCopies' as const }
      : why.rows.repeats !== undefined
        ? { kind: 'series' as const }
        : {}),
    ...(why.untied !== undefined ? { untied: why.untied } : {}),
    note: leftToThePlatformNote(count, why),
  }));
}

/** The lines the command prints of them under what a gate counted. */
export function rowsNotSentLines(
  check: Pick<SyncWriteCheck, 'leftToThePlatform' | 'relationsMayBeUntied'>,
): string[] {
  const { leftToThePlatform = [], relationsMayBeUntied = 0 } = check;
  return [
    ...leftToThePlatform.map(
      ({ objectApiName, note }) => `  not counted: ${objectApiName}, ${note}`,
    ),
    ...(relationsMayBeUntied > 0
      ? [
          `  of them, up to ${relationsMayBeUntied} ${EMAIL_RELATION} record(s) tied to a contact, a ` +
            'lead or a user the run may not copy: one with no match in the target is not sent',
        ]
      : []),
  ];
}

/** The same as a question says them, beside what it counts: as that of a clone does. */
export function leftOutOfTheQuestion(
  left: readonly SyncLeftToThePlatform[] | undefined,
): Pick<WriteConfirmation, 'leftOut'> {
  if (!left || left.length === 0) return {};
  const of = (kind: SyncLeftToThePlatform['kind']): SyncLeftToThePlatform[] =>
    left.filter((one) => one.kind === kind);
  return {
    leftOut: {
      writtenBefore: 0,
      heldBack: [],
      eventCopies: of('eventCopies'),
      series: of('series'),
      leftToThePlatform: of(undefined),
    },
  };
}
