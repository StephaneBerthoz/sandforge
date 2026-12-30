/**
 * The records of other objects tied to those a masking masks, counted before
 * it writes: the tasks and the events on a contact, its cases, the emails
 * exchanged with it.
 *
 * Two contacts were masked and their verification read clean, while the
 * address of one stood in five emails, her name in a task and in the web form
 * of a case: no rule named those objects, and nothing said so. They are
 * counted, and said to keep what they hold, before the run, as it ends and as
 * it is verified (`tiedRecordsHeld.ts` reads them then).
 *
 * A run of whole objects counts them by the kind of record they point at, in
 * one statement an object; one held to a filter, by the records its filter
 * gives. Nothing here stops a run: a count the org refuses is said.
 */

import type { MaskingTiedObject } from '@sandforge/shared';
import { TIED_PAST_BOUND } from '@sandforge/shared';

import { assertSoqlIdentifier, assertSoqlWhere } from '../../core/common/soqlValidator.js';
import { RequestBoundError } from '../../core/connection/requestTally.js';
import { askedWithArchived } from './archivedActivities.js';
import { NO_SUCH_OBJECT } from './leftOutInBin.js';
import { isNeverChanged } from './neverChanged.js';
import { PERSON_ACCOUNT_FLAG } from './personAccountMasking.js';

/** An object a masking masks, as its ties are looked for. */
export interface MaskedObject {
  objectApiName: string;
  /** The filter its rows are held to; absent for every one. */
  where?: string;
  /** Its describe, whose child relationships say which records may point at it. */
  described?: unknown;
}

/** A lookup of an object at a record a masking may mask. */
export interface Tie {
  /** The object tied. */
  objectApiName: string;
  /** Its lookup at the masked record. */
  field: string;
  /** Whether the lookup may point at a record of a masked object. */
  reaches: (masked: MaskedObject) => boolean;
  /** The condition its records at any record of those objects meet. */
  whole: (objects: readonly string[]) => string;
}

/** The people an activity and an email are with. */
const PEOPLE: ReadonlySet<string> = new Set(['contact', 'lead']);

/** The objects an activity or an email is about, where a describe does not say. */
const ABOUT: ReadonlySet<string> = new Set(['account', 'opportunity', 'case']);

/** The child relationships of a describe, `Object.Field` lower-cased; undefined when it gives none. */
function childrenOf(described: unknown): Set<string> | undefined {
  const children = (described as { childRelationships?: unknown } | null | undefined)
    ?.childRelationships;
  if (!Array.isArray(children) || children.length === 0) return undefined;
  return new Set(
    (children as Array<{ childSObject?: unknown; field?: unknown } | null>).map((child) =>
      `${String(child?.childSObject)}.${String(child?.field)}`.toLowerCase(),
    ),
  );
}

/** Whether a masked object's describe lists a lookup at it; `otherwise` when it lists none at all. */
export function pointedAtBy(masked: MaskedObject, lookup: string, otherwise: boolean): boolean {
  return childrenOf(masked.described)?.has(lookup.toLowerCase()) ?? otherwise;
}

/** The objects of the emails: an org may have neither, where every one has tasks, events and cases. */
const OF_EMAILS: ReadonlySet<string> = new Set(['emailmessage', 'emailmessagerelation']);

/**
 * Whether the org has no such object, by the code it refused a read of one
 * with. It answers the same of one the user may not read, which the describes
 * of what is masked tell apart ({@link isUnlisted}).
 */
export function isAbsent(
  objectApiName: string,
  code: string,
  masked: readonly MaskedObject[],
): boolean {
  return NO_SUCH_OBJECT.has(code) && isUnlisted(objectApiName, masked);
}

/**
 * Whether an object of the emails is one the org has none of, by the describes
 * of the people, the accounts and the cases masked: they list a lookup at them
 * of each the org has.
 */
export function isUnlisted(objectApiName: string, masked: readonly MaskedObject[]): boolean {
  const name = objectApiName.toLowerCase();
  if (!OF_EMAILS.has(name)) return false;
  const listed = masked
    .filter((m) => [PEOPLE, ABOUT].some((some) => some.has(m.objectApiName.toLowerCase())))
    .map(({ described }) => childrenOf(described));
  return (
    listed.length > 0 &&
    listed.every(
      (children) =>
        children !== undefined && ![...children].some((one) => one.startsWith(`${name}.`)),
    )
  );
}

const named =
  (...names: string[]) =>
  ({ objectApiName }: MaskedObject): boolean =>
    names.includes(objectApiName.toLowerCase());

const isPerson = ({ objectApiName }: MaskedObject): boolean =>
  PEOPLE.has(objectApiName.toLowerCase());

/** `names` quoted for an `IN (…)`. */
const quoted = (names: readonly string[]): string =>
  names.map((name) => `'${assertSoqlIdentifier(name)}'`).join(', ');

/** The ties of a task or an event: whom it is with, and what it is about. */
function activityTies(objectApiName: string): Tie[] {
  return [
    {
      objectApiName,
      field: 'WhoId',
      reaches: isPerson,
      whole: (names) => `Who.Type IN (${quoted(names)})`,
    },
    // The account of whom or of what it is about, a person account among them.
    {
      objectApiName,
      field: 'AccountId',
      reaches: named('account'),
      whole: () => 'AccountId != null',
    },
    {
      objectApiName,
      field: 'WhatId',
      reaches: (masked) =>
        !isPerson(masked) &&
        !named('account')(masked) &&
        pointedAtBy(
          masked,
          `${objectApiName}.WhatId`,
          ABOUT.has(masked.objectApiName.toLowerCase()),
        ),
      whole: (names) => `What.Type IN (${quoted(names)})`,
    },
  ];
}

/** Every tie looked for, the object tied in the order its records are read in. */
export const TIES: readonly Tie[] = [
  ...activityTies('Task'),
  ...activityTies('Event'),
  {
    objectApiName: 'Case',
    field: 'ContactId',
    reaches: named('contact'),
    whole: () => 'ContactId != null',
  },
  {
    objectApiName: 'Case',
    field: 'AccountId',
    reaches: named('account'),
    whole: () => 'AccountId != null',
  },
  {
    objectApiName: 'EmailMessage',
    field: 'RelatedToId',
    reaches: (masked) =>
      pointedAtBy(
        masked,
        'EmailMessage.RelatedToId',
        ABOUT.has(masked.objectApiName.toLowerCase()),
      ),
    whole: (names) => `RelatedTo.Type IN (${quoted(names)})`,
  },
  {
    objectApiName: 'EmailMessage',
    field: 'ParentId',
    reaches: named('case'),
    whole: () => 'ParentId != null',
  },
];

/** The objects tied, each once, in the order they are read. */
export const TIED_OBJECTS: readonly string[] = [...new Set(TIES.map((tie) => tie.objectApiName))];

/** Whether a masked object holds people an email names among its relations. */
export function emailsAreWith(masked: MaskedObject): boolean {
  return isPerson(masked);
}

/** The objects tied that a masking of `masked` does not mask itself. */
export function tiedBeside(masked: readonly MaskedObject[]): string[] {
  const own = new Set(masked.map((m) => m.objectApiName.toLowerCase()));
  return TIED_OBJECTS.filter((name) => !own.has(name.toLowerCase()));
}

const PERSON_ROWS = `${PERSON_ACCOUNT_FLAG} = true`;

/** The statements that count the records of `tied` that point at one of `masked`. */
export function tiedStatements(tied: string, masked: readonly MaskedObject[]): string[] {
  // Account planned for its person accounts alone: those records are with their contacts.
  const contacts = masked.some((m) => named('contact')(m) && m.where === undefined);
  const looked = masked.filter(
    (m) => !(contacts && named('account')(m) && m.where === PERSON_ROWS),
  );
  const whole = looked.filter((m) => m.where === undefined);
  const held = looked.filter((m) => m.where !== undefined);
  const conditions: string[] = [];
  const statements: string[] = [];
  for (const tie of TIES) {
    if (tie.objectApiName !== tied) continue;
    const names = whole.filter(tie.reaches).map((m) => m.objectApiName);
    if (names.length > 0) conditions.push(tie.whole(names));
    for (const m of held.filter(tie.reaches)) {
      statements.push(`SELECT COUNT() FROM ${tied} WHERE ${tie.field} IN ${rowsOf(m)}`);
    }
  }
  if (tied === 'EmailMessage') {
    // Those of a case of theirs, whoever they are with.
    if (whole.some(named('contact'))) conditions.push('Parent.ContactId != null');
    if (whole.some(named('account'))) conditions.push('Parent.AccountId != null');
    const people = whole.filter(isPerson).map((m) => m.objectApiName);
    const related = 'SELECT COUNT_DISTINCT(EmailMessageId) tied FROM EmailMessageRelation WHERE';
    if (people.length > 0) statements.push(`${related} RelationObjectType IN (${quoted(people)})`);
    for (const m of held.filter(isPerson)) {
      statements.push(`${related} RelationId IN ${rowsOf(m)}`);
    }
  }
  return conditions.length > 0
    ? [`SELECT COUNT() FROM ${tied} WHERE ${conditions.join(' OR ')}`, ...statements]
    : statements;
}

/** The records a filter gives of a masked object, as another statement holds to them. */
function rowsOf({ objectApiName, where }: MaskedObject): string {
  return `(SELECT Id FROM ${assertSoqlIdentifier(objectApiName)} WHERE ${assertSoqlWhere(where!)})`;
}

/** What a count is asked through: a statement, answered by its size, or by a row of one figure. */
export type TiedQuery = (
  soql: string,
  options?: { scanAll?: boolean },
) => Promise<{ totalSize: number; records: readonly unknown[] }>;

/** The figure a count answered: the one of its row, or the rows it counted. */
function figureOf(
  soql: string,
  answer: { totalSize: number; records: readonly unknown[] },
): number {
  if (soql.startsWith('SELECT COUNT() ')) return answer.totalSize;
  const row = (answer.records[0] ?? {}) as Record<string, unknown>;
  return Object.values(row).find((value): value is number => typeof value === 'number') ?? 0;
}

/**
 * Count the records tied to what a masking masks, an object it does not mask
 * at a time; those with none are left out.
 *
 * @param codeOf - Why the org refused a read, as a code.
 */
export async function countTied(
  query: TiedQuery,
  masked: readonly MaskedObject[],
  codeOf: (err: unknown) => string,
): Promise<MaskingTiedObject[]> {
  // The activities an org archived are tied as the others are.
  const ask = askedWithArchived(query);
  const counted = await Promise.all(
    tiedBeside(masked).map(async (objectApiName): Promise<MaskingTiedObject | undefined> => {
      const statements = tiedStatements(objectApiName, masked);
      if (statements.length === 0) return undefined;
      const answers = await Promise.all(
        statements.map(async (soql) => {
          try {
            return { records: figureOf(soql, await ask(soql)) };
          } catch (err: unknown) {
            if (err instanceof RequestBoundError) return { unread: TIED_PAST_BOUND };
            const unread = codeOf(err);
            const from = / FROM (\w+) /.exec(soql)?.[1] ?? objectApiName;
            // An org without emails holds none: there is nothing it did not count.
            return isAbsent(from, unread, masked) ? { records: 0 } : { unread };
          }
        }),
      );
      const figures = answers.flatMap(({ records }) => (records === undefined ? [] : [records]));
      const unread = answers.find((answer) => answer.unread !== undefined)?.unread;
      if (figures.length === 0) return saidOf({ objectApiName, records: null, unread });
      const records = Math.max(...figures);
      if (records === 0 && unread === undefined) return undefined;
      // Two ties may reach one record: the greatest count is what is sure.
      const atLeast = unread !== undefined || figures.filter((figure) => figure > 0).length > 1;
      return saidOf({
        objectApiName,
        records,
        ...(atLeast ? { atLeast: true as const } : {}),
        unread,
      });
    }),
  );
  return counted.filter((one) => one !== undefined);
}

/** A count as it is said: its code left out when there is none, and whether its records ever change. */
function saidOf({
  unread,
  ...counted
}: Omit<MaskingTiedObject, 'unread' | 'neverChanged'> & {
  unread: string | undefined;
}): MaskingTiedObject {
  return {
    ...counted,
    ...(unread !== undefined ? { unread } : {}),
    ...(isNeverChanged(counted.objectApiName) ? { neverChanged: true as const } : {}),
  };
}
