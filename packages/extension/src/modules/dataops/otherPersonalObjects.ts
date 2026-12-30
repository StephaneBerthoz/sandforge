/**
 * The objects of an org a masking of everything recognized leaves as they are
 * when it names none, though they hold records and a personal field it covers.
 *
 * It masks the objects the templates that ship mask, the tasks and the events
 * of these people, and those the org classifies a field of. An invoice with an
 * address, a comment on a case kept theirs, and nothing said so; nor of an
 * asset or a visit named for the contact, or the person account, it is tied
 * to. They are named, never taken in unasked: a package keeps its settings in
 * a long text of an object of its own, which a masking would rewrite.
 *
 * The org gives the figures of all its objects in one request. Whether an
 * object has such a field takes its describe, a request each: the
 * {@link DESCRIBED_AT_MOST} that hold the most records are read, and the
 * others are counted, said not looked at.
 *
 * Those no masking writes, the users and what sets up the org, are none of
 * them (`neverMasked`): the users are said by themselves, with their number.
 */

import type { AutomaticMaskingPlan, OtherPersonalObject } from '@sandforge/shared';
import { NO_FIGURES, USER_OBJECT, neverMasked } from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { ACCOUNT, CONTACT } from '../../core/common/platformRecords.js';
import { writableObjectsOf } from '../../core/precheck/classifiedObjects.js';
import { describedObjectSchema } from './DataQualityScanner.js';
import { everyPersonalField } from './everyPersonalField.js';
import { suggestMaskingRule } from './maskingSuggestion.js';
import { isNeverChanged } from './neverChanged.js';
import { textsOfOneLine } from './oneLineTextsInPlace.js';
import { PERSON_ACCOUNT_FLAG } from './personAccountMasking.js';
import { detectPersonalData } from './personalDataFields.js';
import type { InventoryDetector } from './PersonalDataInventory.js';
import type { OrgSession } from './RecordRemoval.js';

/** The most objects described to be told apart, a request each. */
export const DESCRIBED_AT_MOST = 25;

/** Describes asked at once. */
const AT_ONCE = 5;

/**
 * Objects with no page layout of their own that people write in all the same:
 * the comments and the posts of a record, a note, a file and its description.
 */
const WRITTEN_WITHOUT_LAYOUT: ReadonlySet<string> = new Set([
  'attachment',
  'casecomment',
  'contentnote',
  'contentversion',
  'feedcomment',
  'feeditem',
  'note',
]);

/** How the org's figures of its records are read; or why they are not. */
export type OtherObjectsRead =
  | { figures: () => Promise<ReadonlyMap<string, number> | undefined> }
  | { unread: string };

/** What a plan says of them. */
export type OtherObjectsSaid = Pick<
  AutomaticMaskingPlan,
  'otherObjects' | 'otherObjectsNotRead' | 'otherObjectsUnread' | 'users'
>;

/**
 * Look for them: one request for the figures, and a describe for each of the
 * largest. A refusal is said, and stops nothing.
 *
 * @param conn - The org's describes; its global one is the plan's, read once.
 * @param taken - The objects the run masks, or found it could not read.
 */
export async function otherPersonalObjects(
  conn: Pick<OrgSession, 'describe' | 'describeGlobal'>,
  detector: Pick<InventoryDetector, 'detectPII'>,
  taken: readonly string[],
  read: OtherObjectsRead,
): Promise<OtherObjectsSaid> {
  if ('unread' in read) return { otherObjectsUnread: read.unread };
  let holding: OtherPersonalObject[];
  let users = 0;
  try {
    const global = await conn.describeGlobal();
    const figures = await read.figures();
    if (figures === undefined) return { otherObjectsUnread: NO_FIGURES };
    const known = new Set(taken.map((name) => name.toLowerCase()));
    holding = writableObjectsOf(global, WRITTEN_WITHOUT_LAYOUT)
      .filter((name) => !known.has(name.toLowerCase()) && neverMasked(name) === undefined)
      .map((objectApiName) => ({ objectApiName, records: figures.get(objectApiName) ?? 0 }))
      .filter(({ records }) => records > 0)
      .sort((a, b) => b.records - a.records || a.objectApiName.localeCompare(b.objectApiName));
    users = figures.get(USER_OBJECT) ?? 0;
  } catch (err: unknown) {
    return { otherObjectsUnread: extractErrorMessage(err) };
  }
  const looked = holding.slice(0, DESCRIBED_AT_MOST);
  let notRead = holding.length - looked.length;
  const objects: OtherPersonalObject[] = [];
  let persons: Promise<boolean | undefined> | undefined;
  const hasPersonAccounts = () => (persons ??= readsPersonAccounts(conn));
  for (let at = 0; at < looked.length; at += AT_ONCE) {
    const some = looked.slice(at, at + AT_ONCE);
    const personal = await Promise.all(
      some.map(({ objectApiName }) =>
        holdsAPersonalField(conn, detector, objectApiName, hasPersonAccounts),
      ),
    );
    some.forEach((object, index) => {
      if (personal[index] === undefined) notRead += 1;
      if (personal[index] !== true) return;
      objects.push(
        isNeverChanged(object.objectApiName) ? { ...object, neverChanged: true } : object,
      );
    });
  }
  return {
    ...(objects.length > 0 ? { otherObjects: objects } : {}),
    ...(notRead > 0 ? { otherObjectsNotRead: notRead } : {}),
    ...(users > 0 ? { users } : {}),
  };
}

/** Whether the org has person accounts: its Account has `IsPersonAccount`. Undefined when it shows no field. */
async function readsPersonAccounts(
  conn: Pick<OrgSession, 'describe'>,
): Promise<boolean | undefined> {
  const { fields } = describedObjectSchema.parse(await conn.describe(ACCOUNT));
  return fields.length === 0 ? undefined : fields.some(({ name }) => name === PERSON_ACCOUNT_FLAG);
}

/**
 * Whether an object has a personal field a masking of everything recognized
 * would give a rule, or a text of one line it would read beside a lookup at a
 * contact, a lead or a person account, whom it may name. By its describe
 * alone: no record of it is read. Undefined when the org would not describe
 * it, or its accounts where they decide.
 *
 * @param hasPersonAccounts - Whether an account may be a person: asked only of
 *   an object that nothing else tells.
 */
async function holdsAPersonalField(
  conn: Pick<OrgSession, 'describe'>,
  detector: Pick<InventoryDetector, 'detectPII'>,
  objectApiName: string,
  hasPersonAccounts: () => Promise<boolean | undefined>,
): Promise<boolean | undefined> {
  try {
    const { name, fields } = describedObjectSchema.parse(await conn.describe(objectApiName));
    if (fields.length === 0) return undefined;
    const named = detectPersonalData(detector, name, fields);
    const personal = everyPersonalField(name, fields, named);
    if (personal.some((found) => suggestMaskingRule(found) !== undefined)) return true;
    const already = personal.map(({ field }) => field.name);
    if (textsOfOneLine(name, fields, already, () => []).read.length === 0) return false;
    const at = new Set(fields.flatMap(({ referenceTo = [] }) => referenceTo));
    if (at.has(CONTACT) || at.has('Lead')) return true;
    return at.has(ACCOUNT) ? await hasPersonAccounts() : false;
  } catch {
    return undefined;
  }
}
