/**
 * What the records that point at a person keep of them once they are erased.
 *
 * A lookup that changes leaves the name of who it pointed at in the field
 * history of its record, and in the post its feed makes of the change: the
 * case that was Jane's, the account whose contact she was. Neither goes with
 * her record, overwritten or deleted, and nothing of hers leads to them: the
 * record may point at someone else since. So they are looked for from the
 * lookups: of each object that has one at the object of the person, the lines
 * and the posts of a change of it that hold her Id, or her name.
 *
 * The history of a lookup holds a change twice, a line with the two Ids and
 * one with the two names: the line of the names is hers when the one of the
 * Ids, of the same record, field and moment, is. The changes of one lookup a
 * post says are read the same way, together: an Id among them decides. A change
 * with no Id beside it is hers by her name, which someone else may bear: it is
 * counted apart.
 *
 * Neither column can be filtered on: the last {@link LINES_READ} lines of an
 * object are read, and its last {@link POSTS_READ} posts; past them, what is
 * found is said as at least. An object that keeps neither is not asked: the
 * list of the org's objects says which do, and the describe of its history
 * whether it is one of fields. An approval and a guided action have an object
 * named as a history is, `ProcessInstanceHistory` and `RecordActionHistory`,
 * which lists their steps: every org has both, and refuses to be asked of
 * their fields. An opportunity has two, `OpportunityHistory` for its stages and
 * `OpportunityFieldHistory` for its fields: the second is read. What people
 * wrote on the steps of an approval is not read; the page says so.
 *
 * Counts, object and field names only: never a value a line or a post holds.
 */

import type { MaskingHistoryObject, MaskingHistoryRunObject } from '@sandforge/shared';
import * as z from 'zod';

import { formatSaveError } from '../../core/common/existingRecordMatch.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { describedObjectSchema, type DescribedObject } from './DataQualityScanner.js';
import { changesOfPost, FEED_POSTS } from './maskingFeed.js';
import type { HistoryOrg } from './maskingHistory.js';
import { subjectNameField } from './personalDataFields.js';
import { idLists, inPool, isRecordId, RECORDS_PER_CALL } from './RecordRemoval.js';
import type { PreparedErasure } from './SubjectErasure.js';

/** The lines of history read of one object, its last. */
export const LINES_READ = 20_000;

/** The posts read of the feed of one object, its last. */
export const POSTS_READ = 5_000;

/** The posts one statement reads: the most a user without "View All Data" may ask of a feed. */
const POSTS_PER_READ = 1_000;

/** The objects read at once. */
const OBJECTS_AT_ONCE = 4;

const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** What the reads and the deletes ask of an org. */
export interface ElsewhereOrg extends Pick<HistoryOrg, 'describe' | 'rows' | 'destroy'> {
  describeGlobal(): Promise<unknown>;
}

const globalSchema = z
  .object({
    sobjects: z.array(z.object({ name: z.string(), feedEnabled: z.boolean().optional() }).loose()),
  })
  .loose();

const lineSchema = z
  .object({
    Id: z.string(),
    Field: z.string(),
    CreatedDate: z.unknown(),
    OldValue: z.unknown(),
    NewValue: z.unknown(),
  })
  .loose();

/** The people of an erasure, each by the Id of their record: by every Id a lookup may hold of them, and by name. */
interface People {
  ids: Map<string, string>;
  named: Map<string, string[]>;
}

/** An Id by the characters both its lengths share. */
const keyOf = (id: string): string => id.slice(0, 15);
const wordsOf = (value: unknown): string => String(value).trim().toLowerCase();

/** A line of history, or a post, that names people of the erasure. */
interface Naming {
  id: string;
  /** The people it names. */
  of: string[];
  /** Whether it holds a name of theirs and no Id: it may be about someone else called so. */
  byNameAlone: boolean;
  /** The comments people left under it. */
  comments: number;
}

/** What one history object, or one feed, holds of them. */
interface Found {
  said: MaskingHistoryObject;
  naming: Naming[];
}

const historyShapeSchema = z
  .object({
    deletable: z.boolean().optional(),
    fields: z.array(z.object({ name: z.string() }).loose()).optional(),
  })
  .loose();

/** What the describe of a history object says of it: whether its lines can go, and the column of their record. */
interface HistoryShape {
  deletable: boolean;
  parent: string;
}

/**
 * The shape of a history of `objectApiName`; undefined for one that holds no
 * change of a field. A describe that lists no field is one the org says
 * nothing in: the object is read as every history is. One that holds the
 * changes of fields is read whatever else its describe says, that no statement
 * reads it or no column known of its record: the org then refuses the read,
 * which is said.
 */
function shapeOf(described: unknown, objectApiName: string): HistoryShape | undefined {
  const { deletable, fields = [] } = historyShapeSchema.parse(described);
  const names = new Set(fields.map(({ name }) => name));
  if (names.size > 0 && !['Field', 'OldValue', 'NewValue'].every((name) => names.has(name))) {
    return undefined;
  }
  const own = objectApiName.endsWith('__c') ? 'ParentId' : `${objectApiName}Id`;
  const parent = !names.has(own) && names.has('ParentId') ? 'ParentId' : own;
  return { deletable: deletable === true, parent };
}

/** One object whose lookups may have pointed at a person of the erasure. */
interface Pointing {
  objectApiName: string;
  lookups: string[];
  /** The objects named as a history of it is, the one that is to hold its fields first. */
  histories: string[];
  feed?: string;
}

/** Whether an erasure does away with the name of the records of an object: a delete, or one that overwrites it. */
function losesItsName({ ids, erased }: PreparedErasure): boolean {
  if (ids) return true;
  return (erased ?? []).some(({ field }) => /^(?:Name|FirstName|LastName)$/i.test(field.name));
}

/** The contact a person account is, which a lookup at a contact holds the Id of. */
const PERSON_CONTACT = 'PersonContactId';

/** The people an erasure does away with, and the lookups the org has at their objects. */
async function peopleOf(
  org: ElsewhereOrg,
  prepared: readonly PreparedErasure[],
): Promise<{ people: People; lookups: Map<string, string[]> }> {
  const people: People = { ids: new Map(), named: new Map() };
  const lookups = new Map<string, string[]>();
  const describe = async (name: string): Promise<DescribedObject> => {
    const described = describedObjectSchema.parse(await org.describe(name));
    for (const { childSObject, field } of described.childRelationships ?? []) {
      if (!API_NAME.test(childSObject) || !API_NAME.test(field)) continue;
      const of = lookups.get(childSObject) ?? [];
      if (!of.includes(field)) of.push(field);
      lookups.set(childSObject, of);
    }
    return described;
  };
  for (const object of prepared) {
    if (object.plan.refused || !losesItsName(object)) continue;
    const ids = (object.ids ?? (object.records ?? []).map((record) => record.Id)).filter(
      isRecordId,
    );
    if (ids.length === 0) continue;
    const described = await describe(object.objectApiName);
    for (const id of ids) people.ids.set(keyOf(id), keyOf(id));
    const name = subjectNameField(described)?.name;
    const columns = [
      ...(name !== undefined && API_NAME.test(name) ? [name] : []),
      ...described.fields.flatMap((f) => (f.name === PERSON_CONTACT ? [f.name] : [])),
    ];
    if (columns.length === 0) continue;
    let contacts = false;
    for (const list of idLists(ids)) {
      const rows = await org.rows(
        `SELECT Id, ${columns.join(', ')} FROM ${described.name} WHERE Id IN (${list})`,
      );
      for (const row of rows) {
        if (!isRecordId(row.Id)) continue;
        const person = keyOf(row.Id);
        const words = name === undefined ? '' : wordsOf(row[name] ?? '');
        if (words !== '') people.named.set(words, [...(people.named.get(words) ?? []), person]);
        const contact = row[PERSON_CONTACT];
        if (!isRecordId(contact)) continue;
        contacts = true;
        people.ids.set(keyOf(contact), person);
      }
    }
    if (contacts) await describe('Contact');
  }
  return { people, lookups };
}

/** Of the objects with a lookup, those the org keeps the history or the feed of. */
async function pointingAt(
  org: ElsewhereOrg,
  lookups: ReadonlyMap<string, string[]>,
): Promise<Pointing[]> {
  const { sobjects } = globalSchema.parse(await org.describeGlobal());
  const there = new Map(sobjects.map((o) => [o.name, o]));
  return [...lookups].flatMap(([objectApiName, fields]): Pointing[] => {
    const own = there.get(objectApiName);
    if (!own) return [];
    // `X__c` keeps its own as `X__History` and `X__Feed`; an opportunity, as `OpportunityFieldHistory`.
    const stem = objectApiName.replace(/__c$/, '__');
    const histories = [`${stem}FieldHistory`, `${stem}History`].filter((name) => there.has(name));
    const feed = `${stem}Feed`;
    const followed = own.feedEnabled === true && there.has(feed);
    if (histories.length === 0 && !followed) return [];
    return [{ objectApiName, lookups: fields, histories, ...(followed ? { feed } : {}) }];
  });
}

/**
 * The people a change of one lookup names, given every value said of it, the
 * Ids and the names: by an Id, or, when it holds none, by a name alone.
 */
function namedBy(
  values: readonly unknown[],
  people: People,
): { of: string[]; byNameAlone: boolean } {
  const texts = values.filter((value) => typeof value === 'string');
  const ids = texts.filter(isRecordId).map(keyOf);
  if (ids.length > 0) {
    return { of: ids.flatMap((id) => people.ids.get(id) ?? []), byNameAlone: false };
  }
  const of = texts.flatMap((text) => people.named.get(wordsOf(text)) ?? []);
  return { of, byNameAlone: of.length > 0 };
}

/** A lookup by the names its changes go under: `ContactId`, which a history writes `Contact`. */
const namesOf = (lookup: string): string[] =>
  lookup.endsWith('Id') && lookup.length > 2 ? [lookup, lookup.slice(0, -2)] : [lookup];

/** The lookup of `lookups` a change is of, by the name it goes under, its object before it or not. */
function lookupOf(name: string, lookups: readonly string[]): string | undefined {
  const bare = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return lookups.find((lookup) => namesOf(lookup).some((one) => one.toLowerCase() === bare));
}

/** The lines of history of an object that name people of the erasure. */
async function linesNaming(
  org: ElsewhereOrg,
  { lookups }: Pointing,
  { historyObject, parent }: { historyObject: string; parent: string },
  people: People,
): Promise<{ naming: Naming[]; fields: string[]; atLeast: boolean }> {
  const names = lookups.flatMap(namesOf).map((name) => `'${name}'`);
  const rows = await org.rows(
    `SELECT Id, ${parent}, Field, OldValue, NewValue, CreatedDate FROM ${historyObject} ` +
      `WHERE Field IN (${names.join(', ')}) ORDER BY Id DESC LIMIT ${LINES_READ}`,
  );
  /** The lines of one change: that of the Ids, and that of the names. */
  const changes = new Map<string, Array<z.infer<typeof lineSchema>>>();
  for (const row of rows) {
    const line = lineSchema.safeParse(row);
    if (!line.success || !isRecordId(line.data.Id)) continue;
    const change = [row[parent], line.data.Field, line.data.CreatedDate].map(String).join('|');
    changes.set(change, [...(changes.get(change) ?? []), line.data]);
  }
  const naming: Naming[] = [];
  const fields: string[] = [];
  for (const lines of changes.values()) {
    const { of, byNameAlone } = namedBy(
      lines.flatMap((line) => [line.OldValue, line.NewValue]),
      people,
    );
    if (of.length === 0) continue;
    const field = lookupOf(lines[0].Field, lookups) ?? lines[0].Field;
    if (!fields.includes(field)) fields.push(field);
    for (const { Id: id } of lines) naming.push({ id, of, byNameAlone, comments: 0 });
  }
  return { naming, fields, atLeast: rows.length >= LINES_READ };
}

/** The posts of the feed of an object that name people of the erasure. */
async function postsNaming(
  org: ElsewhereOrg,
  { lookups }: Pointing,
  feed: string,
  people: People,
): Promise<{ naming: Naming[]; fields: string[]; atLeast: boolean }> {
  const naming: Naming[] = [];
  const fields: string[] = [];
  let before: string | undefined;
  for (let read = 0; read < POSTS_READ; read += POSTS_PER_READ) {
    const rows = await org.rows(
      'SELECT Id, CommentCount, (SELECT FieldName, OldValue, NewValue FROM FeedTrackedChanges) ' +
        `FROM ${feed} WHERE Type = 'TrackedChange'` +
        `${before === undefined ? '' : ` AND Id < '${before}'`} ` +
        `ORDER BY Id DESC LIMIT ${POSTS_PER_READ}`,
    );
    for (const row of rows) {
      const post = changesOfPost(row);
      if (!post) continue;
      /** What the post says of each lookup, its Ids and its names, whichever change says them. */
      const said = new Map<string, unknown[]>();
      for (const { name, values } of post.changes) {
        const field = lookupOf(name, lookups);
        if (field !== undefined) said.set(field, [...(said.get(field) ?? []), ...values]);
      }
      const of = new Set<string>();
      let byNameAlone = true;
      for (const [field, values] of said) {
        const named = namedBy(values, people);
        if (named.of.length === 0) continue;
        if (!fields.includes(field)) fields.push(field);
        byNameAlone &&= named.byNameAlone;
        for (const id of named.of) of.add(id);
      }
      if (of.size === 0) continue;
      naming.push({ id: post.id, of: [...of], byNameAlone, comments: post.comments });
    }
    const last = rows.at(-1)?.Id;
    if (rows.length < POSTS_PER_READ || !isRecordId(last)) {
      return { naming, fields, atLeast: false };
    }
    before = last;
  }
  return { naming, fields, atLeast: true };
}

/** What is said of one history object, or of one feed, before it is read. */
function saidOf(of: Pointing, historyObject: string): MaskingHistoryObject {
  return {
    ...{ objectApiName: of.objectApiName, historyObject, elsewhere: true },
    ...(historyObject === of.feed ? { feed: true as const } : {}),
    ...{ trackedFields: of.lookups, deletable: false },
  };
}

/** One the org would not read, with what it said. */
const notRead = (of: Pointing, historyObject: string, err: unknown): Found => ({
  said: { ...saidOf(of, historyObject), unread: extractErrorMessage(err) },
  naming: [],
});

/** What one history object, or one feed, holds of the people; nothing when it holds none of them. */
async function foundIn(
  org: ElsewhereOrg,
  of: Pointing,
  /** A history with its shape; a feed has none. */
  { historyObject, shape }: { historyObject: string; shape?: HistoryShape },
  people: People,
): Promise<Found[]> {
  try {
    const { naming, fields, atLeast } = shape
      ? await linesNaming(org, of, { historyObject, parent: shape.parent }, people)
      : await postsNaming(org, of, historyObject, people);
    if (naming.length === 0) return [];
    const commented = naming.filter(({ comments }) => comments > 0).length;
    const byNameAlone = naming.filter((one) => one.byNameAlone).length;
    const deletable =
      shape?.deletable ??
      historyShapeSchema.parse(await org.describe(FEED_POSTS)).deletable === true;
    return [
      {
        said: {
          ...saidOf(of, historyObject),
          ...{ trackedFields: fields, rows: naming.length },
          ...(atLeast ? { atLeast: true as const } : {}),
          ...(commented > 0 ? { commented } : {}),
          ...(byNameAlone > 0 ? { byNameAlone } : {}),
          deletable,
        },
        naming,
      },
    ];
  } catch (err: unknown) {
    return [notRead(of, historyObject, err)];
  }
}

/**
 * What the history of the fields of an object holds of the people. Of the
 * objects named as one is, the first whose describe holds the changes of a
 * field is read; the others list something else, and are not named. One the
 * org would not describe is said as not read.
 */
async function foundInHistory(org: ElsewhereOrg, of: Pointing, people: People): Promise<Found[]> {
  const unread: Found[] = [];
  for (const historyObject of of.histories) {
    try {
      const shape = shapeOf(await org.describe(historyObject), of.objectApiName);
      if (shape) return [...unread, ...(await foundIn(org, of, { historyObject, shape }, people))];
    } catch (err: unknown) {
      unread.push(notRead(of, historyObject, err));
    }
  }
  return unread;
}

const deleteAnswerSchema = z.array(
  z
    .object({
      success: z.boolean(),
      errors: z.array(z.union([z.object({ message: z.string() }).loose(), z.string()])).optional(),
    })
    .loose(),
);

/**
 * The lines of field history and the posts of the records that point, or
 * pointed, at the people of an erasure: found before it writes, while the org
 * still knows their names, and deleted once it has, when it was asked to.
 */
export class PersonNamedElsewhere {
  /** The people it erased so far. */
  private readonly erased = new Set<string>();
  private run: MaskingHistoryRunObject[] | undefined;

  private constructor(
    private readonly org: ElsewhereOrg,
    private readonly found: readonly Found[],
  ) {}

  /**
   * Find them: nothing of an erasure that leaves the names as they are. What
   * the org would not say is among what is found, `unread`: it stops nothing.
   */
  static async read(
    org: ElsewhereOrg,
    prepared: readonly PreparedErasure[],
  ): Promise<PersonNamedElsewhere> {
    try {
      return await PersonNamedElsewhere.find(org, prepared);
    } catch (err: unknown) {
      const objectApiName = prepared.map((object) => object.objectApiName).join(', ');
      const about = { objectApiName, historyObject: '', elsewhere: true as const };
      const said = { ...about, trackedFields: [], deletable: false };
      return new PersonNamedElsewhere(org, [
        { said: { ...said, unread: extractErrorMessage(err) }, naming: [] },
      ]);
    }
  }

  private static async find(
    org: ElsewhereOrg,
    prepared: readonly PreparedErasure[],
  ): Promise<PersonNamedElsewhere> {
    const { people, lookups } = await peopleOf(org, prepared);
    if (people.ids.size === 0 || lookups.size === 0) return new PersonNamedElsewhere(org, []);
    const found = await inPool(
      (await pointingAt(org, lookups)).flatMap((of) => {
        const { feed } = of;
        return [
          () => foundInHistory(org, of, people),
          ...(feed === undefined ? [] : [() => foundIn(org, of, { historyObject: feed }, people)]),
        ];
      }),
      OBJECTS_AT_ONCE,
    );
    return new PersonNamedElsewhere(org, found.flat());
  }

  /** What was found, as the review of the erasure says it. */
  get said(): MaskingHistoryObject[] {
    return this.found.map(({ said }) => said);
  }

  /** Records the erasure overwrote or deleted: what names them can go. */
  add(_objectApiName: string, ids: readonly string[]): void {
    for (const id of ids) this.erased.add(keyOf(id));
  }

  private namingErased({ naming }: Found): Naming[] {
    return naming.filter(({ of }) => of.some((id) => this.erased.has(id)));
  }

  /**
   * Delete, for good, the lines and the posts that name a person erased, by
   * two hundred, each on its own. A post people commented on stays unless
   * asked: the comments are counted again right before each call, one left
   * since the post was found holding it back too. A line of history is one
   * nobody can change. A stop is honoured before each call: what it left is
   * said.
   */
  async delete(options: { commented?: boolean; stop: () => boolean }): Promise<void> {
    const run: MaskingHistoryRunObject[] = [];
    this.run = run;
    for (const found of this.found) {
      const { said } = found;
      const naming = this.namingErased(found);
      if (naming.length === 0) continue;
      const toDelete = naming.filter(
        ({ comments }) => comments === 0 || options.commented === true,
      );
      const done = { deleted: 0, refused: 0, commentsDeleted: 0 };
      let kept = naming.length - toDelete.length;
      const errors: string[] = [];
      const note = (message: string): void => {
        if (!errors.includes(message) && errors.length < 5) errors.push(message);
      };
      for (let at = 0; at < toDelete.length && !options.stop(); at += RECORDS_PER_CALL) {
        let part = toDelete.slice(at, at + RECORDS_PER_CALL);
        try {
          if (said.feed && options.commented !== true) {
            const commented = await this.commentedIn(said.historyObject, part);
            const going = part.filter(({ id }) => !commented.has(keyOf(id)));
            kept += part.length - going.length;
            part = going;
            if (part.length === 0) continue;
          }
          const answer = deleteAnswerSchema.safeParse(
            await this.org.destroy(
              said.feed ? FEED_POSTS : said.historyObject,
              part.map(({ id }) => id),
            ),
          );
          const rows = answer.success ? answer.data : [];
          rows.forEach((row, i) => {
            if (row.success) {
              done.deleted++;
              done.commentsDeleted += part[i]?.comments ?? 0;
              return;
            }
            done.refused++;
            note(formatSaveError(row.errors?.[0] ?? 'The org gave no reason.'));
          });
          // An answer that names fewer rows than were sent says nothing of the rest.
          done.refused += Math.max(0, part.length - rows.length);
        } catch (err: unknown) {
          done.refused += part.length;
          note(extractErrorMessage(err));
        }
      }
      const { commentsDeleted, ...counts } = done;
      run.push({
        ...this.about(said),
        ...counts,
        left: naming.length - done.deleted,
        ...(kept > 0 ? { commented: kept } : {}),
        ...(commentsDeleted > 0 ? { commentsDeleted } : {}),
        ...(errors.length > 0 ? { unread: errors.join(' ') } : {}),
      });
    }
  }

  /** Of `posts` of a feed, those people commented on, by the characters both lengths of an Id share. */
  private async commentedIn(feed: string, posts: readonly Naming[]): Promise<ReadonlySet<string>> {
    const [list] = idLists(posts.map(({ id }) => id));
    const rows = await this.org.rows(`SELECT Id, CommentCount FROM ${feed} WHERE Id IN (${list})`);
    return new Set(
      rows.flatMap((row) => (Number(row.CommentCount) > 0 ? [keyOf(String(row.Id))] : [])),
    );
  }

  private about({
    objectApiName,
    historyObject,
    feed,
    trackedFields,
    atLeast,
  }: MaskingHistoryObject): MaskingHistoryRunObject {
    return {
      ...{ objectApiName, historyObject, elsewhere: true, trackedFields },
      ...(feed ? { feed } : {}),
      ...(atLeast ? { atLeast } : {}),
    };
  }

  /** What the erasure's end says of them: what it deleted, or what it left. */
  result(): MaskingHistoryRunObject[] {
    const unread = this.found.flatMap(({ said }) =>
      said.unread === undefined ? [] : [{ ...this.about(said), unread: said.unread }],
    );
    if (this.run) return [...this.run, ...unread];
    const left = this.found.flatMap((found): MaskingHistoryRunObject[] => {
      const naming = this.namingErased(found);
      const commented = naming.filter(({ comments }) => comments > 0).length;
      if (naming.length === 0) return [];
      return [
        {
          ...this.about(found.said),
          left: naming.length,
          ...(commented > 0 ? { commented } : {}),
        },
      ];
    });
    return [...left, ...unread];
  }
}
