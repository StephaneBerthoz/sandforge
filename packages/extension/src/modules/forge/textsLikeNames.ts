/**
 * The texts of a run's objects whose values read as the first and last name of
 * a person, "Marie Dupont", in a field no rule replaces: a contact typed in
 * `Referred_By__c`. A run that anonymizes everything replaces there the names of
 * the people it copies or its records point at, and leaves those of anyone else;
 * the mode `standard` leaves both. Nothing said which fields to look at, so Review reads the last
 * records of each object and counts, field by field, the values that read so.
 *
 * It says what a value looks like, not what it is: a town, a product or a
 * company of two words is counted too, where no word of it is one a team
 * writes in any text, "Customer Service". What comes back is counts, with the
 * names of the objects and of their fields: no value read leaves here.
 */

import type { ForgeTextsLikeNames } from '@sandforge/shared';
import { PII_SAMPLE_SIZE } from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  bothAreWords,
  isAThingAsWell,
  isAVerbToo,
  isAWordInLowerCase,
  maySayTheVerb,
} from '../dataops/commonWordNames.js';
import { isAWordOfWork, shortNameOf } from '../dataops/companyShortNames.js';
import {
  everythingKindOf,
  type EveryPersonalFieldKind,
  fieldsBeside,
} from '../dataops/everyPersonalField.js';
import { readSample } from '../dataops/PersonalDataInventory.js';
import type { OrgSession } from '../dataops/RecordRemoval.js';
import { isPlaceholder } from '../dataops/textRedaction.js';
import type { FieldDescribe, ObjectDescribe } from './GraphDiscoveryService.js';
import { CONCURRENT_DESCRIBE_LIMIT } from './orgConcurrency.js';

/** What the read needs of the source org. */
export interface TextsLikeNamesDeps {
  /** The object's describe, as discovery reads it (cached by the session). */
  describeObject: (
    orgId: string,
    objectApiName: string,
    signal?: AbortSignal,
  ) => Promise<Pick<ObjectDescribe, 'fields'>>;
  /** One page of a query of the org. */
  queryRows: (orgId: string, soql: string) => ReturnType<OrgSession['query']>;
}

/** The most objects one read takes: a query each, and one more past a hundred texts. */
export const TEXTS_LIKE_NAMES_OBJECTS = 100;

/** When a read starts no more objects: those left are named, not read. */
export const TEXTS_LIKE_NAMES_WITHIN_MS = 40_000;

/** The longest text read: past it, a field holds sentences. */
const LONGEST_FIELD = 255;

/** What a field of an address, a company, a website or a birthdate is told as already. */
const TOLD_OTHERWISE: ReadonlySet<EveryPersonalFieldKind | undefined> =
  new Set<EveryPersonalFieldKind>([
    'address',
    'company_name',
    'company_identifier',
    'website',
    'birthdate',
  ]);

/** The words between a first and a last name written without a capital: "Ana de la Cruz". */
const PARTICLES: ReadonlySet<string> = new Set(
  'de du des la le les di da do dos das del della van von der den ter ten zu bin ben al el y e'.split(
    ' ',
  ),
);

/** Of these, those a last name begins with where it is written first: "van Dyke, Mark"; "Le Petit Paris" is a place. */
const LEADING: ReadonlySet<string> = new Set(
  'de du des di da do dos das del della van von der den ter ten zu bin ben'.split(' '),
);

/** A word of a name: a capital, then letters, a hyphen or an apostrophe between two of them; or an initial. */
const NAME_WORD =
  /^(?:\p{Lu}\p{M}*\.|\p{Lu}\p{M}*(?:['\u2019]?[\p{L}\p{M}]+)(?:[-'\u2019][\p{L}\p{M}]+)*)$/u;

/** A name written in Chinese characters, its two parts apart. */
const IN_CHARACTERS =
  /^\p{Script=Han}{1,3}[ \u3000][\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{1,4}$/u;

/** The most characters and words of a name. */
const LONGEST_NAME = 60;
const MOST_WORDS = 5;

/**
 * Whether a first name says that the word of work beside it is a last name:
 * "Will Price", "Mark Best". "Grant Request" and "May Sales" are of work.
 */
function saysALastName(first: string, word: string): boolean {
  if (first === 'will') return true;
  return isAVerbToo(first) && !maySayTheVerb(first, word) && !bothAreWords(first, word);
}

/**
 * Whether a value, whole, reads as the first and last name of a person: two
 * words or more, each with its capital but the small ones of a last name,
 * "Hope de la Tour", "van Dyke, Mark", "HOPE DE LA TOUR", none of which any
 * text of a team says.
 */
export function readsAsAFullName(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const text = value.trim().normalize('NFC');
  if (text.length > LONGEST_NAME || isPlaceholder(text)) return false;
  if (IN_CHARACTERS.test(text)) return true;
  const words = text.split(/,?\s+/u);
  if (words.length < 2 || words.length > MOST_WORDS) return false;
  const starts = LEADING.has(words[0]) ? words.findIndex((word) => !PARTICLES.has(word)) : 0;
  // In a text in capitals, the small words have theirs.
  const inCapitals = text === text.toUpperCase();
  const own = words.slice(Math.max(0, starts)).filter((word, at, rest) => {
    if (at === 0 || at === rest.length - 1) return true;
    return !PARTICLES.has(inCapitals ? word.toLowerCase() : word);
  });
  if (own.length < 2 || !own.every((word) => NAME_WORD.test(word))) return false;
  if (own.every((word) => word.endsWith('.')) || shortNameOf(text) !== undefined) return false;
  const plain = own.map((word) => word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase());
  return !plain.some((word) => {
    // "Bill", "Mark" and "Rose" are first names before they are words.
    if (!isAWordOfWork(word) || isAWordInLowerCase(word) || isAThingAsWell(word)) return false;
    return !plain.some((first) => first !== word && saysALastName(first, word));
  });
}

/** The texts of an object that may name someone: of one line, written by people, told as nothing else. */
function textsToRead(objectApiName: string, fields: readonly FieldDescribe[]): FieldDescribe[] {
  const beside = fieldsBeside(objectApiName, fields);
  return fields.filter((field) => {
    if (field.createable === false) return false;
    const type = field.type.toLowerCase();
    const oneLine = ['string', 'combobox', 'encryptedstring'].includes(type);
    if (!oneLine && !(type === 'textarea' && (field.length ?? Infinity) <= LONGEST_FIELD)) {
      return false;
    }
    return !TOLD_OTHERWISE.has(everythingKindOf(objectApiName, field, beside));
  });
}

/**
 * Read, of each object of a run, the last records of the source by Id, and
 * count per field the values that read as a full name. An object the org
 * refuses is said with its answer, and one past the most a read takes, or its
 * time, is named: the others are read all the same.
 *
 * @param deps - The source org's reads.
 * @param sourceOrgId - The source org.
 * @param objectApiNames - The objects the run writes, those to read first at the head.
 * @param signal - Stops the reads still to start.
 * @param withinMs - Past it, starts no more objects.
 */
export async function readTextsLikeNames(
  deps: TextsLikeNamesDeps,
  sourceOrgId: string,
  objectApiNames: readonly string[],
  signal?: AbortSignal,
  withinMs = TEXTS_LIKE_NAMES_WITHIN_MS,
): Promise<ForgeTextsLikeNames> {
  const until = Date.now() + withinMs;
  const objects = [...new Set(objectApiNames)];
  const result: ForgeTextsLikeNames = {
    rowsMost: PII_SAMPLE_SIZE,
    objects: [],
    requests: 0,
    refused: [],
    notRead: objects.slice(TEXTS_LIKE_NAMES_OBJECTS),
  };
  const counted: Pick<OrgSession, 'query'> = {
    query: (soql) => {
      result.requests += 1;
      return deps.queryRows(sourceOrgId, soql);
    },
  };
  const read = async (objectApiName: string): Promise<void> => {
    try {
      const { fields } = await deps.describeObject(sourceOrgId, objectApiName, signal);
      const texts = textsToRead(objectApiName, fields);
      if (texts.length === 0) {
        result.objects.push({ objectApiName, rows: 0, fields: [] });
        return;
      }
      const rows = await readSample(counted, objectApiName, texts);
      result.objects.push({
        objectApiName,
        rows: rows.length,
        fields: texts
          .map(({ name }) => ({
            fieldApiName: name,
            count: rows.filter((row) => readsAsAFullName(row[name])).length,
          }))
          .filter(({ count }) => count > 0),
      });
    } catch (err: unknown) {
      result.refused.push({ objectApiName, message: extractErrorMessage(err) });
    }
  };
  const taken = objects.slice(0, TEXTS_LIKE_NAMES_OBJECTS);
  for (let at = 0; at < taken.length; at += CONCURRENT_DESCRIBE_LIMIT) {
    if (signal?.aborted === true || Date.now() >= until) {
      result.notRead.unshift(...taken.slice(at));
      break;
    }
    await Promise.all(taken.slice(at, at + CONCURRENT_DESCRIBE_LIMIT).map(read));
  }
  return result;
}
