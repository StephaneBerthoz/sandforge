import * as z from 'zod';

import { savedTemplateRuleSchema } from '../constants/saved-anonymization-templates.js';
import type { FieldRuleConfig, FieldRuleType } from '../types/seed.types.js';
import { nearestWord } from '../utils/near-word.js';
import { forgeTemplateSchema } from './forge.schema.js';
import {
  fieldRuleConfigSchema,
  fieldRuleSchema,
  seedConfigSchema,
  seedObjectConfigSchema,
} from './seed-config.schema.js';
import { syncConfigSchema } from './sync-config.schema.js';

/**
 * The keys of a configuration's file that nothing reads.
 *
 * The schemas of a seed template, of a Sync configuration and of a clone's
 * template drop a key they do not name, so that what a page sends beside a
 * configuration is not kept with it. A file a person wrote lost its keys the
 * same way, and without a word: a static rule that gave `value` in place of
 * `staticValue` left its field empty, its dry run said the seed would go, and
 * the org refused every record. A file handed over is held to its keys here,
 * before any org is reached: each one nothing reads is refused with where it
 * stands, what goes there, and the key it was most likely meant for.
 *
 * What the product keeps in its own store is not held to them: it was read
 * through the schemas as it was saved.
 *
 * Each file's schema is built as a file is read: built as this module loads,
 * they would all come with the page that reads one kind of file alone.
 */

/**
 * A key of a file refused, by where it stands and in words, with what a page
 * that words it in its reader's language says to do with it.
 */
export interface UnreadKeyIssue extends KeyWayOut {
  path: Array<string | number>;
  message: string;
}

/** What to do with a key nothing reads; it is taken out when neither is known. */
interface KeyWayOut {
  /** The key to write in its place. */
  meant?: string;
  /** The key of its place whose own object takes it: a rule's `staticValue`, written beside `config`. */
  goesIn?: string;
}

/** A key nothing reads, with the keys its place takes. */
interface UnreadKey {
  /** The object the key is in, from the top of the file. */
  at: Array<string | number>;
  key: string;
  takes: readonly string[];
  goesIn?: string;
}

/** What is read of a schema, by its kind. */
interface SchemaDef {
  type: string;
  shape?: Readonly<Record<string, z.core.$ZodType>>;
  catchall?: z.core.$ZodType;
  element?: z.core.$ZodType;
  innerType?: z.core.$ZodType;
  options?: ReadonlyArray<z.core.$ZodType>;
  discriminator?: string;
  values?: readonly unknown[];
}

const defOf = (schema: z.core.$ZodType): SchemaDef => schema._zod.def as unknown as SchemaDef;

/** A key a file may carry that no run reads, as an id kept beside a configuration: taken, and never offered. */
const isCarried = (schema: z.core.$ZodType): boolean => defOf(bare(schema)).type === 'unknown';

const isKeyed = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A key a file keeps a note under, as JSON has no comments: `_note`, `$schema`, `//`. */
const isNote = (key: string): boolean => /^(?:_|\$|\/\/)/.test(key);

/** The schema under what makes a value optional or gives it a default. */
function bare(schema: z.core.$ZodType): z.core.$ZodType {
  const { innerType } = defOf(schema);
  return innerType === undefined ? schema : bare(innerType);
}

/** The keys an object's schema takes; none for a schema of anything else. */
function keysOf(schema: z.core.$ZodType): readonly string[] {
  return Object.keys(defOf(bare(schema)).shape ?? {});
}

/**
 * The keys of `value` the schema drops, whole objects and lists down. The
 * keys of an object that is strict by its own schema are left to it.
 */
function unreadKeysIn(
  schema: z.core.$ZodType,
  value: unknown,
  at: Array<string | number> = [],
): UnreadKey[] {
  const def = defOf(bare(schema));
  if (def.shape !== undefined) {
    const { shape, catchall } = def;
    if (!isKeyed(value)) return [];
    const strict = catchall !== undefined && defOf(catchall).type === 'never';
    const named = Object.keys(shape);
    const takes = named.filter((key) => !isCarried(shape[key]));
    const unread = strict
      ? []
      : Object.keys(value)
          .filter((key) => !named.includes(key) && !isNote(key))
          .map((key): UnreadKey => {
            const goesIn = takes.find((each) => keysOf(shape[each]).includes(key));
            return { at, key, takes, ...(goesIn !== undefined ? { goesIn } : {}) };
          });
    return [
      ...unread,
      ...takes.flatMap((key) => unreadKeysIn(shape[key], value[key], [...at, key])),
    ];
  }
  if (def.element !== undefined) {
    const { element } = def;
    return Array.isArray(value)
      ? value.flatMap((each, index) => unreadKeysIn(element, each, [...at, index]))
      : [];
  }
  const { discriminator, options } = def;
  if (discriminator === undefined || options === undefined || !isKeyed(value)) return [];
  const chosen = options.find((option) => {
    const kind = defOf(option).shape?.[discriminator];
    return kind !== undefined && defOf(kind).values?.includes(value[discriminator]) === true;
  });
  return chosen === undefined ? [] : unreadKeysIn(chosen, value, at);
}

/**
 * The key a misspelt one stands for: the same in other letters, the one a few
 * edits away, or the only one it is a word of, as `value` of `staticValue`.
 */
function meantKey(key: string, takes: readonly string[]): string | undefined {
  const plain = (text: string): string => text.replace(/[-_\s]/g, '').toLowerCase();
  const given = plain(key);
  const same = takes.find((each) => plain(each) === given);
  if (same !== undefined) return same;
  if (given.length < 3) return undefined;
  const holding = takes.filter((each) => plain(each).includes(given));
  if (holding.length === 1) return holding[0];
  return given.length > 4 ? nearestWord(key, takes) : undefined;
}

const inQuotes = (key: string): string => `"${key}"`;

/** What to do with a key: where it goes, or the one it was `meant` for, when either is known. */
function wayOutOf(goesIn: string | undefined, meant: string | undefined): KeyWayOut {
  if (goesIn !== undefined) return { goesIn };
  return meant !== undefined ? { meant } : {};
}

/** Why a key is refused: where it is not one, what goes there, and what to do with it. */
function unreadWords(
  key: string,
  takes: readonly string[],
  place: string,
  { goesIn, meant }: KeyWayOut,
): string {
  const todo =
    goesIn !== undefined
      ? `Write it inside ${goesIn}`
      : meant !== undefined
        ? `Write ${meant} in its place`
        : 'Take it out, or start it with _ to keep it as a note';
  return `${inQuotes(key)} is not a key of ${place}, which takes ${takes.join(', ')}. ${todo}.`;
}

/** What each object of a file is called, by the key that holds it; the file itself by `''`. */
type Places = Readonly<Record<string, string>>;

/** The object of a file a path leads to. */
function valueAt(file: unknown, path: ReadonlyArray<string | number>): unknown {
  return path.reduce<unknown>(
    (value, step) =>
      typeof value === 'object' && value !== null
        ? (value as Record<string | number, unknown>)[step]
        : undefined,
    file,
  );
}

/**
 * What the object and the field a path goes through are called:
 * `Contact.LastName`, or nothing above them.
 */
function subjectOf(file: unknown, path: ReadonlyArray<string | number>): string | undefined {
  const names: string[] = [];
  for (let end = 1; end <= path.length; end++) {
    const value = valueAt(file, path.slice(0, end));
    if (!isKeyed(value)) continue;
    for (const key of ['objectApiName', 'childObject', 'fieldApiName', 'targetField', 'field']) {
      const name = value[key];
      if (typeof name === 'string' && name !== '') names.push(name);
    }
  }
  return names.length > 0 ? names.join('.') : undefined;
}

/** A key's issue, the object and the field it is of named first. */
function issueOf(
  file: unknown,
  at: ReadonlyArray<string | number>,
  key: string,
  words: string,
  wayOut: KeyWayOut = {},
): UnreadKeyIssue {
  const subject = subjectOf(file, at);
  return {
    path: [...at, key],
    message: subject === undefined ? words : `${subject}: ${words}`,
    ...wayOut,
  };
}

/** The word for the object at `at`. */
function placeOf(at: ReadonlyArray<string | number>, places: Places): string {
  const holder = [...at].reverse().find((step) => typeof step === 'string') ?? '';
  return places[holder] ?? holder;
}

function issuesOf(schema: z.core.$ZodType, file: unknown, places: Places): UnreadKeyIssue[] {
  return unreadKeysIn(schema, file).map(({ at, key, takes, goesIn }) => {
    const wayOut = wayOutOf(goesIn, meantKey(key, takes));
    return issueOf(file, at, key, unreadWords(key, takes, placeOf(at, places), wayOut), wayOut);
  });
}

// ─── A seed template ─────────────────────────────────────────────────────────

/** The keys of its config each rule of a seed reads, the one it cannot do without first. */
const RULE_KEYS: Readonly<Record<FieldRuleType, ReadonlyArray<keyof FieldRuleConfig>>> = {
  static: ['staticValue'],
  random: ['minValue', 'maxValue'],
  sequence: ['sequencePrefix', 'sequenceStart', 'sequenceStep'],
  formula: ['formula'],
  reference: ['referenceObject'],
  picklist_random: ['picklistValues'],
  ai_generate: ['aiPrompt', 'minValue', 'maxValue', 'minLength'],
  faker: ['fakerMethod', 'fakerLocale', 'minValue', 'maxValue'],
  regex: ['regexPattern'],
  from_csv: ['csvColumn'],
};

/**
 * A template's file: the schema of a template, with the keys the product
 * writes beside it — its id, its version, its dates — and `referenceField`,
 * which every reference rule was saved with until no run was found to read it.
 */
const seedTemplateFileSchema = () =>
  seedConfigSchema.extend({
    id: z.unknown(),
    version: z.unknown(),
    createdAt: z.unknown(),
    updatedAt: z.unknown(),
    objects: z.array(
      seedObjectConfigSchema.extend({
        fieldRules: z.array(
          fieldRuleSchema.extend({
            config: fieldRuleConfigSchema.extend({ referenceField: z.unknown() }),
          }),
        ),
      }),
    ),
  });

const SEED_PLACES: Places = {
  '': 'a seed template',
  objects: 'an object of a seed template',
  rows: 'a row',
  fieldRules: 'a field rule',
  relations: 'a relation',
  parents: 'a relation’s parents',
  distribution: 'a relation’s distribution',
};

/** The rule a path to its config leads through, by its type when it has one a seed knows. */
function ruleTypeAt(file: unknown, at: ReadonlyArray<string | number>): FieldRuleType | undefined {
  const rule = valueAt(file, at.slice(0, -1));
  const type = isKeyed(rule) ? rule['ruleType'] : undefined;
  return typeof type === 'string' && Object.prototype.hasOwnProperty.call(RULE_KEYS, type)
    ? (type as FieldRuleType)
    : undefined;
}

/**
 * What a seed template's file gives that no run reads: a key no template has,
 * and the setting of another rule given to a static one that holds no value.
 * A static rule with no setting at all is a field left blank on purpose, as
 * the Seed page writes one, and stands.
 *
 * @param file - The file as it was parsed, before a schema dropped its keys.
 */
export function seedTemplateKeyIssues(file: unknown): UnreadKeyIssue[] {
  const unread = unreadKeysIn(seedTemplateFileSchema(), file).map(
    ({ at, key, takes, goesIn }): UnreadKeyIssue => {
      const type = at.at(-1) === 'config' ? ruleTypeAt(file, at) : undefined;
      if (type === undefined) {
        const place = at.at(-1) === 'config' ? 'a field rule’s config' : placeOf(at, SEED_PLACES);
        const wayOut = wayOutOf(goesIn, meantKey(key, takes));
        return issueOf(file, at, key, unreadWords(key, takes, place, wayOut), wayOut);
      }
      const own = RULE_KEYS[type];
      // The rule's one key, when the file does not give it: what else would it be?
      const config = valueAt(file, at);
      const alone = own.length === 1 && isKeyed(config) && config[own[0]] === undefined;
      const meant =
        meantKey(key, own) ??
        meantKey(key, ['maxLength', 'minLength']) ??
        (alone ? own[0] : undefined);
      const wayOut = wayOutOf(undefined, meant);
      const words = unreadWords(key, [...own, 'maxLength'], `a ${type} rule’s config`, wayOut);
      return issueOf(file, at, key, words, wayOut);
    },
  );
  return [...unread, ...staticRulesOfAnotherKind(file)];
}

/** The static rules with no value and the setting of another kind of rule: they would leave the field empty. */
function staticRulesOfAnotherKind(file: unknown): UnreadKeyIssue[] {
  const listAt = (path: Array<string | number>): unknown[] => {
    const list = valueAt(file, path);
    return Array.isArray(list) ? list : [];
  };
  return listAt(['objects']).flatMap((_object, objectAt) =>
    listAt(['objects', objectAt, 'fieldRules']).flatMap((_rule, ruleAt): UnreadKeyIssue[] => {
      const at = ['objects', objectAt, 'fieldRules', ruleAt, 'config'];
      const config = valueAt(file, at);
      if (ruleTypeAt(file, at) !== 'static' || !isKeyed(config)) return [];
      if (config['staticValue'] !== undefined) return [];
      const given = Object.keys(config);
      const other = (Object.keys(RULE_KEYS) as FieldRuleType[]).find((type) =>
        given.includes(RULE_KEYS[type][0]),
      );
      if (other === undefined) return [];
      const key = RULE_KEYS[other][0];
      return [
        issueOf(
          file,
          at,
          key,
          `a static rule writes its staticValue, and this one gives ${inQuotes(key)}, which a ` +
            `${other} rule reads: the field would stay empty. Give staticValue, or write ` +
            `${inQuotes(other)} as its ruleType.`,
        ),
      ];
    }),
  );
}

// ─── A Sync configuration ────────────────────────────────────────────────────

/**
 * A configuration's file: its schema, with the keys the product writes beside
 * it, and those it refuses with a reason of their own.
 */
const syncConfigFileSchema = () =>
  syncConfigSchema.extend({
    id: z.unknown(),
    createdAt: z.unknown(),
    updatedAt: z.unknown(),
    dryRun: z.unknown(),
    preScript: z.unknown(),
    postScript: z.unknown(),
  });

const SYNC_PLACES: Places = {
  '': 'a Sync configuration',
  objects: 'an object of a Sync configuration',
  matched: 'a matched object',
  fieldMappings: 'a field mapping',
  config: 'a transform rule’s config',
  addOnFields: 'an added field',
  files: 'files',
};

/** The keys of a Sync configuration's file that no run reads. */
export function syncConfigKeyIssues(file: unknown): UnreadKeyIssue[] {
  return issuesOf(syncConfigFileSchema(), file, SYNC_PLACES);
}

// ─── A clone's template ──────────────────────────────────────────────────────

const FORGE_PLACES: Places = {
  '': 'a clone template',
  config: 'a clone template’s config',
  anonymization: 'a clone template’s anonymization',
  fields: 'an object of a clone template’s anonymization',
  files: 'files',
};

/**
 * A template's file: its schema, with the orgs its configuration may name. A
 * clone runs between the orgs of its command line or of its page.
 */
const forgeTemplateFileSchema = () =>
  forgeTemplateSchema.extend({
    config: forgeTemplateSchema.shape.config.extend({
      sourceOrgId: z.unknown(),
      targetOrgId: z.unknown(),
    }),
  });

/** The keys of a clone template's file that no run reads. */
export function forgeTemplateKeyIssues(file: unknown): UnreadKeyIssue[] {
  return issuesOf(forgeTemplateFileSchema(), file, FORGE_PLACES);
}

// ─── A masking template ──────────────────────────────────────────────────────

/** A rule's file: its schema, with the description a saved template keeps of each. */
const maskingRuleFileSchema = () =>
  savedTemplateRuleSchema.safeExtend({ description: z.unknown() });

/**
 * The keys of a masking template's rule that no run reads: a setting written
 * beside its `config`, most of all. The keys of its config are the schema's.
 * A salt is said for what it is: a file that holds one hands it on.
 */
export function maskingRuleKeyIssues(rule: unknown): UnreadKeyIssue[] {
  return issuesOf(maskingRuleFileSchema(), rule, { '': 'a masking rule' }).map((issue) => {
    const key = String(issue.path.at(-1));
    if (!/salt/i.test(key)) return issue;
    const message = `A template carries no salt: the run draws its key as it starts. Take ${key} out of the file.`;
    return { ...issue, message };
  });
}

// ─── What a pipeline file holds ──────────────────────────────────────────────

/** The configurations and the templates a pipeline file holds, by their maps. */
type HeldKind = 'syncConfigs' | 'seedTemplates' | 'maskingTemplates';

/** The keys no run reads of a configuration or a template a pipeline file holds. */
export function heldKeyIssues(kind: HeldKind, held: unknown): UnreadKeyIssue[] {
  if (kind === 'syncConfigs') return syncConfigKeyIssues(held);
  if (kind === 'seedTemplates') return seedTemplateKeyIssues(held);
  const rules = isKeyed(held) ? held['rules'] : undefined;
  return (Array.isArray(rules) ? rules : []).flatMap((rule: unknown, index) =>
    maskingRuleKeyIssues(rule).map((issue) => ({
      ...issue,
      path: ['rules', index, ...issue.path],
    })),
  );
}
