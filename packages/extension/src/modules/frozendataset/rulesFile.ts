/**
 * Pseudonymization rules file — the single source of truth mapping
 * `Object.Field` → generator. A field without a rule falls back to the
 * `clear` default so no clear-text ever leaks into the frozen dataset — all
 * but the platform's own words, which are no one's data and which a load
 * cannot do without: the fields of {@link KEPT_WITHOUT_A_RULE}, the settings
 * of {@link SETTINGS_ON_ANY_OBJECT}, and, of the restricted picklists the
 * source's describe names, the values it lists ({@link withSchemaDefaults}).
 *
 * The file is versioned JSON (`rulesVersion`, semver). A `keep` rule is
 * only honored when it carries `approved: true`, which a human sets after
 * explicit review: keeping a field in clear text is never automatic. A draft
 * drawn from the org (`rulesDraft`) proposes keeping a field as a `clear`
 * rule with `proposed: "keep"`: cleared until someone approves it.
 */

import { exclusiveFieldToFill, type FrozenValuesNotKept, type NumberRoom } from '@sandforge/shared';

import {
  accountKindOf,
  accountKindRequiring,
  heldToAccountKind,
} from '../../core/common/platformRecords.js';
import { contactPointOf, type PIIDetector } from '../../core/precheck/PIIDetector.js';
import { everythingKindOf, isPersonalNumber, READ_ALONE } from '../dataops/everyPersonalField.js';
import { isCheckbox, personalCheckboxesOf } from '../dataops/personalCheckboxes.js';
import { PSEUDONYM_GENERATORS, type PseudonymGenerator } from './DeterministicPseudonymizer.js';
import { holdsSchemaWords, reachesSomeone, wordKey, wordsOfPicklist } from './schemaWords.js';
import type { ExtractedDataset } from './types.js';

/**
 * Why a draft drawn from the org gave a field its rule:
 * - `classification`: the org classifies the field (Compliance Categorization
 *   or Data Sensitivity Level);
 * - `detector`: the personal data detector names it, by its name, its label
 *   or its type;
 * - `address`: it is a part of an address;
 * - `company`: it holds a company's name;
 * - `text`: free text, nothing personal by its name: redacted;
 * - `value`: an amount, a number, a date, a checkbox or a picklist, nothing
 *   personal by its name: keeping it is proposed, for someone to approve;
 * - `other`: anything else a load writes: cleared.
 * The first three are personal: never kept by an approval drawn from the org.
 */
export const RULE_BASES = [
  'classification',
  'detector',
  'address',
  'company',
  'text',
  'value',
  'other',
] as const;

/** One of {@link RULE_BASES}. */
export type RuleBasis = (typeof RULE_BASES)[number];

/** The bases a draft takes a field for personal by: the first three of {@link RULE_BASES}. */
export const PERSONAL_BASES: ReadonlySet<RuleBasis> = new Set([
  'classification',
  'detector',
  'address',
]);

/** One rule entry of the rules file. */
export interface PseudonymRuleEntry {
  /** Generator applied to the field. */
  generator: PseudonymGenerator;
  /**
   * Mandatory (and only meaningful) for `keep`: proof that a human
   * explicitly reviewed and approved keeping this field in clear text.
   */
  approved?: boolean;
  /** Who approved a `keep` from the panel or the command line. */
  approvedBy?: string;
  /** When, ISO 8601. */
  approvedAt?: string;
  /**
   * On a `clear` rule a draft wrote: keeping the field is proposed, and
   * waits for someone to approve it. The rule is the `clear` it says.
   */
  proposed?: 'keep';
  /** Why a draft drawn from the org gave the rule. */
  basis?: RuleBasis;
  /** Optional human note (why this generator was chosen). */
  comment?: string;
}

/** Parsed rules file. */
export interface PseudonymRulesFile {
  /** Semver of the rules content, consigned in the manifest. */
  rulesVersion: string;
  /** Rules keyed by `"ObjectApiName.FieldApiName"`. */
  rules: Record<string, PseudonymRuleEntry>;
  /**
   * The fields, keyed as `rules` is, kept without a rule because the source's
   * describe says they hold the schema's own words, each with those words, by
   * `wordKey`: see {@link withSchemaDefaults}. Held in memory for one
   * extraction, never read from or written to the file.
   */
  keptBySchema?: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * The fields, keyed as `rules` is, the personal data detector names from the
   * source's describe, and those of numbers whose name gives them to a
   * person's: cleared unless a rule declares otherwise, whatever would keep
   * them without one. In memory only, as `keptBySchema`.
   */
  personalBySchema?: ReadonlySet<string>;
}

/** A field as the defaults of the rules read it from the source org's describe. */
export interface RuleSchemaField extends NumberRoom {
  name: string;
  type: string;
  /** The field's label in the org, which the personal data detector reads too. */
  label?: string;
  /**
   * The org holds the picklist to its own values: a copy can write no other.
   * The platform can: see `schemaWords`.
   */
  restrictedPicklist?: boolean;
  /** The values the org lists for a picklist: of what its records hold, the schema's own words. */
  picklistValues?: readonly string[];
  /** Whether the field takes no value; `false` makes it required. Unknown reads as nillable. */
  nillable?: boolean;
  /** Whether an insert can set the field. Unknown reads as createable. */
  createable?: boolean;
  /** The platform gives the field a value when an insert leaves it out. */
  defaultedOnCreate?: boolean;
  /** The objects a lookup points at; empty for any other field. */
  referenceTo?: readonly string[];
  /** The compound field — an address — the field is a part of, if any. */
  compoundFieldName?: string;
  /** The most characters the field holds, for a text; unknown reads as no bound. */
  length?: number;
  /** The org refuses a value another record holds; unknown reads as one that repeats. */
  unique?: boolean;
}

/** Error thrown when a rules file fails validation. */
export class RulesFileError extends Error {
  constructor(
    message: string,
    /** Individual validation violations, for actionable reporting. */
    readonly violations: string[] = [],
  ) {
    super(violations.length > 0 ? `${message}:\n- ${violations.join('\n- ')}` : message);
    this.name = 'RulesFileError';
  }
}

const RULES_VERSION_REGEX = /^\d+\.\d+\.\d+$/;
const RULE_KEY_REGEX = /^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*$/;
const GENERATOR_SET: ReadonlySet<string> = new Set(PSEUDONYM_GENERATORS);
const BASIS_SET: ReadonlySet<string> = new Set(RULE_BASES);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validate and normalize an untrusted rules-file payload.
 *
 * @throws {RulesFileError} Listing every violation found.
 */
export function parsePseudonymRules(payload: unknown): PseudonymRulesFile {
  const violations: string[] = [];
  if (!isPlainObject(payload)) {
    throw new RulesFileError('Rules file must be a JSON object');
  }

  const rulesVersion = payload.rulesVersion;
  if (typeof rulesVersion !== 'string' || !RULES_VERSION_REGEX.test(rulesVersion)) {
    violations.push('rulesVersion is required and must be semver (e.g. "1.0.0")');
  }

  const rawRules = payload.rules;
  if (!isPlainObject(rawRules)) {
    violations.push('rules is required and must be an object keyed by "Object.Field"');
    throw new RulesFileError('Invalid rules file', violations);
  }

  const rules: Record<string, PseudonymRuleEntry> = {};
  for (const [key, rawEntry] of Object.entries(rawRules)) {
    if (!RULE_KEY_REGEX.test(key)) {
      violations.push(`"${key}": key must match "ObjectApiName.FieldApiName"`);
      continue;
    }
    if (!isPlainObject(rawEntry)) {
      violations.push(`"${key}": rule must be an object with a "generator" property`);
      continue;
    }
    const generator = rawEntry.generator;
    if (typeof generator !== 'string' || !GENERATOR_SET.has(generator)) {
      violations.push(
        `"${key}": unknown generator ${JSON.stringify(generator)} ` +
          `(supported: ${PSEUDONYM_GENERATORS.join(', ')})`,
      );
      continue;
    }
    const approved = rawEntry.approved === true;
    if (generator === 'keep' && !approved) {
      // `keep` requires explicit human validation.
      violations.push(
        `"${key}": generator "keep" requires "approved": true (explicit human review)`,
      );
      continue;
    }
    const entry: PseudonymRuleEntry = { generator: generator as PseudonymGenerator };
    if (rawEntry.approved !== undefined) {
      entry.approved = approved;
    }
    // The notes of a draft and of an approval say why and by whom, and decide
    // nothing: one a hand edit left malformed, or on another generator than
    // its own, is dropped and the rule read as it is.
    if (generator === 'keep' && typeof rawEntry.approvedBy === 'string') {
      entry.approvedBy = rawEntry.approvedBy;
    }
    if (generator === 'keep' && typeof rawEntry.approvedAt === 'string') {
      entry.approvedAt = rawEntry.approvedAt;
    }
    if (generator === 'clear' && rawEntry.proposed === 'keep') {
      entry.proposed = 'keep';
    }
    if (typeof rawEntry.basis === 'string' && BASIS_SET.has(rawEntry.basis)) {
      entry.basis = rawEntry.basis as RuleBasis;
    }
    if (typeof rawEntry.comment === 'string') {
      entry.comment = rawEntry.comment;
    }
    rules[key] = entry;
  }

  if (violations.length > 0) {
    throw new RulesFileError('Invalid rules file', violations);
  }
  return { rulesVersion: rulesVersion as string, rules };
}

/** Serialize a rules file to stable, human-reviewable JSON. */
export function serializePseudonymRules(file: PseudonymRulesFile): string {
  const sortedKeys = Object.keys(file.rules).sort();
  const sorted: Record<string, PseudonymRuleEntry> = {};
  for (const key of sortedKeys) {
    sorted[key] = file.rules[key];
  }
  return `${JSON.stringify({ rulesVersion: file.rulesVersion, rules: sorted }, null, 2)}\n`;
}

/**
 * The rules file a first extraction starts from: no rule at all. Valid and
 * safe — every field without a rule is cleared, the platform's own words
 * aside — and after that extraction, what it kept without a rule is listed
 * for review. An example rule could name a field the org does not hold.
 */
export const EMPTY_RULES_FILE: PseudonymRulesFile = { rulesVersion: '1.0.0', rules: {} };

/** What a rules file holds, as the panel says it: absent, valid, or why it is not. */
export type RulesFileState =
  | { found: false }
  | {
      found: true;
      rulesVersion: string;
      ruleCount: number;
      /** The keeps a draft proposed that no one approved yet: cleared until then. Absent when none is. */
      pendingKeep?: number;
    }
  | { found: true; invalid: string };

/** The fields, as `Object.Field` and sorted, whose keep a draft proposed and no one approved yet. */
export function pendingKeepOf(rules: Pick<PseudonymRulesFile, 'rules'>): string[] {
  return Object.entries(rules.rules)
    .filter(([, entry]) => entry.generator === 'clear' && entry.proposed === 'keep')
    .map(([key]) => key)
    .sort();
}

/**
 * What the text read where the rules file goes makes of it: `null` for no
 * file there. Parsed as an extraction parses it, so a file the panel calls
 * valid is one the extraction takes.
 */
export function rulesFileStateOf(text: string | null): RulesFileState {
  if (text === null) return { found: false };
  try {
    const parsed = parsePseudonymRules(JSON.parse(text));
    const pending = pendingKeepOf(parsed).length;
    return {
      found: true,
      rulesVersion: parsed.rulesVersion,
      ruleCount: Object.keys(parsed.rules).length,
      ...(pending > 0 ? { pendingKeep: pending } : {}),
    };
  } catch (err: unknown) {
    return { found: true, invalid: err instanceof Error ? err.message : String(err) };
  }
}

/** The days a business hours record keeps a start and an end time for. */
const WEEK_DAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

/**
 * Fields kept, not cleared, when the rules name no generator for them.
 *
 * The type of a feed item is one of the platform's own words — a post, a
 * link, a tracked change — and says whether the platform writes the row
 * itself: a load that cannot read it cannot tell a tracked change, which the
 * platform refuses from a copy, from a post. Cleared by default, the tracked
 * change of a real dataset went out untyped, and the target refused it for
 * its missing body. A rule the file declares still wins. So does the type of
 * an email's relation say which address of the email it is of: its sender, or
 * one it went to. The target ties no contact to an email without it. So do
 * the flags of an event or a task: whether the row is the platform's copy in
 * an invitee's calendar, or the series whose occurrences are rows beside it.
 *
 * The hours an org's business hours and a field service territory's operating
 * hours keep are the org's settings, no one's data, and the platform refuses
 * them without: cleared by default, a real dataset's business hours were
 * refused for no longer holding "at least one day with valid start and end
 * times", and the time zones of both were required. Their names stay cleared:
 * a name is free text, which anyone may have typed anything into.
 *
 * Whether a catalog's price book, product or price is active is the org's
 * setting too. Cleared by default, they went in inactive, as the platform
 * defaults them: run for real, the target then refused to sync a quote, "it
 * has an inactive or archived price book". Prices are left to the rules: what
 * a customer pays may be anyone's business, and a load asks a value for them.
 */
const KEPT_WITHOUT_A_RULE: ReadonlySet<string> = new Set([
  'FeedItem.Type',
  'EmailMessageRelation.RelationType',
  'Event.IsChild',
  'Event.IsRecurrence',
  'Task.IsRecurrence',
  'Pricebook2.IsActive',
  'PricebookEntry.IsActive',
  'Product2.IsActive',
  ...WEEK_DAYS.flatMap((day) => [`BusinessHours.${day}StartTime`, `BusinessHours.${day}EndTime`]),
  'BusinessHours.TimeZoneSidKey',
  'OperatingHours.TimeZone',
  'TimeSlot.DayOfWeek',
  'TimeSlot.StartTime',
  'TimeSlot.EndTime',
  'TimeSlot.Type',
]);

/**
 * Fields the platform names alike on every object that has them, and fills
 * from its own lists: a time zone, a locale, a language, a currency, an email
 * encoding. They hold the org's settings, never a person's words.
 */
const SETTINGS_ON_ANY_OBJECT: ReadonlySet<string> = new Set([
  'TimeZoneSidKey',
  'LocaleSidKey',
  'LanguageLocaleKey',
  'CurrencyIsoCode',
  'EmailEncodingKey',
]);

/**
 * Resolve the effective generator for `objectApiName.fieldApiName`.
 * Fields without a rule default to `clear` — never clear-text — except
 * the platform's own words, kept: those of {@link KEPT_WITHOUT_A_RULE} and
 * {@link SETTINGS_ON_ANY_OBJECT}, and those `keptBySchema` names — but for
 * a field `personalBySchema` names, cleared. A rule the file declares always
 * wins.
 */
export function resolveGenerator(
  rules: PseudonymRulesFile,
  objectApiName: string,
  fieldApiName: string,
): PseudonymGenerator {
  const key = `${objectApiName}.${fieldApiName}`;
  const declared = rules.rules[key]?.generator;
  if (declared) return declared;
  if (rules.personalBySchema?.has(key) === true) return 'clear';
  return KEPT_WITHOUT_A_RULE.has(key) ||
    SETTINGS_ON_ANY_OBJECT.has(fieldApiName) ||
    rules.keptBySchema?.has(key) === true
    ? 'keep'
    : 'clear';
}

/**
 * The generator of one value of a field: {@link resolveGenerator}'s, but
 * `clear` for a value that is no word of the platform's or the schema's, in a
 * field kept without a rule. That is a value the source's describe does not
 * list for the picklist, and an address or a number that reaches someone
 * wherever it stands: a dataset kept the address each email was sent from, in
 * a restricted picklist the platform fills from outside of its list. A keep
 * the file declares, which someone approved, keeps any value.
 */
export function generatorOfValue(
  rules: PseudonymRulesFile,
  objectApiName: string,
  fieldApiName: string,
  value: unknown,
): PseudonymGenerator {
  const generator = resolveGenerator(rules, objectApiName, fieldApiName);
  const key = `${objectApiName}.${fieldApiName}`;
  if (generator !== 'keep' || typeof value !== 'string' || value === '' || rules.rules[key]) {
    return generator;
  }
  if (KEPT_WITHOUT_A_RULE.has(key) || SETTINGS_ON_ANY_OBJECT.has(fieldApiName)) {
    return reachesSomeone(value) === undefined ? 'keep' : 'clear';
  }
  return rules.keptBySchema?.get(key)?.has(wordKey(value)) === true ? 'keep' : 'clear';
}

/**
 * The rules with what the source's describe tells them: each restricted
 * picklist the rules name no generator for keeps the values the describe lists
 * for it ({@link generatorOfValue}), unless the personal data detector names
 * it.
 *
 * A value the schema lists is a word of the schema, the same in every record
 * that has it, and nothing anyone typed. Cleared by default, a real dataset
 * lost the type of every record and a rate its load could not do without, and
 * its first load asked for eighteen declarations. An unrestricted picklist
 * takes any value an API writes, and a multi-select one strings several
 * together on one record: both stay cleared, as free text is. So does the
 * state or the country of an address, a restricted picklist where the org runs
 * state and country picklists: a part of where someone lives, which a dataset
 * of a few records can give away.
 *
 * Nor is a value of the schema always no one's data: a contact's gender
 * identity, a marital status, a religion are restricted picklists in many
 * orgs, and say what a person is. A field the detector names — by its API
 * name or its label, as it names them for every module — stays cleared, and
 * nothing that keeps a field without a rule keeps it; so does one that holds
 * an address, an email's `ValidatedFromAddress` (`contactPointOf`). A rule the
 * file declares still wins.
 *
 * A required picklist keeps its listed values too, restricted or not: the
 * record cannot be written without one, and they are the schema's. Run
 * into an org with person accounts and multiple currencies, an opportunity's
 * stage — a standard picklist the platform does not restrict — was cleared,
 * and the extraction asked a default for it that would have given every
 * opportunity of the dataset the same stage.
 *
 * @param schema - The fields of each object the dataset holds, by object.
 * @param detector - The personal data detector the session runs.
 */
export function withSchemaDefaults(
  rules: PseudonymRulesFile,
  schema: ReadonlyMap<string, readonly RuleSchemaField[]>,
  detector: Pick<PIIDetector, 'detectPII'>,
): PseudonymRulesFile {
  const kept = new Map<string, ReadonlySet<string>>(rules.keptBySchema ?? []);
  const personal = new Set<string>(rules.personalBySchema ?? []);
  for (const [objectApiName, fields] of schema) {
    const named = new Set(
      detector
        .detectPII(
          objectApiName,
          fields.map((f) => ({ apiName: f.name, label: f.label ?? f.name, type: f.type })),
        )
        .piiFields.map((p) => p.fieldApiName),
    );
    const unticked = new Set(
      personalCheckboxesOf(objectApiName, fields)
        .filter(({ detection, optOut }) => detection !== undefined && !optOut)
        .map(({ field }) => field.name),
    );
    for (const field of fields) {
      const key = `${objectApiName}.${field.name}`;
      if ((isCheckbox(field) ? unticked : named).has(field.name)) {
        personal.add(key);
      } else if (isPersonalNumber(everythingKindOf(objectApiName, field, READ_ALONE))) {
        personal.add(key);
      } else if (holdsSchemaWords(field)) {
        if (contactPointOf(field.name, field.type) !== undefined) personal.add(key);
        else kept.set(key, wordsOfPicklist(field));
      }
    }
  }
  return { ...rules, keptBySchema: kept, personalBySchema: personal };
}

/**
 * The fields of the dataset kept in clear text though the rules declare no
 * generator for them, as `Object.Field`, sorted: what a review of the dataset
 * finds kept without anyone having approved it, and why it may.
 */
export function keptWithoutARule(
  extracted: Pick<ExtractedDataset, 'objects'>,
  rules: PseudonymRulesFile,
): string[] {
  const kept = new Set<string>();
  for (const objectData of extracted.objects) {
    for (const record of objectData.records) {
      for (const [field, value] of Object.entries(record.fields)) {
        const key = `${objectData.objectApiName}.${field}`;
        if (
          rules.rules[key] === undefined &&
          generatorOfValue(rules, objectData.objectApiName, field, value) === 'keep'
        ) {
          kept.add(key);
        }
      }
    }
  }
  return [...kept].sort();
}

/**
 * The fields of the dataset, as `Object.Field` and sorted, kept without a rule
 * but for some values, which the dataset holds empty: no word of the schema,
 * or an address or a number that reaches someone. With how many each.
 */
function valuesNotKept(
  extracted: Pick<ExtractedDataset, 'objects'>,
  rules: PseudonymRulesFile,
): FrozenValuesNotKept[] {
  const counts = new Map<string, number>();
  for (const { objectApiName, records } of extracted.objects) {
    for (const record of records) {
      for (const [field, value] of Object.entries(record.fields)) {
        if (
          resolveGenerator(rules, objectApiName, field) === 'keep' &&
          generatorOfValue(rules, objectApiName, field, value) === 'clear'
        ) {
          const key = `${objectApiName}.${field}`;
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      }
    }
  }
  return [...counts]
    .map(([field, values]) => ({ field, values }))
    .sort((a, b) => (a.field < b.field ? -1 : 1));
}

/**
 * What a manifest says of the fields kept without a rule: which they are, when
 * there is one, and the values of theirs the dataset holds empty, said even of
 * none: a dataset whose manifest does not say it may hold them
 * (`contactPointsKept`).
 */
export function unruledCoverage(
  extracted: Pick<ExtractedDataset, 'objects'>,
  rules: PseudonymRulesFile,
): { keptWithoutARule?: string[]; valuesNotKept: FrozenValuesNotKept[] } {
  const kept = keptWithoutARule(extracted, rules);
  return {
    ...(kept.length > 0 ? { keptWithoutARule: kept } : {}),
    valuesNotKept: valuesNotKept(extracted, rules),
  };
}

/**
 * The fields of the dataset, as `Object.Field` and sorted, a draft proposed
 * keeping that no one approved, and that a record holds a value in: cleared
 * by the extraction. An amount drafted for keeping and left unapproved went
 * out empty, and nothing said why.
 */
export function proposedKeepsHeld(
  extracted: Pick<ExtractedDataset, 'objects'>,
  rules: Pick<PseudonymRulesFile, 'rules'>,
): string[] {
  const pending = new Set(pendingKeepOf(rules));
  if (pending.size === 0) return [];
  const held = new Set<string>();
  for (const objectData of extracted.objects) {
    for (const record of objectData.records) {
      for (const [field, value] of Object.entries(record.fields)) {
        const key = `${objectData.objectApiName}.${field}`;
        if (pending.has(key) && value !== null && value !== undefined && value !== '') {
          held.add(key);
        }
      }
    }
  }
  return [...held].sort();
}

/**
 * The fields the source requires that the rules leave empty, on one record or
 * more, as `Object.Field`, sorted: createable, taking no null, given no default
 * by the platform, not a lookup, cleared by the rules, and holding a value in a
 * record the dataset keeps.
 *
 * Said when the dataset is frozen, not only when it is loaded: a real
 * dataset's first load asked for eighteen declarations, each of which the
 * rules file could have settled before the extraction it took to find them. A
 * lookup is left out: what it points at is settled by the load, which links
 * the record in the dataset or stands a placeholder in for one outside it.
 *
 * An account's name is required of a business account and its last name of a
 * person account, which the describe of an org with person accounts does not
 * say (`accountKindRequiring`): each is named when a record of that kind holds
 * a value the rules clear.
 *
 * Nor does a describe say that a line needs one of its two prices, each of them
 * nillable (`exclusiveFieldToFill`): the one a load would ask for is named when
 * the rules clear them both.
 */
export function requiredFieldsLeftEmpty(
  extracted: Pick<ExtractedDataset, 'objects'>,
  rules: PseudonymRulesFile,
  schema: ReadonlyMap<string, readonly RuleSchemaField[]>,
): string[] {
  const left: string[] = [];
  for (const objectData of extracted.objects) {
    const fields = schema.get(objectData.objectApiName) ?? [];
    for (const field of fields) {
      const ofKind = accountKindRequiring(objectData.objectApiName, field.name);
      if (
        field.name === 'Id' ||
        field.createable === false ||
        (field.nillable !== false && ofKind === undefined) ||
        field.defaultedOnCreate === true ||
        field.type === 'reference' ||
        (field.referenceTo?.length ?? 0) > 0
      ) {
        continue;
      }
      const held = objectData.records.some((record) => {
        if (
          ofKind !== undefined &&
          !heldToAccountKind(ofKind, accountKindOf(record.fields, false))
        ) {
          return false;
        }
        const value = record.fields[field.name];
        return (
          value !== undefined &&
          value !== null &&
          value !== '' &&
          generatorOfValue(rules, objectData.objectApiName, field.name, value) === 'clear'
        );
      });
      if (held) left.push(`${objectData.objectApiName}.${field.name}`);
    }
    const objectApiName = objectData.objectApiName;
    const toFill = exclusiveFieldToFill(
      objectApiName,
      (name) => fields.some((f) => f.name === name && f.createable !== false),
      (name) => resolveGenerator(rules, objectApiName, name) !== 'clear',
    );
    const key = `${objectApiName}.${toFill}`;
    const heldCleared =
      toFill !== undefined &&
      objectData.records.some((record) => {
        const value = record.fields[toFill];
        return value !== undefined && value !== null && value !== '';
      });
    if (heldCleared && !left.includes(key)) left.push(key);
  }
  return left.sort();
}

/** The note a rule written by {@link withFieldsCleared} carries, for whoever reads the file next. */
const CLEARED_ON_REVIEW =
  'Cleared on review of the extraction result: kept in clear text without a rule before.';

/** What {@link withFieldsCleared} makes of a rules file. */
export interface ClearedRules {
  /** The file's JSON as it was read, with the rules it gained and its version moved on. */
  payload: Record<string, unknown>;
  /** The version the file carries now. */
  rulesVersion: string;
  /** The fields given a `clear` rule, sorted. */
  cleared: string[];
  /** The fields the file already declared a rule for, left as declared, sorted. */
  alreadyRuled: string[];
}

/**
 * A `clear` rule for each of `fields` the rules file declares nothing for:
 * what a review of {@link keptWithoutARule} decides when a field the
 * extraction kept in clear text is someone's data after all — a restricted
 * picklist of a gender, a status that says too much of a person.
 *
 * Written into the file's JSON as it was read, every other key and rule kept,
 * so nothing the user wrote is lost to the rewrite. The minor number of
 * `rulesVersion` moves on when a rule is added: the manifest names the rules
 * a dataset was frozen with, and the same version on other rules would say
 * the next dataset was frozen with these. A field the file already rules is
 * left as declared. A required picklist cleared leaves the load to give each
 * record one of its list, which the next extraction says (`requiredFieldsLeftEmpty`).
 *
 * @throws {RulesFileError} When the payload is not a valid rules file, or a
 *   field is not named `Object.Field`.
 */
export function withFieldsCleared(payload: unknown, fields: readonly string[]): ClearedRules {
  const parsed = parsePseudonymRules(payload);
  const malformed = fields.filter((field) => !RULE_KEY_REGEX.test(field));
  if (malformed.length > 0) {
    throw new RulesFileError(
      'Fields to clear must be named "ObjectApiName.FieldApiName"',
      malformed.map((field) => JSON.stringify(field)),
    );
  }
  const raw = payload as Record<string, unknown>;
  const rules: Record<string, unknown> = { ...(raw.rules as Record<string, unknown>) };
  const cleared: string[] = [];
  const alreadyRuled: string[] = [];
  for (const field of [...new Set(fields)].sort()) {
    if (parsed.rules[field] !== undefined) {
      alreadyRuled.push(field);
      continue;
    }
    rules[field] = { generator: 'clear', comment: CLEARED_ON_REVIEW };
    cleared.push(field);
  }
  const rulesVersion =
    cleared.length > 0 ? nextMinorVersion(parsed.rulesVersion) : parsed.rulesVersion;
  return { payload: { ...raw, rulesVersion, rules }, rulesVersion, cleared, alreadyRuled };
}

/** `1.4.2` → `1.5.0`: the version of a rules file a rule was added to. */
export function nextMinorVersion(version: string): string {
  const [major, minor] = version.split('.').map(Number);
  return `${major}.${minor + 1}.0`;
}
