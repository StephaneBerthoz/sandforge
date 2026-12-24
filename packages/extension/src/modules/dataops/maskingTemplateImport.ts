/**
 * A masking template file read for the panel's import: the file Export
 * writes, or any file `sandforge dataops --rules` reads.
 *
 * It is held to the schema the panel's save goes through
 * (`anonymizationTemplateSavePayloadSchema`), so a rule the editor would not
 * save is not imported, and each rule the file holds wrong is named by its
 * number and its field. A file of rules alone is named after the file, as
 * `--rules` names it.
 */

import * as z from 'zod';
import {
  MASKING_TEMPLATE_FILE_MAX_CHARS,
  TEMPLATE_MAX_RULES,
  TEMPLATE_NAME_MAX_LENGTH,
} from '@sandforge/shared';

import { anonymizationTemplateSavePayloadSchema } from '../../bridge/validatePayload.js';

/** A template as the save request takes it. */
export type ImportedTemplate = z.infer<typeof anonymizationTemplateSavePayloadSchema>;

/** One thing a file holds wrong: of a rule, by its number from 1 and its field, or of the file. */
export interface TemplateFileProblem {
  rule?: number;
  field?: string;
  message: string;
}

/** What a file read as a template gives: the template, or every problem it holds. */
export type TemplateFileReading =
  | { ok: true; template: ImportedTemplate }
  | { ok: false; problems: TemplateFileProblem[] };

/** The field a rule of the file names, when it names one as text. */
function fieldOf(rules: unknown, index: number): string | undefined {
  if (!Array.isArray(rules)) return undefined;
  const rule: unknown = rules[index];
  if (typeof rule !== 'object' || rule === null || !('fieldPattern' in rule)) return undefined;
  return typeof rule.fieldPattern === 'string' ? rule.fieldPattern : undefined;
}

/** What the file says of one problem zod found, in the words a person fixes it by. */
function wordsOf(issue: z.core.$ZodIssue): string {
  if (issue.code === 'unrecognized_keys' && issue.keys.some((key) => /salt/i.test(key))) {
    return (
      'A template carries no salt: the run draws its key as it starts. Take ' +
      `${issue.keys.filter((key) => /salt/i.test(key)).join(', ')} out of the file`
    );
  }
  const [head, index] = issue.path;
  if (head === 'rules' && index === undefined) {
    if (issue.code === 'too_small')
      return 'The file holds no rule: a template masks one field at least';
    if (issue.code === 'too_big') return `A template holds ${TEMPLATE_MAX_RULES} rules at most`;
  }
  if (issue.path.length === 0) {
    // A key beside the name and the rules: the save's schema names it.
    if (issue.code === 'unrecognized_keys') return issue.message;
    return 'The file holds a template’s name and its rules: { "name": …, "rules": [ … ] }';
  }
  return issue.path.length > 0 && typeof index !== 'number'
    ? `${issue.path.join('.')}: ${issue.message}`
    : issue.message;
}

/**
 * The rules after the first that name a field again, whatever its case: the
 * save's schema refuses them in one sentence, which names neither.
 */
function secondRules(rules: unknown): TemplateFileProblem[] {
  if (!Array.isArray(rules)) return [];
  const first = new Map<string, number>();
  const problems: TemplateFileProblem[] = [];
  rules.forEach((_, index) => {
    const field = fieldOf(rules, index);
    if (field === undefined) return;
    const earlier = first.get(field.toLowerCase());
    if (earlier === undefined) {
      first.set(field.toLowerCase(), index);
      return;
    }
    problems.push({
      rule: index + 1,
      field,
      message: `Rule ${earlier + 1} masks this field already: a field takes one rule`,
    });
  });
  return problems;
}

/**
 * Read a file as a masking template.
 *
 * @param content - The file's text.
 * @param fileName - Its name, which names a file of rules alone.
 */
export function readTemplateFile(content: string, fileName: string): TemplateFileReading {
  if (content.length > MASKING_TEMPLATE_FILE_MAX_CHARS) {
    return {
      ok: false,
      problems: [
        {
          message:
            `The file holds ${content.length} characters; a template file holds ` +
            `${MASKING_TEMPLATE_FILE_MAX_CHARS} at most`,
        },
      ],
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err: unknown) {
    return {
      ok: false,
      problems: [{ message: `Not JSON: ${err instanceof Error ? err.message : String(err)}` }],
    };
  }
  const given: unknown = Array.isArray(parsed) ? { rules: parsed } : parsed;
  const named =
    typeof given === 'object' && given !== null && !('name' in given)
      ? { ...given, name: `Rules from ${fileName}` }
      : given;
  const rules: unknown =
    typeof named === 'object' && named !== null && 'rules' in named ? named.rules : undefined;

  const checked = anonymizationTemplateSavePayloadSchema.safeParse(named);
  const twice = secondRules(rules);
  if (checked.success && twice.length === 0) return { ok: true, template: checked.data };

  const problems: TemplateFileProblem[] = [];
  for (const issue of checked.success ? [] : checked.error.issues) {
    // Said rule by rule below.
    if (issue.path.length === 1 && issue.path[0] === 'rules' && issue.code === 'custom') continue;
    const [head, index] = issue.path;
    if (head === 'rules' && typeof index === 'number') {
      const field = fieldOf(rules, index);
      problems.push({ rule: index + 1, ...(field ? { field } : {}), message: wordsOf(issue) });
    } else {
      problems.push({ message: wordsOf(issue) });
    }
  }
  problems.push(...twice);
  problems.sort((a, b) => (a.rule ?? 0) - (b.rule ?? 0));
  return { ok: false, problems };
}

/** One message for a file's problems: the file, then each problem, a rule by its number and field. */
export function problemsText(fileName: string, problems: readonly TemplateFileProblem[]): string {
  const said = problems.map((problem) => {
    const where =
      problem.rule === undefined
        ? ''
        : `Rule ${problem.rule}${problem.field ? ` (${problem.field})` : ''}: `;
    return `${where}${problem.message}.`;
  });
  return `${fileName} is not a masking template SandForge can import. ${said.join(' ')}`;
}

/**
 * A name no template goes by: the one wanted, or else it with the first free
 * number after it, `GDPR Standard (2)`, shortened to fit the longest name a
 * template keeps. The picker lists templates by name, so two cannot share one.
 *
 * @param wanted - The name the file gives.
 * @param taken - The names the templates listed go by.
 */
export function freeTemplateName(wanted: string, taken: readonly string[]): string {
  const name = wanted.trim();
  const used = new Set(taken.map((t) => t.trim().toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`;
    const candidate = `${name.slice(0, TEMPLATE_NAME_MAX_LENGTH - suffix.length).trimEnd()}${suffix}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}
