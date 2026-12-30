/**
 * What `sandforge frozen rules` prints: the rules file by object, what a
 * draft drawn from the org wrote into it, and what an approval of its
 * proposed keeps wrote. Names, generators and counts: nothing a record holds.
 */

import type {
  FrozenRuleBasis,
  FrozenRuleReviewRow,
  FrozenRulesApproveResult,
  FrozenRulesDraftResult,
  FrozenRulesFileInfo,
} from '@sandforge/shared';

import { peopleByTheirFieldsLine } from '../src/modules/dataops/personObjects.js';
import { commandOf, typedWord } from './invocation.js';

/** Why a draft gave a rule, as a line says it. */
const BASIS_WORDS: Readonly<Record<FrozenRuleBasis, string>> = {
  classification: 'the org classifies it',
  detector: 'the personal data detector names it',
  address: 'a part of an address',
  company: "a company's name",
  text: 'free text',
  value: 'a value of its type',
  other: 'cleared, as anything else',
};

/** The bases a draft takes a field for personal by. */
const PERSONAL: readonly FrozenRuleBasis[] = ['classification', 'detector', 'address'];

/** What `rules --draft` prints of what it wrote. */
export function rulesDraftLines(result: FrozenRulesDraftResult): string[] {
  const added = Object.values(result.addedByBasis).reduce((sum, n) => sum + (n ?? 0), 0);
  const count = (basis: FrozenRuleBasis): number => result.addedByBasis[basis] ?? 0;
  const personal = PERSONAL.reduce((sum, basis) => sum + count(basis), 0);
  const lines = [
    `rules drafted from the org into ${result.rulesPath} (rules ${result.rulesVersion}` +
      `${result.created ? ', a new file' : ''}): ${added} rule(s) added for ${result.objects} ` +
      `object(s), ${result.alreadyRuled} field(s) already ruled left as declared, ` +
      `${result.toolingRequests} Tooling request(s), no record read`,
  ];
  if (personal > 0) {
    lines.push(
      `  ${personal} personal — masked by what each holds, or cleared: ` +
        PERSONAL.filter((basis) => count(basis) > 0)
          .map((basis) => `${count(basis)} as ${BASIS_WORDS[basis]}`)
          .join(', '),
    );
  }
  lines.push(...peopleByTheirFieldsLine(result.personObjects ?? []).map((line) => `  ${line}`));
  if (count('company') > 0) lines.push(`  ${count('company')} company name(s) — companyName`);
  if (count('text') > 0) {
    lines.push(
      `  ${count('text')} free text(s) — redact: the text kept, the addresses, numbers and ` +
        "names of the record's own it holds replaced",
    );
  }
  if (result.proposedKeep.length > 0) {
    lines.push(
      `  ${result.proposedKeep.length} value(s) — keep proposed, cleared until approved: ` +
        result.proposedKeep.join(', '),
    );
  }
  if (count('other') > 0) lines.push(`  ${count('other')} other(s) — cleared`);
  if (result.keptButPersonal.length > 0) {
    lines.push(
      `! kept in clear text by the rules file, though the org now takes them for personal: ` +
        `${result.keptButPersonal.join(', ')} — left as declared: give each another rule`,
    );
  }
  for (const unread of result.unread) {
    lines.push(
      `! ${unread.objectApiName} not read in full (${unread.message}): its fields drafted ` +
        'from what was read, and none of its keeps approved from the org',
    );
  }
  return lines;
}

/**
 * The line that approves what a draft proposed keeping, for the
 * configuration, the source and the sas the draft ran with: the sas given on
 * its line, which the approval reads its store and its selection from.
 * Without it, followed as printed, the approval of a draft given `--sas-dir`
 * read the default sas in the home folder.
 */
export function approveLine(configPath: string, source: string, sasDir?: string): string {
  return (
    'review the proposals in the rules file, or with rules alone, then approve them with ' +
    `${commandOf('frozen')} rules --approve --config ${typedWord(configPath)} ` +
    `--source ${typedWord(source)}` +
    (sasDir !== undefined ? ` --sas-dir ${typedWord(sasDir)}` : '')
  );
}

/** What `rules --approve` prints of what it wrote. */
export function rulesApproveLines(result: FrozenRulesApproveResult): string[] {
  const lines = [
    result.approved.length > 0
      ? `${result.approved.length} keep(s) approved by ${result.approvedBy} at ` +
        `${result.approvedAt} in ${result.rulesPath} (rules ${result.rulesVersion}), kept in ` +
        `clear text from the next extraction: ${result.approved.join(', ')}`
      : `no keep approved: ${result.rulesPath} left as it was (rules ${result.rulesVersion})`,
  ];
  if (result.personal.length > 0) {
    lines.push(
      `! left proposed, personal as the org reads them now: ${result.personal.join(', ')}`,
    );
  }
  if (result.unread.length > 0) {
    lines.push(
      `! left proposed, the org would not say how it classifies their object: ` +
        `${result.unread.join(', ')} — approve each in the rules file by hand once reviewed`,
    );
  }
  if (result.notProposed.length > 0) {
    lines.push(
      `! left proposed, the org no longer proposes keeping them: ` +
        `${result.notProposed.join(', ')} — draft the rules again`,
    );
  }
  if (result.notPending.length > 0) {
    lines.push(`  no keep proposed for: ${result.notPending.join(', ')}`);
  }
  return lines;
}

/** One rule of the review, as its line says it. */
function ruleWords(rule: FrozenRuleReviewRow): string {
  const why = rule.basis !== undefined ? ` (${BASIS_WORDS[rule.basis]})` : '';
  if (rule.status === 'proposed') return `keep proposed, cleared until approved${why}`;
  if (rule.status === 'approved') {
    const by =
      rule.approvedBy !== undefined
        ? `, approved by ${rule.approvedBy}${rule.approvedAt !== undefined ? ` at ${rule.approvedAt}` : ''}`
        : ', approved';
    return `keep${by}${why}`;
  }
  return `${rule.generator}${why}`;
}

/** What `rules` prints of the rules file: where it is, each object and its rules, what waits. */
export function rulesReviewLines(rules: FrozenRulesFileInfo | undefined): string[] {
  if (rules === undefined) return ['the rules file could not be read'];
  if (!rules.found) {
    return [
      `no rules file at ${rules.path}: draft one from the org with rules --draft, or write ` +
        '{"rulesVersion":"1.0.0","rules":{}}, which clears every field without a rule',
    ];
  }
  if (rules.invalid !== undefined) return [`! ${rules.path} is no rules file: ${rules.invalid}`];
  const pending = rules.pendingKeep ?? 0;
  const lines = [
    `rules file: ${rules.path} (rules ${rules.rulesVersion ?? ''}, ${rules.ruleCount ?? 0} ` +
      `rule(s)${pending > 0 ? `, ${pending} keep(s) proposed, cleared until approved` : ''})`,
  ];
  for (const object of rules.review ?? []) {
    lines.push(object.objectApiName);
    const width = Math.max(...object.rules.map((r) => r.field.length));
    for (const rule of object.rules) {
      lines.push(`  ${rule.field.padEnd(width)}  ${ruleWords(rule)}`);
    }
  }
  return lines;
}
