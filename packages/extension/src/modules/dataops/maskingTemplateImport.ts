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
  TEMPLATE_SETTING_MAX,
  type TemplateFileProblem,
  maskingRuleKeyIssues,
} from '@sandforge/shared';

import { anonymizationTemplateSavePayloadSchema } from '../../bridge/validatePayload.js';

/** A template as the save request takes it. */
export type ImportedTemplate = z.infer<typeof anonymizationTemplateSavePayloadSchema>;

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

/** What is wrong of a problem zod found, for the page to word it in its own language. */
function codeOf(issue: z.core.$ZodIssue): Pick<TemplateFileProblem, 'code' | 'params'> {
  const max = TEMPLATE_SETTING_MAX;
  const [head, index, part, setting] = issue.path;
  if (issue.code === 'unrecognized_keys') {
    const salts = issue.keys.filter((key) => /salt/i.test(key));
    if (salts.length > 0) return { code: 'salt', params: { keys: salts.join(', ') } };
    const keys = issue.keys.join(', ');
    return { code: issue.path.length === 0 ? 'keys' : 'settingKeys', params: { keys } };
  }
  if (issue.path.length === 0) return { code: 'shape' };
  if (head === 'name' && issue.code === 'too_small') return { code: 'nameMissing' };
  if (head === 'name' && issue.code === 'too_big') {
    return { code: 'nameLong', params: { max: TEMPLATE_NAME_MAX_LENGTH } };
  }
  if (head === 'rules' && index === undefined) {
    if (issue.code === 'too_small') return { code: 'noRule' };
    if (issue.code === 'too_big')
      return { code: 'tooManyRules', params: { max: TEMPLATE_MAX_RULES } };
    return { code: 'shape' };
  }
  if (part === 'fieldPattern') return { code: 'fieldInvalid' };
  if (part === 'ruleType' && issue.code === 'invalid_value') {
    return { code: 'method', params: { methods: issue.values.join(', ') } };
  }
  // A setting of the wrong kind, or one the method needs, or does not take.
  const problem = issue.code === 'custom' ? issue.params?.problem : undefined;
  if (problem === 'settingNotTaken') return { code: 'settingNotTaken' };
  if (setting === 'constantValue' || problem === 'constantValueMissing') {
    return { code: 'constantValueMissing', params: { max } };
  }
  if (setting === 'maskKeepLast' || problem === 'maskKeepLastInvalid') {
    return { code: 'maskKeepLastInvalid', params: { max } };
  }
  if (setting === 'truncateLength' || problem === 'truncateLengthMissing') {
    return { code: 'truncateLengthMissing', params: { max } };
  }
  const at = issue.path.slice(typeof index === 'number' ? 2 : 0).join('.') || 'rules';
  return { code: 'value', params: { at, why: issue.message } };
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
 * The keys of the rules that no run reads, which the save's schema drops: a
 * file that wrote a Mask rule's `maskKeepLast` beside its config was imported,
 * and masked every character.
 */
function unreadRuleKeys(rules: unknown): TemplateFileProblem[] {
  return (Array.isArray(rules) ? rules : []).flatMap((rule: unknown, index) => {
    const field = fieldOf(rules, index);
    // `problemsText` ends each problem's sentence itself.
    return maskingRuleKeyIssues(rule).map(({ path, message }) => {
      const keys = String(path.at(-1));
      return {
        rule: index + 1,
        ...(field ? { field } : {}),
        code: /salt/i.test(keys) ? ('salt' as const) : ('ruleKeys' as const),
        params: { keys },
        message: message.replace(/\.$/, ''),
      };
    });
  });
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
      code: 'twice',
      params: { rule: earlier + 1 },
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
          code: 'tooLong',
          params: { size: content.length, max: MASKING_TEMPLATE_FILE_MAX_CHARS },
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
    const why = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      problems: [{ code: 'notJson', params: { why }, message: `Not JSON: ${why}` }],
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
  const unread = unreadRuleKeys(rules);
  if (checked.success && twice.length === 0 && unread.length === 0) {
    return { ok: true, template: checked.data };
  }

  const problems: TemplateFileProblem[] = [];
  for (const issue of checked.success ? [] : checked.error.issues) {
    // Said rule by rule below.
    if (issue.path.length === 1 && issue.path[0] === 'rules' && issue.code === 'custom') continue;
    const [head, index] = issue.path;
    if (head === 'rules' && typeof index === 'number') {
      const field = fieldOf(rules, index);
      problems.push({
        rule: index + 1,
        ...(field ? { field } : {}),
        ...codeOf(issue),
        message: wordsOf(issue),
      });
    } else {
      problems.push({ ...codeOf(issue), message: wordsOf(issue) });
    }
  }
  problems.push(...twice, ...unread);
  problems.sort((a, b) => (a.rule ?? 0) - (b.rule ?? 0));
  return { ok: false, problems };
}

/** One message for a file's problems: the file, then each problem, a rule by its number and field. */
export function problemsText(
  fileName: string,
  problems: ReadonlyArray<Pick<TemplateFileProblem, 'rule' | 'field' | 'message'>>,
): string {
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
