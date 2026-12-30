/**
 * A rules file drafted from the org, and the approval of what it proposes
 * keeping.
 *
 * A dataset frozen from `{"rules": {}}` cleared every field without a rule:
 * amounts, dates, checkboxes, priorities and subjects went out empty, and to
 * keep one, someone wrote `Object.Field` with `generator: keep` and
 * `approved: true` by hand, field by field. Nothing read how the org
 * classifies its fields, which DataOps and Forge read, and a free text was
 * either cleared or kept whole.
 *
 * The draft proposes a rule for every field of the objects the selection's
 * graph reaches that a load writes, from what the org says of it and nothing
 * of what its records hold:
 * - a field the org classifies, a part of an address, or one the personal
 *   data detector names gets the generator of what it holds — an email, a
 *   phone, a first or last name, a postal code generalized, a date kept to
 *   its month, a coordinate rounded — or is cleared; so does one the whole
 *   product takes for a person's name, an address part, a birthdate or a
 *   person's number held as a number by its name (`everythingKindOf`): an
 *   assistant's name, a suffix, a `Ville__c`, a `Mobile__c` of numbers;
 * - a company's name gets a made-up one;
 * - free text is redacted (`redact`): what nothing names personal;
 * - an amount, a number, a date, a checkbox or a picklist is proposed for
 *   keeping, as a `clear` rule with `proposed: "keep"`: cleared until
 *   someone approves it. A checkbox that says something of a person is cleared,
 *   by the rule every module reads (`personalCheckboxes`); one that says what
 *   the person chose, an opt-out or a consent, is proposed for keeping:
 *   cleared, the copy would say they chose otherwise;
 * - anything else a load writes is cleared.
 * What the load links (a lookup), what it cannot write, and what the rules
 * already keep as the schema's own words get no rule.
 *
 * The file stays the source of truth: a rule it holds is never rewritten, and
 * a keep it holds that the org now takes for personal is named, not changed.
 * An approval reads the org again, and approves only what that reading still
 * proposes keeping: never a field the org classifies or the detector names,
 * but what a person chose, never one of an object whose classification the org would not read.
 */

import type { FrozenRulesReviewObject } from '@sandforge/shared';

import type { ClassifiedField } from '../../core/precheck/fieldClassification.js';
import { halfOfAName } from '../../core/precheck/fieldsReadTogether.js';
import {
  contactPointOf,
  isPersonNameField,
  type PIIDetector,
} from '../../core/precheck/PIIDetector.js';
import {
  EMPTY_RULES_FILE,
  nextMinorVersion,
  parsePseudonymRules,
  pendingKeepOf,
  resolveGenerator,
  withSchemaDefaults,
  type PseudonymRuleEntry,
  type PseudonymRulesFile,
  type RuleBasis,
  type RuleSchemaField,
} from './rulesFile.js';
import type { PseudonymGenerator } from './DeterministicPseudonymizer.js';
import { namesAPostalCode } from '../dataops/addressWords.js';
import {
  everythingKindOf,
  isOnlyACount,
  isPersonalNumber,
  type EveryPersonalFieldKind,
  fieldsBeside,
} from '../dataops/everyPersonalField.js';
import { saysFirstName } from '../dataops/firstNameFields.js';
import { isCheckbox, personalCheckboxesOf } from '../dataops/personalCheckboxes.js';

/** What a draft reads of one object of the graph. */
export interface DraftObject {
  objectApiName: string;
  /** Its fields, as the source's describe gives them. */
  fields: readonly RuleSchemaField[];
  /** The fields its classification designates as personal, by API name in lower case. */
  classified: ReadonlyMap<string, Pick<ClassifiedField, 'name'>>;
  /**
   * Why the org would not say what the draft reads of the object — its
   * classification, or its describe: its fields are drafted from what was
   * read, and none of them is approved from the org's reading.
   */
  refused?: string;
}

/** A draft of rules, drawn from the org. */
export interface RulesDraft {
  /** The rule proposed for each field, keyed `Object.Field`. */
  rules: Map<string, PseudonymRuleEntry>;
  /** The fields it takes for personal, keyed `Object.Field`: classified, parts of an address, named. */
  personal: Set<string>;
  /** The objects whose own fields say their records are people: the `Name` of each takes a whole name. */
  people: Set<string>;
  /** The objects the org would not say all the draft reads of, and why. */
  refused: Array<{ objectApiName: string; message: string }>;
}

/** Types a text is written in, which a name, an address or a code may be. */
const TEXT_TYPES: ReadonlySet<string> = new Set([
  'string',
  'textarea',
  'email',
  'phone',
  'encryptedstring',
  'combobox',
]);

/** Types of free text: redacted, the text kept and what it names of a person replaced. */
const FREE_TEXT_TYPES: ReadonlySet<string> = new Set(['string', 'textarea', 'combobox']);

/**
 * Types of a value the schema shapes: an amount, a number, a date, a time, a
 * checkbox, a picklist. Nothing personal by its name or the org's
 * classification, keeping it is proposed, and someone approves it.
 */
const VALUE_TYPES: ReadonlySet<string> = new Set([
  'currency',
  'double',
  'int',
  'long',
  'percent',
  'date',
  'datetime',
  'time',
  'boolean',
  'picklist',
  'multipicklist',
]);

/**
 * Whether a field is a part of an address, or of a location: where someone
 * is. A part of a compound address, or a field the whole product gives to one
 * — a custom geolocation's coordinate, a `Street__c`, a `Ville__c` no compound
 * holds, which redacted went out as the source held it.
 */
function isAddressPart(field: RuleSchemaField, kind: EveryPersonalFieldKind | undefined): boolean {
  return (
    (field.compoundFieldName !== undefined && /address$/i.test(field.compoundFieldName)) ||
    kind === 'address'
  );
}

/**
 * Why a checkbox is personal, if it is: one that says what the person chose
 * never, a mere check of an email or a passport neither, whose label alone
 * names one.
 *
 * @param fields - The object's fields, which the checkbox is read beside.
 */
function checkboxBasisOf(
  field: RuleSchemaField,
  classified: boolean,
  fields: readonly RuleSchemaField[],
): RuleBasis | undefined {
  // Which class the org gives it says nothing here: only that it gives one.
  const byOrg = { classification: { classification: 'PII' as const } };
  const checkbox = personalCheckboxesOf(
    'unknown',
    fields,
    classified ? new Map([[field.name.toLowerCase(), byOrg]]) : undefined,
  ).find((found) => found.field.name === field.name);
  if (checkbox === undefined || checkbox.optOut) return undefined;
  return classified ? 'classification' : 'detector';
}

/**
 * The generator a personal field gets, by what it holds: one that writes a
 * value of the same shape where one exists, and `clear` for the rest.
 *
 * @param kind - What the whole product takes the field for by its name.
 * @param half - Which half of a name it holds, by the field beside it.
 */
function personalGeneratorOf(
  field: RuleSchemaField,
  kind: EveryPersonalFieldKind | undefined,
  half?: 'first' | 'last',
): PseudonymGenerator {
  const type = field.type.toLowerCase();
  const text = TEXT_TYPES.has(type);
  const contactPoint = contactPointOf(field.name, field.type);
  const typed = type === 'email' || type === 'phone';
  // A text is a person's name before a contact point: `Phone_First_Name__c` holds no number.
  if (text && !typed && (kind === 'person_name' || isPersonNameField(field.name))) {
    return saysFirstName(field.name) ? 'firstName' : 'lastName';
  }
  if (half) return half === 'first' ? 'firstName' : 'lastName';
  if (contactPoint === 'email') return 'email';
  if (contactPoint === 'phone' || kind === 'phone_number') return 'phoneE164';
  if (text && /postal_?code|code_?postal|zip/i.test(field.name)) return 'postalCodeGeneralize';
  if (text && kind === 'address' && namesAPostalCode(field.name)) return 'postalCodeGeneralize';
  if (type === 'date' || type === 'datetime') return 'dateMonthStart';
  if (type === 'double' && /latitude|longitude/i.test(field.name)) return 'geoRound1';
  return 'clear';
}

/** Whether a load writes the field: neither the record's id, nor a lookup, nor one it cannot set. */
function loadWrites(field: RuleSchemaField): boolean {
  return (
    field.name !== 'Id' &&
    field.createable !== false &&
    field.type !== 'reference' &&
    (field.referenceTo?.length ?? 0) === 0
  );
}

/**
 * Draft a rule for each field a load writes of the objects given.
 *
 * @param objects - What the org says of each object: its describe and its classification.
 * @param detector - The personal data detector the session runs: names, labels and types only.
 * @param excludedFields - The fields the configuration leaves out of the extraction, by object.
 */
export function draftRules(
  objects: readonly DraftObject[],
  detector: Pick<PIIDetector, 'detectPII'>,
  excludedFields?: Record<string, readonly string[]>,
): RulesDraft {
  const draft: RulesDraft = {
    rules: new Map(),
    personal: new Set(),
    people: new Set(),
    refused: [],
  };
  // What the rules keep already without a rule: the platform's settings, and
  // the restricted or required picklists the detector does not name.
  const schema = new Map(objects.map((o) => [o.objectApiName, o.fields]));
  const defaults = withSchemaDefaults(EMPTY_RULES_FILE, schema, detector);
  for (const object of objects) {
    if (object.refused !== undefined) {
      draft.refused.push({ objectApiName: object.objectApiName, message: object.refused });
    }
    const excluded = new Set(excludedFields?.[object.objectApiName] ?? []);
    const named = new Map(
      detector
        .detectPII(
          object.objectApiName,
          object.fields.map((f) => ({ apiName: f.name, label: f.label ?? f.name, type: f.type })),
        )
        .piiFields.map((p) => [p.fieldApiName, p.pattern] as const),
    );
    const beside = fieldsBeside(object.objectApiName, object.fields);
    for (const field of object.fields) {
      if (!loadWrites(field) || excluded.has(field.name)) continue;
      const key = `${object.objectApiName}.${field.name}`;
      // The one rule every module reads a field's name by, as the mode
      // `everything` does: an assistant's name, a suffix, a company a web form
      // supplied, a city in a custom field. The detector names none of them,
      // and a text redact recognizes nothing in goes out as the source holds it.
      const kind = everythingKindOf(object.objectApiName, field, beside);
      const classified = object.classified.has(field.name.toLowerCase());
      const basis: RuleBasis | undefined = isCheckbox(field)
        ? checkboxBasisOf(field, classified, object.fields)
        : classified
          ? 'classification'
          : isAddressPart(field, kind)
            ? 'address'
            : (named.has(field.name) && !isOnlyACount(named.get(field.name), field)) ||
                contactPointOf(field.name, field.type) !== undefined ||
                kind === 'person_name' ||
                kind === 'birthdate' ||
                isPersonalNumber(kind)
              ? 'detector'
              : undefined;
      if (basis !== undefined) {
        const half =
          named.get(field.name) === 'person_name' && !isPersonNameField(field.name)
            ? halfOfAName(field.name)
            : undefined;
        // The name of a record that is someone takes what its first and its last name do.
        const isTheirs = field.name === 'Name' && kind === 'person_name' && beside.person;
        draft.rules.set(key, {
          generator: isTheirs ? 'fullName' : personalGeneratorOf(field, kind, half),
          basis,
        });
        draft.personal.add(key);
        if (isTheirs) draft.people.add(object.objectApiName);
        continue;
      }
      if (resolveGenerator(defaults, object.objectApiName, field.name) === 'keep') continue;
      const type = field.type.toLowerCase();
      if (kind === 'company_name') {
        draft.rules.set(key, { generator: 'companyName', basis: 'company' });
      } else if (kind === 'website' || kind === 'company_identifier') {
        draft.rules.set(key, { generator: 'clear', basis: 'other' });
      } else if (FREE_TEXT_TYPES.has(type)) {
        draft.rules.set(key, { generator: 'redact', basis: 'text' });
      } else if (VALUE_TYPES.has(type)) {
        draft.rules.set(key, { generator: 'clear', proposed: 'keep', basis: 'value' });
      } else {
        draft.rules.set(key, { generator: 'clear', basis: 'other' });
      }
    }
  }
  return draft;
}

/** What {@link withDraftRules} makes of a rules file. */
export interface DraftedRules {
  /** The file's JSON, with the rules drafted for the fields it did not rule, sorted. */
  payload: Record<string, unknown>;
  /** The version it carries now. */
  rulesVersion: string;
  /** Whether there was no file: it starts at 1.0.0. */
  created: boolean;
  /** The fields given a rule, sorted. */
  added: string[];
  /** The fields drafted that the file already ruled, left as declared, sorted. */
  alreadyRuled: string[];
  /** The fields the file keeps in clear text that the draft takes for personal, sorted. */
  keptButPersonal: string[];
  /** The objects whose `Name` it gave the rule of a person's whole name, sorted. */
  personObjects: string[];
}

/**
 * The rules file with what a draft proposes for each field it does not rule.
 *
 * Every other key and rule of the file is kept as written. The minor number
 * of `rulesVersion` moves on when a rule is added, as `withFieldsCleared`
 * moves it; a file that was not there starts at 1.0.0.
 *
 * @param payload - The file's JSON as it was read; undefined when there is none.
 * @throws {RulesFileError} When the payload is not a valid rules file: a
 *   draft is never written over a file it cannot read.
 */
export function withDraftRules(payload: unknown, draft: RulesDraft): DraftedRules {
  const created = payload === undefined;
  const raw: Record<string, unknown> = created
    ? { rulesVersion: EMPTY_RULES_FILE.rulesVersion, rules: {} }
    : (payload as Record<string, unknown>);
  const parsed = created ? EMPTY_RULES_FILE : parsePseudonymRules(payload);
  const rules: Record<string, unknown> = { ...(raw.rules as Record<string, unknown>) };
  const added: string[] = [];
  const alreadyRuled: string[] = [];
  const keptButPersonal: string[] = [];
  for (const [key, entry] of draft.rules) {
    const declared = parsed.rules[key];
    if (declared === undefined) {
      rules[key] = { ...entry };
      added.push(key);
      continue;
    }
    alreadyRuled.push(key);
    if (declared.generator === 'keep' && draft.personal.has(key)) keptButPersonal.push(key);
  }
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(rules).sort()) sorted[key] = rules[key];
  const rulesVersion =
    !created && added.length > 0 ? nextMinorVersion(parsed.rulesVersion) : parsed.rulesVersion;
  return {
    payload: { ...raw, rulesVersion, rules: sorted },
    rulesVersion,
    created,
    added: added.sort(),
    alreadyRuled: alreadyRuled.sort(),
    keptButPersonal: keptButPersonal.sort(),
    personObjects: [...draft.people].filter((object) => added.includes(`${object}.Name`)).sort(),
  };
}

/**
 * What the org's reading says of a keep proposed, at its approval: still
 * proposed (`keep`), personal now, of an object the org would not say all the
 * draft reads of (`unread`), or no longer proposed — a field gone from the
 * describe, or one the load no longer writes.
 */
export type ApprovalReading = 'keep' | 'personal' | 'unread' | 'notProposed';

/** What a draft drawn from the org again says of a field whose keep was proposed. */
export function approvalReadingOf(draft: RulesDraft, key: string): ApprovalReading {
  const objectApiName = key.slice(0, key.indexOf('.'));
  if (draft.refused.some((r) => r.objectApiName === objectApiName)) return 'unread';
  if (draft.personal.has(key)) return 'personal';
  return draft.rules.get(key)?.proposed === 'keep' ? 'keep' : 'notProposed';
}

/** What {@link withKeepApproved} makes of a rules file. */
export interface ApprovedRules {
  payload: Record<string, unknown>;
  rulesVersion: string;
  /** The fields now kept, approved, sorted. */
  approved: string[];
  /** The fields the org's reading now takes for personal: left proposed, sorted. */
  personal: string[];
  /** The fields of an object the org would not say all of: left proposed, sorted. */
  unread: string[];
  /** The fields the org's reading no longer proposes keeping: left proposed, sorted. */
  notProposed: string[];
  /** The fields named that hold no keep proposed: left as they are, sorted. */
  notPending: string[];
}

/**
 * Approve keeping the fields named whose keep a draft proposed, each the
 * org's reading still proposes: `generator: keep`, `approved: true`, who and
 * when, and why it was drafted.
 *
 * Every other key and rule of the file is kept as written, and its minor
 * version moves on when a field is approved.
 *
 * @param fields - The fields to approve, `Object.Field`; undefined, every one proposed.
 * @param reading - What the org's reading says of each, now.
 * @param who - Who approves, and when (ISO 8601).
 * @throws {RulesFileError} When the payload is not a valid rules file.
 */
export function withKeepApproved(
  payload: unknown,
  fields: readonly string[] | undefined,
  reading: (key: string) => ApprovalReading,
  who: { by: string; at: string },
): ApprovedRules {
  const parsed = parsePseudonymRules(payload);
  const raw = payload as Record<string, unknown>;
  const rules: Record<string, unknown> = { ...(raw.rules as Record<string, unknown>) };
  const pending = new Set(pendingKeepOf(parsed));
  const result: Omit<ApprovedRules, 'payload' | 'rulesVersion'> = {
    approved: [],
    personal: [],
    unread: [],
    notProposed: [],
    notPending: [],
  };
  for (const key of [...new Set(fields ?? pending)].sort()) {
    if (!pending.has(key)) {
      result.notPending.push(key);
      continue;
    }
    const said = reading(key);
    if (said === 'personal') result.personal.push(key);
    else if (said === 'unread') result.unread.push(key);
    else if (said === 'notProposed') result.notProposed.push(key);
    else {
      const basis = parsed.rules[key].basis;
      rules[key] = {
        generator: 'keep',
        approved: true,
        approvedBy: who.by,
        approvedAt: who.at,
        ...(basis !== undefined ? { basis } : {}),
      };
      result.approved.push(key);
    }
  }
  const rulesVersion =
    result.approved.length > 0 ? nextMinorVersion(parsed.rulesVersion) : parsed.rulesVersion;
  return { payload: { ...raw, rulesVersion, rules }, rulesVersion, ...result };
}

/**
 * The rules of a file by object, each with its status — a keep approved, a
 * keep proposed and cleared until approved, or any other rule — why a draft
 * gave it, and who approved it. Objects and fields sorted.
 */
export function rulesReviewOf(rules: Pick<PseudonymRulesFile, 'rules'>): FrozenRulesReviewObject[] {
  const byObject = new Map<string, FrozenRulesReviewObject>();
  for (const key of Object.keys(rules.rules).sort()) {
    const at = key.indexOf('.');
    const objectApiName = key.slice(0, at);
    const entry = rules.rules[key];
    const status =
      entry.generator === 'keep'
        ? 'approved'
        : entry.proposed === 'keep'
          ? 'proposed'
          : ('ruled' as const);
    let object = byObject.get(objectApiName);
    if (object === undefined) {
      object = { objectApiName, rules: [] };
      byObject.set(objectApiName, object);
    }
    object.rules.push({
      field: key.slice(at + 1),
      generator: entry.generator,
      status,
      ...(entry.basis !== undefined ? { basis: entry.basis } : {}),
      ...(entry.approvedBy !== undefined ? { approvedBy: entry.approvedBy } : {}),
      ...(entry.approvedAt !== undefined ? { approvedAt: entry.approvedAt } : {}),
    });
  }
  return [...byObject.values()];
}
