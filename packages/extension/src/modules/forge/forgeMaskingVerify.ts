/**
 * Whether a Forge clone that anonymized left a value of its source in the
 * target: each record the run created, read in the target, set against its
 * source record, read again in the source by the id the run's id map keeps —
 * the verification of a masking (`verifyMasking`), its kept values the
 * source's own.
 *
 * Verify read the run's records back for their presence, their lookups and
 * their changes, and nothing of their values; the report of an anonymized
 * run said which fields it anonymized and nothing read them again. A value
 * the target's automation wrote back, a long text the mode standard copied
 * with an address in it, a field the selection left out, all stayed in the
 * copy while the run read as anonymized. Counted per object and per field,
 * as a masking's verification counts them:
 * - a value left: an anonymized field of the copy that still holds the
 *   source's value;
 * - a value found elsewhere: an address, a number or a full name of the
 *   source's anonymized fields in another text field of the copy; and the
 *   full name of any person of the run — a first and a last name, or a name
 *   whole, the run anonymized on a record — in a text field of any copy the
 *   run did not write whole: a case's subject naming a contact of the run,
 *   which the run leaves past the names it keeps, or where it could not read
 *   them (`RunNames`). In the mode `everything`, a last name after a civility
 *   too, "Mme Lindqvist", and either name alone in a text about its person.
 *   The name a copy holds now is no other's, nor is one
 *   the source did not hold in a text the run redacted, and a field nobody writes is not read — a
 *   source anonymized before holds names drawn from the same names, and a
 *   contact's composed `Name` read as another copy's. In the mode
 *   `everything`, so is the name of someone the source records point at and
 *   the run did not copy (`PeopleOfTheCopies`); one no record points at is
 *   found by nothing. In the mode `everything`, so is
 *   the name of a company the run anonymized, with its legal form or without
 *   it, in a text the run redacted of a copy whose record is tied to it, as
 *   the run looks for one (`CompaniesOfTheRun`), and that of an account the
 *   run did not copy;
 * - a contact point that still reaches someone: an address under no domain
 *   kept from resolving, a number out of the range kept for fiction, in an
 *   email or a phone field the run anonymized — in every one when it
 *   neutralized the contact points, as it does unless told to keep them.
 * In the mode `everything`, the fields the mode names and the run's graph did
 * not are compared with those it anonymized (`fieldsNoNodeNamed`), and named
 * apart where a copy holds the source's value: the run was handed a graph read
 * in another mode, and its report said everything was anonymized. So are, in
 * either mode, those of a graph that selected none on any object: it was read
 * for a run that did not anonymize.
 * Counted besides, no value left: a phone number the source already held in
 * the range kept for fiction, which the run copies as it is
 * (`alreadyFictional`).
 * Listed besides, no value left and nothing the verdict counts: in the mode
 * `everything`, a text to read again, holding the name whoever wrote in gave,
 * on a web form or as an email's sender, where it is about no message of
 * theirs. The run leaves it there, as "Microsoft Teams" is a tool in any other
 * text, and it may be a person's.
 * A source record modified after the run began is compared all the same and
 * counted apart: what it held when it was copied may be gone. One the source
 * no longer gives back is counted apart, never compared. So are the copies
 * of an object the run anonymized as it wrote them, by its detector, when its
 * record does not say which fields: counted as not read.
 *
 * Each org is read by Id, two hundred records a request, under the user's
 * field-level security: an anonymized field the source does not show is
 * named and left uncompared. The requests of both orgs are held to one bound,
 * half of it for each (`boundOfBothOrgs.ts`). The names of the run are read from the source before
 * any copy when the comparison would know one too late — a copy's texts are
 * read once —: a request more per two hundred records of each object holding
 * them, unless one object read first in one batch holds them all. Nothing
 * read is kept past its batch but those names, held for the time of the
 * verification, and nothing of a value leaves the comparison: counts, names
 * of fields, and the ids of the copies, for the page to open. Who the records
 * point at is read before the copies too, with the requests the comparison
 * itself leaves of the bound: past it, the verification says it stopped there.
 */

import {
  FIELDS_NOT_RECORDED,
  type ForgeFieldsAnonymized,
  type ForgeGraph,
  type ForgeRunObjectRecords,
  type MaskingFoundElsewhere,
  type MaskingReachable,
  type MaskingReachableAs,
  type MaskingToReadAgain,
  type MaskingToReadAs,
  type MaskingVerification,
  type MaskingVerifiedObject,
  type NumberRoom,
  type RunAnonymizationMode,
} from '@sandforge/shared';

import { RequestBoundError } from '../../core/connection/requestTally.js';
import { byIdReads } from '../dataops/archivedActivities.js';
import { sharingBound, type ShareOfBound, type TalliesOfBothOrgs } from './boundOfBothOrgs.js';
import {
  ABOUT_A_MESSAGE,
  addressOfASender,
  everythingEmpties,
  everythingKindOf,
  isTypedByASender,
  namesSomeoneWhole,
  NAMED_BY_A_RULE,
} from '../dataops/everyPersonalField.js';
import { digitsOf } from '../../core/common/contactPointLists.js';
import { holdsNobodysNumber, isKeptForFiction } from '../dataops/madeUpNumbers.js';
import { numberRoomOf } from './describeBounds.js';
import { nameFieldsOf } from './namesOfTheRun.js';
import {
  VERIFY_IDS_SHOWN,
  VERIFY_MAX_REQUESTS,
  codeOf,
  readGroups,
  verifyMasking,
  type MaskingRuleKept,
} from '../dataops/maskingVerification.js';
import { RECORDS_PER_CALL, isRecordId, readRecordsById } from '../dataops/RecordRemoval.js';
import { isPersonObject } from '../dataops/personObjects.js';
import { mayBeWhatIsMadeUp, takesOneOfItsList } from '../dataops/requiredValues.js';
import { fieldsSomeoneWrites, holdsFullName } from '../dataops/runFullNames.js';
import { isFirstNameField, isOtherFirstNameField } from '../dataops/firstNameFields.js';
import { CompaniesOfTheRun } from './companiesOfTheRun.js';
import { LastNamesGiven } from '../dataops/lastNamesGiven.js';
import { lengthsOf } from '../dataops/namesCutShort.js';
import { aloneKeyOf, halvesSay, lastKeyOf, PeopleOfTheRun } from './peopleOfTheRun.js';
import { PeopleOfTheCopies } from './peopleOfTheCopies.js';
import { ForgeAnonymizer } from './ForgeAnonymizer.js';
import { holdsWhatARedactionReplaces, type FieldsNoNodeNamed } from './fieldsNoNodeNamed.js';
import { knowsItsFields } from './GraphDiscoveryService.js';
import { CLOCK_LEEWAY_MS } from './ForgeRunRemoval.js';
import { RequiredPicklistsKept } from './requiredPicklistsKept.js';
import type { VerifiedOrg } from './RunVerifier.js';
import {
  isFictionalNumber,
  keepsItsNumber,
  keepsNoWord,
} from './stages/ContactPointNeutralizer.js';
import { drawnContactPointOf } from './stages/contactPointForms.js';

/**
 * What a verification of a clone's values reads of either org: its describes,
 * its records by Id, and through `queryAll` the tasks and events it archived
 * since the run, which a plain query leaves out: such a copy was counted gone.
 */
export type CloneOrg = Pick<VerifiedOrg, 'describe' | 'query' | 'queryAll'>;

/** A clone whose values are verified, as its history entry or its summary keeps it. */
export interface CloneToVerify {
  /** The run, by its history entry's id or its summary's name: what the attestation names it by. */
  runId: string;
  /**
   * Per object, the run's records by their ids in the target: what it
   * created, less what its removals took.
   */
  records: readonly ForgeRunObjectRecords[];
  /** Source id to target id, as the run kept it: what each copy is set against. */
  remapTable: Readonly<Record<string, string>>;
  /** Per object, the source fields the run anonymized. */
  anonymized: Readonly<Record<string, readonly string[]>>;
  /**
   * Per object, those of `anonymized` the target did not show as the run
   * wrote (`ForgeFieldsAnonymized.notInTarget`): no copy holds one. Looked
   * for in the other texts of the copies as the rest is, and, the target
   * still not showing it, named apart and not as left uncompared.
   */
  notInTarget?: Readonly<Record<string, readonly string[]>>;
  /**
   * Per object, the short texts the mode `everything` read for the personal
   * data they hold (`ExecutionSummary.shortTexts`), by source name: compared
   * as the run wrote them, as a long text it redacted is, and read for a name
   * of the run — an object it anonymized no field of among them.
   */
  shortTexts?: Readonly<Record<string, readonly string[]>>;
  /**
   * Per object, the personal fields of its describe no node of the run's
   * graph named, or none of its nodes selected (`fieldsNoNodeNamed`): the run
   * copied them without anyone being told, and those it did not anonymize as
   * it wrote are compared too.
   */
  notNamed?: FieldsNoNodeNamed;
  /** What it anonymized: in `everything`, long texts are redacted where they stand. */
  mode: RunAnonymizationMode;
  /** Whether it neutralized every address and phone number, as it does unless told to keep them. */
  contactPointsNeutralized: boolean;
  /** Set on a run that kept the owners by name: it looked for no user in its texts. */
  ownersKept?: true;
  /** Per object, a source field and the target field the run wrote it under. */
  fieldMappings?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** When the run began: a source record modified after it changed since. */
  startedAt?: Date;
  /**
   * Set on a run that retried another, or took it up where it stopped: its
   * texts may hold a made-up name no copy holds, the run before having given
   * the person another.
   */
  takenUp?: true;
  /**
   * Objects of `records` the run may have anonymized fields of as it wrote
   * them though its record names none: one kept before a run named what its
   * detector chose. Their copies are counted as not read
   * (`FIELDS_NOT_RECORDED`), never compared: they used to be left out of
   * every count, and the verdict said every copy was read.
   */
  fieldsNotRecorded?: readonly string[];
}

/** How a verification of a clone's values is run. */
export interface CloneVerifyOptions {
  verificationId: string;
  /** The org the run wrote to, as the page names it. */
  target: { name: string; type?: string };
  /** The org it read from, as the page names it. */
  source: { name: string; type?: string };
  /** The most requests both orgs are sent together. Default {@link VERIFY_MAX_REQUESTS}. */
  maxRequests?: number;
  /** Those of them the command sent both orgs before the verification began. */
  alreadySent?: number;
  /** Where what each org is sent for the verification is counted, its connection among them. */
  tallies?: TalliesOfBothOrgs;
  idsShown?: number;
  signal?: AbortSignal;
  now?: () => number;
}

/**
 * The fields a run anonymized, per object, as its graph selected them: those
 * of every node that knows its fields, included or not — a node left out of
 * the copy still has a parent of it written as the selection says — each once.
 */
export function anonymizedFieldsOfGraph(
  graph: Pick<ForgeGraph, 'nodes'>,
): Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  for (const node of graph.nodes) {
    if (!knowsItsFields(node)) continue;
    const names = [...new Set(node.anonymizeFields ?? [])];
    if (names.length > 0) fields[node.objectApiName] = names;
  }
  return fields;
}

/**
 * What a run anonymized, per object: what its graph selected, and what it
 * named as it wrote its rows (`ForgeExecutionResult.anonymizedAsWritten`) —
 * the fields its detector chose on an object no node knew the fields of, a
 * parent read from outside the graph, which the graph never names —, those
 * the target did not show among them. Each field once.
 */
export function anonymizedOfRun(
  selected: Readonly<Record<string, readonly string[]>>,
  asWritten: readonly ForgeFieldsAnonymized[] | undefined,
): Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  for (const [object, names] of Object.entries(selected)) fields[object] = [...names];
  for (const { objectApiName, fields: written, notInTarget = [] } of asWritten ?? []) {
    const names = [...written, ...notInTarget];
    if (names.length === 0) continue;
    const object =
      Object.keys(fields).find((k) => k.toLowerCase() === objectApiName.toLowerCase()) ??
      objectApiName;
    fields[object] = [...new Set([...(fields[object] ?? []), ...names])];
  }
  return fields;
}

/**
 * The objects of a run's records no node of its graph knows the fields of:
 * those its detector chose the fields of as it wrote them, which a record
 * kept before a run named those leaves unsaid. Each once.
 */
export function objectsNoNodeKnows(
  graph: Pick<ForgeGraph, 'nodes'>,
  records: readonly ForgeRunObjectRecords[],
): string[] {
  const known = new Set(
    graph.nodes.filter(knowsItsFields).map((node) => node.objectApiName.toLowerCase()),
  );
  return [
    ...new Set(
      records.map((r) => r.objectApiName).filter((object) => !known.has(object.toLowerCase())),
    ),
  ];
}

/** A statement as `byIdReads` asks it of an org: through the recycle bin for a task or an event. */
function readOf(
  org: CloneOrg,
  soql: string,
  ask?: { scanAll?: boolean },
): ReturnType<CloneOrg['query']> {
  return ask?.scanAll === true ? org.queryAll(soql) : org.query(soql);
}

/** A record by its first fifteen characters, whichever length its id is written in. */
function keyOf(id: string): string {
  return id.slice(0, 15);
}

/** An object's entry of a map keyed by API name, whatever the case it is written in. */
function ofObject<T>(map: Readonly<Record<string, T>> | undefined, object: string): T | undefined {
  if (!map) return undefined;
  if (object in map) return map[object];
  const key = Object.keys(map).find((k) => k.toLowerCase() === object.toLowerCase());
  return key === undefined ? undefined : map[key];
}

/** A field of a describe, as far as it is read here, with the digits it takes where it holds numbers. */
interface VerifiedField extends NumberRoom {
  name: string;
  type: string;
  /** The org may not leave it empty: emptied, the run wrote a value of its own there. */
  required?: true;
  /** Of a picklist, whether it takes the values of its list alone, and the field that controls it. */
  restricted?: true;
  controllerName?: string;
  /** The compound it is a part of, as the describe gives it. */
  compoundFieldName?: string;
  /** Of a lookup, the objects it points at. */
  referenceTo?: string[];
  /** Whether people write it: what the org computes says nothing of whose the record is. */
  createable?: boolean;
  updateable?: boolean;
  calculated?: boolean;
}

/** The fields of a describe, as far as they are read here. */
function fieldsOf(described: unknown): VerifiedField[] {
  const fields = (described as { fields?: unknown } | null)?.fields;
  if (!Array.isArray(fields)) return [];
  return fields.flatMap((field: unknown) => {
    const { name, type, compoundFieldName, referenceTo, nillable, ...rest } = (field ??
      {}) as Partial<Record<keyof VerifiedField | 'nillable' | 'restrictedPicklist', unknown>>;
    const { createable, updateable, calculated, ...picklist } = rest;
    return typeof name === 'string'
      ? [
          {
            name,
            type: typeof type === 'string' ? type : '',
            ...(nillable === false ? { required: true as const } : {}),
            ...(picklist.restrictedPicklist === true ? { restricted: true as const } : {}),
            ...(typeof picklist.controllerName === 'string'
              ? { controllerName: picklist.controllerName }
              : {}),
            ...(typeof compoundFieldName === 'string' ? { compoundFieldName } : {}),
            ...(Array.isArray(referenceTo) && referenceTo.length > 0
              ? { referenceTo: referenceTo.map(String) }
              : {}),
            ...(createable === false ? { createable } : {}),
            ...(updateable === false ? { updateable } : {}),
            ...(calculated === true ? { calculated } : {}),
            ...numberRoomOf(field as Parameters<typeof numberRoomOf>[0]),
          },
        ]
      : [];
  });
}

/** An address within a text, as the run's contact point stage finds one. */
const ADDRESS_IN_TEXT = /[^\s@]+@[^\s@]+\.[^\s@]+/;

/** Digits a number takes at the least to be dialled, as the contact point stage reads one in a text. */
const DIALLED_DIGITS = 7;

/**
 * How the run wrote an anonymized field, for what makes a value it wrote the
 * value it read: `redacted`, a long text the mode `everything` redacted where
 * it stands; `number`, a field of a phone, which a number already of the
 * range kept for fiction leaves as it was, and in the mode `standard` a value
 * holding no number (`keepsNoWord`, `keepsItsNumber`, as the run reads it);
 * `addresses`, a text of an email, which a value holding no
 * address leaves as it was; `unticked`, a checkbox, which the run unticks
 * whatever it held. Any other field the run wrote otherwise.
 */
type WrittenAs = 'redacted' | 'number' | 'addresses' | 'unticked';

/** A field of the source, and the name the copy holds it under. */
interface ReadColumn {
  source: string;
  target: string;
}

/** One object of the clone as it is planned and read. */
interface ObjectPlan {
  objectApiName: string;
  /** Each copy and its source record. */
  pairs: Array<{ target: string; source?: string }>;
  /** Source field names to read, and the target names they are compared under. */
  columns: ReadColumn[];
  /**
   * The first and the last name a person of the object is found by, as the run
   * finds one (`nameFieldsOf`): one at least of `columns`, the other read for
   * the full name alone and compared with nothing, when the run copied it as
   * it was.
   */
  person?: { first: ReadColumn; last: ReadColumn };
  /** Whether its records are people the run named by their `Name`, on an object an admin added (`isPersonObject`). */
  byTheirName?: boolean;
  /** The object's fields, as the source describes them. */
  fields: readonly VerifiedField[];
  /** The source field that holds the name of the company a record is, in the mode `everything`. */
  company?: string;
  /** The source's lookups, and what each points at; those read besides `columns` by their name alone. */
  lookups: Array<{ name: string; to: string[] }>;
  /** The source's fields of the addresses given beside the names of whoever wrote in, read by their name. */
  addresses: string[];
  /** The anonymized fields the source does not show, by their target names. */
  unseen: string[];
  /** The personal fields the run neither anonymized nor said it left, by their target names lower-cased. */
  notAnonymized: Set<string>;
  /** Whether the source keeps when its records were last modified, and under which field. */
  modifiedField?: string;
  /** Why the source refused the object, as a code. */
  refused?: string;
  /** The target refused a read of the object: what is left of it is not read. */
  targetRefused?: boolean;
  /** Target requests the last batch took: what the next one is expected to take. */
  targetPerBatch: number;
  changed: number;
  sourceGone: number;
  /** How the run wrote each field, by its target name lower-cased. */
  writtenAs: Map<string, WrittenAs>;
  /** Those it read as a text of one line. */
  ofOneLine: Set<string>;
  /**
   * The type of each anonymized field the target requires, by its name there
   * lower-cased: a value the run writes in place of nothing — one date, one
   * value of a picklist — may be the one read (`mayBeWhatIsMadeUp`).
   */
  required: Map<string, string>;
  /**
   * Of these, the picklists, whose value depends on the record's type and on
   * the field that controls them: the source fields it does, and the copies
   * noted as they are read, to tell the run's value from one it left.
   */
  picklists: Map<string, { source: string; among: string[] }>;
  picklistsKept: RequiredPicklistsKept;
  /** The source's name of a field, by its name in the target lower-cased. */
  inSource: ReadonlyMap<string, string>;
  /** The email and phone fields of the copies read for a contact point, by target name. */
  reach: Map<string, MaskingReachableAs>;
  reached: Map<string, MaskingReachable>;
  /**
   * The text fields of the copies read for a full name of the run, by target
   * name lower-cased: each but those the run wrote whole — a long text it
   * redacted where it stands is read.
   */
  searched: Map<string, string>;
  /** How many characters each field of the source takes, by its name in lower case. */
  lengths: ReadonlyMap<string, number>;
  /** Per text field and what was found, the copies holding a name of another record of the run. */
  namesFound: Map<string, { found: MaskingFoundElsewhere; ids: Set<string> }>;
  /** Per text field, the copies holding a name whoever wrote in gave, about another message. */
  toReadAgain: Map<string, { found: MaskingToReadAgain; ids: Set<string> }>;
}

/**
 * Whether the run, which copied no account, was told to write the name of
 * those it knows as read: a part taken up after the accounts went in, whose
 * texts keep that name on purpose.
 *
 * @param describe - The source's describe of an object; undefined when it is not given.
 */
async function accountsWrittenAsRead(
  clone: CloneToVerify,
  describe: (objectApiName: string) => Promise<unknown>,
): Promise<boolean> {
  if (ofObject(Object.fromEntries(clone.records.map((r) => [r.objectApiName, r])), 'Account')) {
    return false;
  }
  const chosen = ofObject(clone.anonymized, 'Account');
  const notNamed = ofObject(clone.notNamed, 'Account');
  const nameAmong = (selected: readonly string[]): boolean =>
    nameFieldsOf({ objectApiName: 'Account', selected: [...selected], fields: [] }).company !==
    undefined;
  if ((!chosen && !notNamed) || nameAmong(chosen ?? [])) return false;
  if (!notNamed) return true;
  const described = await describe('Account');
  return described !== undefined && !nameAmong(notNamed(described));
}

/** The text types a full name of the run is looked for in, as a masking's verification reads them. */
const TEXT_TYPES: ReadonlySet<string> = new Set([
  'string',
  'textarea',
  'email',
  'phone',
  'url',
  'combobox',
  'encryptedstring',
]);

/** Whether a source field of a plan holds a person's name whole. */
const holdsAWhole = ({ objectApiName, byTheirName }: ObjectPlan, name: string): boolean =>
  namesSomeoneWhole(objectApiName, name) || (name === 'Name' && byTheirName === true);

/** The source fields a plan's records are read by, each once. */
function fieldsReadOf(plan: ObjectPlan): string[] {
  const { columns, person, lookups, addresses, modifiedField, picklists } = plan;
  return [
    ...new Set([
      ...columns.map((c) => c.source),
      ...(person ? [person.first.source, person.last.source] : []),
      ...[...picklists.values()].flatMap(({ among }) => among),
      ...lookups.map(({ name }) => name),
      ...addresses,
      ...(modifiedField ? [modifiedField] : []),
    ]),
  ];
}

/**
 * The source fields the value a run writes in a required picklist depends on,
 * as `requiredChoices` picks it: of a list the target restricts, the record's
 * type and the field that controls the picklist — or, that one anonymized
 * too, and so given one value as well, the field that controls it.
 */
function picklistDependsOn(
  field: VerifiedField,
  inTarget: readonly VerifiedField[],
  { columns, inSource }: Pick<ObjectPlan, 'columns' | 'inSource'>,
): string[] {
  if (field.restricted !== true) return [];
  const anonymized = new Set(columns.map(({ target }) => target.toLowerCase()));
  const seen = new Set<string>();
  let controller = field.controllerName?.toLowerCase();
  while (controller !== undefined && anonymized.has(controller) && !seen.has(controller)) {
    seen.add(controller);
    const name = controller;
    controller = inTarget
      .find((other) => other.name.toLowerCase() === name)
      ?.controllerName?.toLowerCase();
  }
  return ['recordtypeid', controller].flatMap((name) => inSource.get(name ?? '') ?? []);
}

/** The texts of a source record the run redacted where they stand, by their target names lower-cased. */
function redactedTextsOf(
  { columns, writtenAs }: ObjectPlan,
  row: Readonly<Record<string, unknown>>,
): Map<string, string> {
  const texts = new Map<string, string>();
  for (const { source, target } of columns) {
    const held = row[source];
    if (writtenAs.get(target.toLowerCase()) === 'redacted' && typeof held === 'string') {
      texts.set(target.toLowerCase(), held);
    }
  }
  return texts;
}

/**
 * Whether a copy's phone field holds a word its source's does, whatever
 * became of the number beside it: "+33 6 39 98 12 34 (Martin)" where a run of
 * a version before 1.96.0 replaced the digits alone.
 */
function sharesAWord(kept: unknown, now: unknown): boolean {
  if (typeof kept !== 'string' || typeof now !== 'string') return false;
  const words = (value: string): string[] => value.toLowerCase().match(/\p{L}{2,}/gu) ?? [];
  const held = new Set(words(kept));
  return words(now).some((word) => held.has(word));
}

/**
 * Whether a value of an email or a phone field reaches someone: an address,
 * or a number of seven digits or more, that is not one nobody holds — on a
 * reserved domain, in a range kept for fiction — as the run writes it, and
 * as a Sync run's verification reads it (`drawnContactPointOf`). A value that
 * holds no address nor number — "ask reception" — reaches nobody.
 */
function reaches(as: MaskingReachableAs, value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const held = value.trim();
  const contactPoint =
    as === 'email' ? ADDRESS_IN_TEXT.test(held) : digitsOf(held).length >= DIALLED_DIGITS;
  return contactPoint && drawnContactPointOf(held) === undefined;
}

/**
 * Verify the values of a clone that anonymized: every copy of the objects it
 * anonymized fields of read in the target, and set against its source record,
 * read again in the source.
 *
 * @returns What it found, from `clone`; never throws for what either org
 *   refuses, which is counted as not read, under its code.
 */
export async function verifyCloneMasking(
  orgs: { source: CloneOrg; target: CloneOrg },
  clone: CloneToVerify,
  options: CloneVerifyOptions,
): Promise<MaskingVerification> {
  const bound = {
    most: options.maxRequests ?? VERIFY_MAX_REQUESTS,
    ...(options.alreadySent !== undefined ? { already: options.alreadySent } : {}),
    ...(options.tallies ? { tallies: options.tallies } : {}),
  };
  return sharingBound(bound, (shares) => verifyValues(orgs, clone, options, shares));
}

/** {@link verifyCloneMasking}, each org held to its share of the bound. */
async function verifyValues(
  orgs: { source: CloneOrg; target: CloneOrg },
  clone: CloneToVerify,
  options: CloneVerifyOptions,
  shares: { source: ShareOfBound; target: ShareOfBound },
): Promise<MaskingVerification> {
  const now = options.now ?? Date.now;
  const started = now();
  const idsShown = options.idsShown ?? VERIFY_IDS_SHOWN;
  let stopped = false;
  /** Why an org gave no answer: its code, or the bound that held the read back. */
  const refusalOf = (err: unknown): string => {
    if (!(err instanceof RequestBoundError)) return codeOf(err);
    stopped = true;
    return 'MAX_REQUESTS';
  };
  const since =
    clone.startedAt !== undefined ? clone.startedAt.getTime() - CLOCK_LEEWAY_MS : undefined;
  const categories = new ForgeAnonymizer();

  const sourceOf = new Map<string, string>();
  for (const [source, target] of Object.entries(clone.remapTable)) {
    sourceOf.set(keyOf(target), source);
  }

  const plans = new Map<string, ObjectPlan>();
  const rules: MaskingRuleKept[] = [];
  /**
   * Objects none of whose anonymized fields the source shows, and those the
   * run's record does not name the fields of: said, never read.
   */
  const unread: MaskingVerifiedObject[] = [];
  const notRecorded = new Set((clone.fieldsNotRecorded ?? []).map((o) => o.toLowerCase()));
  for (const { objectApiName, ids } of clone.records) {
    let named = ofObject(clone.anonymized, objectApiName) ?? [];
    let texts = ofObject(clone.shortTexts, objectApiName) ?? [];
    const notNamed = ofObject(clone.notNamed, objectApiName);
    if (plans.has(objectApiName) || unread.some((o) => o.objectApiName === objectApiName)) {
      continue;
    }
    if (named.length === 0 && texts.length === 0 && notNamed === undefined) {
      if (notRecorded.has(objectApiName.toLowerCase())) {
        unread.push({
          objectApiName,
          kept: ids.length,
          verified: 0,
          gone: 0,
          notRead: ids.length,
          notReadCode: FIELDS_NOT_RECORDED,
          fields: [],
          elsewhere: [],
          textFields: 0,
        });
      }
      continue;
    }
    const notInTarget = new Set(
      (ofObject(clone.notInTarget, objectApiName) ?? []).map((name) => name.toLowerCase()),
    );
    const renamed = ofObject(clone.fieldMappings, objectApiName) ?? {};
    const targetName = (field: string): string => renamed[field] ?? field;
    const plan: ObjectPlan = {
      objectApiName,
      pairs: ids.map((target) => ({ target, source: sourceOf.get(keyOf(target)) })),
      columns: [],
      fields: [],
      lookups: [],
      addresses: [],
      unseen: [],
      notAnonymized: new Set(),
      targetPerBatch: 1,
      changed: 0,
      sourceGone: 0,
      writtenAs: new Map(),
      ofOneLine: new Set(),
      required: new Map(),
      picklists: new Map(),
      picklistsKept: new RequiredPicklistsKept(idsShown),
      inSource: new Map(),
      reach: new Map(),
      reached: new Map(),
      searched: new Map(),
      lengths: new Map(),
      namesFound: new Map(),
      toReadAgain: new Map(),
    };
    let described: VerifiedField[] | undefined;
    if (!shares.source.has(1)) {
      stopped = true;
      plan.refused = 'MAX_REQUESTS';
    } else {
      try {
        shares.source.ask();
        const read = await orgs.source.describe(objectApiName);
        described = fieldsOf(read);
        plan.fields = described;
        plan.lengths = lengthsOf(read);
        const anonymized = new Set(named.map((name) => name.toLowerCase()));
        const left = (notNamed?.(read) ?? []).filter((name) => !anonymized.has(name.toLowerCase()));
        plan.notAnonymized = new Set(left.map((name) => targetName(name).toLowerCase()));
        named = [...named, ...left];
      } catch (err: unknown) {
        plan.refused = refusalOf(err);
      }
    }
    // The short texts read besides, each once: written as a redacted long text is.
    texts = texts.filter(
      (text) => !named.some((name) => name.toLowerCase() === text.toLowerCase()),
    );
    if (named.length === 0 && texts.length === 0) {
      // Nothing of it to compare: said only when its describe could not tell.
      if (plan.refused !== undefined) {
        unread.push({
          objectApiName,
          kept: ids.length,
          verified: 0,
          gone: 0,
          notRead: ids.length,
          ...(plan.refused !== 'MAX_REQUESTS' ? { notReadCode: plan.refused } : {}),
          fields: [],
          elsewhere: [],
          textFields: 0,
        });
      }
      continue;
    }
    const byName = new Map((described ?? []).map((f) => [f.name.toLowerCase(), f]));
    plan.inSource = new Map(
      (described ?? []).map(({ name }) => [targetName(name).toLowerCase(), name]),
    );
    for (const name of named) {
      const field = byName.get(name.toLowerCase());
      if (described && !field) {
        plan.unseen.push(targetName(name));
        continue;
      }
      const sourceName = field?.name ?? name;
      const target = targetName(sourceName);
      const type = field?.type ?? '';
      plan.columns.push({ source: sourceName, target });
      const kind =
        clone.mode === 'everything'
          ? everythingKindOf(objectApiName, { ...field, name: sourceName, type }, NAMED_BY_A_RULE)
          : undefined;
      // An account's own name, before the one it trades under.
      if (kind === 'company_name' && (sourceName === 'Name' || plan.company === undefined)) {
        plan.company = sourceName;
      }
      const method =
        kind === 'free_text'
          ? 'redact'
          : everythingEmpties(kind, sourceName)
            ? 'nullify'
            : undefined;
      const category = categories.categoryOf(
        objectApiName,
        { ...field, name: sourceName, type },
        clone.mode === 'everything',
      );
      if (kind === 'free_text') plan.writtenAs.set(target.toLowerCase(), 'redacted');
      else if (type.toLowerCase() === 'boolean') {
        plan.writtenAs.set(target.toLowerCase(), 'unticked');
      } else if (category === 'phone') plan.writtenAs.set(target.toLowerCase(), 'number');
      else if (category === 'email' && type.toLowerCase() !== 'email') {
        plan.writtenAs.set(target.toLowerCase(), 'addresses');
      }
      rules.push({
        objectApiName,
        fieldApiName: target,
        ...(method ? { method } : {}),
        ...(notInTarget.has(name.toLowerCase()) || plan.notAnonymized.has(target.toLowerCase())
          ? { notWritten: { type } }
          : {}),
      });
    }
    for (const name of texts) {
      const field = byName.get(name.toLowerCase());
      if (described && !field) {
        plan.unseen.push(targetName(name));
        continue;
      }
      const target = targetName(field?.name ?? name);
      plan.columns.push({ source: field?.name ?? name, target });
      plan.writtenAs.set(target.toLowerCase(), 'redacted');
      plan.ofOneLine.add(target.toLowerCase());
      rules.push({ objectApiName, fieldApiName: target, method: 'redact' });
    }
    plan.lookups = (described ?? []).flatMap(({ name, referenceTo }) =>
      referenceTo ? [{ name, to: referenceTo }] : [],
    );
    if (clone.mode === 'everything') {
      plan.addresses = plan.columns.flatMap(
        ({ source }) => byName.get((addressOfASender(source) ?? '').toLowerCase())?.name ?? [],
      );
    }
    const selected = plan.columns.map((c) => c.source);
    // By every field of the source, as the run decides it: a birthdate it was
    // told to keep says whose records they are too.
    plan.byTheirName =
      clone.mode === 'everything' &&
      selected.includes('Name') &&
      isPersonObject(objectApiName, described ?? selected.map((name) => ({ name })));
    const { person } = nameFieldsOf({
      objectApiName,
      selected,
      fields: [],
      unselected: (described ?? []).flatMap((f) => (selected.includes(f.name) ? [] : [f.name])),
    });
    if (person) {
      const column = (source: string): ReadColumn => ({ source, target: targetName(source) });
      plan.person = { first: column(person.first), last: column(person.last) };
    }
    plan.modifiedField = ['LastModifiedDate', 'SystemModstamp'].find((f) =>
      byName.has(f.toLowerCase()),
    );
    if (plan.columns.length === 0 && plan.refused === undefined) {
      // Nothing the source shows to compare: the object is said, and not read.
      unread.push({
        objectApiName,
        kept: plan.pairs.length,
        verified: 0,
        gone: 0,
        notRead: plan.pairs.length,
        fields: [],
        elsewhere: [],
        textFields: 0,
        fieldsUnseen: plan.unseen,
      });
      continue;
    }
    plans.set(objectApiName, plan);
  }

  // What a record points at says which companies, which messages and whose
  // name alone its texts are read for: the lookups at the run's objects,
  // where the run anonymized a company, whoever wrote in or a person.
  const anyCompany = [...plans.values()].some((plan) => plan.company !== undefined);
  /** Whether a plan holds the name whoever wrote in gave, looked for in the texts about the message. */
  const holdsASender = (plan: ObjectPlan): boolean =>
    clone.mode === 'everything' && plan.columns.some(({ source }) => isTypedByASender(source));
  const anySender = [...plans.values()].some(holdsASender);
  const anyPerson =
    clone.mode === 'everything' &&
    [...plans.values()].some((plan) => plan.person !== undefined || plan.byTheirName);
  // The full names of the people the run anonymized, and of those its records
  // point at, copied or not; and the companies, looked for in the texts of the
  // copies tied to them.
  const names = new PeopleOfTheRun(clone.mode === 'everything');
  const companies = new CompaniesOfTheRun(keyOf);
  /** The source requests the comparison itself takes, kept for it. */
  let ofTheComparison = 0;
  /**
   * What the records read before the comparison point at, noted again as it
   * starts, once every name is known: the case of a comment read before their
   * contact. Undefined since.
   */
  let readAhead: Array<Record<string, unknown>> | undefined = [];
  /** Those whose records the source refused before the comparison, which reads who they point at. */
  const refusedAhead = new Set<ObjectPlan>();
  const people =
    clone.mode === 'everything'
      ? new PeopleOfTheCopies(names, {
          describe: async (objectApiName) => {
            shares.source.ask();
            return fieldsOf(await orgs.source.describe(objectApiName));
          },
          query: (soql) => {
            shares.source.ask();
            return orgs.source.query(soql);
          },
          byId: (objectApiName) => sourceReads(objectApiName),
          users: clone.ownersKept !== true,
          companies: (accounts) => companies.takeOutside(accounts),
          tie: (records) => {
            companies.tieOutside(records);
            for (const record of readAhead ? records : []) {
              const ids = Object.entries(record).filter(([, value]) => isRecordId(value));
              if (ids.length > 1) readAhead?.push(Object.fromEntries(ids));
            }
          },
          hasRoom: () => shares.source.has(ofTheComparison + 1),
          onBound: () => {
            stopped = true;
          },
          stopped: () => options.signal?.aborted === true,
        })
      : undefined;
  /** Whether a plan's records may point at someone whose name its texts are read for. */
  const leadsToSomeone = ({ objectApiName, fields }: ObjectPlan): boolean =>
    people?.leadsToSomeone(objectApiName, fields) === true;
  const pointsAtPeople = [...plans.values()].some(leadsToSomeone);
  /** One describe more of the source, none past the bound; one it refuses is said by who reads it. */
  const describeInSource = async (objectApiName: string): Promise<unknown> => {
    if (!shares.source.has(ofTheComparison + 1)) return undefined;
    shares.source.ask();
    return orgs.source.describe(objectApiName).catch(() => undefined);
  };
  for (const plan of plans.values()) {
    const atPeople = new Set(people?.lookupsOf(plan.fields));
    plan.lookups = plan.lookups.filter(
      ({ name, to }) =>
        atPeople.has(name) ||
        ((anyCompany || anySender || anyPerson || pointsAtPeople) &&
          to.some((object) => plans.has(object))),
    );
    if (plan.refused === undefined) {
      ofTheComparison +=
        Math.ceil(plan.pairs.length / RECORDS_PER_CALL) * readGroups(fieldsReadOf(plan)).length;
    }
  }

  /** The source's reads by Id of an object, each counted. */
  const sourceReads = (objectApiName: string): Pick<CloneOrg, 'query'> =>
    byIdReads((soql, ask) => {
      shares.source.ask();
      return readOf(orgs.source, soql, ask);
    }, objectApiName);

  /** The source's rows of one batch of copies, read by the source ids, or why they were not. */
  const readSource = async (
    plan: ObjectPlan,
    sourceIds: string[],
  ): Promise<Map<string, Record<string, unknown>>> => {
    const read = new Map<string, Record<string, unknown>>();
    const counted = sourceReads(plan.objectApiName);
    for (const group of readGroups(fieldsReadOf(plan))) {
      for (const row of await readRecordsById(counted, plan.objectApiName, group, sourceIds)) {
        if (typeof row.Id !== 'string') continue;
        read.set(keyOf(row.Id), { ...read.get(keyOf(row.Id)), ...row });
      }
    }
    return read;
  };

  /** A copy whose source was not read: an Id the verification counts as not read. */
  const notReadRow = (): Record<string, unknown> => ({ Id: '' });

  // Each copy's own name, by its first fifteen characters where the masking
  // verification looks for it, as it does of a first and a last name both
  // compared.
  const ownName = new Map<string, string>();
  /**
   * The columns a plan's names are read from: a first and a last name, the
   * other first names their person goes by, and whole names.
   */
  const nameColumnsOf = (
    plan: ObjectPlan,
  ): { pair: string[]; others: string[]; whole: string[] } => {
    const { person } = plan;
    const sources = plan.columns.map((c) => c.source);
    return {
      pair: person ? [person.first.source, person.last.source] : [],
      others: person && clone.mode === 'everything' ? sources.filter(isOtherFirstNameField) : [],
      whole: sources.filter((name) => holdsAWhole(plan, name) && !isFirstNameField(name)),
    };
  };
  /** Per plan, the copy of each source record, by their first fifteen characters. */
  const copies = new Map<ObjectPlan, Map<string, string>>();
  /** Take the names of source rows of a plan, read by the comparison or before it. */
  const takeNames = (plan: ObjectPlan, rows: Iterable<Record<string, unknown>>): void => {
    const { pair, others, whole } = nameColumnsOf(plan);
    const compared = ['firstname', 'lastname'].every((name) =>
      plan.columns.some((c) => c.source.toLowerCase() === name),
    );
    let copyOf = copies.get(plan);
    if (!copyOf) {
      copyOf = new Map(
        plan.pairs.flatMap((p) => (p.source !== undefined ? [[keyOf(p.source), p.target]] : [])),
      );
      copies.set(plan, copyOf);
    }
    for (const row of rows) {
      if (typeof row.Id !== 'string') continue;
      const target = copyOf.get(keyOf(row.Id));
      const own = pair.length > 0 ? names.addPerson(row.Id, row[pair[0]], row[pair[1]]) : undefined;
      for (const field of others) names.addPerson(row.Id, row[field], row[pair[1]]);
      for (const field of whole) names.addWholeOf(row, field);
      if (compared && own !== undefined && target !== undefined) ownName.set(keyOf(target), own);
    }
  };
  const named = [...plans.values()].filter((plan) => {
    const { pair, whole } = nameColumnsOf(plan);
    return pair.length + whole.length > 0 && plan.refused === undefined;
  });
  // Read before any copy when the comparison would know a name too late: a
  // copy's texts are read once, and a name of a record of a later batch, or
  // of an object read after it, is looked for in them all the same. One
  // object read first, in one batch, gives every name before its copies are.
  const first = plans.values().next().value;
  const inOneBatch = (plan: ObjectPlan): boolean =>
    plan === first && plan.pairs.length <= RECORDS_PER_CALL;
  const late = named.length > 1 || (named.length === 1 && !inOneBatch(named[0]));
  const sourceIdsOf = (plan: Pick<ObjectPlan, 'pairs'>): string[] =>
    plan.pairs.flatMap((p) => (p.source !== undefined && isRecordId(p.source) ? [p.source] : []));
  if (people && pointsAtPeople && (await accountsWrittenAsRead(clone, describeInSource))) {
    people.copied('Account', [], true, false);
  }
  for (const { objectApiName, ids } of clone.records) {
    const plan = plans.get(objectApiName);
    if (!plan) people?.copied(objectApiName, ids, false);
    else {
      const { person, company } = plan;
      people?.copied(objectApiName, sourceIdsOf(plan), person !== undefined, company !== undefined);
    }
  }
  for (const plan of plans.values()) {
    if (plan.refused !== undefined) continue;
    const { pair, others, whole } = nameColumnsOf(plan);
    const company = plan.company !== undefined && !inOneBatch(plan) ? [plan.company] : [];
    // The records a message is about, with the name and the address it was sent under.
    const about = holdsASender(plan)
      ? [
          ...plan.addresses,
          ...plan.lookups.map(({ name }) => name).filter((name) => ABOUT_A_MESSAGE.includes(name)),
        ]
      : [];
    // Who its records point at, unless its one batch is read before any text is.
    const toPeople = !inOneBatch(plan) && leadsToSomeone(plan);
    const wanted = [
      ...(late ? [...pair, ...others, ...whole, ...about] : []),
      ...company,
      ...(toPeople ? (people?.lookupsOf(plan.fields) ?? []) : []),
    ];
    const ids = sourceIdsOf(plan);
    if (wanted.length === 0) {
      if (toPeople) {
        await people?.readFor(
          plan.objectApiName,
          plan.fields,
          ids.map((Id) => ({ Id })),
        );
      }
      continue;
    }
    for (let at = 0; at < ids.length && !options.signal?.aborted; at += RECORDS_PER_CALL) {
      if (!shares.source.has(1)) {
        stopped = true;
        break;
      }
      try {
        const chunk = ids.slice(at, at + RECORDS_PER_CALL);
        const counted = sourceReads(plan.objectApiName);
        const rows = await readRecordsById(counted, plan.objectApiName, wanted, chunk);
        if (late) takeNames(plan, rows);
        if (plan.company !== undefined) companies.take(plan.objectApiName, rows, plan.company);
        if (toPeople) await people?.readFor(plan.objectApiName, plan.fields, rows);
      } catch (err: unknown) {
        refusalOf(err);
        // Refused here, refused to the comparison too, which says its code, unless the org answers it.
        if (toPeople) refusedAhead.add(plan);
        break;
      }
    }
  }
  // Those the records of an object with nothing to compare point at: a text
  // of another may name them.
  for (const { objectApiName, ids } of people && pointsAtPeople ? clone.records : []) {
    if (plans.has(objectApiName)) continue;
    await people?.readForObject(
      objectApiName,
      ids.flatMap((target) => sourceOf.get(keyOf(target)) ?? []),
    );
  }

  /**
   * What the source holds of the texts the run redacted, for the copies of the
   * batch read, by their first fifteen characters: a name it did not hold
   * there is one the run wrote. None for a record changed since the run.
   */
  let textsRead = new Map<string, Map<string, string>>();
  /** Count a copy's text under the field and what it holds, once. */
  const countText = <As extends string>(
    counts: Map<
      string,
      {
        found: { fieldApiName: string; as: As; records: number; ids?: string[] };
        ids: Set<string>;
      }
    >,
    id: string,
    field: string,
    as: As,
  ): void => {
    const key = `${as}\u0000${field}`;
    const counted = counts.get(key) ?? {
      found: { fieldApiName: field, as, records: 0 },
      ids: new Set<string>(),
    };
    if (counted.ids.has(keyOf(id))) return;
    counted.ids.add(keyOf(id));
    counted.found.records += 1;
    if ((counted.found.ids ??= []).length < idsShown) counted.found.ids.push(id);
    counts.set(key, counted);
  };
  /** Count a copy's text that holds a name of the run, once for each kind of name. */
  const countName = (plan: ObjectPlan, id: string, field: string, as: 'name' | 'company'): void =>
    countText(plan.namesFound, id, field, as);
  /** Per copy, by its first fifteen characters, the name it holds in the target: the full one, and each of the two alone. */
  const pseudonymOf = new Map<string, readonly string[]>();
  /** The full names the copies hold there, of two fields or whole. */
  const carried = new PeopleOfTheRun(clone.mode === 'everything');
  /** The last names the copies hold that are also someone's of the source, and in place of which. */
  const lastsGiven = new LastNamesGiven();
  /** The source records of the copies of the batch read, by the copies' first fifteen characters. */
  let recordsRead = new Map<string, Record<string, unknown>>();
  /**
   * What a copy's text holds that the source's did not, asked again once every
   * copy is read: a name one of them holds is the made-up one the run wrote
   * there; any other is a real one, come after the run or from elsewhere
   * ({@link comeSince}).
   */
  const doubts: Array<() => void> = [];
  /**
   * Whether a copy's text holds a real name of the run its source's did not:
   * one no copy holds. In a run that took up another
   * ({@link CloneToVerify.takenUp}), only where the text gained more names
   * than it lost: the name such a run writes for someone the first part wrote
   * is on no copy, a source anonymized before may have someone else by it, and
   * it stands where one of the source's stood. So is, in any run, the name it
   * writes for someone it did not copy.
   *
   * @param read - The source's text, when it is known.
   */
  const comeSince = (
    found: ReadonlySet<string>,
    value: string,
    read: string | undefined,
    record: Record<string, unknown> | undefined,
  ): boolean => {
    if ([...found].every((name) => carried.has(name))) return false;
    if (read === undefined) return true;
    const held = names.foundIn(read, record);
    const now = new Set([...names.foundIn(value, record), ...carried.foundIn(value)]);
    const lost = [...held].filter((name) => !now.has(name));
    if (!clone.takenUp && !lost.some((name) => people?.isOutside(name))) return true;
    const heldMade = carried.foundIn(read);
    return [...now].filter((name) => !held.has(name) && !heldMade.has(name)).length > lost.length;
  };
  /** Note the names a copy holds, before any text is read for them. */
  const heldBy = (plan: ObjectPlan, id: string, row: Record<string, unknown>): void => {
    const valueIn = (lower: string): unknown =>
      row[Object.keys(row).find((key) => key.toLowerCase() === lower) ?? ''];
    const { first, last } = plan.person ?? {};
    const firstName = valueIn(first?.target.toLowerCase() ?? 'firstname');
    const lastName = valueIn(last?.target.toLowerCase() ?? 'lastname');
    const pair = carried.addPerson(id, firstName, lastName);
    const lastKey = lastKeyOf(lastName);
    const pseudonym = [pair, aloneKeyOf(firstName), lastKey].filter((key) => key !== undefined);
    if (pseudonym.length > 0) pseudonymOf.set(keyOf(id), pseudonym);
    if (last && lastKey !== undefined && names.has(lastKey)) {
      const was = lastKeyOf(recordsRead.get(keyOf(id))?.[last.source]);
      const their = [ownName.get(keyOf(id)), was].filter((key) => key !== undefined);
      if (was !== lastKey) lastsGiven.note(their, lastKey);
    }
    for (const column of plan.columns) {
      if (!holdsAWhole(plan, column.source)) continue;
      const whole = valueIn(column.target.toLowerCase());
      if (typeof whole !== 'string') continue;
      carried.addWhole(id, whole);
      for (const name of names.foundIn(whole)) carried.addWhole(id, name);
    }
  };
  /**
   * Count a copy's text the run may have left a person's name in, for someone
   * to read again:
   * - `sender`: the name whoever wrote in gave, which no address they gave
   *   says is theirs, on a record that is not about their message, "Install
   *   Microsoft Teams";
   * - `words`: words that may be the name of a person of the run or a
   *   sentence's, "please mark stone", in a text no name was found left in.
   * The name the copy holds now is not one, nor is a name the
   * source's text did not hold and a copy holds, which the run wrote there;
   * nor, in a run that took up another ({@link CloneToVerify.takenUp}), any the
   * source's text did not hold.
   *
   * @param read - The source's text, when it is known.
   * @param record - The source record.
   */
  const mayBeIn = (
    as: MaskingToReadAs,
    plan: ObjectPlan,
    id: string,
    field: string,
    value: string,
    read: string | undefined,
    record: Record<string, unknown> | undefined,
  ): void => {
    const inText = (text: string): Set<string> =>
      as === 'sender' ? names.sendersApartIn(text, record) : names.doubtsIn(text, record);
    const apart = inText(value);
    for (const name of pseudonymOf.get(keyOf(id)) ?? []) apart.delete(name);
    if (apart.size === 0) return;
    const held = read === undefined ? apart : inText(read);
    if ([...apart].some((name) => held.has(name))) countText(plan.toReadAgain, id, field, as);
    else if (!clone.takenUp) {
      doubts.push(() => {
        if (![...apart].every((name) => carried.has(name))) {
          countText(plan.toReadAgain, id, field, as);
        }
      });
    }
  };
  /**
   * Count a copy's texts that hold a name of the run. A text holding the
   * copy's own name as its two fields write it is left to the masking
   * verification, which looks for it there and counts it: counted here too,
   * the copy was counted twice. The name the copy holds now is no other's: a
   * source anonymized before holds names drawn from the same names as the
   * copies' (`holdsAnotherThan`). Nor is one the source did not hold in that
   * text and a copy of the run holds: the run wrote it there, the name it
   * gave the copy of whoever the text named. A last name the source's text did
   * hold may be written there too, over another the text no longer holds, and
   * is for someone to read ({@link LastNamesGiven}). Half a name it held is one
   * left, a real first name in front of a made-up last one ({@link halvesSay}).
   * A company its record is tied to
   * is looked for in the texts the run redacted alone.
   */
  const namesIn = (plan: ObjectPlan, id: string, row: Record<string, unknown>): void => {
    const own = ownName.get(keyOf(id));
    const pseudonym = pseudonymOf.get(keyOf(id)) ?? [];
    const record = recordsRead.get(keyOf(id));
    for (const [key, value] of Object.entries(row)) {
      const field = plan.searched.get(key.toLowerCase());
      if (field === undefined || typeof value !== 'string' || value === '') continue;
      const read = textsRead.get(keyOf(id))?.get(field.toLowerCase());
      if (plan.writtenAs.get(field.toLowerCase()) === 'redacted') {
        const left = companies.leftIn(id, value, read);
        if (typeof left === 'function') {
          doubts.push(() => {
            if (left()) countName(plan, id, field, 'company');
          });
        } else if (left) countName(plan, id, field, 'company');
      }
      mayBeIn('sender', plan, id, field, value, read, record);
      const words = (): void => mayBeIn('words', plan, id, field, value, read, record);
      const inText = names.foundIn(value, record);
      const found = new Set(inText);
      for (const name of pseudonym) found.delete(name);
      const halves = read === undefined ? [] : names.halvesIn(value, read, record);
      if (halves.length > 0) {
        doubts.push(() => {
          const said = halvesSay(halves, (name) => carried.has(name));
          if (said === 'name') countName(plan, id, field, 'name');
          else if (said) countText(plan.toReadAgain, id, field, 'words');
        });
      }
      const lower = field.toLowerCase();
      const length = plan.lengths.get(plan.inSource.get(lower)?.toLowerCase() ?? lower);
      const cut = names.cutShortIn(value, record, length, read);
      if (cut === 'name') countName(plan, id, field, 'name');
      else if (cut) countText(plan.toReadAgain, id, field, 'words');
      if (found.size === 0) words();
      if (found.size === 0 || (own !== undefined && found.has(own) && holdsFullName(value, own))) {
        continue;
      }
      const held = read === undefined ? found : names.foundIn(read, record);
      const still = [...found].filter((name) => held.has(name));
      const gone = [...held].filter((name) => !inText.has(name) && !found.has(name));
      if (still.length > 0 && gone.length === 0) countName(plan, id, field, 'name');
      else {
        doubts.push(() => {
          const isLeft = still.some((name) => !lastsGiven.isGivenFor(name, gone));
          const since = new Set([...found].filter((name) => !held.has(name)));
          if (isLeft || (since.size > 0 && comeSince(since, value, read, record))) {
            countName(plan, id, field, 'name');
          } else if (still.length > 0) countText(plan.toReadAgain, id, field, 'words');
          else words();
        });
      }
    }
  };

  /** Note what a copy holds in the picklists the target requires, against its source's. */
  const picklistsIn = (plan: ObjectPlan, id: string, row: Record<string, unknown>): void => {
    const record = recordsRead.get(keyOf(id));
    if (!record || plan.picklists.size === 0) return;
    for (const [name, value] of Object.entries(row)) {
      const lower = name.toLowerCase();
      const picklist = plan.picklists.get(lower);
      if (!picklist) continue;
      const among = picklist.among.map((field) => record[field]);
      plan.picklistsKept.take(lower, among, id, record[picklist.source], value);
    }
  };

  const verification = await verifyMasking(
    {
      describe: async (objectApiName) => {
        shares.target.ask();
        const described = await orgs.target.describe(objectApiName);
        const plan = plans.get(objectApiName);
        if (plan) {
          const anonymized = new Set(plan.columns.map((c) => c.target.toLowerCase()));
          const written = fieldsSomeoneWrites(described);
          const inTarget = fieldsOf(described);
          for (const field of inTarget) {
            const type = field.type.toLowerCase();
            const lower = field.name.toLowerCase();
            if (field.required && anonymized.has(lower)) {
              plan.required.set(lower, type);
              const source = plan.inSource.get(lower);
              if (takesOneOfItsList(type) && source !== undefined) {
                plan.picklists.set(lower, {
                  source,
                  among: picklistDependsOn(field, inTarget, plan),
                });
              }
            }
            // Read for a name of the run: a text someone writes, the run not whole.
            if (
              (named.length > 0 || anyCompany || pointsAtPeople) &&
              TEXT_TYPES.has(type) &&
              written.has(lower) &&
              (!anonymized.has(lower) || plan.writtenAs.get(lower) === 'redacted')
            ) {
              plan.searched.set(lower, field.name);
            }
            if (type !== 'email' && type !== 'phone') continue;
            if (clone.contactPointsNeutralized || anonymized.has(lower)) {
              plan.reach.set(field.name, type);
            }
          }
        }
        return described;
      },
      query: async (soql, ask) => {
        shares.target.ask();
        const object = /\bFROM\s+(\w+)/i.exec(soql)?.[1];
        const plan = object !== undefined ? plans.get(object) : undefined;
        let answer: Awaited<ReturnType<CloneOrg['query']>>;
        try {
          answer = await readOf(orgs.target, soql, ask);
        } catch (err: unknown) {
          if (plan) plan.targetRefused = true;
          throw err;
        }
        if (plan && plan.reach.size > 0) {
          for (const record of answer.records) {
            const row = (record ?? {}) as Record<string, unknown>;
            if (!isRecordId(row.Id)) continue;
            for (const [field, as] of plan.reach) {
              if (!(field in row)) continue;
              if (!reaches(as, row[field])) continue;
              const found = plan.reached.get(field) ?? { fieldApiName: field, as, records: 0 };
              found.records += 1;
              if ((found.ids ??= []).length < idsShown) found.ids.push(row.Id);
              plan.reached.set(field, found);
            }
          }
        }
        if (plan) {
          const rows = answer.records.flatMap((record) => {
            const row = (record ?? {}) as Record<string, unknown>;
            return isRecordId(row.Id) ? [{ id: row.Id, row }] : [];
          });
          for (const { id, row } of rows) heldBy(plan, id, row);
          const company = plan.columns.find((c) => c.source === plan.company)?.target;
          // Before the first text is read: an account's names its parent's.
          if (company !== undefined) {
            for (const { id, row } of rows) companies.written(id, row[company]);
          }
          for (const { id, row } of rows) namesIn(plan, id, row);
          for (const { id, row } of rows) picklistsIn(plan, id, row);
        }
        return answer;
      },
      kept: async (_runId, objectApiName, size) => {
        const plan = plans.get(objectApiName);
        if (!plan) return null;
        return {
          async *[Symbol.asyncIterator]() {
            for (let at = 0; at < plan.pairs.length; at += size) {
              const batch = plan.pairs.slice(at, at + size);
              const groups = readGroups(fieldsReadOf(plan)).length;
              const pastBound =
                !shares.source.has(groups) || !shares.target.has(plan.targetPerBatch);
              if (
                plan.refused !== undefined ||
                plan.targetRefused === true ||
                options.signal?.aborted === true ||
                pastBound
              ) {
                if (pastBound && plan.refused === undefined && plan.targetRefused !== true) {
                  stopped = true;
                }
                yield batch.map(notReadRow);
                continue;
              }
              const sourceIds = batch.flatMap((pair) =>
                pair.source !== undefined && isRecordId(pair.source) ? [pair.source] : [],
              );
              let rows: Map<string, Record<string, unknown>>;
              try {
                rows = sourceIds.length > 0 ? await readSource(plan, sourceIds) : new Map();
              } catch (err: unknown) {
                plan.refused = refusalOf(err);
                yield batch.map(notReadRow);
                continue;
              }
              if (named.includes(plan)) takeNames(plan, rows.values());
              if ((inOneBatch(plan) || refusedAhead.has(plan)) && leadsToSomeone(plan)) {
                await people?.readFor(plan.objectApiName, plan.fields, [...rows.values()]);
              }
              if (plan.company !== undefined)
                companies.take(plan.objectApiName, rows.values(), plan.company);
              const read = batch.flatMap(({ target, source }) => {
                const row = source !== undefined ? rows.get(keyOf(source)) : undefined;
                return row ? [{ target, row }] : [];
              });
              if (readAhead) {
                names.tie(readAhead);
                companies.tieOutside(readAhead);
                readAhead = undefined;
              }
              companies.tie(read);
              recordsRead = new Map(read.map(({ target, row }) => [keyOf(target), row]));
              textsRead = new Map();
              const kept = batch.map((pair) => {
                if (pair.source === undefined) return notReadRow();
                const row = rows.get(keyOf(pair.source));
                if (!row) {
                  plan.sourceGone += 1;
                  return notReadRow();
                }
                const modified = plan.modifiedField ? row[plan.modifiedField] : undefined;
                if (
                  since !== undefined &&
                  typeof modified === 'string' &&
                  Date.parse(modified) > since
                ) {
                  plan.changed += 1;
                } else {
                  textsRead.set(keyOf(pair.target), redactedTextsOf(plan, row));
                }
                const copy: Record<string, unknown> = { Id: pair.target };
                for (const column of plan.columns) copy[column.target] = row[column.source];
                return copy;
              });
              const before = shares.target.sent();
              yield kept;
              // What the masking verification sent the target for the batch.
              const sent = shares.target.sent() - before;
              if (sent > 0) plan.targetPerBatch = sent;
            }
          },
        };
      },
    },
    {
      from: 'clone',
      backupId: clone.runId,
      rules,
      runId: clone.runId,
      ...(clone.startedAt !== undefined ? { keptAt: clone.startedAt.toISOString() } : {}),
      parts: [...plans.values()].map((plan) => ({
        objectApiName: plan.objectApiName,
        snapshotId: clone.runId,
        records: plan.pairs.length,
      })),
    },
    {
      verificationId: options.verificationId,
      org: options.target,
      maxRequests: shares.target.most,
      sent: () => shares.target.sent(),
      idsShown,
      ...(options.signal ? { signal: options.signal } : {}),
      now,
      onReadMasked: (objectApiName, fields) => {
        for (const field of fields) plans.get(objectApiName)?.searched.delete(field.toLowerCase());
      },
      asItsRuleWrites: (rule, kept) => {
        const plan = plans.get(rule.objectApiName);
        const as = plan?.writtenAs.get(rule.fieldApiName.toLowerCase());
        const required = plan?.required.get(rule.fieldApiName.toLowerCase());
        // Of a picklist, settled below, once every copy is read.
        if (required !== undefined && mayBeWhatIsMadeUp(required, kept)) return true;
        // Of a text it copied without redacting it, what a redaction replaces is left.
        if (as === 'redacted') {
          const redacted = !plan?.notAnonymized.has(rule.fieldApiName.toLowerCase());
          return redacted || typeof kept !== 'string' || !holdsWhatARedactionReplaces(kept);
        }
        if (as === 'unticked') return kept === false;
        // A 0 is nobody's number, and the run left it.
        const source = plan?.inSource.get(rule.fieldApiName.toLowerCase()) ?? rule.fieldApiName;
        if (clone.mode === 'everything' && holdsNobodysNumber(source, kept)) return true;
        if (as === 'number' && typeof kept === 'number') return isKeptForFiction(kept);
        if (typeof kept !== 'string') return false;
        if (as === 'number') {
          return clone.mode === 'everything' ? keepsNoWord(kept) : keepsItsNumber(kept);
        }
        if (as === 'addresses') return !ADDRESS_IN_TEXT.test(kept);
        return false;
      },
      stillHolds: (rule, kept, now) =>
        clone.mode === 'everything' &&
        plans.get(rule.objectApiName)?.writtenAs.get(rule.fieldApiName.toLowerCase()) ===
          'number' &&
        sharesAWord(kept, now),
      alreadyFictional: (rule, kept) =>
        plans.get(rule.objectApiName)?.writtenAs.get(rule.fieldApiName.toLowerCase()) ===
          'number' &&
        (typeof kept === 'number'
          ? isKeptForFiction(kept)
          : typeof kept === 'string' && isFictionalNumber(kept)),
      readsEveryForm: clone.mode === 'everything',
      isOneLine: (objectApiName, field) =>
        plans.get(objectApiName)?.ofOneLine.has(field.toLowerCase()) === true,
    },
  );

  for (const settle of doubts) settle();

  let sourceGone = 0;
  let changedInSource = 0;
  let reachable = 0;
  let unseenAdded = false;
  let namesElsewhere = 0;
  let picklistsLeft = 0;
  let toReadAgain = 0;
  const objects: MaskingVerifiedObject[] = verification.objects.map((object) => {
    const plan = plans.get(object.objectApiName);
    if (!plan) return object;
    const reached = [...plan.reached.values()];
    const again = [...plan.toReadAgain.values()].map(({ found }) => found);
    again.push(
      ...(object.toReadAgain ?? []).filter((one) =>
        again.every(({ fieldApiName, as }) => fieldApiName !== one.fieldApiName || as !== one.as),
      ),
    );
    toReadAgain += again.reduce((sum, { records }) => sum + records, 0);
    // A name of another record of the run, beside what the masking
    // verification found in the copy's own: under the same field, as the same.
    const elsewhere = object.elsewhere.map((found) => ({ ...found }));
    for (const { found } of plan.namesFound.values()) {
      namesElsewhere += found.records;
      const same = elsewhere.find(
        (e) =>
          e.as === found.as && e.fieldApiName.toLowerCase() === found.fieldApiName.toLowerCase(),
      );
      if (!same) {
        elsewhere.push(found);
        continue;
      }
      same.records += found.records;
      const ids = [...new Set([...(same.ids ?? []), ...(found.ids ?? [])])].slice(0, idsShown);
      if (ids.length > 0) same.ids = ids;
    }
    // The values kept in a required picklist that are not the one the run wrote.
    const fields = object.fields.map((field) => {
      const kept = plan.picklistsKept.leftIn(field.fieldApiName.toLowerCase());
      // A copy whose read ended refused was noted, and is not among the compared.
      const records = Math.min(kept.records, field.asItsRuleWrites);
      if (records === 0) return field;
      picklistsLeft += records;
      return {
        ...field,
        left: field.left + records,
        asItsRuleWrites: field.asItsRuleWrites - records,
        leftIds: [...(field.leftIds ?? []), ...kept.ids].slice(0, idsShown),
      };
    });
    sourceGone += plan.sourceGone;
    changedInSource += plan.changed;
    reachable += reached.reduce((sum, r) => sum + r.records, 0);
    if (plan.unseen.length > 0) unseenAdded = true;
    const unseen = [...(object.fieldsUnseen ?? []), ...plan.unseen];
    const notAnonymized = fields.flatMap(({ fieldApiName, left }) =>
      left > 0 && plan.notAnonymized.has(fieldApiName.toLowerCase()) ? [fieldApiName] : [],
    );
    const code =
      plan.refused !== undefined && plan.refused !== 'MAX_REQUESTS' ? plan.refused : undefined;
    return {
      ...object,
      fields,
      // A copy the source no longer gives back is counted as such, not as unread.
      notRead: object.notRead - plan.sourceGone,
      ...(object.notReadCode === undefined && code !== undefined ? { notReadCode: code } : {}),
      ...(unseen.length > 0 ? { fieldsUnseen: unseen } : {}),
      ...(notAnonymized.length > 0 ? { fieldsNotAnonymized: notAnonymized } : {}),
      ...(plan.changed > 0 ? { changedInSource: plan.changed } : {}),
      ...(plan.sourceGone > 0 ? { sourceGone: plan.sourceGone } : {}),
      ...(reached.length > 0 ? { reachable: reached } : {}),
      ...(again.length > 0 ? { toReadAgain: again } : {}),
      elsewhere,
    };
  });
  const apart = unread.reduce((sum, o) => sum + o.kept, 0);
  const alreadyFictional = objects
    .flatMap(({ fields }) => fields)
    .reduce((sum, field) => sum + (field.alreadyFictional ?? 0), 0);
  const totals = {
    ...verification.totals,
    kept: verification.totals.kept + apart,
    notRead: verification.totals.notRead - sourceGone + apart,
    valuesLeft: verification.totals.valuesLeft + picklistsLeft,
    foundElsewhere: verification.totals.foundElsewhere + namesElsewhere,
    changedInSource,
    sourceGone,
    reachable,
    ...(toReadAgain > 0 ? { toReadAgain } : {}),
    ...(alreadyFictional > 0 ? { alreadyFictional } : {}),
  };
  const stoppedAtBound = verification.reads.stoppedAtBound || stopped;
  const peopleNotRead = people?.notRead() ?? {};
  const verdict =
    verification.verdict === 'left' || reachable + namesElsewhere + picklistsLeft > 0
      ? 'left'
      : verification.verdict === 'incomplete' ||
          stoppedAtBound ||
          unseenAdded ||
          unread.length > 0 ||
          peopleNotRead.peopleNotRead !== undefined ||
          sourceGone + changedInSource + totals.notRead > 0
        ? 'incomplete'
        : 'clean';
  return {
    ...verification,
    source: options.source,
    anonymizationMode: clone.mode,
    ...(names.sendersApart > 0 ? { sendersApart: names.sendersApart } : {}),
    ...peopleNotRead,
    ...(clone.mode === 'everything' && clone.ownersKept ? { ownersKept: true as const } : {}),
    objects: [...objects, ...unread],
    totals,
    reads: {
      requests: (options.alreadySent ?? 0) + shares.target.sent() + shares.source.sent(),
      maxRequests: options.maxRequests ?? VERIFY_MAX_REQUESTS,
      stoppedAtBound,
      durationMs: Math.max(0, now() - started),
    },
    verdict,
  };
}

/**
 * What the audit trail keeps of a verification of a clone's values, from the
 * panel or the command line: counts, never a value nor a record id.
 */
export function cloneMaskingAuditDetails(
  verification: Pick<MaskingVerification, 'totals' | 'reads'>,
): Record<string, number> {
  const { totals } = verification;
  return {
    verified: totals.verified,
    valuesLeft: totals.valuesLeft,
    foundElsewhere: totals.foundElsewhere,
    reachable: totals.reachable ?? 0,
    toReadAgain: totals.toReadAgain ?? 0,
    recordsGone: totals.gone + (totals.sourceGone ?? 0),
    recordsNotRead: totals.notRead,
    changedInSource: totals.changedInSource ?? 0,
    requests: verification.reads.requests,
  };
}
