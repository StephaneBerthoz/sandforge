import type { TemplateFileProblem, TemplateFileProblemCode } from '@sandforge/shared';
import { formatNumber } from '../../utils/formatters';
import type { Translate } from '../../utils/refusalSentences';

/** What each problem of a file is said with; the editor's own words where it stops a rule for the same. */
const PROBLEM_KEYS: Readonly<Record<TemplateFileProblemCode, string>> = {
  tooLong: 'dataops.templateLibrary.file.problem.tooLong',
  notJson: 'dataops.templateLibrary.file.problem.notJson',
  shape: 'dataops.templateLibrary.file.problem.shape',
  keys: 'dataops.templateLibrary.file.problem.keys',
  salt: 'dataops.templateLibrary.file.problem.salt',
  nameMissing: 'dataops.templateLibrary.file.problem.nameMissing',
  nameLong: 'dataops.templateLibrary.file.problem.nameLong',
  noRule: 'dataops.templateLibrary.file.problem.noRule',
  tooManyRules: 'dataops.templateLibrary.file.problem.tooManyRules',
  fieldInvalid: 'dataops.templateEditor.fieldInvalid',
  twice: 'dataops.templateLibrary.file.problem.twice',
  method: 'dataops.templateLibrary.file.problem.method',
  ruleKeys: 'dataops.templateLibrary.file.problem.ruleKeys',
  settingKeys: 'dataops.templateLibrary.file.problem.settingKeys',
  settingNotTaken: 'dataops.templateLibrary.file.problem.settingNotTaken',
  constantValueMissing: 'dataops.templateLibrary.file.problem.constantValue',
  maskKeepLastInvalid: 'dataops.templateEditor.maskKeepLastInvalid',
  truncateLengthMissing: 'dataops.templateEditor.truncateLengthMissing',
  value: 'dataops.templateLibrary.file.problem.value',
};

const isProblem = (one: unknown): one is TemplateFileProblem =>
  typeof one === 'object' && one !== null && 'message' in one && typeof one.message === 'string';

/** One problem: its rule, by its number and field, then what is wrong with it. */
function problemWords(
  { rule, field, code, params, message }: TemplateFileProblem,
  t: Translate,
): string {
  const held = Object.entries(params ?? {}).map(([name, value]) => [
    name,
    typeof value === 'number' ? formatNumber(value) : value,
  ]);
  const key = PROBLEM_KEYS[code] as string | undefined;
  const problem = key === undefined ? `${message}.` : t(key, Object.fromEntries(held));
  if (rule === undefined) return problem;
  return field === undefined
    ? t('dataops.templateLibrary.file.problem.atRule', { rule, problem })
    : t('dataops.templateLibrary.file.problem.atRuleOf', { rule, field, problem });
}

/**
 * Why a file picked with Import… is not a masking template, each rule it holds
 * wrong named, in the interface language; undefined of an answer that lists no
 * problem.
 */
export function templateFileWords(
  payload: { fileName?: unknown; problems?: unknown },
  t: Translate,
): string | undefined {
  const { fileName, problems } = payload;
  if (typeof fileName !== 'string' || !Array.isArray(problems) || !problems.every(isProblem)) {
    return undefined;
  }
  return [
    t('dataops.templateLibrary.file.problem.refused', { name: fileName }),
    // A setting out of its bounds is found by two readings of the rule.
    ...new Set(problems.map((problem) => problemWords(problem, t))),
  ].join(' ');
}
