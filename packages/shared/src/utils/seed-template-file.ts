/**
 * A Seed template as a file of the project, and as a resource of
 * `sandforge.yaml`: what the gallery's and the results' Export writes, what
 * the gallery's Import, `sandforge seed --template-file` and a seed resource's
 * `template: { file }` read, and the resource and the line the results copy.
 *
 * A saved template was kept in the editor's storage alone, on one machine:
 * the command line and `sandforge.yaml` could name a built-in template, never
 * one of the user's. The file holds the template as the panel runs it, without
 * the dates the editor saved it at; the resource holds its objects and
 * relations in the file's own words when they say all of it, and names the
 * template's file otherwise.
 */

import { PREBUILT_SEED_TEMPLATES } from '../constants/seed-templates.js';
import type { SeedObjectConfig, SeedRelation, SeedTemplate } from '../types/seed.types.js';
import { envResourceNameOf, fileNameOf, sandforgeDryRunLine } from './command-line.js';
import { yamlOf } from './yaml-text.js';

/** What a template's file is named with: `accounts.sandforge-seed.json`. */
export const SEED_TEMPLATE_FILE_SUFFIX = '.sandforge-seed.json';

/**
 * The most characters a template's file holds: 100 objects, each with its
 * field rules, stay well under it; a scenario's rows, a few thousand, too.
 */
export const SEED_TEMPLATE_FILE_MAX_CHARS = 5_000_000;

/** The batch size an object takes when its template gives none: the panel's. */
const DEFAULT_BATCH_SIZE = 200;

/** The keys of a template the editor keeps beside it, which its file leaves out. */
const EDITOR_KEYS: ReadonlySet<string> = new Set(['createdAt', 'updatedAt']);

/** The name a template's file is offered under: its name in lower-case words. */
export function seedTemplateFileName(name: string): string {
  return fileNameOf(name, SEED_TEMPLATE_FILE_SUFFIX, 'seed');
}

/** What a template's file holds: the template as the panel runs it, without its dates. */
export function seedTemplateFileOf(template: Readonly<SeedTemplate>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(template).filter(([key, value]) => !EDITOR_KEYS.has(key) && value !== undefined),
  );
}

/** The file of a template as text: indented JSON, a line feed at its end. */
export function seedTemplateFileText(template: Readonly<SeedTemplate>): string {
  return `${JSON.stringify(seedTemplateFileOf(template), null, 2)}\n`;
}

/** A file read as a template to import, or why it is not one. */
export type SeedTemplateFileReading =
  | { ok: true; template: Record<string, unknown> }
  | { ok: false; reason: 'too_large' | 'not_json' | 'not_template' };

/**
 * A file's text, read far enough to be handed to the schema `--template-file`
 * checks a template with: JSON, an object, with objects. A byte-order mark at
 * its start is read past, as a file saved on Windows holds one.
 */
export function readSeedTemplateFile(text: string): SeedTemplateFileReading {
  if (text.length > SEED_TEMPLATE_FILE_MAX_CHARS) return { ok: false, reason: 'too_large' };
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { ok: false, reason: 'not_json' };
  }
  if (
    typeof raw !== 'object' ||
    raw === null ||
    Array.isArray(raw) ||
    !Array.isArray((raw as Record<string, unknown>)['objects'])
  ) {
    return { ok: false, reason: 'not_template' };
  }
  return { ok: true, template: raw as Record<string, unknown> };
}

/** The built-in template a template is, its objects and relations unchanged; undefined otherwise. */
function builtInOf(template: Readonly<SeedTemplate>): SeedTemplate | undefined {
  const builtIn = PREBUILT_SEED_TEMPLATES.find((candidate) => candidate.id === template.id);
  if (builtIn === undefined) return undefined;
  const same =
    JSON.stringify(builtIn.objects) === JSON.stringify(template.objects) &&
    JSON.stringify(builtIn.relations ?? []) === JSON.stringify(template.relations ?? []) &&
    template.keepContactPoints !== true;
  return same ? builtIn : undefined;
}

/**
 * An object in a resource's words, or undefined when they cannot say it: a
 * record type named by the id of one org, the rows of a scenario, fields the
 * panel left out of the draw.
 */
function objectOf(object: Readonly<SeedObjectConfig>): Record<string, unknown> | undefined {
  if (
    object.recordTypeId !== undefined ||
    (object.rows?.length ?? 0) > 0 ||
    object.excludedFields.length > 0 ||
    object.optional === true
  ) {
    return undefined;
  }
  return {
    object: object.objectApiName,
    count: object.recordCount,
    ...(object.fieldRules.length > 0 ? { fields: structuredClone(object.fieldRules) } : {}),
    ...(object.batchSize !== DEFAULT_BATCH_SIZE ? { batchSize: object.batchSize } : {}),
  };
}

/**
 * A relation in a resource's words, or undefined when they cannot say it:
 * parents named by the ids of one org's records, children placed by key.
 */
function relationOf(relation: Readonly<SeedRelation>): Record<string, unknown> | undefined {
  if (relation.parents.kind === 'records' || relation.distribution.mode === 'byKey') {
    return undefined;
  }
  const { parents } = relation;
  return {
    lookup: `${relation.childObject}.${relation.lookupField}`,
    parents: {
      object: relation.parentObject,
      ...(parents.kind === 'existing'
        ? {
            existing: {
              ...(parents.where !== undefined ? { where: parents.where } : {}),
              limit: parents.limit,
            },
          }
        : {}),
    },
    distribution: structuredClone(relation.distribution),
  };
}

/**
 * The objects and relations of a resource, in the order the template inserts
 * its objects, or undefined when a part of the template cannot be said in
 * them. Read without the file's schema, which a page does not parse before it
 * paints: the tests hold each form to it.
 */
function inlineOf(template: Readonly<SeedTemplate>): Record<string, unknown> | undefined {
  // A template the AI draws, a CSV's or a clone's runs as that, never as Seed's draws.
  if (template.strategy !== 'faker' && template.strategy !== 'template') return undefined;
  // A resource has no word for the addresses and numbers kept: the template's file says it.
  if (template.keepContactPoints === true) return undefined;
  const ordered = [...template.objects].sort((a, b) => a.insertOrder - b.insertOrder);
  const objects = ordered.map(objectOf);
  const relations = (template.relations ?? []).map(relationOf);
  if (objects.some((object) => object === undefined)) return undefined;
  if (relations.some((relation) => relation === undefined)) return undefined;
  return {
    kind: 'seed',
    objects,
    ...(relations.length > 0 ? { relations } : {}),
  };
}

/** How a resource names what it seeds. */
export type SeedResourceForm = 'builtIn' | 'inline' | 'file';

/** A template as a resource of `sandforge.yaml`, and the line that runs it. */
export interface SeedAsCode {
  /** How the resource names what it seeds. */
  form: SeedResourceForm;
  /** The resource's name and its keys, as the file's schema reads them. */
  resource: { name: string; keys: Record<string, unknown> };
  /** The resource, under `resources:` by its name, as YAML. */
  yaml: string;
  /** `npx sandforge seed --dry-run --target <alias> …`. */
  line: string;
}

/**
 * A template as a resource of `sandforge.yaml` and as the line that seeds it
 * from a terminal: a built-in template by its id; any other by its objects
 * and relations when the resource's words say all of them, and by its file,
 * as Export names it, beside `sandforge.yaml`, when they do not. The line
 * names the template's file in both cases: the command line takes no objects
 * with their field rules.
 *
 * @param target - The org the run wrote to, by its alias: the line's `--target`.
 */
export function seedAsCode(template: Readonly<SeedTemplate>, target: string): SeedAsCode {
  const fileName = seedTemplateFileName(template.name);
  const asCode = (
    form: SeedResourceForm,
    name: string,
    keys: Record<string, unknown>,
    line: string,
  ): SeedAsCode => ({
    form,
    resource: { name, keys },
    yaml: yamlOf({ resources: { [name]: keys } }),
    line,
  });
  const builtIn = builtInOf(template);
  if (builtIn !== undefined) {
    // Named after its id: its name is the key of the gallery's words for it.
    return asCode(
      'builtIn',
      envResourceNameOf(builtIn.id.replace(/^prebuilt-/, ''), 'seed'),
      { kind: 'seed', template: builtIn.id },
      sandforgeDryRunLine(['seed'], ['--target', target, '--template', builtIn.id]),
    );
  }
  const name = envResourceNameOf(template.name, 'seed');
  const line = sandforgeDryRunLine(['seed'], ['--target', target, '--template-file', fileName]);
  const inline = inlineOf(template);
  if (inline !== undefined) return asCode('inline', name, inline, line);
  return asCode('file', name, { kind: 'seed', template: { file: fileName } }, line);
}
