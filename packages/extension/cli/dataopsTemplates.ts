/**
 * `sandforge dataops templates`: the masking templates a run of `anonymize`
 * can name — those that ship, then those saved in the store — and one of
 * them written to a file, `--export <id> [--out <file>]`.
 *
 * The file is the one the DataOps panel's Export writes, `{ "name", "rules" }`,
 * each rule its field, its method and that method's setting: `--rules` takes
 * it as it is, its rules go under a `masking:` set of `sandforge.yaml` as they
 * are, and the panel's Import reads it. No salt is written: the run draws its
 * key as it starts. It reads no org.
 */

import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ListedAnonymizationTemplate, MaskingTemplateGaps } from '@sandforge/shared';
import {
  COMPLIANCE_MAX_OBJECTS,
  maskingTemplateFileOf,
  maskingTemplateFileText,
  orgClassificationLabel,
} from '@sandforge/shared';

import { ANONYMIZATION_TEMPLATES } from '../src/bridge/templates/anonymizationTemplates.js';
import {
  unreadWithReasons,
  type UnreadClassification,
} from '../src/core/precheck/unreadClassification.js';
import { AUTO_PERSONAL_TEMPLATE } from '../src/modules/dataops/automaticTemplate.js';
import { AnonymizationTemplateStore } from '../src/modules/dataops/AnonymizationTemplateStore.js';
import { defaultBackupStoreOf } from './backupStore.js';
import { unreadArgument, type CommandFlags } from './commandLine.js';
import { fileConfigStore } from './fileConfigStore.js';
import { commandOf, typedWord } from './invocation.js';

/** What `templates` reads after its command. */
export const TEMPLATES_FLAGS: CommandFlags = {
  words: 1,
  switches: ['--json'],
  values: ['--store', '--export', '--out'],
};

/** What the line of `templates` settled. */
export interface TemplatesArgs {
  storeDir: string;
  /** The template written to a file. */
  exportId?: string;
  /** Where the file goes; stdout without it. */
  out?: string;
  json: boolean;
}

/** Where a command writes. */
export interface TemplatesIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/**
 * Read the line of `templates`, or refuse it through `refuse`, which ends the
 * command with exit 2.
 */
export function parseTemplatesArgs(
  args: readonly string[],
  refuse: (message: string) => never,
): TemplatesArgs {
  const unread = unreadArgument(args, TEMPLATES_FLAGS);
  if (unread !== undefined) refuse(`${unread} Run with --help.`);
  const get = (flag: string): string | undefined => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] : undefined;
  };
  const exportId = get('--export');
  const out = get('--out');
  if (out !== undefined && exportId === undefined) {
    refuse('--out goes with --export: it names the file the template is written to.');
  }
  return {
    storeDir: get('--store') ?? defaultBackupStoreOf(),
    ...(exportId !== undefined ? { exportId } : {}),
    ...(out !== undefined ? { out } : {}),
    json: args.includes('--json'),
  };
}

/**
 * The templates a run can name: those that ship, then those saved in the
 * store, oldest first. A store not made yet holds none, and is not made.
 */
export function listedTemplates(storeDir: string): ListedAnonymizationTemplate[] {
  const file = join(storeDir, 'snapshots.json');
  const saved = existsSync(file)
    ? new AnonymizationTemplateStore(fileConfigStore(file)).list()
    : [];
  return [...ANONYMIZATION_TEMPLATES, AUTO_PERSONAL_TEMPLATE, ...saved];
}

/** The objects a template's rules name, in the order they first name them. */
function objectsOf(template: ListedAnonymizationTemplate): string[] {
  const objects: string[] = [];
  for (const rule of template.rules) {
    const object = rule.fieldPattern.split('.')[0] ?? '';
    if (object !== '' && !objects.includes(object)) objects.push(object);
  }
  return objects;
}

/** The objects of the list whose classification the org refused to give. */
function unclassifiedIn(gaps: MaskingTemplateGaps): UnreadClassification[] {
  return gaps.objects.flatMap((object) =>
    object.status === 'scanned' && object.classificationError !== undefined
      ? [{ objectApiName: object.objectApiName, message: object.classificationError }]
      : [],
  );
}

/**
 * Whether the list is all the org knows of: a field that only its
 * classification names is not in it once the org refused to give that.
 */
export function gapsWhole(gaps: MaskingTemplateGaps): boolean {
  return unclassifiedIn(gaps).length === 0;
}

/**
 * What a dry run says of the personal fields its template leaves: first the
 * objects the list is not whole for, then each field by
 * `Object.Field`, with the rule a copy of the template gives it, or why it
 * gets none, and how many sampled records hold a value in it; an object the
 * read could not describe, and one past its bound; then how to mask them.
 * Field names and counts, never a value.
 *
 * @param templateId - The template the run masks with, which the line exports.
 * @param from - Of a run given `--rules`, the file, which the line sends the
 *   rules back to, and the name a run saves them under when it saves them: the
 *   template a dry run holds for itself is in no store, and `templates
 *   --export` of its id failed. Of the masking of an environment, its file, and
 *   the set of it the rules are; none when its resource names a template: the
 *   rules file the environment wrote was gone once its plan ended.
 */
export function gapLines(
  gaps: MaskingTemplateGaps,
  templateId: string,
  from?: { path: string; savedAs?: string } | { environment: string; set?: string },
): string[] {
  const head =
    `  personal fields no rule of the template masks (the inventory read the last ` +
    `${gaps.sampleSize} records of each object, ${gaps.requests} requests):`;
  // A refused read of the org's classification is said first, and never folded
  // into a "none" the detector alone gave.
  const unclassified = unclassifiedIn(gaps);
  const leaves =
    gaps.notRead.length > 0 ||
    unclassified.length > 0 ||
    gaps.objects.some(
      (o) =>
        o.status === 'failed' || o.uncovered.length > 0 || (o.hiddenClassified?.length ?? 0) > 0,
    );
  if (!leaves) return [`${head} none`];
  const lines = [
    ...(unclassified.length > 0
      ? [
          `  this list is not whole for ${unreadWithReasons(unclassified)}: a field that only the ` +
            'org classifies as personal, in Setup, is not in it. Give the user SandForge connects ' +
            'as the permission View Setup and Configuration, then read it again',
        ]
      : []),
    head,
  ];
  for (const object of gaps.objects) {
    if (object.status === 'failed') {
      lines.push(`    ${object.objectApiName}: not read: ${object.message}`);
      continue;
    }
    // Classified by the org, hidden from the connected user: never read,
    // named apart, given no rule.
    const hidden = (object.hiddenClassified ?? []).map(
      (field) =>
        `    ${object.objectApiName}.${field.fieldApiName}: classified by the org ` +
        `(${orgClassificationLabel(field.orgClassification) || field.orgClassification.classification}), ` +
        'hidden from you: a rule cannot mask it until you can read and edit it',
    );
    if (object.uncovered.length === 0) {
      lines.push(`    ${object.objectApiName}: none of its ${object.personal} personal fields`);
      lines.push(...hidden);
      continue;
    }
    for (const field of object.uncovered) {
      const rule = field.suggestedRule
        ? field.suggestedRule.ruleType
        : 'no rule, a run cannot write it';
      lines.push(
        `    ${object.objectApiName}.${field.fieldApiName}: ${rule} ` +
          `(${field.filled} of ${object.sampled} records sampled hold a value)`,
      );
    }
    lines.push(...hidden);
  }
  for (const object of gaps.notRead) {
    lines.push(
      `    ${object}: not read, past the ${COMPLIANCE_MAX_OBJECTS} objects one read takes`,
    );
  }
  lines.push(`  to mask them too, ${wayToAdd(templateId, from)}`);
  return lines;
}

/** How the rules a template leaves are added to those a run masks with: see {@link gapLines}. */
function wayToAdd(templateId: string, from: Parameters<typeof gapLines>[2]): string {
  const exported = `${commandOf('dataops')} templates --export ${templateId}`;
  if (from === undefined) {
    return (
      `write the template to a file (${exported} --out <file>), add these rules ` +
      'to it, and run with --rules <file>'
    );
  }
  if ('environment' in from) {
    const file = typedWord(from.environment);
    return from.set !== undefined
      ? `add these rules to masking.${from.set}.rules in ${file}`
      : `write the template's rules (${exported} prints them) and these in a set under masking: in ` +
          `${file}, and name that set in the resource's rules`;
  }
  const file = typedWord(from.path);
  return (
    `add these rules to ${file} and run with --rules ${file}` +
    (from.savedAs !== undefined
      ? `: a run saves them in the store as template "${from.savedAs}"`
      : '')
  );
}

/** One line of the list: the id, the name, its rules and objects, whether it ships. */
function templateLine(template: ListedAnonymizationTemplate): string {
  if (template.automatic === true) {
    return (
      `  ${template.id}  ${template.name}  rules read from the org at the run: every ` +
      'personal field of the objects it masks  (ships)'
    );
  }
  const rules = template.rules.length;
  return (
    `  ${template.id}  ${template.name}  ${rules} rule${rules === 1 ? '' : 's'} on ` +
    `${objectsOf(template).join(', ')}  (${template.saved ? 'saved' : 'ships'})`
  );
}

/**
 * List the templates, or write one to a file.
 *
 * @returns The exit code: 0, or 1 for a template the store does not hold or
 *   a file that could not be written.
 */
export function runTemplates(args: TemplatesArgs, io: TemplatesIo): number {
  const templates = listedTemplates(args.storeDir);
  if (args.exportId === undefined) {
    if (args.json) {
      io.stdout(
        `${JSON.stringify(
          {
            tool: 'sandforge-dataops',
            command: 'templates',
            store: args.storeDir,
            templates: templates.map((t) => ({
              id: t.id,
              name: t.name,
              saved: t.saved === true,
              ...(t.automatic === true ? { automatic: true } : {}),
              objects: objectsOf(t),
              rules: maskingTemplateFileOf(t).rules,
            })),
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }
    io.stdout(
      [
        `templates that ship, then those saved in ${args.storeDir}:`,
        ...templates.map(templateLine),
        `write one to a file: ${commandOf('dataops')} templates --export <id> --out <file>`,
        '',
      ].join('\n'),
    );
    return 0;
  }

  const template = templates.find((t) => t.id === args.exportId);
  if (!template) {
    io.stderr(
      `No template "${args.exportId}" in ${args.storeDir}. Templates: ` +
        `${templates.map((t) => t.id).join(', ')}\n`,
    );
    return 1;
  }
  // Its rules are an org's, read at each run: a file of none would mask nothing.
  if (template.automatic === true) {
    io.stderr(
      `"${template.name}" has no rules of its own: a run reads them from its org. Name it ` +
        `with --template ${template.id}, or save a copy from the panel's Preview.\n`,
    );
    return 1;
  }
  const text = maskingTemplateFileText(template);
  if (args.out === undefined) {
    io.stdout(text);
    return 0;
  }
  try {
    writeFileSync(args.out, text, 'utf8');
  } catch (err: unknown) {
    io.stderr(
      `${args.out} could not be written: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    return 1;
  }
  if (args.json) {
    io.stdout(
      `${JSON.stringify(
        {
          tool: 'sandforge-dataops',
          command: 'templates',
          exported: {
            id: template.id,
            name: template.name,
            rules: template.rules.length,
            file: args.out,
          },
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }
  io.stdout(
    [
      `exported "${template.name}", ${template.rules.length} rule(s) and no salt, to ${args.out}`,
      `mask with it: ${commandOf('dataops')} anonymize --org <alias> --rules ${typedWord(args.out)}`,
      '',
    ].join('\n'),
  );
  return 0;
}
