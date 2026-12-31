/**
 * The names a run that anonymized left in the texts it wrote, on the sample
 * of its records a verification compares with their source
 * (`SyncRunVerifier`). The comparison leaves out every field the run
 * anonymized, which holds a pseudonym: a text that kept "Isaure" in front of
 * a made-up last name was one of those, and nothing read it.
 *
 * Each text is read beside the one it was written from, for the names the run
 * looked for: the record's own, and those of the people it points at, read in
 * the source as the run read them (`PeopleAMaskingLeft`). A full name still
 * there, a last or a first name alone where the run replaces one, or half a
 * full name is one left; words that may be a name or a sentence's are for
 * someone to read.
 *
 * Of an object whose two names the run did not both anonymize, a name it
 * matches records on among them, nobody is looked for: their texts say what
 * their record does.
 *
 * It keeps no name: what it says is fields, counts and codes.
 */

import type { MaskingPeopleNotRead, SyncNamesLeft } from '@sandforge/shared';

import { byIdReadsOf } from '../dataops/archivedActivities.js';
import { lengthsOf } from '../dataops/namesCutShort.js';
import { PeopleAMaskingLeft } from '../dataops/peopleAMaskingLeft.js';
import { PEOPLE_OBJECTS } from '../dataops/peoplePointedAt.js';
import { mayBeAnId } from '../dataops/runNames.js';
import type { SourceOrg } from '../forge/RunVerifier.js';

type Row = Readonly<Record<string, unknown>>;

/** The two names of a person, by their fields. */
const ITS_NAMES = ['FirstName', 'LastName'];

/** What a run did of an object, as far as its texts are read for names. */
export interface TextsOfAnObject {
  objectApiName: string;
  /** The object as the source describes it. */
  described: unknown;
  /** The fields the run anonymized or redacted there, by the target's names. */
  anonymized: readonly string[];
  /** Those of them that hold a text, by the target's names. */
  texts: readonly string[];
}

/** A record of the sample, by the target's field names but for `read`. */
export interface RecordOfTheRun {
  /** The record it was written from, as the source holds it. */
  read: Row;
  /** The values it was written from, before the run anonymized them. */
  sent: Row;
  /** What the target holds. */
  now: Row;
}

/** What the texts of an object still hold: absent for nothing. */
export interface NamesInItsTexts {
  /** The texts a name was left in. */
  namesLeft?: SyncNamesLeft[];
  /** The texts that hold words that may be a name. */
  namesToRead?: SyncNamesLeft[];
}

/** The names a run left in its texts: see the module's comment. */
export class NamesASyncLeft {
  private readonly people: PeopleAMaskingLeft;

  /**
   * @param anonymized - Per object the run wrote, the fields it anonymized.
   */
  constructor(source: SourceOrg, anonymized: Readonly<Record<string, readonly string[]>>) {
    this.people = new PeopleAMaskingLeft({
      describe: (objectApiName) => source.describe(objectApiName),
      query: (soql) => source.query(soql),
      byId: (objectApiName) => byIdReadsOf(source, objectApiName),
      hasRoom: () => true,
      onBound: () => undefined,
      stopped: () => false,
    });
    for (const [objectApiName, fields] of Object.entries(anonymized)) {
      if (!isNamedAnew(objectApiName, fields)) this.people.keptAsRead(objectApiName);
    }
  }

  /** What the texts of an object's records of the sample still hold. */
  async leftIn(
    { objectApiName, described, anonymized, texts }: TextsOfAnObject,
    records: readonly RecordOfTheRun[],
  ): Promise<NamesInItsTexts> {
    if (texts.length === 0 || records.length === 0) return {};
    const isNamed = isNamedAnew(objectApiName, anonymized);
    this.people.namedByTheirName(objectApiName, described);
    for (const { read, sent, now } of records) {
      if (isNamed) this.people.took(objectApiName, { ...sent, Id: read.Id }, now, anonymized);
    }
    await this.people.readFor(
      objectApiName,
      described,
      records.map(({ read }) => read),
    );
    const lengths = lengthsOf(described);
    const left = new Map<string, number>();
    const toRead = new Map<string, number>();
    for (const { read, sent, now } of records) {
      // Whom it is about by the source's ids, and its own names as they are now.
      const record = {
        ...Object.fromEntries(Object.entries(read).filter(([, value]) => mayBeAnId(value))),
        ...Object.fromEntries(ITS_NAMES.map((name) => [name, now[name]])),
      };
      for (const field of texts) {
        const text = now[field];
        const found =
          typeof text === 'string'
            ? this.people.leftIn(text, record, sent[field], lengths.get(field.toLowerCase()))
            : undefined;
        if (!found) continue;
        const counts = found === 'name' ? left : toRead;
        counts.set(field, (counts.get(field) ?? 0) + 1);
      }
    }
    const said = (counts: ReadonlyMap<string, number>): SyncNamesLeft[] =>
      [...counts].map(([field, held]) => ({ field, records: held }));
    return {
      ...(left.size > 0 ? { namesLeft: said(left) } : {}),
      ...(toRead.size > 0 ? { namesToRead: said(toRead) } : {}),
    };
  }

  /** Those whose name the source did not give, by their object; nothing where it gave every one. */
  notRead(): { peopleNotRead?: MaskingPeopleNotRead[] } {
    return this.people.notRead();
  }
}

/** Whether the run gave the people of an object, where its records are people, two names of its own. */
function isNamedAnew(objectApiName: string, anonymized: readonly string[]): boolean {
  if (!PEOPLE_OBJECTS.includes(objectApiName)) return true;
  const has = new Set(anonymized.map((field) => field.toLowerCase()));
  return ITS_NAMES.every((name) => has.has(name.toLowerCase()));
}
