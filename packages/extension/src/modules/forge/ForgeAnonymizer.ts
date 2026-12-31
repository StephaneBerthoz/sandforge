/**
 * ForgeAnonymizer wraps SmartAnonymizer for the Forge pipeline.
 * Maps Salesforce fields to anonymization categories via pattern matching
 * and delegates actual anonymization to SmartAnonymizer.
 *
 * What it writes in an email or a phone field is Forge's own, whatever the
 * method: an address under `.invalid` and a number of the range kept for
 * fiction, as the run's contact point stage writes them
 * (`stages/ContactPointNeutralizer.ts`). SmartAnonymizer's are left to the
 * modules that share it: DataOps draws its personas from the same registry.
 */

import type { ForgeRunStore } from './ForgeRunStore.js';
import { createHmac, randomBytes } from 'node:crypto';

import type { ForgeAnonymizationCategory, ForgeGraph, PiiClassification } from '@sandforge/shared';
import type {
  AnonymizationMethod,
  AutopilotAnonymizationRule,
  NumberRoom,
  RunAnonymizationMode,
} from '@sandforge/shared';
import {
  FORGE_DEFAULT_ANONYMIZATION_RULES,
  holdsRecipients,
  namesAnIdentityNumber,
} from '@sandforge/shared';
import {
  type AddressBook,
  NOWHERE,
  addressesOf,
  asAddress,
  eachAddress,
  digitsOf,
  eachNumber,
} from '../../core/common/contactPointLists.js';
import { together } from '../../core/common/keptAddresses.js';
import {
  SmartAnonymizer,
  PersonaRegistry,
  personaPartOf,
  takesNoText,
} from '../autopilot/SmartAnonymizer.js';
import {
  atOnce,
  forEachRecord,
  lettingOthersAnswer,
  type RecordByRecord,
} from '../../core/common/recordByRecord.js';
import { halfOfAName } from '../../core/precheck/fieldsReadTogether.js';
import {
  apiNameWords,
  contactPointOf,
  isPersonNameField,
} from '../../core/precheck/PIIDetector.js';
import { namesPersonalFields } from './GraphDiscoveryService.js';
import { ContactPointNeutralizer, EMAIL_FIELD_LENGTH } from './stages/ContactPointNeutralizer.js';
import {
  everythingKindOf,
  everythingEmpties,
  isCustomAddressPart,
  isPersonalNumber,
  namesAPerson,
  personalFieldsOfMode,
  shortTextsOf,
  type EveryPersonalFieldKind,
  NAMED_BY_A_RULE,
} from '../dataops/everyPersonalField.js';
import { addressPartOfRule } from '../dataops/personAddress.js';
import type { PersonNamePart } from '../dataops/personNameParts.js';
import { nameOfAddressRule, nameOfTheirRecord } from '../dataops/senderNames.js';
import { takesOf } from '../dataops/fieldTakes.js';
import { USERS_LEFT_NAMED } from '../dataops/namesInTexts.js';
import { madeUpWhereRequired, takesOneOfItsList } from '../dataops/requiredValues.js';
import { ValuesApart } from '../dataops/valuesApart.js';
import type { NamesAround } from '../dataops/textRedaction.js';
import { redactText } from '../dataops/textRedaction.js';
import { readKeys, type KeysToRead } from '../dataops/keysHolding.js';
import { redactShortTexts, valuesOfTheRow } from '../dataops/valuesOfTheRow.js';
import type { RequiredChoice } from './stages/requiredPicklists.js';
import { DistinctPseudonyms, keyedFieldOf } from './uniquePersonalFields.js';

/**
 * PII field info for anonymization. With the digits a field of numbers takes:
 * what tells a phone held as a number, and how long a made-up one may be.
 */
export interface PIIFieldInfo extends NumberRoom {
  /** Field API name. */
  name: string;
  /** Salesforce field type. */
  type: string;
  /** The most characters the field takes, when the describe says. */
  length?: number;
  /**
   * The class the source org's classification gives the field, when an admin
   * classified it (`ForgeGraphNode.orgClassified`): what its category falls
   * back on when its name and type say nothing.
   */
  classification?: PiiClassification;
  /**
   * Whether the describe marks the field an External ID, or one the org holds
   * unique: what the detector is told of a key, and what a unique field is
   * written by (`DistinctPseudonyms`).
   */
  externalId?: boolean;
  unique?: boolean;
  /** The target may not leave the field empty: emptied, it takes a made-up value instead. */
  required?: true;
  /** The compound the field is a part of: what the mode `everything` tells an address's part by. */
  compoundFieldName?: string;
  /** A checkbox's label: what the mode tells one that says something of a person by. */
  label?: string;
  /**
   * In the mode `everything`, what the field takes of the person made up for a
   * record that is someone, on an object an admin added (`personNamePartsOf`):
   * told with the field, since one read to name its person alone is read
   * without those that say so.
   */
  namePart?: PersonNamePart;
}

/** A method for some PII categories; a category left out takes its default. */
export type ForgeAnonymizationMethods = Partial<
  Record<ForgeAnonymizationCategory, AnonymizationMethod>
>;

/** What a run anonymizes before it writes. */
export interface ForgeRunAnonymization {
  /**
   * Per object whose node names personal fields, the source fields selected
   * for anonymization on it — none when the user deselected them all.
   */
  fields: Record<string, string[]>;
  /**
   * In the mode `everything`, per object of `fields`, the personal fields its
   * node named: what was there to select from. A personal field that is not
   * among them was never shown to anyone, and is anonymized
   * ({@link fieldsAnonymizedOn}). In the mode `standard`, only of an object
   * whose node names those the org classifies and nothing else.
   */
  shown?: Record<string, ReadonlySet<string>>;
  /** The method Review holds for each PII category. */
  methods: ForgeAnonymizationMethods;
  /**
   * Per object, the class the source org's classification gives the fields
   * it classifies (`ForgeGraphNode.orgClassified`). Absent when it was not read.
   */
  classes?: Record<string, Record<string, PiiClassification>>;
  /**
   * The personal fields of an object `fields` says nothing about, as
   * discovery would have named them on its node: an orphan parent fetched
   * from outside the graph, or an object whose node was never described.
   * Absent, such an object is written as the source holds it.
   */
  personalFieldsOf?: (fields: PIIFieldInfo[], objectApiName?: string) => string[];
  /**
   * The run is in the mode `everything`: a birthdate and the state or the
   * country of an address are emptied, and a long text is redacted where it
   * stands — the personal data it holds replaced, the rest kept — whatever
   * the method of their category.
   */
  everything?: true;
  /**
   * In the mode `everything`, the short texts of an object's rows no rule
   * names, to redact where they stand (`ForgeAnonymizeRequest.texts`): under
   * the names the rows hold them by, with their length. Absent in the mode
   * `standard`, which reads none.
   *
   * @param described - The object's source fields, as its describe gives them.
   * @param rename - Source to target field names.
   * @param target - The target's fields, when read: one it holds unique or
   *   as an External ID is no short text either.
   */
  shortTextsOf?: (
    objectApiName: string,
    described: readonly ShortTextField[],
    rename?: Readonly<Record<string, string>>,
    target?: readonly ShortTextField[],
  ) => PIIFieldInfo[];
  /**
   * Beside them, those they leave out for what finds records by them, an
   * External ID or a field either org holds unique: read, and written as read
   * (`keysHolding.ts`). Asked, and named, as they are.
   */
  keyTextsOf?: ForgeRunAnonymization['shortTextsOf'];
  /**
   * Asks how the source org classifies the fields of the objects named that
   * no node of the run's graph held, before a record of theirs is anonymized:
   * what it designates is in `fields` from then on. Rejects to stop the run
   * (`anonymizingTheMet`). Absent of a run that asks of none.
   */
  meet?: (objectApiNames: Iterable<string>) => Promise<void>;
}

/**
 * What a clone in the mode `everything` says of its short texts, beside the
 * fields it anonymizes: what it reads them for, the names of its other
 * records and of the people they point at among it, and what stays.
 *
 * @param ofWholeTables - Whether it looks for the names of whole tables, those
 *   of records it does not copy among them (`readsNamesOfWholeTables`).
 * @param ownersKept - Whether it keeps the owners by name, and leaves those of
 *   users (`keepsOwnersByName`).
 */
export function shortTextsLine(ofWholeTables: boolean, ownersKept: boolean): string {
  const [people, stays] = ofWholeTables
    ? [
        'the people it reads in the source, those of records it does not copy included',
        'a name it does not read stays',
      ]
    : [
        'the people the clone copies or its records point at',
        'the name of someone it does not copy and none of its records points at stays',
      ];
  return (
    'anonymize, mode everything: each text field of one line no rule names is read for an ' +
    'address, an IBAN, a card or a social security number whose check holds, a phone number after ' +
    "its country code, in a country's groups or after a word such as Tel, and the record's name, " +
    'email or phone, each replaced where it stands, a first ' +
    'or a middle name beside another of its names, alone in the field, or with a capital where it ' +
    'is no common word; any other code or number stays as read. Every text is read as well for ' +
    `the full name of ${people}, their last name after a title such as Mrs, the first or last ` +
    `name alone of those its record points at, and the company it is tied to; ${stays}: ` +
    '--verify --values looks for the names of the run in the copies. An External ID, or a field ' +
    'either org holds unique, is a key a write finds records by: written as read, and named at ' +
    'the end when it holds personal data' +
    (ownersKept ? `; ${USERS_LEFT_NAMED}` : '')
  );
}

/** A source field as the pass over short texts reads it: an executor's describe gives each. */
export interface ShortTextField extends NumberRoom {
  name: string;
  type?: string;
  length?: number;
  createable?: boolean;
  updateable?: boolean;
  calculated?: boolean;
  externalId?: boolean;
  unique?: boolean;
  compoundFieldName?: string;
}

/** One object's rows to anonymize before they are written. */
export interface ForgeAnonymizeRequest {
  /** API name of the object the rows belong to. */
  objectApiName: string;
  /** The rows as they are about to be written. */
  records: Record<string, unknown>[];
  /**
   * What the source holds for a field of a row, both named as `records` do,
   * where a stage before this one wrote over some: a phone made fictional
   * first was looked for in the row's texts as the fictional number, and the
   * real one stayed in them. Several values where a mapping puts one field of
   * the source onto another it also holds: the texts may name either. Looked
   * for beside the value the row holds; absent, that value alone.
   */
  asRead?: (row: number, field: string) => readonly unknown[];
  /**
   * The source id of each row, index-aligned with `records`. A row cleaned
   * for insert carries no `Id`, and a fake value is drawn from a persona kept
   * per record: keyed by nothing, every row of an object became one person.
   */
  sourceIds: string[];
  /** The fields to anonymize, under the names the rows hold them by. */
  fields: PIIFieldInfo[];
  /** The method for each PII category. */
  methods: ForgeAnonymizationMethods;
  /** The run is in the mode `everything` (see {@link ForgeRunAnonymization.everything}). */
  everything?: boolean;
  /**
   * Long texts redacted where they stand whatever the mode, beside `fields`:
   * the personal data they hold replaced, the rest kept, as the mode
   * `everything` redacts its own. What a replay that masks writes of the free
   * text neither the detector nor the org's classification names, which it
   * once wrote as read.
   */
  redact?: readonly string[];
  /**
   * Short texts no rule names, in the mode `everything` (`shortTextsOf`),
   * with their length: redacted where they stand (`redactShortText`) with
   * the values `fields` masks known, and held to their length. A row that
   * does not hold one is left without it.
   */
  texts?: readonly PIIFieldInfo[];
  /** Keys written as read, read for the personal data they hold (`keyTextsOf`). */
  keys?: KeysToRead;
  /** Told of each text cut to the length `fields` or `texts` gives it, by its field. */
  lostItsEnd?: (field: string) => void;
  /** The names of the run's other records a row's texts are read for (`NamesOfTheRun`). */
  names?: (row: number) => NamesAround | undefined;
  /**
   * The value a row takes in a picklist the target requires, no made-up one
   * being on its list (`requiredChoices`). Absent, it is left empty.
   */
  choiceOf?: RequiredChoice;
}

/**
 * What a run is to anonymize, from what the page sent: nothing with the
 * toggle off, otherwise the fields selected on each node and the methods
 * Review holds.
 *
 * The page sends all three — the toggle in the config, the fields on the
 * graph's nodes, the methods beside them — and the run used to read none of
 * them: every record was written as the source held it.
 *
 * A node left out of the copy keeps its selection: a required parent of
 * that object can still be fetched and written, and what of it is personal
 * is what its node says. An object no node names a personal field of — an
 * orphan parent from outside the graph, a node of a starter template's graph
 * whose fields were never read, whether or not a run counted them since —
 * takes what `personalFieldsOf` names in its fields at the write: such parents
 * used to be written as the source held them, names and emails included,
 * whatever the toggle said.
 *
 * @param anonymizePII - The run's anonymize toggle.
 * @param graph - The graph the run executes, with each node's selection.
 * @param methods - The method per category Review holds, when it sent any.
 * @param personalFieldsOf - The personal fields of an object, as discovery
 *   names them on a node.
 * @param mode - The run's mode: in `everything`, an object read from outside
 *   the graph has what the mode covers anonymized too, as a node has.
 */
export function runAnonymization(
  anonymizePII: boolean,
  graph: ForgeGraph,
  methods: ForgeAnonymizationMethods = {},
  personalFieldsOf?: (fields: PIIFieldInfo[]) => string[],
  mode?: RunAnonymizationMode,
): ForgeRunAnonymization | undefined {
  if (!anonymizePII) return undefined;
  const everything = mode === 'everything';
  const fields: Record<string, string[]> = {};
  const shown: Record<string, ReadonlySet<string>> = {};
  const classes: Record<string, Record<string, PiiClassification>> = {};
  for (const node of graph.nodes) {
    const classified = Object.entries(node.orgClassified ?? {});
    const named = fieldsNamedOn(node);
    if (named.length > 0) {
      fields[node.objectApiName] = [...node.anonymizeFields];
      if (everything || !namesPersonalFields(node)) shown[node.objectApiName] = new Set(named);
    }
    if (classified.length > 0) {
      classes[node.objectApiName] = Object.fromEntries(
        classified.map(([field, org]) => [field, org.classification]),
      );
    }
  }
  const ofAnObject = personalFieldsOf
    ? everything
      ? (described: PIIFieldInfo[], objectApiName?: string) =>
          personalFieldsOfMode(
            (fields) => personalFieldsOf([...fields]),
            objectApiName ?? '',
            described,
            'everything',
          )
      : personalFieldsOf
    : undefined;
  return {
    fields,
    ...(Object.keys(shown).length > 0 ? { shown } : {}),
    methods: { ...methods },
    ...(Object.keys(classes).length > 0 ? { classes } : {}),
    ...(ofAnObject ? { personalFieldsOf: ofAnObject } : {}),
    ...(everything ? { everything: true as const, ...textsOfRun(graph, ofAnObject) } : {}),
  };
}

/** The fields a node names personal, its selection and the org's classification among them. */
export function fieldsNamedOn(node: ForgeGraph['nodes'][number]): string[] {
  return [
    ...(node.piiFields ?? []),
    ...node.anonymizeFields,
    ...Object.keys(node.orgClassified ?? {}),
  ];
}

/**
 * The fields of an object a run anonymizes, from the object's describe as the
 * run reads it: those selected on its node, or, no node naming a personal
 * field of it, those the run names in the describe.
 *
 * In the mode `everything`, the selection alone is not taken: the graph a run
 * is handed may have been read under another mode, or before an admin added a
 * field, and what its nodes did not name was written as the source holds it
 * while the run said it anonymized everything. Each personal field the mode
 * names in the describe and the node did not is anonymized with the selection
 * ({@link ForgeRunAnonymization.shown}); one the node named and the user took
 * out of the selection is written as read, as they chose. Of what an insert or
 * an update writes alone: a field the org computes is never written.
 *
 * A lookup is never among them, though its node selects it: a graph or a
 * template of a version before 1.96.0 may name one for its name alone
 * (`personalFieldsByApiName`), and it would no longer point at its record.
 *
 * @param described - The object's source fields, as its describe gives them.
 */
export function fieldsAnonymizedOn(
  {
    fields,
    shown,
    personalFieldsOf,
  }: Pick<ForgeRunAnonymization, 'fields' | 'shown' | 'personalFieldsOf'>,
  objectApiName: string,
  described: readonly ShortTextField[],
): string[] {
  const selected = fields[objectApiName];
  const named = (read: readonly ShortTextField[]): string[] =>
    personalFieldsOf?.(read.map(keyedFieldOf), objectApiName) ?? [];
  if (selected === undefined) return named(described);
  const lookups = new Set(described.flatMap((f) => (f.type === 'reference' ? [f.name] : [])));
  const chosen = selected.filter((name) => !lookups.has(name));
  const known = shown?.[objectApiName];
  if (known === undefined) return chosen;
  const written = described.filter((f) => f.createable !== false || f.updateable !== false);
  return [...chosen, ...named(written).filter((name) => !known.has(name))];
}

/**
 * The short texts of a run in the mode `everything`, per object: the one-line
 * fields no rule names (`shortTextsOf`), what the rules name being what
 * discovery named on the object's node — the user's selection aside: a field
 * taken out of the selection is written as read, never redacted — and what
 * the run's detector names in its describe, once per object: a field the node
 * did not name is anonymized whole ({@link fieldsAnonymizedOn}). A field the
 * target holds unique, or as an External ID, under the name it is written by,
 * is none either: with the source's own keys, it is one of `keyTextsOf`.
 */
function textsOfRun(
  graph: ForgeGraph,
  personalFieldsOf: ((fields: PIIFieldInfo[], objectApiName?: string) => string[]) | undefined,
): Required<Pick<ForgeRunAnonymization, 'shortTextsOf' | 'keyTextsOf'>> {
  const onNodes = new Map(graph.nodes.map((node) => [node.objectApiName, fieldsNamedOn(node)]));
  const named = new Map<string, string[]>();
  const textsOf =
    (keysAlone: boolean): NonNullable<ForgeRunAnonymization['shortTextsOf']> =>
    (objectApiName, described, rename = {}, target = []) => {
      const typed = described.map((field) => ({ ...field, type: field.type ?? '' }));
      let ruled = named.get(objectApiName);
      if (!ruled) {
        ruled = [
          ...(onNodes.get(objectApiName) ?? []),
          ...(personalFieldsOf?.(typed.map(keyedFieldOf), objectApiName) ?? []),
        ];
        named.set(objectApiName, ruled);
      }
      // A key of the target under the name the field is written by: the
      // target refuses a value twice, or matches its records on it.
      const inTarget = new Set(target.filter(isKey).map((field) => field.name.toLowerCase()));
      const inSource = new Set(typed.filter(isKey).map((field) => field.name));
      return shortTextsOf(
        objectApiName,
        typed.map((field) => ({ ...field, unique: false, externalId: false })),
        ruled,
      ).flatMap(({ name, type, length }) => {
        const written = rename[name] ?? name;
        const key = inSource.has(name) || inTarget.has(written.toLowerCase());
        return key === keysAlone
          ? [{ name: written, type, ...(length !== undefined ? { length } : {}) }]
          : [];
      });
    };
  return { shortTextsOf: textsOf(false), keyTextsOf: textsOf(true) };
}

/** Whether a write finds records by a field: an External ID, or one its org holds unique. */
const isKey = (field: ShortTextField): boolean =>
  field.unique === true || field.externalId === true;

/** Whether a field held a value: an empty one stays empty. */
const isHeld = (value: unknown): boolean => value !== null && value !== undefined && value !== '';

/** The domain a persona's address is under. */
const PERSONA_DOMAIN = /@example\.com$/i;

/**
 * The methods whose output for a phone field still reads as a number: a fake
 * one, the last four digits behind a mask, the digits shuffled or redrawn in
 * the same format. Each could ring a line someone holds.
 */
const NUMBER_METHODS: ReadonlySet<AnonymizationMethod> = new Set([
  'fake',
  'mask',
  'preserve_format',
  'shuffle',
]);

/** The Salesforce types of a number: a field held unique of one of them takes no pseudonym of letters. */
const NUMBER_TYPES: ReadonlySet<string> = new Set(['int', 'long', 'double', 'currency', 'percent']);

/**
 * An anonymized value an email field will take, under a domain no address is
 * ever delivered to.
 *
 * Salesforce refuses a row whose email field does not hold an address
 * (`INVALID_EMAIL_ADDRESS`), and most methods do not produce one: a hash, a
 * mask, `[REDACTED]`, or the token `fake` falls back to for any email field
 * but `Email` itself — `PersonEmail` or a custom one. Anonymizing such a field
 * cost the whole row. The value is kept as the part before `@`, under
 * `example.invalid`; an empty value stays empty.
 *
 * Anonymized addresses went to `example.com`, a persona's `first.last` among
 * them, and a method that keeps the domain — `generalize`, `preserve_format` —
 * kept a real one. A persona's address now goes under `example.invalid`, and
 * any other under `.invalid` after its domain, as the contact point stage
 * writes it.
 *
 * @param maxLength - The most characters the field takes; absent, no bound.
 */
function asUndeliverableAddress(
  value: unknown,
  contactPoints: ContactPointNeutralizer,
  maxLength?: number,
): unknown {
  if (typeof value !== 'string' || value === '') return value;
  return contactPoints.email(asAddress(value).replace(PERSONA_DOMAIN, NOWHERE), maxLength);
}

/** What the copy of a person an earlier part of a run wrote holds of what it made up. */
export interface CopyOfAPerson {
  /** The record's id in the source. */
  record: string;
  first?: string;
  last?: string;
  /** The addresses the source holds, each with the one written in its place, and whether it is the person's own. */
  addresses?: ReadonlyArray<{ held: string; made: string; own: boolean }>;
  /** Their phone numbers, each with the fictional one written in its place. */
  numbers?: ReadonlyArray<{ held: string; made: string }>;
}

/**
 * What the source holds of a value the row holds, where a stage before this
 * one wrote over it: one value of the source alone, as a mapping may put a
 * field onto another it also holds; the row's own otherwise.
 */
function readOf(held: unknown, asRead: readonly unknown[] | undefined): unknown {
  const [read, another] = new Set(asRead?.filter((value) => isHeld(value)));
  return typeof read === 'string' && another === undefined ? read : held;
}

/**
 * Maps Salesforce fields to anonymization categories and applies anonymization.
 * Wraps SmartAnonymizer from Autopilot for use in the Forge pipeline.
 */
export class ForgeAnonymizer {
  private readonly smartAnonymizer: SmartAnonymizer;

  /** What draws the addresses and the fictional numbers written in their place. */
  private readonly contactPoints: ContactPointNeutralizer;

  /**
   * @param personaRegistry - Shared registry for cross-object coherent fakes.
   * @param salt - The key everything it makes up is drawn with, the people of
   *   a registry it is not given among them; omitted, a random one, so what a
   *   run writes says nothing of the next run's.
   * @param contactPoints - What the run makes contact points unreachable with,
   *   where one number is one of the run's however it is typed; omitted, one of
   *   its own, drawn with the same key.
   */
  constructor(
    personaRegistry?: PersonaRegistry,
    salt?: string,
    contactPoints = new ContactPointNeutralizer(salt),
  ) {
    this.smartAnonymizer = new SmartAnonymizer(personaRegistry, salt);
    this.contactPoints = contactPoints;
    this.redactionKey = salt ?? randomBytes(32).toString('hex');
    this.distinct = new DistinctPseudonyms(this.redactionKey);
    // A mobile held as a number is given the one of the phone fields that hold it.
    this.apart = new ValuesApart(this.redactionKey, undefined, (written) =>
      this.contactPoints.phone(written),
    );
  }

  /** What a long text's redaction draws its replacements with, in the mode `everything`. */
  private readonly redactionKey: string;

  /** What a field the target holds unique is written with: see {@link unique}. */
  private readonly distinct: DistinctPseudonyms;
  /** What such a field takes in place of nothing where the target requires it. */
  private readonly apart: ValuesApart;
  /** What the mode `everything` anonymizes each field for, and of which object it was read. */
  private readonly kinds = new WeakMap<
    PIIFieldInfo,
    { objectApiName: string; kind: EveryPersonalFieldKind | undefined }
  >();

  /**
   * Categorize a field into a ForgeAnonymizationCategory based on its type
   * and name — and, when they say nothing, on the class the org's
   * classification gives it: a field an admin put in PCI is card data, its
   * method the one Review holds for financial data, where `other` would have
   * emptied it whatever the category said.
   */
  categorizeField(
    fieldName: string,
    fieldType: string,
    classification?: PiiClassification,
  ): ForgeAnonymizationCategory {
    const category = this.categoryByNameAndType(fieldName, fieldType);
    if (category === 'other' && classification === 'PCI') return 'financial';
    return category;
  }

  /**
   * The category a run writes a field by: in the mode `everything`, that of
   * what the rule names the field for, where its name says something else too
   * — a quote's names fell to `other`, which empties them.
   */
  categoryOf(
    objectApiName: string,
    field: PIIFieldInfo,
    everything: boolean | undefined,
  ): ForgeAnonymizationCategory {
    if (everything === true) {
      const kind = this.everythingKind(objectApiName, field);
      // A suffix ("Jr.") is no name to make up: it is emptied, as it was.
      if (kind === 'person_name' && field.name !== 'Suffix') return 'name';
      if (kind === 'company_name') return 'name';
      if (kind === 'address' && isCustomAddressPart(field.name)) return 'address';
      if (kind === 'phone_number') return 'phone';
      if (kind === 'identity_number') return 'ssn_id';
      if (kind === 'account_number') return 'financial';
    }
    return this.categorizeField(field.name, field.type, field.classification);
  }

  /**
   * Take the name, the addresses and the numbers the copy of a person holds in
   * the target, where an earlier part of the run wrote it: what this part
   * writes names them so, gives their address and their number wherever it
   * meets them, and gives no one else their name while names last.
   */
  carryOnFrom({ record, first, last, addresses = [], numbers = [] }: CopyOfAPerson): void {
    const registry = this.smartAnonymizer.getPersonaRegistry();
    if (first !== undefined && last !== undefined) registry.giveAgain(record, first, last);
    for (const { held, made, own } of addresses) {
      if (own) registry.addresses.own(held, record, made);
      else registry.addresses.of(held, made);
    }
    for (const { held, made } of numbers) this.contactPoints.giveAgain(held, made);
  }

  /** The addresses it gives, for the part that takes the run up to give them again. */
  get addresses(): AddressBook {
    return this.smartAnonymizer.getPersonaRegistry().addresses;
  }

  /** What the mode `everything` anonymizes a field for (`everythingKindOf`), read once for all its rows. */
  private everythingKind(
    objectApiName: string,
    field: PIIFieldInfo,
  ): EveryPersonalFieldKind | undefined {
    let read = this.kinds.get(field);
    if (read?.objectApiName !== objectApiName) {
      read = { objectApiName, kind: everythingKindOf(objectApiName, field, NAMED_BY_A_RULE) };
      this.kinds.set(field, read);
    }
    return read.kind;
  }

  /** The category a field's type and name give it. */
  private categoryByNameAndType(fieldName: string, fieldType: string): ForgeAnonymizationCategory {
    // Match by field type first
    const lowerType = fieldType.toLowerCase();
    if (lowerType === 'email') return 'email';
    if (lowerType === 'phone') return 'phone';
    // A person's name, whatever contact point it stands beside: read as a
    // phone, `Phone_First_Name__c` kept "Marie", which holds no digit to replace.
    if (isPersonNameField(fieldName)) return 'name';
    // A text its API name gives to an email address or a phone number:
    // `SMS_Number__c` fell to `other`, whose default empties the field.
    const contactPoint = contactPointOf(fieldName, fieldType);
    if (contactPoint) return contactPoint;

    // Match by field name patterns
    const lowerName = fieldName.toLowerCase();
    if (lowerName.includes('email')) return 'email';
    if (lowerName.includes('phone') || lowerName.includes('fax') || lowerName.includes('mobile'))
      return 'phone';
    // Every field the detector calls a name, not only the two standard ones:
    // `Last_Name__c` or `MiddleName` fell to `other`, whose default empties the
    // field, and a required custom name then cost its row.
    if (
      lowerName.includes('firstname') ||
      lowerName.includes('lastname') ||
      lowerName === 'name' ||
      namesAPerson(fieldName) ||
      halfOfAName(fieldName) !== undefined
    )
      return 'name';
    // A company's name is a name, made up as one: a lead's is required, and
    // `other` empties it.
    if (lowerName === 'company' || lowerName === 'companyname' || lowerName === 'suppliedcompany')
      return 'name';
    if (
      lowerName.includes('street') ||
      lowerName.includes('address') ||
      lowerName.includes('city') ||
      lowerName.includes('state') ||
      lowerName.includes('postalcode') ||
      lowerName.includes('zip') ||
      lowerName.includes('country')
    )
      return 'address';
    if (
      lowerName.includes('ssn') ||
      lowerName.includes('national_id') ||
      lowerName.includes('passport') ||
      lowerName.includes('driver') ||
      lowerName.includes('license') ||
      lowerName.includes('licence') ||
      namesAnIdentityNumber(apiNameWords(fieldName))
    )
      return 'ssn_id';
    if (
      lowerName.includes('credit') ||
      lowerName.includes('card') ||
      lowerName.includes('cvv') ||
      lowerName.includes('iban') ||
      lowerName.includes('routing') ||
      lowerName.includes('bank')
    )
      return 'financial';

    return 'other';
  }

  /** Get the default anonymization method for a category. */
  getDefaultMethod(category: ForgeAnonymizationCategory): AnonymizationMethod {
    return FORGE_DEFAULT_ANONYMIZATION_RULES[category];
  }

  /** Get default methods for all categories. */
  getDefaults(): Record<ForgeAnonymizationCategory, AnonymizationMethod> {
    return { ...FORGE_DEFAULT_ANONYMIZATION_RULES };
  }

  /**
   * Anonymize one object's rows as a run writes them: each field with the
   * method of its category, a category the request leaves out with its
   * default, and each row's fake values drawn from the persona of its source
   * record.
   *
   * An email field takes an address under `.invalid`; a phone field whose
   * method leaves a number takes a fictional one, drawn from the value it
   * replaces, where the mask kept the last four digits of the real one and a
   * fake was a number of no range kept for fiction.
   *
   * @returns The rows anonymized, in the same order; the rows passed in are
   *   not mutated, and none gains a field, nor loses its `Id`.
   */
  anonymize(request: ForgeAnonymizeRequest): Record<string, unknown>[] {
    return atOnce(this.anonymizing(request));
  }

  /** {@link anonymize}, one row after the other: see `recordByRecord.ts`. */
  *anonymizing(request: ForgeAnonymizeRequest): RecordByRecord<Record<string, unknown>[]> {
    const redact = request.redact ?? [];
    const texts = request.texts ?? [];
    const named = request.fields.length + redact.length + texts.length;
    if (named === 0 && request.keys === undefined) return request.records;
    const rules = { ...this.getDefaults(), ...request.methods };
    const keyed = request.records.map((record, index) => ({
      ...record,
      Id: request.sourceIds[index] ?? '',
    }));
    const { objectApiName, everything } = request;
    const anonymized = yield* this.anonymizingRecords(
      keyed,
      request.fields,
      rules,
      objectApiName,
      everything,
    );
    const ofCategory = (category: ForgeAnonymizationCategory): PIIFieldInfo[] =>
      request.fields.filter(
        (field) => this.categoryOf(objectApiName, field, everything) === category,
      );
    // The email of the records themselves first: the others may hold it too.
    const isOwn = ({ name }: PIIFieldInfo): boolean =>
      personaPartOf(objectApiName, name) === 'email';
    const emailFields = ofCategory('email').sort((a, b) => Number(isOwn(b)) - Number(isOwn(a)));
    // A person's number held as a number, whatever the method but one that
    // empties it: none of the others writes a number.
    const isHeldAsANumber = (field: PIIFieldInfo): boolean =>
      everything === true && isPersonalNumber(this.everythingKind(objectApiName, field));
    const heldAsNumbers = request.fields.filter(
      (field) =>
        isHeldAsANumber(field) &&
        (field.required === true ||
          rules[this.categoryOf(objectApiName, field, everything)] !== 'nullify'),
    );
    const numberFields = NUMBER_METHODS.has(rules.phone)
      ? ofCategory('phone').filter((field) => !isHeldAsANumber(field))
      : [];
    const uniqueFields = request.fields.filter((field) => field.unique === true);
    const rows: Record<string, unknown>[] = [];
    for (const [index, row] of anonymized.entries()) {
      const original = request.records[index];
      const written: Record<string, unknown> = { ...row };
      for (const field of uniqueFields) {
        written[field.name] = this.unique(request.objectApiName, field, original[field.name], row);
      }
      for (const field of heldAsNumbers) {
        written[field.name] = this.numberOver(objectApiName, field, original[field.name]);
      }
      for (const field of emailFields) {
        written[field.name] = this.addressesOver(
          { ...field, objectApiName, isOwn: isOwn(field) },
          { held: original[field.name], asRead: request.asRead?.(index, field.name) },
          written[field.name],
          { method: rules.email, sourceId: request.sourceIds[index] ?? '' },
        );
      }
      for (const field of numberFields) {
        const { name } = field;
        written[name] = this.fictionalNumber(
          original[name],
          written[name],
          field,
          everything === true,
        );
      }
      if (everything === true && rules.name === 'fake') {
        this.namesOfTheirRecords(request, original, written, index);
      }
      this.pastTheMethods(request, original, written, index);
      if ('Id' in original) written['Id'] = original['Id'];
      // The fields asked are those of the source: one the row does not hold,
      // because the target lacks it or it was left out, stays out of it. The
      // org refused the whole record for a birthdate emptied so.
      for (const name of Object.keys(written)) if (!(name in original)) delete written[name];
      rows.push(written);
      yield undefined;
    }
    return rows;
  }

  /**
   * The name whoever wrote in gave, on a case or an email, written as the run
   * writes it on the record it copies of them: a contact read as someone else
   * on the case they had opened.
   */
  private namesOfTheirRecords(
    { fields, names }: ForgeAnonymizeRequest,
    original: Readonly<Record<string, unknown>>,
    written: Record<string, unknown>,
    row: number,
  ): void {
    for (const { name, length, unique } of fields) {
      if (unique === true || typeof written[name] !== 'string') continue;
      const theirs = nameOfTheirRecord(name, original[name], names?.(row));
      if (theirs !== undefined) written[name] = theirs.slice(0, length || undefined);
    }
  }

  /**
   * What a run writes past the category's method. In any mode, a made-up
   * value of its type — of its list, for a picklist (`choiceOf`) — in a field
   * the target requires and the run empties: left empty, a birthdate or a
   * gender had the whole record refused. In the mode `everything`, an empty
   * birthdate — a date no method but emptying replaces —, an empty state or
   * country, which an org with state and country picklists holds to its list,
   * an empty website or company number (`everythingEmpties`), and a long text
   * redacted where it stands: the emails, numbers and identifiers it holds
   * replaced, and the values the row's other fields held replaced by what the
   * run wrote there, then held to the length `fields` gives it, cut at a
   * word. The texts a request names to redact are redacted so in any mode, and
   * nothing else is. The short texts it names (`texts`) have replaced what
   * proves to be personal data alone (`redactShortText`), the name, email and
   * phone of the row known.
   *
   * @param row - The row's place among the records asked, to read what the
   *   source holds of it.
   */
  private pastTheMethods(
    request: ForgeAnonymizeRequest,
    original: Record<string, unknown>,
    written: Record<string, unknown>,
    row: number,
  ): void {
    const digest = (input: string): string =>
      createHmac('sha256', this.redactionKey).update(input).digest('hex');
    const texts: string[] = [...(request.redact ?? [])];
    /** The fields the mode empties, a made-up value where the target requires one. */
    const emptied = new Set<string>();
    for (const field of request.fields) {
      if (request.everything === true) {
        const kind = this.everythingKind(request.objectApiName, field);
        if (everythingEmpties(kind, field.name)) written[field.name] = null;
        if (written[field.name] === null) emptied.add(field.name);
        if (kind === 'free_text' && !texts.includes(field.name)) texts.push(field.name);
      }
      // Emptied, by the mode or by its category's method, a field the org
      // requires had the whole record refused.
      const held = original[field.name];
      if (field.required === true && written[field.name] === null && isHeld(held)) {
        written[field.name] =
          (takesOneOfItsList(field.type)
            ? request.choiceOf?.(row, field.name, written)
            : (this.ownOf(request.objectApiName, field, held) ??
              madeUpWhereRequired(field.type, digest(String(held)), field.length))) ?? null;
      }
    }
    const short = (request.texts ?? []).filter(
      (field) => !texts.includes(field.name) && typeof original[field.name] === 'string',
    );
    const { keys, lostItsEnd } = request;
    if (texts.length === 0 && short.length === 0 && keys === undefined) return;
    // The words typed in a phone field, "Bureau", are any words in a text.
    const worded = request.fields.filter(({ name, type }) => {
      const held = original[name];
      return type.toLowerCase() === 'phone' && typeof held === 'string' && digitsOf(held) === '';
    });
    const values = valuesOfTheRow({
      original,
      written,
      fields: request.fields,
      texts: new Set([...texts, ...[...short, ...worded].map((field) => field.name)]),
      emptied,
      ...(request.asRead ? { asRead: (field: string) => request.asRead?.(row, field) ?? [] } : {}),
      categoryOf: (field) => this.categoryOf(request.objectApiName, field, request.everything),
    });
    const { known, addresses } = values;
    const names = request.names?.(row);
    // An address of someone else in a text is the one their record was given.
    // One met ahead of any record takes the digest, which tells less than a
    // method that keeps a domain or the letters, and is the record's under
    // `fake` alone: under another the record takes what its method writes.
    const book = this.smartAnonymizer.getPersonaRegistry().addresses;
    const isFake = (request.methods.email ?? this.getDefaultMethod('email')) === 'fake';
    const addressOf = (address: string, drawn: string): string =>
      isFake ? book.of(address, drawn) : (book.known(address) ?? drawn);
    // And a number the one the phone field that holds it is given.
    const numberOf =
      request.everything === true
        ? (written: string): string | null => this.contactPoints.inAText(written)
        : undefined;
    for (const name of texts) {
      const held = original[name];
      // Held to its field's length: the address redact writes is longer than
      // a short one it replaces, and the org refused the record as too long.
      // The source's length, counted in UTF-16 code units by the org as by
      // `String.length`: a text redact left as it was read fits it, and is
      // not cut.
      const length = request.fields.find((field) => field.name === name)?.length;
      written[name] =
        typeof held === 'string'
          ? redactText(held, {
              known,
              addresses,
              names,
              digest,
              length,
              addressOf,
              numberOf,
              machines: request.everything === true,
              lostItsEnd: lostItsEnd && (() => lostItsEnd(name)),
            })
          : held;
    }
    redactShortTexts(short, original, written, {
      values,
      names,
      digest,
      addressOf,
      numberOf,
      lostItsEnd,
    });
    if (keys) readKeys(keys, original, { values, names, digest, addressOf });
  }

  /**
   * What a field the target holds unique takes of a value read: never one
   * value for every row — `[REDACTED]`, a mask's last four characters, a
   * persona's name —, which the target refuses on the second row naming the
   * first's record, and the writer then links the row to it, one person of
   * the source merged into another's copy. A pseudonym of the value read
   * instead, distinct for distinct values (`DistinctPseudonyms`); emptied
   * where the method empties the field, an empty value repeating without a
   * refusal. An empty value stays so: `redact` wrote `[REDACTED]` in every
   * one. A number is emptied, or a value that is no text: no pseudonym of
   * letters fits the field, and `redact` wrote `[REDACTED]` in every row.
   */
  private unique(
    objectApiName: string,
    field: PIIFieldInfo,
    held: unknown,
    anonymized: Record<string, unknown>,
  ): unknown {
    const now = anonymized[field.name];
    if (held === null || held === undefined || held === '') return held;
    if (typeof held !== 'string' || NUMBER_TYPES.has(field.type.toLowerCase())) return null;
    if (now === null || now === undefined || now === '') return null;
    return this.distinct.of(objectApiName, field.name, held, field.length, field.type);
  }

  /**
   * The number written in place of a person's in a field of numbers, in the
   * mode `everything`: made up, the same for the same number wherever the run
   * meets it, and no other record's in a field the target holds unique. No
   * method writes a number: such a field was copied as read where its name was
   * none the detector reads, `Mobile__c`, and emptied otherwise. Empty where
   * none fits the field, and an empty field stays so.
   */
  private numberOver(
    objectApiName: string,
    { name, type, precision, scale, digits, unique, required }: PIIFieldInfo,
    held: unknown,
  ): unknown {
    if (!isHeld(held)) return held;
    const takes = takesOf({ type, precision, scale, digits, unique, nillable: required !== true });
    return (
      this.apart.personalNumber(
        { objectApiName, fieldApiName: name, method: 'fake', config: {}, ...takes },
        held,
      ) ?? null
    );
  }

  /**
   * A value of its own for a field the target requires and holds unique: the
   * number made up where one is required is the same in every row, which the
   * target refuses from the second on.
   */
  private ownOf(
    objectApiName: string,
    { name, type, length, unique }: PIIFieldInfo,
    held: unknown,
  ): string | number | undefined {
    if (unique !== true) return undefined;
    return this.apart.madeUp(
      {
        objectApiName,
        fieldApiName: name,
        method: 'fake',
        config: {},
        ...takesOf({ type, length, unique, nillable: false }),
      },
      held,
    );
  }

  /**
   * What an email field, or a text named for one, takes in place of what it
   * held: for each address of it one under a domain no address is ever
   * delivered to, the same wherever the clone meets that address
   * (`AddressBook`). The recipients of an email were given one token for them
   * all, which is no address, and the target refused the email; given
   * addresses of their own, its relations tied it to nobody.
   *
   * An email field holds one address or none. A text that holds none keeps
   * what the method made of it, but for the recipients of an email, which
   * takes addresses alone; so does one the target holds unique, which
   * {@link unique} wrote.
   *
   * @param read - What the row held, and what the source holds where a stage
   *   before this one wrote over it: a list too long for the endings that
   *   stage gives its addresses holds others in their place.
   * @param now - What the method made of the whole value.
   */
  private addressesOver(
    field: PIIFieldInfo & { objectApiName: string; isOwn: boolean },
    read: { held: unknown; asRead?: readonly unknown[] | undefined },
    now: unknown,
    by: { method: AnonymizationMethod; sourceId: string },
  ): unknown {
    const maxLength = field.length !== undefined && field.length > 0 ? field.length : undefined;
    const typed = field.type.toLowerCase() === 'email';
    const value = readOf(read.held, read.asRead);
    if (typeof value !== 'string' || value === '' || typeof now !== 'string') {
      return this.undeliverable(now, field);
    }
    const { addresses } = this.smartAnonymizer.getPersonaRegistry();
    if (typed) {
      const made = this.undeliverable(now, field);
      if (typeof made !== 'string' || made === '') return made;
      if (field.isOwn) return addresses.own(value, by.sourceId, made);
      if (by.method === 'fake' && field.unique !== true) return addresses.of(value);
      const given = addresses.of(value, made);
      return field.unique === true ? made : given;
    }
    const isList = addressesOf(value).length > 0 || holdsRecipients(field.name);
    if (!isList || field.unique === true) return this.undeliverable(now, field);
    const list = eachAddress(value, (address) => this.addressOfAList(address, by, field), {
      maxLength,
    });
    return list === '' && now !== '' ? this.undeliverable(now, field) : list;
  }

  /**
   * What a list takes in place of one address, whatever the method: the one
   * the run gave it already, or one it keeps for the record the address is of.
   * An email written ahead of the contact it names had its recipient under one
   * address and the contact under another, and Salesforce, tying a relation by
   * the contact's own, added the contact to the recipients.
   */
  private addressOfAList(
    address: string,
    by: { method: AnonymizationMethod; sourceId: string },
    field: PIIFieldInfo & { objectApiName: string },
  ): string {
    const { addresses } = this.smartAnonymizer.getPersonaRegistry();
    if (by.method === 'fake') return addresses.of(address);
    const known = addresses.known(address);
    if (known !== undefined) return known;
    const made = this.addressBy(by, field, address);
    // Taken out by the method: no address to give it elsewhere.
    return made === '' ? made : addresses.of(address, made);
  }

  /** One address of a text as a method other than a made-up one writes it. */
  private addressBy(
    { method, sourceId }: { method: AnonymizationMethod; sourceId: string },
    { objectApiName, name }: PIIFieldInfo & { objectApiName: string },
    address: string,
  ): string {
    const rule = {
      objectApiName,
      fieldApiName: name,
      method,
      piiCategory: 'PII' as const,
      aiConfidence: 1,
      userOverridden: false,
    };
    const [row] = this.smartAnonymizer.anonymize(
      [{ Id: sourceId, [name]: address }],
      [rule],
      objectApiName,
    );
    const made = asUndeliverableAddress(row[name], this.contactPoints);
    return typeof made === 'string' ? made : '';
  }

  /**
   * What an email field takes of its anonymized value: an address under a
   * domain no address is ever delivered to. An email field holds one address
   * or none (`asUndeliverableAddress`); a text of the category has each
   * address in it put under `.invalid`, a method that keeps the domain having
   * kept a real one.
   */
  private undeliverable(value: unknown, field: PIIFieldInfo): unknown {
    const maxLength = field.length !== undefined && field.length > 0 ? field.length : undefined;
    if (field.type.toLowerCase() === 'email') {
      return asUndeliverableAddress(value, this.contactPoints, maxLength ?? EMAIL_FIELD_LENGTH);
    }
    if (typeof value !== 'string') return value;
    return this.contactPoints.addressesIn(
      value.replace(/@example\.com(?![\w.-])/gi, NOWHERE),
      maxLength,
    );
  }

  /**
   * The fictional number a phone field takes for the value it held, within the
   * field's length. An empty one stays empty: `fake` gave it a persona's
   * number of its own. A value with no digit holds no number, and stays as it
   * was in the mode `standard`; in the mode `everything` no word of it is
   * copied, as "voir Mme Martin" names someone (`numberAlone`).
   */
  private fictionalNumber(
    held: unknown,
    anonymized: unknown,
    field: PIIFieldInfo,
    everything: boolean,
  ): unknown {
    if (typeof held !== 'string') return anonymized;
    if (!everything && digitsOf(held) === '') return held;
    const maxLength = field.length !== undefined && field.length > 0 ? field.length : undefined;
    const unique = field.unique === true;
    // A text holds as many numbers as were typed in it: one for each.
    const several =
      field.type.toLowerCase() === 'phone' || unique
        ? undefined
        : eachNumber(held, (number) => this.contactPoints.phone(number) ?? '', { maxLength });
    return (
      several ??
      (everything
        ? this.contactPoints.numberAlone(held, maxLength, unique)
        : this.contactPoints.phone(held, maxLength))
    );
  }

  /**
   * Anonymize records using category-level rules.
   * Converts category rules to field-level rules for SmartAnonymizer.
   *
   * @param records - Records to anonymize.
   * @param piiFields - PII field metadata (name + Salesforce type).
   * @param categoryRules - Anonymization method per category.
   * @param objectApiName - Salesforce object API name.
   * @param everything - The run is in the mode `everything` ({@link categoryOf}).
   * @returns Anonymized records (cloned, originals not mutated).
   */
  anonymizeRecords(
    records: Record<string, unknown>[],
    piiFields: PIIFieldInfo[],
    categoryRules: Record<ForgeAnonymizationCategory, AnonymizationMethod>,
    objectApiName: string,
    everything?: boolean,
  ): Record<string, unknown>[] {
    return atOnce(
      this.anonymizingRecords(records, piiFields, categoryRules, objectApiName, everything),
    );
  }

  /** {@link anonymizeRecords}, one record after the other. */
  private *anonymizingRecords(
    records: Record<string, unknown>[],
    piiFields: PIIFieldInfo[],
    categoryRules: Record<ForgeAnonymizationCategory, AnonymizationMethod>,
    objectApiName: string,
    everything?: boolean,
  ): RecordByRecord<Record<string, unknown>[]> {
    // Convert category rules to per-field AnonymizationRule[]
    const rules: AutopilotAnonymizationRule[] = piiFields.map((field) => {
      const category = this.categoryOf(objectApiName, field, everything);
      return {
        objectApiName,
        fieldApiName: field.name,
        // No method writes a value a picklist, a date, a number or a checkbox takes: a
        // digest in a card's expiry date cost the row.
        method: takesNoText(field.type) ? ('nullify' as const) : categoryRules[category],
        ...(everything === true
          ? {
              ...addressPartOfRule(objectApiName, field.name),
              ...nameOfAddressRule(field.name),
              ...(field.namePart ? { namePart: field.namePart } : {}),
            }
          : {}),
        // Its type alone says a checkbox is unticked, not emptied.
        ...(field.type === 'boolean' ? { fieldType: field.type } : {}),
        piiCategory: 'PII' as const,
        aiConfidence: 1,
        userOverridden: false,
        // An address is held to its field where it is put under `.invalid`.
        ...(category !== 'email' && field.length !== undefined && field.length > 0
          ? { fieldLength: field.length }
          : {}),
      };
    });

    // Clone records to avoid mutation
    const cloned = records.map((r) => ({ ...r }));
    yield* forEachRecord(cloned, (record) => {
      this.smartAnonymizer.anonymize([record], rules, objectApiName);
    });
    return cloned;
  }
}

/** What a run anonymizes with: see {@link anonymizerOf}. */
export interface AnonymizerOfARun {
  anonymize: (request: ForgeAnonymizeRequest) => Record<string, unknown>[];
  /**
   * The same, the process given back between two rows, for those a run writes:
   * `between` holds it while the run is paused, and throws once it is cancelled.
   */
  rows: (
    request: ForgeAnonymizeRequest,
    between: () => Promise<void>,
  ) => Promise<Record<string, unknown>[]>;
  /** Absent for one injected, which draws nothing for the run. */
  carryOnFrom?: (copy: CopyOfAPerson) => void;
}

/**
 * What a run makes values up with: its anonymizer, none of one that does not
 * anonymize, and what neutralizes its contact points, none of one that keeps
 * them. Both draw with the run's key, kept apart from its journal: each of its
 * parts draws the same with it. A run that keeps no journal has none.
 */
export function madeUpWith(
  deps: { anonymize?: AnonymizerOfARun['anonymize'] },
  config: {
    anonymization?: { everything?: boolean } | undefined;
    keepContactPoints?: boolean;
    upsertMode?: string;
  },
  journal: Pick<ForgeRunStore, 'keepAddresses' | 'maskingKey'> | undefined,
): { anonymizer: AnonymizerOfARun | null; contactPoints: ContactPointNeutralizer | null } {
  const { anonymization, keepContactPoints, upsertMode } = config;
  const key = anonymization || !keepContactPoints ? journal?.maskingKey() : undefined;
  const everything = anonymization?.everything === true;
  // An upsert matches by external id: one written neutralized is drawn the
  // same from one run to the next, or the next run matches nothing.
  const contactPoints = new ContactPointNeutralizer(key, {
    upsertKeys: upsertMode === 'auto',
    anyWriting: everything,
  });
  return {
    // One for both: the number a text says is the one its phone field was given.
    anonymizer: anonymization
      ? anonymizerOf(deps, key, journal, everything ? contactPoints : undefined)
      : null,
    contactPoints: keepContactPoints ? null : contactPoints,
  };
}

/**
 * The anonymizer a run uses: the one injected, or one of the run's own — so
 * the fake values and hashes of one run are keyed apart from the next.
 */
function anonymizerOf(
  { anonymize: injected }: { anonymize?: AnonymizerOfARun['anonymize'] },
  key: string | undefined,
  journal?: Pick<ForgeRunStore, 'keepAddresses'>,
  contactPoints?: ContactPointNeutralizer,
): AnonymizerOfARun {
  if (injected) return { anonymize: injected, rows: async (request) => injected(request) };
  const anonymizer = new ForgeAnonymizer(undefined, key, contactPoints);
  const { addresses } = anonymizer;
  journal?.keepAddresses(contactPoints ? together(addresses, contactPoints) : addresses);
  return {
    anonymize: (request) => anonymizer.anonymize(request),
    rows: (request, between) => lettingOthersAnswer(anonymizer.anonymizing(request), between),
    carryOnFrom: (copy) => anonymizer.carryOnFrom(copy),
  };
}
