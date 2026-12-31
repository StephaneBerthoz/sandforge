/**
 * The personal data of the rows a Sync run writes, anonymized before they go:
 * in the mode `everything` (`sandforge.anonymization.mode`,
 * `--anonymize-everything`), or when the configuration says so
 * (`SyncConfig.anonymize`).
 *
 * Sync used to copy every personal field as the source held it, and in the
 * mode `everything` only said so: run after run, often from a sandbox copied
 * from production into a developer's, each run put real names, addresses and
 * birthdates in the target, and the target's field history kept them.
 *
 * Which fields: Forge's choice in the mode `everything` (`personalFieldsOfMode`)
 * — those the personal data detector names, the names of people and
 * companies, every part of an address, the birthdates, the long texts and the
 * checkboxes that say something of a person —
 * and the fields the source org classifies in Setup, carried to the target
 * field their mapping writes. Read on the target's describe of the object, by
 * the names the rows hold once mapped. The field the write matches on is left
 * as read: an upsert by an email held as an External ID would no longer find
 * the copy an earlier run wrote, and would write a second one.
 *
 * With what: the HMAC generators of the Frozen dataset
 * (`DeterministicPseudonymizer`), keyed by the salt Frozen keeps. The same
 * value gets the same pseudonym on every object and every run: an email held
 * by a lead and by a contact is one address in the target, a record written
 * again by a later run keeps the pseudonyms it had, and a bidirectional run,
 * which compares the source's rows with the target's, finds no conflict in a
 * field nobody changed. Determinism saves no write: a full run writes every
 * record it reads, and a delta run reads by its watermark, never by value.
 *
 * - an email address: `user-…@example.invalid`, a phone number: one nobody has,
 *   its own among a hundred billion (`numbersOfNoOne`); the contact point stage
 *   then leaves both as they are (`syncContactPoints`);
 * - a first name, a last name, a company: one made up for it alone, among
 *   billions (`madeUpNames`), so that two people stay two;
 * - a postal code: its first two characters, the rest zeroed; coordinates:
 *   rounded to one decimal; the street, the city, the state and the country:
 *   emptied, as a birthdate, a website and a company's numbers are — made up
 *   where the target requires the field (`madeUpWhereRequired`);
 * - a long text: redacted where it stands (`redactText`), the emails, numbers
 *   and identifiers it holds replaced, and the values of the row's other
 *   fields replaced by what the run writes there; then held to the target
 *   field's length, cut at a word, never within an address or a token;
 * - any other text the detector or the classification names: each digit and
 *   letter redrawn, the shape kept; a date: shifted, as the whole dataset is;
 *   a number or a picklist: emptied, but for a person's number held as one, a
 *   mobile or a social security number: another made up (`personalNumber`);
 * - a checkbox that says something of a person, by its name, its label or the
 *   classification: unticked, but one that says what the person chose, an
 *   opt-out or a consent, which stays as read, and is said: unticked, the copy
 *   would say they chose otherwise (`personalCheckboxes`);
 * - a short text no rule names (`shortTextsOf`): what proves to be personal
 *   data in it replaced where it stands, an address, an IBAN, a card or a
 *   social security number whose check holds, a phone number after its
 *   country code, in a country's groups or after a word that says phone, the
 *   row's name, email or phone, a first or a middle name
 *   beside another of its names, alone in the field, or with a capital where
 *   it is no common word (`redactShortText`); any other code or number stays.
 *   Never one this configuration matches on, the target holds unique or as
 *   an External ID, or a constant mapping writes: the first three are read all
 *   the same, and named when they hold what the others have replaced
 *   (`keysAsRead`). A name an upsert may match on (`idLookup`), an
 *   opportunity's, is read as the others when this one does not;
 * - in every text, the first and last name together of the people of the
 *   configuration's other records, the last name after a title, "Mme
 *   Dupont", the first or the last name alone of those the row points at, and
 *   the companies it is tied to, by the pseudonyms their own
 *   records take (`SyncNames`).
 *
 * Nothing is written to the source: Sync writes the target only, and the
 * direction `target_to_source` is refused before any run.
 */

import { createHmac } from 'node:crypto';

import { syncMatchKeyOf } from '@sandforge/shared';
import type {
  FieldMapping,
  NumberRoom,
  PiiClassification,
  RunAnonymizationMode,
  SyncAnonymizationReport,
  SyncConfig,
  SyncObjectConfig,
  SyncRewrittenObject,
  SyncSaltSource,
} from '@sandforge/shared';
import { halfOfAName } from '../../core/precheck/fieldsReadTogether.js';
import { TextsCutShort, textsCutLines } from '../dataops/textsCut.js';
import { PIIDetector, personalFieldsByApiName } from '../../core/precheck/PIIDetector.js';
import type { ToolingRead } from '../../core/precheck/fieldDefinitions.js';
import {
  readOrgClassification,
  refusedAll,
  type OrgClassificationRead,
} from '../../core/precheck/readOrgClassification.js';
import {
  unreadClassificationsOf,
  unreadGoesAsReadWords,
  type UnreadClassification,
} from '../../core/precheck/unreadClassification.js';
import { withinField } from '../../core/common/contactPointLists.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { atOnce, type RecordByRecord } from '../../core/common/recordByRecord.js';
import { namesAPostalCode } from '../dataops/addressWords.js';
import {
  everythingEmpties,
  everythingKindOf,
  isPersonalNumber,
  isTypedByASender,
  LISTED_ADDRESS_PART,
  namesSomeoneWhole,
  personalFieldsOfMode,
  shortTextsOf,
  NAMED_BY_A_RULE,
} from '../dataops/everyPersonalField.js';
import { hiddenNamesOf } from '../dataops/hiddenNames.js';
import {
  choicesLeftLine,
  isCheckbox,
  personalCheckboxesOf,
} from '../dataops/personalCheckboxes.js';
import { peopleByTheirFieldsLine } from '../dataops/personObjects.js';
import { takesOf, type FieldTakes } from '../dataops/fieldTakes.js';
import { numberAsTyped } from '../dataops/madeUpNumbers.js';
import { halvesHeldBy, personNamePartsOf } from '../dataops/personNameParts.js';
import { madeUpWhereRequired } from '../dataops/requiredValues.js';
import { nameOfTheirRecord } from '../dataops/senderNames.js';
import type { ValuesApart } from '../dataops/valuesApart.js';
import { isFirstNameField } from '../dataops/firstNameFields.js';
import { redactShortText } from '../dataops/shortTextRedaction.js';
import { redactText, type KnownValue, type NamesAround } from '../dataops/textRedaction.js';
import { namesInTextsLines } from '../dataops/namesInTexts.js';
import { ForgeAnonymizer } from '../forge/ForgeAnonymizer.js';
import { numberRoomOf } from '../forge/describeBounds.js';
import {
  PicklistChangeTally,
  describePicklistChange,
  type PicklistChange,
} from '../forge/stages/RecordTypePicklists.js';
import {
  DeterministicPseudonymizer,
  type PseudonymGenerator,
} from '../frozendataset/DeterministicPseudonymizer.js';
import {
  newFrozenSalt,
  type FrozenSalt,
  type FrozenSaltKeeper,
} from '../frozendataset/FrozenSalt.js';
import { MOVES_ITS_SOURCE, fieldReadFor, notSentAsRead, sentFromSource } from './FieldMapping.js';
import { keysAsReadLines, type KeysToLeave } from './keysAsRead.js';
import type { FieldsNotAsRead } from './notAsRead.js';
import { SyncNames, type SyncNamesSource } from './syncNames.js';
import { targetKeyOf } from './SyncSimulation.js';
import { withFieldsOfItsQuery, type TargetWriteFields } from './targetWriteFields.js';
import { textsThatMaySayAName } from './textsLeftOut.js';

/**
 * Whether a run of the configuration anonymizes: as it says, or, when it says
 * nothing, in the mode `everything` alone.
 *
 * @param mode - The run's mode; absent, `standard`.
 */
export function syncAnonymizes(
  config: Pick<SyncConfig, 'anonymize'>,
  mode: RunAnonymizationMode | undefined,
): boolean {
  return config.anonymize ?? mode === 'everything';
}

/**
 * What the write of an object finds its record by: the External ID of an
 * upsert, the fields of a key, `Id` in any other. An External ID named beside
 * an insert, which looks for no record, or an update, which goes by id, finds
 * nothing: left as read, a name that field holds was copied for no reason.
 */
export function syncMatchedOn(objectConfig: SyncObjectConfig): string | readonly string[] {
  return syncMatchKeyOf(objectConfig) ?? targetKeyOf(objectConfig) ?? 'Id';
}

/** What a run that anonymizes needs of where it runs: the panel's, the command line's. */
export interface SyncAnonymizationDeps {
  /** The run's mode: `everything` anonymizes a configuration that says nothing. */
  mode: RunAnonymizationMode;
  /**
   * The salt Frozen keeps where the run runs: the editor's secret storage,
   * `SANDFORGE_FROZEN_SALT`, a `--salt-file`. Nothing — or a keeper that
   * cannot keep one — and the run draws one for itself, which it says: its
   * pseudonyms are then its own, and the next run gives the same values
   * other ones.
   */
  salt?: () => Promise<FrozenSalt | undefined>;
  /** How the source org classifies the fields of some objects (`readOrgClassification`). */
  readClassification?: (objectApiNames: readonly string[]) => Promise<OrgClassificationRead>;
  /**
   * What the names of the source's people and companies are read through,
   * ahead of the first write (`SyncNames`). Absent, a text is read for those
   * of the objects written before it alone.
   */
  names?: SyncNamesSource;
}

/**
 * What a run is given where it runs: its mode, the salt Frozen keeps there —
 * the editor's secret storage, which makes one on the first run that asks, or
 * the command line's variable and file —, the source's Tooling reads, for
 * its classification, and what its names are read through.
 *
 * @param keeper - What keeps the salt; absent, the run draws one of its own.
 * @param tooling - The source org's Tooling reads; absent, the classification is not read.
 * @param names - The source's describes and queries (`syncNamesOf`); absent, no name is read ahead.
 */
export function syncAnonymizationOf(
  mode: RunAnonymizationMode,
  keeper?: FrozenSaltKeeper,
  tooling?: ToolingRead,
  names?: SyncNamesSource,
): SyncAnonymizationDeps {
  return {
    mode,
    ...(keeper ? { salt: () => keeper.forExtraction() } : {}),
    ...(tooling
      ? {
          readClassification: (objects: readonly string[]) =>
            readOrgClassification(tooling, objects),
        }
      : {}),
    ...(names ? { names } : {}),
  };
}

/** What a field's value becomes. */
export type SyncFieldTreatment =
  | { generator: PseudonymGenerator }
  /** Written empty: a birthdate, a street, a city, a state, a country, a website, a number. */
  | 'empty'
  /** A person's number held as a number: another made up in its place (`ValuesApart.personalNumber`). */
  | 'number'
  /** A checkbox that says something of a person, unticked: it is never empty. */
  | 'untick'
  /** A long text, redacted where it stands. */
  | 'redact';

/** A field an object's rows have anonymized, and how. */
export interface SyncAnonymizedField {
  name: string;
  treatment: SyncFieldTreatment;
  /** The most characters it takes, when the describe says. */
  length?: number;
  /** Its type, where the target may not leave it empty: one made up is written there. */
  requiredAs?: string;
  /**
   * What the target takes in it, where it holds each value once, no two rows
   * being given one, and where it holds a person's number, to make one up.
   */
  takes?: FieldTakes;
  /**
   * Of the whole name of a record that is someone, the fields that hold their
   * first and their last name on it: the whole takes what those two take.
   */
  halves?: { first?: string; last?: string };
}

/** Types a pseudonym of text is written in. */
const TEXT_TYPES: ReadonlySet<string> = new Set([
  'string',
  'textarea',
  'email',
  'phone',
  'url',
  'encryptedstring',
  'combobox',
]);

/** Types a date is written in. */
const DATE_TYPES: ReadonlySet<string> = new Set(['date', 'datetime']);

/** Types a number is written in. */
const NUMBER_TYPES: ReadonlySet<string> = new Set(['double', 'int', 'long', 'currency', 'percent']);

/** An address's postal code, standard or custom. */
const POSTAL_CODE =
  /PostalCode(?:__p?s)?$|(?:^|_)(?:zip|postal_?code|postcode|code_?postal)(?:_|$)/i;

/** An address's coordinates. */
const COORDINATE = /(?:Latitude|Longitude)(?:__p?[cs])?$/i;

/** What a part of an address becomes. */
function addressTreatment(name: string, type: string): SyncFieldTreatment {
  if (COORDINATE.test(name) && NUMBER_TYPES.has(type)) return { generator: 'geoRound1' };
  const postal =
    namesAPostalCode(name) || (POSTAL_CODE.test(name) && !LISTED_ADDRESS_PART.test(name));
  if (postal && TEXT_TYPES.has(type)) {
    return { generator: 'postalCodeGeneralize' };
  }
  return 'empty';
}

/**
 * The words that say a field holds the first name of someone else than the
 * record's person, `Spouse_First_Name__c`, read to draw its pseudonym alone: a
 * short text still has such a name taken out where it stands by itself
 * (`isFirstNameField`).
 */
const WHOSE_FIRST_NAME: ReadonlySet<string> = new Set(['spouse']);

/** Puts a field in its category, as a Forge run's anonymization does: made once, when first asked. */
let categories: ForgeAnonymizer | undefined;

/**
 * What a field's value becomes, by what the mode `everything` says of it
 * (`everythingKindOf`), else by its category, as Forge puts a field in one
 * (`ForgeAnonymizer.categorizeField`), the org's classification among what
 * decides it, and by its type.
 *
 * @param classification - The class the source org's classification gives it.
 * @param isTheirWholeName - Whether it is the whole name of a record that is
 *   someone (`personNamePartsOf`): the pseudonyms of its two names then.
 */
export function syncTreatmentOf(
  objectApiName: string,
  field: { name: string; type?: string; compoundFieldName?: string } & NumberRoom,
  classification?: PiiClassification,
  isTheirWholeName = false,
): SyncFieldTreatment {
  const type = (field.type ?? 'string').toLowerCase();
  if (isCheckbox({ type })) return 'untick';
  const { name, compoundFieldName } = field;
  const room = numberRoomOf({ ...field, type });
  const kind = everythingKindOf(
    objectApiName,
    { name, type, compoundFieldName, ...room },
    NAMED_BY_A_RULE,
  );
  if (isPersonalNumber(kind)) return 'number';
  if (everythingEmpties(kind, name)) return 'empty';
  if (kind === 'free_text') return 'redact';
  if (kind === 'email') return { generator: 'email' };
  const category =
    kind === undefined
      ? (categories ??= new ForgeAnonymizer()).categorizeField(field.name, type, classification)
      : undefined;
  if (kind === 'address' || category === 'address') return addressTreatment(field.name, type);
  if (DATE_TYPES.has(type)) return { generator: 'dateShift' };
  if (!TEXT_TYPES.has(type)) return 'empty';
  if (kind === 'company_name') return { generator: 'companyName' };
  if (isTheirWholeName) return { generator: 'fullName' };
  if (kind === 'person_name' || category === 'name') {
    // A first name where the field's name says one, so that a value takes one
    // pseudonym whatever its field: "first" alone drew a first name for a
    // first applicant's last name, and a last name for a prénom.
    const first =
      isFirstNameField(field.name, WHOSE_FIRST_NAME) || halfOfAName(field.name) === 'first';
    return { generator: first ? 'firstName' : 'lastName' };
  }
  if (category === 'email') return { generator: 'email' };
  if (category === 'phone') return { generator: 'phoneE164' };
  return { generator: 'contractNumber' };
}

/**
 * The target fields a mapping writes a constant into: the value is the
 * configuration's own, not the source's, and stays as it is.
 */
function constantTargets(mappings: readonly FieldMapping[]): string[] {
  return mappings.filter((m) => m.type === 'constant').map((m) => m.targetField);
}

/**
 * The fields of the target the source org's classification reaches, by the
 * target's name in lower case: a classified field goes under its own name
 * unless a mapping takes it elsewhere, or excludes it.
 *
 * @param classified - The classified fields of the source object, by API name in lower case.
 */
export function classifiedTargetsOf(
  objectConfig: Pick<SyncObjectConfig, 'fieldMappings' | 'excludedFields'>,
  classified: ReadonlyMap<string, PiiClassification>,
): Map<string, PiiClassification> {
  const targets = new Map<string, PiiClassification>();
  const moved = notSentAsRead(objectConfig.fieldMappings, objectConfig.excludedFields);
  for (const [name, classification] of classified) {
    if (!moved.has(name)) targets.set(name, classification);
  }
  for (const mapping of objectConfig.fieldMappings) {
    if (!MOVES_ITS_SOURCE.has(mapping.type)) continue;
    const classification = classified.get(mapping.sourceField.toLowerCase());
    if (classification !== undefined)
      targets.set(mapping.targetField.toLowerCase(), classification);
  }
  return targets;
}

/** A short text left as read, and why: see `SyncObjectAnonymization.keyTexts`. */
export interface SyncKeyText extends SyncAnonymizedField {
  /**
   * What finds records by it: this configuration, which matches on it, an
   * earlier run of it, or whatever load goes by the target's keys, an External
   * ID or a field it holds unique.
   */
  by: 'configuration' | 'earlierRun' | 'target';
  /** Whether it is an External ID, a code most often: no record is read for the names it may hold. */
  externalId?: true;
}

/** The personal fields of one object the rows have anonymized, and its match fields when personal. */
export interface SyncObjectAnonymization {
  fields: SyncAnonymizedField[];
  /**
   * The fields the write matches on that are personal, left as read: its
   * External ID, or the fields of its key (`SyncObjectConfig.matchKey`).
   */
  matchedAsRead?: string[];
  /**
   * The other personal fields the target holds unique, left as read: keys a
   * write may match on, which the detector does not name by the words of
   * their API name, a name in another language than English or a French
   * social security number (`FieldDescribe.unique`), and a whole name.
   */
  keysAsRead?: string[];
  /**
   * The short texts no rule names, read for the personal data they hold and
   * redacted where they stand (`shortTextsOf`, `redactShortText`): never one
   * the write matches on, the target holds unique or as an External ID, or a
   * constant mapping writes.
   */
  texts?: SyncAnonymizedField[];
  /**
   * The other short texts no rule names, left as read since a write finds
   * records by them: read all the same, and named when they hold something
   * the run replaces in the others (`SyncRunAnonymizer.report`).
   */
  keyTexts?: SyncKeyText[];
  /** The External IDs among `fields`: their values change as any other's, and are said. */
  externalIds?: string[];
  /** The checkboxes that say what a person chose, an opt-out or a consent, written as read. */
  optOuts?: string[];
}

/**
 * What a run says of its anonymization, the short texts besides
 * (`SyncObjectAnonymization.texts`): per object, the short texts read for
 * the personal data they hold, by name.
 */
export type SyncAnonymizationReportWithTexts = SyncAnonymizationReport & {
  shortTexts?: Record<string, string[]>;
};

/**
 * Per object, every field a run's anonymization wrote a value of its own in:
 * the fields it anonymized and the short texts it redacted (`shortTexts`),
 * each once. What a verification of the run leaves out of its comparison
 * with the source: a short text redacted was read as one the target's
 * automation rewrote.
 *
 * @param report - The run's report, as its summary or its history entry keeps it.
 */
export function rewrittenFieldsOf(
  report: { fields?: Record<string, string[]>; shortTexts?: unknown } | undefined,
): Record<string, string[]> | undefined {
  if (!report) return undefined;
  const rewritten: Record<string, string[]> = {};
  const texts = report.shortTexts;
  const shortTexts =
    texts !== null && typeof texts === 'object' ? (texts as Record<string, unknown>) : {};
  for (const [object, names] of [
    ...Object.entries(report.fields ?? {}),
    ...Object.entries(shortTexts),
  ]) {
    if (!Array.isArray(names)) continue;
    const strings = names.filter((name): name is string => typeof name === 'string');
    rewritten[object] = [...new Set([...(rewritten[object] ?? []), ...strings])];
  }
  return rewritten;
}

/**
 * Per object, the short texts a run read for the personal data they hold
 * (`shortTexts`), none of them a field it anonymized: what a verification of
 * the run leaves out of its comparison beside those fields, and says apart.
 *
 * @param report - The run's report, as its summary or its history entry keeps it.
 * @returns Nothing when the run read none.
 */
export function shortTextsReadOf(
  report: { fields?: Record<string, string[]>; shortTexts?: unknown } | undefined,
): Record<string, string[]> | undefined {
  const texts = report?.shortTexts;
  if (texts === null || typeof texts !== 'object') return undefined;
  const read: Record<string, string[]> = {};
  for (const [object, names] of Object.entries(texts as Record<string, unknown>)) {
    if (!Array.isArray(names)) continue;
    const listed: unknown = report?.fields?.[object];
    const anonymized = new Set(Array.isArray(listed) ? listed : []);
    const apart = names.filter(
      (name): name is string => typeof name === 'string' && !anonymized.has(name),
    );
    if (apart.length > 0) read[object] = apart;
  }
  return Object.keys(read).length > 0 ? read : undefined;
}

/**
 * A verification's comparison with the short texts it left out said apart
 * from the fields the run anonymized: the verifier is handed both to leave
 * out (`rewrittenFieldsOf`), and named both "field(s) the run anonymized" —
 * two pseudonyms and two titles written as read made four. Each object's
 * `anonymized` keeps the fields, its `shortTexts` the short texts.
 *
 * @param shortTexts - Per object, the short texts the run read (`shortTextsReadOf`).
 * @returns The verification itself when the run read none.
 */
export function withShortTextsApart<V extends { rewritten: SyncRewrittenObject[] }>(
  verification: V,
  shortTexts: Readonly<Record<string, readonly string[]>> | undefined,
): V {
  if (!shortTexts) return verification;
  return {
    ...verification,
    rewritten: verification.rewritten.map((object) => {
      const texts = new Set(shortTexts[object.objectApiName] ?? []);
      const leftOut = object.anonymized ?? [];
      const apart = leftOut.filter((name) => texts.has(name));
      if (apart.length === 0) return object;
      const fields = leftOut.filter((name) => !texts.has(name));
      const said: SyncRewrittenObject = { ...object, anonymized: fields, shortTexts: apart };
      if (fields.length === 0) delete said.anonymized;
      return said;
    }),
  };
}

/** What the anonymization of an object reads of the target's describe. */
type AnonymizedTarget = Pick<TargetWriteFields, 'creatable' | 'fields' | 'externalIds'>;

/** Names the detector gives the fields, as Forge's discovery reads them: made once, when first asked. */
let detector: PIIDetector | undefined;

/**
 * The fields of one object the rows of a run have anonymized: of the fields
 * the target lets the write carry, but the lookups, those the mode
 * `everything` names personal and those the source org classifies — but the
 * field the write matches on, the unique fields only a key's reading leaves
 * (`keysAsRead`), and the fields a constant mapping writes.
 *
 * @param target - The target's describe of the object.
 * @param classified - The target fields the source's classification reaches (`classifiedTargetsOf`).
 * @param matchField - The field the write matches on, or the fields of its key.
 * @param matchedBefore - In lower case, those an earlier run of the
 *   configuration matched on (`EarlierKeys.matchedBefore`): a text no rule
 *   names among them is left as read still.
 */
export function syncAnonymizedFieldsOf(
  objectConfig: Pick<SyncObjectConfig, 'objectApiName' | 'fieldMappings'>,
  target: AnonymizedTarget,
  classified: ReadonlyMap<string, PiiClassification>,
  matchField: string | readonly string[],
  matchedBefore: ReadonlySet<string> = new Set(),
): SyncObjectAnonymization {
  const matched = new Set(
    (typeof matchField === 'string' ? [matchField] : matchField).map((f) => f.toLowerCase()),
  );
  const objectApiName = objectConfig.objectApiName;
  const kept = new Set(constantTargets(objectConfig.fieldMappings).map((n) => n.toLowerCase()));
  const written = (target.fields ?? []).filter(
    (field) =>
      target.creatable.has(field.name) &&
      !field.isReference &&
      field.name !== 'Id' &&
      field.type !== 'id',
  );
  const checkboxes = personalCheckboxesOf(
    objectApiName,
    written.map((field) => ({ ...field, type: field.type ?? '' })),
    new Map(
      [...classified].map(([name, of]) => [name, { classification: { classification: of } }]),
    ),
  ).filter(({ field }) => !kept.has(field.name.toLowerCase()));
  const unticked = new Set(checkboxes.filter((c) => !c.optOut).map((c) => c.field.name));
  const candidates = written.filter(
    (field) => field.type !== 'boolean' || unticked.has(field.name),
  );
  const detect = (fields: ReadonlyArray<{ name: string; type: string }>): string[] =>
    personalFieldsByApiName((detector ??= new PIIDetector()), fields);
  const typed = candidates.map((field) => ({ ...field, type: field.type ?? 'string' }));
  const isKey = (field: { unique?: boolean }): boolean => field.unique === true;
  // A whole name the target holds unique: written as read, as a key is, and
  // said; one the org classifies is redrawn letter by letter, as it was.
  const wholeNameKeys = new Set(
    typed
      .filter((field) => isKey(field) && namesSomeoneWhole(objectApiName, field.name, typed))
      .map((field) => field.name.toLowerCase()),
  );
  const named = new Set(
    personalFieldsOfMode(detect, objectApiName, typed, 'everything')
      .map((name) => name.toLowerCase())
      .filter((name) => !wholeNameKeys.has(name)),
  );
  for (const name of classified.keys()) named.add(name);
  // The keys of the target the detector would name were they none: written
  // as read, and said, rather than copied unsaid.
  const keys = new Set(
    [
      ...detect(typed.filter(isKey).map(({ name, type }) => ({ name, type }))).map((name) =>
        name.toLowerCase(),
      ),
      ...wholeNameKeys,
    ].filter((name) => !named.has(name)),
  );
  const result: SyncObjectAnonymization = { fields: [] };
  const optOuts = checkboxes.filter((c) => c.optOut).map((c) => c.field.name);
  if (optOuts.length > 0) result.optOuts = optOuts;
  // The short texts no rule names, by the type the target gives them: one
  // it gives none is no text the run can tell.
  const ofOneLine = candidates.map((field) => ({ ...field, type: field.type ?? '' }));
  const byRule = [...named, ...keys, ...kept];
  const texts = shortTextsOf(
    objectApiName,
    ofOneLine,
    byRule,
    // What this configuration matches on, or did in an earlier run, and the
    // External IDs, which the describe's fields do not mark: keys a load finds
    // its records by. Not every field an upsert may match on (`idLookup`): an
    // opportunity's name is one, and the person it names went as read in a run
    // that never matched on it.
    [...matched, ...matchedBefore, ...(target.externalIds ?? [])],
  );
  const asText = (field: { name: string; length?: number }): SyncAnonymizedField => ({
    name: field.name,
    treatment: 'redact' as const,
    ...(field.length !== undefined ? { length: field.length } : {}),
  });
  if (texts.length > 0) result.texts = texts.map(asText);
  // Those it leaves out for what finds records by them.
  const read = new Set(texts.map(({ name }) => name));
  const keyTexts = shortTextsOf(
    objectApiName,
    ofOneLine.map((field) => ({ ...field, unique: false })),
    byRule,
  ).filter(({ name }) => !read.has(name));
  if (keyTexts.length > 0) {
    result.keyTexts = keyTexts.map((field) => {
      const key = field.name.toLowerCase();
      return {
        ...asText(field),
        by: matched.has(key) ? 'configuration' : matchedBefore.has(key) ? 'earlierRun' : 'target',
        ...(target.externalIds?.has(key) ? { externalId: true } : {}),
      };
    });
  }
  const parts = personNamePartsOf(objectApiName, typed);
  const halves = halvesHeldBy(parts);
  for (const field of candidates) {
    const key = field.name.toLowerCase();
    if ((!named.has(key) && !keys.has(key)) || kept.has(key)) continue;
    if (matched.has(key)) {
      result.matchedAsRead = [...(result.matchedAsRead ?? []), field.name];
      continue;
    }
    if (keys.has(key)) {
      result.keysAsRead = [...(result.keysAsRead ?? []), field.name];
      continue;
    }
    if (target.externalIds?.has(key))
      result.externalIds = [...(result.externalIds ?? []), field.name];
    const treatment: SyncFieldTreatment = wholeNameKeys.has(key)
      ? { generator: 'contractNumber' }
      : syncTreatmentOf(
          objectApiName,
          field,
          classified.get(key),
          parts.get(field.name) === 'wholeName',
        );
    const isWhole = typeof treatment === 'object' && treatment.generator === 'fullName';
    result.fields.push({
      name: field.name,
      treatment,
      ...(isWhole ? { halves } : {}),
      ...(field.length !== undefined ? { length: field.length } : {}),
      ...(field.nillable === false ? { requiredAs: field.type ?? 'string' } : {}),
      ...(isKey(field) || treatment === 'number' ? takesOf(field) : {}),
    });
  }
  return result;
}

/** Whether a field is the `Name` of an object whose own fields say its records are people. */
const isTheNameOfItsPeople = ({ name, treatment }: SyncAnonymizedField): boolean =>
  name === 'Name' && typeof treatment === 'object' && treatment.generator === 'fullName';

/**
 * The generators whose values a short text is read for: a name, a company,
 * an email, a phone. No part of the address: the city "Nice" took "nice to
 * meet" for the row's, and a postal code a reference's digits.
 */
const SHORT_TEXT_KNOWN: ReadonlySet<PseudonymGenerator> = new Set([
  'firstName',
  'lastName',
  'fullName',
  'companyName',
  'email',
  'phoneE164',
]);

/**
 * A pseudonym within the field's length (`withinField`). A long text is held
 * to it by its redaction, at a word (`redactText`).
 */
function fit(value: unknown, length: number | undefined): unknown {
  return typeof value === 'string' ? withinField(value, length) : value;
}

/** The generators that write a first or a last name. */
const NAMES_DRAWN: ReadonlySet<PseudonymGenerator> = new Set(['firstName', 'lastName']);

/** What keeps apart the values an object's fields may hold once each (`ValuesApart`). */
export interface SyncValuesApart {
  objectApiName: string;
  apart: Pick<ValuesApart, 'of' | 'madeUp' | 'personalNumber'>;
}

/**
 * What the run gave whoever wrote in on the record it copies of them, for the
 * name they gave: undefined for any other field, for one the target holds
 * unique, and for someone the run copies no record of. The number they gave is
 * the one it writes on their record by itself, drawn from the number alone.
 */
function asTheirRecord(
  { name, treatment, length, takes }: SyncAnonymizedField,
  held: unknown,
  names: NamesAround | undefined,
): unknown {
  if (typeof treatment === 'string' || takes?.unique === true) return undefined;
  if (!NAMES_DRAWN.has(treatment.generator)) return undefined;
  return fit(nameOfTheirRecord(name, held, names), length);
}

/**
 * What the run writes in a field for a value it holds: a long text apart,
 * which is redacted. Of a field the target holds unique, no other row's: the
 * number made up where one is required is the same for all, two writings of
 * one number are given one, and a short code is redrawn as another's now and
 * then.
 *
 * @param valueOf - What the record holds in another of its fields: the first
 *   and the last name a whole one is made of ({@link SyncAnonymizedField.halves}).
 */
function pseudonymIn(
  { name, treatment, length, requiredAs, takes, halves }: SyncAnonymizedField,
  held: unknown,
  pseudonyms: DeterministicPseudonymizer,
  digest: (input: string) => string,
  own?: SyncValuesApart,
  valueOf?: (field: string) => unknown,
): unknown {
  const once =
    own && takes
      ? {
          objectApiName: own.objectApiName,
          fieldApiName: name,
          method: 'fake' as const,
          config: {},
          takes,
        }
      : undefined;
  if (treatment === 'number') {
    const rule = { objectApiName: '', fieldApiName: name, method: 'fake' as const, config: {} };
    const apart = own?.apart ?? pseudonyms.valuesApart();
    const number = apart.personalNumber(once ?? { ...rule, ...(takes ? { takes } : {}) }, held);
    if (typeof number === 'number') return number;
  }
  /** Nothing, or what a field the target requires takes: empty, it had the whole record refused. */
  const emptied = (): unknown =>
    requiredAs === undefined
      ? null
      : ((once && own?.apart.madeUp(once, held)) ??
        madeUpWhereRequired(requiredAs, digest(String(held)), length) ??
        null);
  if (typeof treatment === 'string') return emptied();
  const half = (field: string | undefined): string | undefined => {
    const value = field === undefined ? undefined : valueOf?.(field);
    return typeof value === 'string' ? value : undefined;
  };
  const written =
    typeof held === 'string' && isTypedByASender(name) && NAMES_DRAWN.has(treatment.generator)
      ? pseudonyms.sender(held)
      : pseudonyms.pseudonymize(treatment.generator, held, length, {
          first: half(halves?.first),
          last: half(halves?.last),
        });
  // A field too short for any address made up takes none.
  if (written === '') return emptied();
  return fit(once && own ? own.apart.of(once, held, written) : written, length);
}

/**
 * Anonymize one row in place: each field of the object it holds a value in,
 * the long texts and the short texts last, with what the others were given
 * known. A field it holds no value in stays as it is.
 *
 * @param texts - The short texts no rule names (`SyncObjectAnonymization.texts`).
 * @param names - The people and the companies of the run's other records every
 *   text is read for (`SyncNames.of`).
 * @param own - What keeps apart the values of the fields the target holds unique.
 * @param keys - The short texts left as read (`SyncObjectAnonymization.keyTexts`),
 *   and what is told of each that holds something the others have replaced.
 * @param lostItsEnd - Told of each text cut to the length its field takes.
 * @returns The values it changed.
 */
export function anonymizeSyncRow(
  row: Record<string, unknown>,
  fields: readonly SyncAnonymizedField[],
  pseudonyms: DeterministicPseudonymizer,
  digest: (input: string) => string,
  texts: readonly SyncAnonymizedField[] = [],
  names?: NamesAround,
  own?: SyncValuesApart,
  keys?: { texts: readonly SyncAnonymizedField[]; holds: (field: string) => void },
  lostItsEnd?: (field: string) => void,
): number {
  const byKey = new Map(fields.map((field) => [field.name.toLowerCase(), field]));
  // Read before a name is written over: a whole one is made of what its two halves were.
  const asRead = fields.some(({ halves }) => halves !== undefined)
    ? new Map(Object.entries(row).map(([key, value]) => [key.toLowerCase(), value]))
    : undefined;
  const valueOf = (name: string): unknown => asRead?.get(name.toLowerCase());
  const known: KnownValue[] = [];
  /** What a short text is read for: the names, emails and phones the run wrote over. */
  const knownToShort: KnownValue[] = [];
  /** What the row held in the fields the run empties: a text that gives its website gave it back. */
  const addresses: KnownValue[] = [];
  const long: Array<[string, SyncAnonymizedField]> = [];
  let changed = 0;
  /** An address in a text is the one an email field is given in its place. */
  const addressOf = (address: string): string => pseudonyms.oneOf('email', address);
  /** And a number the one a phone field is, in the layout the text writes it in. */
  const numberOf = (written: string): string => pseudonyms.numberOfNoOne(written);
  for (const key of Object.keys(row)) {
    const field = byKey.get(key.toLowerCase());
    const held = row[key];
    if (!field || held === null || held === undefined || held === '') continue;
    if (field.treatment === 'redact') {
      long.push([key, field]);
      continue;
    }
    if (field.treatment === 'untick') {
      row[key] = false;
      // One read as a text, "false", as a file gives it, was not ticked either.
      if (String(held).toLowerCase() !== 'false') changed++;
      continue;
    }
    const now =
      asTheirRecord(field, held, names) ??
      pseudonymIn(field, held, pseudonyms, digest, own, valueOf);
    row[key] = now;
    // A mobile held as a number is one the row's texts may say in digits.
    const said = field.treatment === 'number' ? numberAsTyped(held) : held;
    if (typeof said === 'string') {
      const written = field.treatment === 'number' && now !== null ? String(now) : now;
      // Its field said: a short text looks for a first name otherwise.
      const value: KnownValue = {
        original: said,
        masked: typeof written === 'string' && written !== '' ? written : null,
        field: key,
      };
      known.push(value);
      if (field.treatment === 'empty') addresses.push(value);
      else if (field.treatment === 'number' || SHORT_TEXT_KNOWN.has(field.treatment.generator)) {
        knownToShort.push(value);
      }
    }
    if (now !== held) changed++;
  }
  for (const [key, field] of long) {
    const held = row[key];
    if (typeof held !== 'string') continue;
    const now = redactText(held, {
      known,
      addresses,
      digest,
      addressOf,
      numberOf,
      length: field.length,
      names,
      machines: true,
      lostItsEnd: lostItsEnd && (() => lostItsEnd(field.name)),
    });
    row[key] = now;
    if (now !== held) changed++;
  }
  const short = new Map(texts.map((field) => [field.name.toLowerCase(), field]));
  const left = new Map(keys?.texts.map((field) => [field.name.toLowerCase(), field]));
  for (const key of Object.keys(row)) {
    const field = short.get(key.toLowerCase()) ?? left.get(key.toLowerCase());
    const held = row[key];
    if (!field || typeof held !== 'string' || held === '') continue;
    const isLeft = left.has(key.toLowerCase());
    const now = redactShortText(held, {
      known: knownToShort,
      addresses,
      digest,
      addressOf,
      numberOf,
      length: field.length,
      field: field.name,
      names,
      lostItsEnd: isLeft ? undefined : lostItsEnd && (() => lostItsEnd(field.name)),
    });
    if (now === held) continue;
    if (isLeft) {
      keys?.holds(field.name);
      continue;
    }
    row[key] = now;
    changed++;
  }
  return changed;
}

/** The fields of an object the run reads as texts, long and short, in lower case. */
function textFieldsOf({ fields, texts = [] }: SyncObjectAnonymization): ReadonlySet<string> {
  return new Set(
    [...fields.filter(({ treatment }) => treatment === 'redact'), ...texts].map(({ name }) =>
      name.toLowerCase(),
    ),
  );
}

/** Per row, its texts that may say a name the source did not give the run; nothing when it gave them all. */
export type TextsUnsure = ReadonlyArray<ReadonlySet<string> | undefined> | undefined;

/**
 * The anonymization of one run, or of one simulation: its salt, read once,
 * the source's classification of every object, read once, and what each
 * object's rows had anonymized, for its result to say.
 */
export class SyncRunAnonymizer {
  private readonly pseudonyms: DeterministicPseudonymizer;
  private readonly apart: ValuesApart;
  private readonly objects = new Map<string, SyncObjectAnonymization>();
  /** By object, its unique fields left as read that its rows hold: one they do not is written by nothing. */
  private readonly keysHeld = new Map<string, string[]>();
  private values = 0;
  private readonly names: SyncNames;
  /** By object, what earlier runs of the configuration matched on: see {@link keepMatchedBefore}. */
  private matchedBefore: ReadonlyMap<string, ReadonlySet<string>> = new Map();
  /** The texts left out of the write, by object: see {@link noteTextsLeft}. */
  private readonly textsLeft = new Map<string, number>();
  /** What its rows were given in the required picklists it emptied: see {@link noteGiven}. */
  private readonly given = new PicklistChangeTally();
  /** By object and field, the records whose text left as read holds personal data. */
  private readonly heldInKeys = new Map<string, Map<string, number>>();
  /** The texts cut to the length the target's field takes. */
  private readonly cut = new TextsCutShort();
  /** By object, the fields its selection chose that no row carries: see {@link noteLeftOut}. */
  private readonly leftOut = new Map<string, ReadonlySet<string>>();

  private constructor(
    /** What its pseudonyms and fictional numbers are drawn with: a secret, said nowhere. */
    readonly salt: string,
    /** Where its salt came from. */
    readonly saltSource: SyncSaltSource,
    private readonly classification: OrgClassificationRead | undefined,
    /** The objects the run writes, in its order: those no row of which reaches it are said. */
    private readonly objectApiNames: readonly string[],
    private readonly source: SyncNamesSource | undefined,
  ) {
    this.pseudonyms = new DeterministicPseudonymizer(salt);
    this.apart = this.pseudonyms.valuesApart();
    this.names = new SyncNames((field, value, valueOf) =>
      pseudonymIn(field, value, this.pseudonyms, this.digest, undefined, valueOf),
    );
    this.digest = (input) => createHmac('sha256', salt).update(`redact|${input}`).digest('hex');
  }

  /** The objects whose classification the source was asked for and did not give, with its answer. */
  classificationRefused(): UnreadClassification[] {
    return unreadClassificationsOf(this.classification);
  }

  /** The fingerprint of its salt (12 hex characters), the only thing of it ever said. */
  get saltFingerprint(): string {
    return this.pseudonyms.saltFingerprint;
  }

  /** The key a long text's redaction draws its replacements with: the salt's. */
  private readonly digest: (input: string) => string;

  /**
   * The salt where the run runs, or one drawn for the run alone, and the
   * source's classification of the objects the run writes.
   *
   * @param deps - What the run is given; absent, a salt of its own and no classification.
   */
  static async begin(
    deps: SyncAnonymizationDeps | undefined,
    objectApiNames: readonly string[],
  ): Promise<SyncRunAnonymizer> {
    // A keeper that could not keep one is said as a salt of the run's own,
    // which anonymizes all the same.
    const kept = await (deps?.salt?.() ?? Promise.resolve(undefined)).catch(() => undefined);
    const objects = [...new Set(objectApiNames)];
    let classification: OrgClassificationRead | undefined;
    if (deps?.readClassification) {
      classification = await deps
        .readClassification(objects)
        .catch((err: unknown) => refusedAll(objects, extractErrorMessage(err)));
    }
    return kept
      ? new SyncRunAnonymizer(kept.salt, kept.source, classification, objects, deps?.names)
      : new SyncRunAnonymizer(newFrozenSalt(), 'run', classification, objects, deps?.names);
  }

  /**
   * Leave as read the texts earlier runs of the configuration matched on
   * (`EarlierKeys.matchedBefore`): said before the run's first rows.
   */
  keepMatchedBefore(fields: ReadonlyMap<string, ReadonlySet<string>>): void {
    this.matchedBefore = fields;
  }

  /** Reads the names of the run's other records, given by {@link namesOf}. */
  private readNames: (() => Promise<void>) | undefined;

  /** That read, once under way. */
  private namesRead: Promise<void> | undefined;

  /**
   * Where the names of the objects' people and companies come from, for the
   * texts of every object (`SyncNames.readAhead`): asked for by
   * {@link namesFor}.
   *
   * @param objects - The objects of the run, in its order; one it deletes the
   *   records of writes no text and no name.
   * @param describe - The target's describe of an object, as {@link anonymize} takes it.
   * @param stopped - Whether the run was cancelled.
   */
  namesOf(
    objects: readonly SyncObjectConfig[],
    describe: (objectApiName: string) => Promise<AnonymizedTarget | null>,
    stopped: () => boolean,
  ): void {
    const { source } = this;
    if (!source) return;
    const named = objects
      .filter((config) => config.operation !== 'delete')
      .map((config) => ({
        config,
        fields: async () =>
          this.choose(config, await describe(config.objectApiName), syncMatchedOn(config)).fields,
        hiddenNames: async () => {
          const shown = (await describe(config.objectApiName))?.fields;
          return shown
            ? hiddenNamesOf(
                config.objectApiName,
                shown.map(({ name }) => name),
              )
            : [];
        },
        lookups: async () =>
          ((await describe(config.objectApiName))?.fields ?? []).flatMap(
            ({ name, referenceTo = [] }) =>
              referenceTo.length > 0 ? [{ field: name, objects: referenceTo }] : [],
          ),
      }));
    this.readNames = () => this.names.readAhead(named, source, stopped);
  }

  /** Note an object the run reads part of, whose names it reads in all its rows: `SyncNames.readsPartOf`. */
  readsPartOf(objectApiName: string): void {
    this.names.readsPartOf(objectApiName);
  }

  /**
   * Read the names the texts of an object's rows are read for, before they
   * are anonymized: those of the run's objects once, with its first rows to
   * write, then those of the records these rows point at and the run did not
   * read. A delta run that finds nothing changed asks the source for none, nor
   * does one for records to delete, which write no text.
   *
   * @param target - The target's describe of the object, as {@link anonymize} takes it.
   */
  async namesFor(
    objectConfig: SyncObjectConfig,
    target: AnonymizedTarget | null | undefined,
    rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
    sources: ReadonlyArray<Readonly<Record<string, unknown>>>,
  ): Promise<void> {
    if (objectConfig.operation === 'delete' || !this.readNames) return;
    await (this.namesRead ??= this.readNames());
    const selected = this.selectionOf(objectConfig, target, syncMatchedOn(objectConfig));
    const texts = new Set(textFieldsOf(selected));
    // A name matched on is read for the people of the records it hangs from
    // too, to be named for what it holds.
    for (const text of selected.keyTexts ?? []) {
      if (text.by !== 'target' && !text.externalId) texts.add(text.name.toLowerCase());
    }
    await this.names.parentsOf(
      objectConfig,
      sources.filter((_, at) =>
        Object.entries(rows[at] ?? {}).some(
          ([field, value]) =>
            typeof value === 'string' && value !== '' && texts.has(field.toLowerCase()),
        ),
      ),
      sources,
    );
  }

  /**
   * Whether the source did not give the run all the names it asked for: a
   * text it wrote may name someone, and the run is not whole.
   */
  get namesMissing(): boolean {
    return this.names.missing;
  }

  /** Whether the run asked the source for them: it does with its first rows to write. */
  get namesAsked(): boolean {
    return this.namesRead !== undefined;
  }

  /** Of the objects the source did not give the names of, those the next run may be given. */
  get namesMissedForNow(): ReadonlySet<string> {
    return this.names.missedForNow;
  }

  /**
   * Note the texts of an object's rows left out of the write, since they may
   * say a name the source did not give (`leaveTextsOut`): said with the run.
   */
  noteTextsLeft(objectApiName: string, left: number): void {
    if (left > 0) this.textsLeft.set(objectApiName, left);
  }

  /**
   * Note the values given in the picklists the target requires that the run
   * emptied (`fillEmptiedLists`), per row: said with the run.
   */
  noteGiven(objectApiName: string, given: readonly PicklistChange[][]): void {
    for (const changes of given) this.given.add(objectApiName, changes);
  }

  /** The fields of an object the run gives values of its own, once its rows went through. */
  fieldsOf(objectApiName: string): string[] {
    return this.objects.get(objectApiName)?.fields.map(({ name }) => name) ?? [];
  }

  /** The objects of the run whose names left texts of `objectApiName` out of the write; none for none. */
  namesTextsLeftFor(objectApiName: string): string[] {
    return this.textsLeft.has(objectApiName) ? this.names.unreadObjects : [];
  }

  /**
   * Anonymize the rows of one object in place, as mapped, before their
   * transforms and add-ons: what the configuration writes there itself is
   * its own.
   *
   * @param target - The target's describe of the object.
   * @param matchField - The field the write matches on, or the fields of its
   *   key, left as read.
   * @param sources - The rows as the source holds them, in the same order:
   *   what the names of each are, and the records it points at.
   * @returns Per row, its texts that may say a name the source did not give
   *   the run; nothing when it gave them all.
   * @throws When the target would not describe the object: which of its
   *   fields hold personal data cannot be told, and nothing of it is written.
   */
  anonymize(
    objectConfig: SyncObjectConfig,
    target: AnonymizedTarget | null | undefined,
    matchField: string | readonly string[],
    rows: Record<string, unknown>[],
    sources: ReadonlyArray<Readonly<Record<string, unknown>>> = [],
  ): TextsUnsure {
    return atOnce(this.anonymizing(objectConfig, target, matchField, rows, sources));
  }

  /** {@link anonymize}, one row after the other: see `recordByRecord.ts`. */
  *anonymizing(
    objectConfig: SyncObjectConfig,
    target: AnonymizedTarget | null | undefined,
    matchField: string | readonly string[],
    rows: Record<string, unknown>[],
    sources: ReadonlyArray<Readonly<Record<string, unknown>>> = [],
  ): RecordByRecord<TextsUnsure> {
    const selected = this.selectionOf(objectConfig, target, matchField);
    this.noteKeysHeld(objectConfig.objectApiName, selected.keysAsRead ?? [], rows);
    const names = this.names.of(objectConfig, selected.fields, sources);
    // Told from the texts as the source holds them, before they are redacted.
    const texts = textFieldsOf(selected);
    const unsure = this.names.missing
      ? rows.map((row, at) => {
          const lacking = this.names.lackedBy(objectConfig, sources[at] ?? {});
          return lacking && textsThatMaySayAName(row, texts, lacking);
        })
      : undefined;
    const { objectApiName } = objectConfig;
    const held = this.heldInKeys.get(objectApiName) ?? new Map<string, number>();
    this.heldInKeys.set(objectApiName, held);
    const holds = (field: string): void => void held.set(field, (held.get(field) ?? 0) + 1);
    const lostItsEnd = this.cut.of(objectApiName);
    for (const [at, row] of rows.entries()) {
      this.values += anonymizeSyncRow(
        row,
        selected.fields,
        this.pseudonyms,
        this.digest,
        selected.texts,
        names(at),
        { objectApiName, apart: this.apart },
        { texts: selected.keyTexts ?? [], holds },
        lostItsEnd,
      );
      yield undefined;
    }
    return unsure;
  }

  /** Note which of an object's unique fields left as read its rows hold, whatever the case of a name. */
  private noteKeysHeld(
    objectApiName: string,
    keys: readonly string[],
    rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  ): void {
    if (keys.length === 0) return;
    const first = new Set(Object.keys(rows[0] ?? {}).map((name) => name.toLowerCase()));
    const known = this.keysHeld.get(objectApiName) ?? [];
    this.keysHeld.set(
      objectApiName,
      keys.filter(
        (name) =>
          known.includes(name) ||
          first.has(name.toLowerCase()) ||
          rows.some((row) => Object.hasOwn(row, name)),
      ),
    );
  }

  /** The short texts of an object left as read that held personal data, as they are named. */
  private keysHolding(objectApiName: string): SyncKeyText[] {
    const held = this.heldInKeys.get(objectApiName);
    return (this.objects.get(objectApiName)?.keyTexts ?? []).filter(({ name }) => held?.has(name));
  }

  /**
   * Note the encrypted fields taken out of an object's rows, which the
   * source's user reads masked. Of the fields the run anonymizes, reads or
   * leaves as read, those they alone give are in no row, and nothing says the
   * run did anything of them: chosen from the target's describe, they were
   * named as anonymized or read beside the line that says they were left out.
   *
   * @param encrypted - Those fields, by the source's name.
   * @param rows - The rows as mapped: a field another mapping writes is in them.
   */
  noteLeftOut(
    { objectApiName, fieldMappings }: Pick<SyncObjectConfig, 'objectApiName' | 'fieldMappings'>,
    encrypted: readonly string[],
    rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  ): void {
    const selected = this.objects.get(objectApiName);
    if (encrypted.length === 0 || !selected) return;
    const unread = new Set(encrypted.map((name) => name.toLowerCase()));
    const carried = new Set<string>();
    for (const row of rows) for (const name of Object.keys(row)) carried.add(name.toLowerCase());
    const { fields, texts = [], matchedAsRead = [], keysAsRead = [] } = selected;
    const chosen = [
      ...[...fields, ...texts].map(({ name }) => name),
      ...matchedAsRead,
      ...keysAsRead,
    ];
    const gone = chosen.filter((name) => {
      const from = fieldReadFor(fieldMappings, name)?.toLowerCase();
      return from !== undefined && unread.has(from) && !carried.has(name.toLowerCase());
    });
    this.leftOut.set(objectApiName, new Set(gone));
  }

  /** What the run says of an object, in its result and in its file: its selection, less what no row carries. */
  private saidOf(objectApiName: string): SyncObjectAnonymization | undefined {
    const chosen = this.objects.get(objectApiName);
    // A key the source lacks, or the configuration leaves out, is written by nothing.
    const selected = chosen?.keysAsRead && {
      ...chosen,
      keysAsRead: this.keysHeld.get(objectApiName) ?? [],
    };
    const gone = this.leftOut.get(objectApiName);
    if (!chosen || !gone || gone.size === 0) return selected ?? chosen;
    const names = (list: readonly string[]): string[] => list.filter((name) => !gone.has(name));
    const { fields, texts, matchedAsRead, keysAsRead, externalIds, ...rest } = selected ?? chosen;
    return {
      ...rest,
      fields: fields.filter(({ name }) => !gone.has(name)),
      ...(texts ? { texts: texts.filter(({ name }) => !gone.has(name)) } : {}),
      ...(matchedAsRead ? { matchedAsRead: names(matchedAsRead) } : {}),
      ...(keysAsRead ? { keysAsRead: names(keysAsRead) } : {}),
      ...(externalIds && names(externalIds).length > 0 ? { externalIds: names(externalIds) } : {}),
    };
  }

  /**
   * What the run leaves as read whatever it holds, told before its first
   * write: the personal fields and the texts each object is matched on, the
   * texts earlier runs of the configuration matched on, and the personal
   * fields the target holds unique that the run writes. An object the target
   * does not describe is told by its own refusal.
   *
   * @param describe - The target's describe of an object, as {@link anonymize} takes it.
   * @param sourceFields - The source's fields of an object, asked of one that
   *   has such a unique field alone: one it lacks is written by nothing. When
   *   it does not say, the field is named.
   */
  async keysToLeave(
    objects: readonly SyncObjectConfig[],
    describe: (objectApiName: string) => Promise<TargetWriteFields | null | undefined>,
    sourceFields: (objectApiName: string) => Promise<readonly string[] | undefined>,
  ): Promise<KeysToLeave> {
    const matched: Record<string, string[]> = {};
    const matchedBefore: Record<string, string[]> = {};
    const unique: Record<string, string[]> = {};
    for (const given of objects) {
      if (given.operation === 'delete') continue;
      const target = await describe(given.objectApiName).catch(() => undefined);
      if (!target?.fields || target.fields.length === 0) continue;
      const object = withFieldsOfItsQuery(given, target);
      const {
        matchedAsRead = [],
        keyTexts = [],
        keysAsRead = [],
      } = this.choose(object, target, syncMatchedOn(object));
      const by = (which: SyncKeyText['by']): string[] =>
        keyTexts.filter((text) => text.by === which).map(({ name }) => name);
      const now = [...matchedAsRead, ...by('configuration')];
      if (now.length > 0) matched[object.objectApiName] = now;
      if (by('earlierRun').length > 0) matchedBefore[object.objectApiName] = by('earlierRun');
      if (keysAsRead.length === 0) continue;
      const source = await sourceFields(object.objectApiName);
      const written = keysAsRead.filter(
        sentFromSource(object, source && new Set(source.map((name) => name.toLowerCase()))),
      );
      if (written.length > 0) unique[object.objectApiName] = written;
    }
    return { matched, matchedBefore, unique };
  }

  /**
   * Of an object whose rows the run has anonymized, the fields it matches on
   * that are personal, or hold personal data, left as read; none before its
   * first rows.
   */
  keptAsReadOf(objectApiName: string): readonly string[] {
    return [
      ...(this.saidOf(objectApiName)?.matchedAsRead ?? []),
      ...this.keysHolding(objectApiName).flatMap(({ name, by }) =>
        by === 'configuration' ? [name] : [],
      ),
    ];
  }

  /**
   * Of an object whose rows the run has anonymized, the fields it replaces,
   * the short texts it reads, and what it leaves as read that is personal or
   * holds personal data, by name, for its file (`FieldsNotAsRead`); none
   * before its first rows.
   */
  chosenOf(objectApiName: string): FieldsNotAsRead {
    const selected = this.saidOf(objectApiName);
    const asRead = [
      ...(selected?.matchedAsRead ?? []),
      ...(selected?.keysAsRead ?? []),
      ...this.keysHolding(objectApiName).map(({ name }) => name),
    ];
    return {
      anonymized: (selected?.fields ?? []).map((field) => field.name).sort(),
      shortTexts: (selected?.texts ?? []).map((field) => field.name).sort(),
      ...(asRead.length > 0 ? { asRead: asRead.sort() } : {}),
    };
  }

  /** The fields of an object the run anonymizes, chosen once, with its first rows. */
  private selectionOf(
    objectConfig: SyncObjectConfig,
    target: AnonymizedTarget | null | undefined,
    matchField: string | readonly string[],
  ): SyncObjectAnonymization {
    const known = this.objects.get(objectConfig.objectApiName);
    if (known) return known;
    const selected = this.choose(objectConfig, target, matchField);
    this.objects.set(objectConfig.objectApiName, selected);
    return selected;
  }

  private choose(
    objectConfig: SyncObjectConfig,
    target: AnonymizedTarget | null | undefined,
    matchField: string | readonly string[],
  ): SyncObjectAnonymization {
    if (!target?.fields || target.fields.length === 0) {
      throw new Error(
        `${objectConfig.objectApiName}: the target org did not describe its fields, so which of ` +
          'them hold personal data cannot be told, and the run anonymizes before it writes. ' +
          'Nothing of it was written.',
      );
    }
    const read = this.classification?.objects.get(objectConfig.objectApiName);
    const classified = new Map<string, PiiClassification>();
    // Refused, Account still says which of its own fields it classifies.
    for (const [name, field] of read?.fields ?? []) {
      classified.set(name, field.classification.classification);
    }
    return syncAnonymizedFieldsOf(
      objectConfig,
      target,
      classifiedTargetsOf(objectConfig, classified),
      matchField,
      this.matchedBefore.get(objectConfig.objectApiName),
    );
  }

  /**
   * What the run anonymized, by object: the fields, the match fields and the
   * keys written as read that are personal or hold personal data, the salt's fingerprint and where it came from, the objects
   * whose classification was not read, and those no row of which reached it.
   * Names and counts alone.
   *
   * An object's fields are chosen with its first rows: one that had none — a
   * delta read that found nothing changed, an insert whose rows earlier runs
   * all copied — was left out of `fields`, which every line then read as "no
   * field of it holds personal data".
   *
   * @param ran - Whether it is a run's, which counts the values it replaced.
   * @param next - What a delta run's next one does of the texts written
   *   without an object's names.
   */
  report(
    ran: boolean,
    next?: (objectApiName: string) => 'again' | 'changed',
  ): SyncAnonymizationReportWithTexts {
    const fields: Record<string, string[]> = {};
    const matchedAsRead: Record<string, string | string[]> = {};
    const keysAsRead: Record<string, string[]> = {};
    const externalIds: Record<string, string[]> = {};
    const optOuts: Record<string, string[]> = {};
    const personObjects: string[] = [];
    const shortTexts: Record<string, string[]> = {};
    const heldInKeys: Record<string, Record<string, number>> = {};
    const matchedBefore: Record<string, string[]> = {};
    const unread: string[] = [];
    const answers: Record<string, string> = {};
    for (const [objectApiName, chosen] of this.objects) {
      const selected = this.saidOf(objectApiName) ?? chosen;
      if (selected.fields.length > 0) {
        fields[objectApiName] = selected.fields.map((field) => field.name).sort();
      }
      const holding = this.keysHolding(objectApiName);
      const named = (...by: Array<SyncKeyText['by']>): string[] =>
        holding.filter((text) => by.includes(text.by)).map(({ name }) => name);
      // One field as one name, as every report kept before keys of fields.
      const asRead = [...(selected.matchedAsRead ?? []), ...named('configuration')];
      if (asRead.length > 0)
        matchedAsRead[objectApiName] = asRead.length === 1 ? asRead[0] : asRead;
      const keys = [...(selected.keysAsRead ?? []), ...named('earlierRun', 'target')];
      if (keys.length > 0) keysAsRead[objectApiName] = keys;
      if (holding.length > 0) {
        const counted = this.heldInKeys.get(objectApiName);
        heldInKeys[objectApiName] = Object.fromEntries(
          holding.map(({ name }) => [name, counted?.get(name) ?? 0]),
        );
      }
      if (named('earlierRun').length > 0) matchedBefore[objectApiName] = named('earlierRun');
      if (selected.externalIds) externalIds[objectApiName] = [...selected.externalIds].sort();
      if (selected.optOuts) optOuts[objectApiName] = [...selected.optOuts].sort();
      if (selected.fields.some(isTheNameOfItsPeople)) personObjects.push(objectApiName);
      if (selected.texts && selected.texts.length > 0)
        shortTexts[objectApiName] = selected.texts.map((field) => field.name).sort();
      const read = this.classification?.objects.get(objectApiName);
      if (!read || read.refused !== undefined) unread.push(objectApiName);
      if (read?.refused !== undefined) answers[objectApiName] = read.refused;
    }
    const noRows = this.objectApiNames.filter((name) => !this.objects.has(name));
    const { namesInTexts } = this.names.report(next);
    const textsLeft = [...this.textsLeft.values()].reduce((sum, left) => sum + left, 0);
    return {
      fields,
      ...(Object.keys(matchedAsRead).length > 0 ? { matchedAsRead } : {}),
      ...(Object.keys(keysAsRead).length > 0 ? { keysAsRead } : {}),
      ...(Object.keys(heldInKeys).length > 0 ? { heldInKeys } : {}),
      ...(Object.keys(matchedBefore).length > 0 ? { matchedBefore } : {}),
      ...(Object.keys(externalIds).length > 0 ? { externalIds } : {}),
      ...(Object.keys(optOuts).length > 0 ? { optOuts } : {}),
      ...(personObjects.length > 0 ? { personObjects: personObjects.sort() } : {}),
      ...(this.given.size > 0 ? { picklistValuesChanged: this.given.list() } : {}),
      ...(Object.keys(shortTexts).length > 0 ? { shortTexts } : {}),
      ...this.cut.report(),
      ...(namesInTexts
        ? {
            namesInTexts: {
              ...namesInTexts,
              ...(this.names.missing ? { textsLeft } : {}),
            },
          }
        : {}),
      ...(ran ? { values: this.values } : {}),
      saltFingerprint: this.pseudonyms.saltFingerprint,
      saltSource: this.saltSource,
      ...(unread.length > 0 ? { classificationUnread: unread } : {}),
      ...(Object.keys(answers).length > 0 ? { classificationAnswers: answers } : {}),
      ...(noRows.length > 0 ? { noRows } : {}),
    };
  }
}

/** Where a salt came from, as a line says it. */
const SALT_SOURCE_WORDS: Readonly<Record<SyncSaltSource, string>> = {
  environment: 'SANDFORGE_FROZEN_SALT',
  secretStorage: "the editor's secret storage",
  file: 'the salt file',
  machine: 'kept on this machine: the next run here gives the same values the same pseudonyms',
  run: 'none kept: drawn for this run alone, the next run gives the same values other pseudonyms',
};

/**
 * What a run says of its anonymization, as the command line prints it: the
 * fields per object, the objects that had no row to write, the match fields
 * and the keys written as read (`keysAsReadLines`), the opt-outs, the values given in the
 * picklists the target requires that it emptied, the salt, and the objects whose
 * classification was not read; the short texts read for the personal data they hold, and what that
 * reading does not recognize. Names and counts alone.
 */
export function syncAnonymizationLines(report: SyncAnonymizationReportWithTexts): string[] {
  const objects = Object.entries(report.fields).sort(
    ([a, x], [b, y]) => y.length - x.length || a.localeCompare(b),
  );
  const total = objects.reduce((sum, [, names]) => sum + names.length, 0);
  const noRows = report.noRows ?? [];
  const lines = [
    total > 0
      ? `anonymize: ${total} personal field(s) of ${objects.length} object(s) anonymized before ` +
        `the write: ${objects.map(([object, names]) => `${object} ${names.length}`).join(', ')}` +
        (report.values !== undefined ? `; ${report.values} value(s) replaced` : '') +
        ' (--json names each)'
      : noRows.length > 0
        ? `anonymize: no row of ${noRows.join(', ')} to write: none of their fields was looked ` +
          'at, nothing anonymized'
        : 'anonymize: SandForge recognized no personal field in the objects it writes',
  ];
  if (total > 0 && noRows.length > 0) {
    lines.push(
      `  no row of ${noRows.join(', ')} to write: none of ${noRows.length === 1 ? 'its' : 'their'} ` +
        'fields was looked at',
    );
  }
  const texts = Object.entries(report.shortTexts ?? {});
  if (texts.length > 0) {
    const count = texts.reduce((sum, [, names]) => sum + names.length, 0);
    lines.push(
      `  ${count} short text(s) of ${texts.length} object(s) no rule names, read for an address, ` +
        'an IBAN, a card or a social security number whose check holds, a phone number after its ' +
        "country code, in a country's groups or after a word such as Tel, and the row's name, " +
        'email or phone, each replaced where it stands, a ' +
        'first or a middle name beside another of its names, alone in the field, or with a capital ' +
        'where it is no common word; any other code or number' +
        `${report.namesInTexts ? ' stays' : ', and a name the row does not hold, stay'} as read ` +
        '(--json names each)',
    );
  }
  lines.push(
    ...namesInTextsLines(report.namesInTexts, report.values === undefined).map(
      (line) => `  ${line}`,
    ),
  );
  lines.push(
    `  pseudonyms keyed by the salt ${report.saltFingerprint} (${SALT_SOURCE_WORDS[report.saltSource]})`,
  );
  lines.push(...keysAsReadLines(report).map((line) => `  ${line}`));
  const isAhead = report.values === undefined;
  lines.push(...textsCutLines(report.textsCut, isAhead).map((line) => `  ${line}`));
  for (const [object, fields] of Object.entries(report.externalIds ?? {})) {
    lines.push(
      `  ${fields.map((name) => `${object}.${name}`).join(', ')}: External ID(s) anonymized with ` +
        'the others, which the target does not hold unique: a later write that matches on one ' +
        "finds no record by the source's value",
    );
  }
  const choices = Object.entries(report.optOuts ?? {}).flatMap(([object, fields]) =>
    fields.map((name) => `${object}.${name}`),
  );
  lines.push(...choicesLeftLine(choices).map((line) => `  ${line}`));
  lines.push(...peopleByTheirFieldsLine(report.personObjects ?? []).map((line) => `  ${line}`));
  for (const change of report.picklistValuesChanged ?? []) {
    lines.push(`  ${change.objectApiName}.${describePicklistChange(change)}`);
  }
  if (report.classificationUnread && report.classificationUnread.length > 0) {
    const unread = report.classificationUnread.map((objectApiName) => ({
      objectApiName,
      message: report.classificationAnswers?.[objectApiName] ?? '',
    }));
    lines.push(`  ${unreadGoesAsReadWords(unread)}`);
  }
  return lines;
}
