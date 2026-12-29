/**
 * The summary of a plan in Markdown, as `sandforge env plan --summary
 * <file.md>` writes it: what an apply would do, readable in a pull request,
 * where the plan's JSON kept as an artifact was opened by nobody. Under
 * GitHub Actions, the same text is appended to the job's step summary
 * (`GITHUB_STEP_SUMMARY`), shown on the run's page.
 *
 * A pull request is read by everyone the repository is open to: the summary
 * names the environment, the org by the alias the line gave — `the org`
 * when the line gave its username —, each resource, its kind, its action,
 * the objects it writes and their counts, and the day's budget — never the
 * Organization Id nor the host, never a username, never a word a script or
 * the org said (a resource's why, a refusal, a note, a warning), which may
 * quote what a record holds. Those are in the job's log, which the summary
 * sends its reader to.
 */

import { appendFile, writeFile } from 'node:fs/promises';
import { BYTES_PER_MB, type EnvPlan } from '@sandforge/shared';
import { formatMB } from '../../src/modules/forge/ForgeRunGate.js';
import { markdownCell } from '../../src/modules/dataops/maskingAttestation.js';
import { actionCountsOf, planChanges, planMoved, unreadResourcesOf } from './envPlan.js';
import { storageLeftWords } from './envStorageGate.js';

/** The plan's state on this machine, in the words a reader of the pull request needs. */
function stateWords(plan: EnvPlan): string {
  if (plan.state.found) return `state kept by the job, serial ${plan.state.serial ?? 0}`;
  if (plan.state.refreshed !== undefined) {
    return 'the state of before its refresh set aside: the apply starts anew';
  }
  return 'no state: nothing of the environment is known to be in the org';
}

/** The drift the checkpoint after the last apply reads, in counts. */
function driftLine(plan: EnvPlan): string | undefined {
  const drift = plan.drift;
  if (drift !== undefined && drift.unread !== undefined) {
    return "The org could not be compared with the checkpoint after the last apply: the job's log says why.";
  }
  if (drift !== undefined && drift.differs) {
    return (
      `The org no longer holds the environment as applied: ${drift.toDelete ?? 0} to delete, ` +
      `${drift.toGiveBack ?? 0} to give back, ${drift.toBringBack ?? 0} to bring back since ` +
      'the checkpoint after the last apply.'
    );
  }
  if (planMoved(plan)) {
    return 'The org no longer holds the environment as applied: records of it are gone or changed.';
  }
  const unread = unreadResourcesOf(plan);
  if (unread.length > 0) {
    return (
      `What the org holds of ${unread.join(', ')} could not be read: whether it is as applied ` +
      "is not known, and the job's log says why."
    );
  }
  return undefined;
}

/**
 * The plan in Markdown: a heading, a table of its resources, then its totals,
 * its budget and what an apply now would do. Names and counts alone.
 */
export function planSummaryMarkdown(plan: EnvPlan): string {
  // `--org` takes the username an alias stands for, as sf does: a line that
  // named the org by it would publish it. A username holds an `@`; an alias
  // made of the same characters is said "the org" all the same.
  const named = plan.org.alias;
  const alias = named !== undefined && !named.includes('@') ? named : 'the org';
  const lines = [
    `### sandforge env plan: ${markdownCell(plan.env)} on ${markdownCell(alias)}`,
    '',
    `A ${plan.org.kind} org; ${stateWords(plan)}.`,
    '',
    '| Resource | Kind | Action | Records |',
    '| --- | --- | --- | --- |',
  ];
  for (const action of plan.actions) {
    const counts = plan.quick === true ? '' : actionCountsOf(action);
    const refused =
      action.refusal !== undefined
        ? ` — refused${action.refusalCodes?.length ? ` (${action.refusalCodes.join(', ')})` : ''}`
        : '';
    lines.push(
      `| ${markdownCell(action.resource)} | ${action.kind} | ${action.action}${refused} | ` +
        `${counts === '' ? 'not counted' : markdownCell(counts)} |`,
    );
  }
  const { totals } = plan;
  lines.push(
    '',
    `**Totals:** ${totals.create} to create, ${totals.replace} to replace, ${totals.delete} to ` +
      `delete, ${totals.keep} kept, ${totals.drifted} drifted, ${totals.blocked} blocked.`,
  );
  const { apiRequests, storage, emails } = plan.gates;
  const storageLeft = storageLeftWords(storage, markdownCell(alias));
  const budget = [
    `about ${apiRequests.estimate} API requests` +
      (apiRequests.leftToday !== undefined ? `, ${apiRequests.leftToday} left today` : '') +
      (apiRequests.partial ? ', some not counted' : ''),
    `about ${formatMB(storage.bytes / BYTES_PER_MB)} MB of data storage` +
      (storageLeft !== undefined ? `, ${storageLeft}` : ''),
    ...emails.map(
      (limit) =>
        `${limit.emails} emails (${limit.limit})` +
        (limit.left !== undefined ? `, ${limit.left} left today` : ''),
    ),
  ];
  const people = plan.gates.emailsToPeople;
  if (people !== undefined && people.count > 0) {
    budget.push(`${people.count} emails to people${people.accepted ? ', accepted' : ''}`);
  }
  lines.push(`**Budget:** ${budget.join('; ')}.`, '');
  const staging = plan.gates.staging;
  if (staging !== undefined) {
    lines.push(
      `A sandbox marked Staging: asked before ${markdownCell(staging.resources.join(', '))}` +
        `${staging.accepted ? ', accepted' : ''}.`,
    );
  }
  if (plan.quick === true) lines.push('A quick plan: no dry run, no count of what the org holds.');
  const drift = driftLine(plan);
  if (drift !== undefined) lines.push(drift);
  for (const { resource, action, personalDataLeft: left } of plan.actions) {
    if (left === undefined) continue;
    const counts = left.map((each) => `${each.object} ${each.records}`).join(', ');
    lines.push(
      `Records of ${markdownCell(resource)} ${action === 'drifted' ? 'stay' : 'would stay'} in ` +
        `the org with the personal data a lower mode wrote (${markdownCell(counts)}): the job's ` +
        'log says what takes them back.',
    );
  }
  if (plan.refusal !== undefined || plan.actions.some((action) => action.refusal !== undefined)) {
    // The codes alone: the words of a refusal may quote what a record holds.
    const codes = [...new Set(plan.refusalCodes ?? [])];
    lines.push(
      `An apply now would be refused${codes.length > 0 ? ` (${codes.join(', ')})` : ''}: ` +
        "the job's log says why.",
    );
  } else if (plan.quick === true) {
    // It ran no dry run and read nothing the org holds: what is kept by the
    // file and the state may be gone from the org.
    lines.push(
      planChanges(plan)
        ? 'By the file and the state alone, an apply now would write or delete records. Whether ' +
            'it would be refused is not known: plan without --quick.'
        : 'Whether an apply now would change anything is not known: plan without --quick.',
    );
  } else if (planChanges(plan)) {
    lines.push('An apply now would write or delete records.');
  } else if (drift === undefined) {
    lines.push('An apply now would change nothing.');
  }
  const warnings = plan.warnings?.length ?? 0;
  if (warnings > 0) {
    lines.push(
      `${warnings} warning${warnings === 1 ? '' : 's'}: the job's log says ${warnings === 1 ? 'it' : 'them'}.`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Write the summary to `file`, over an older one, and append it to the step
 * summary GitHub Actions names in `GITHUB_STEP_SUMMARY`, after what the
 * job's earlier steps wrote there.
 *
 * @returns The files written, the step summary last.
 */
export async function writePlanSummary(
  file: string,
  markdown: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  await writeFile(file, markdown, { mode: 0o644 });
  const step = env.GITHUB_STEP_SUMMARY;
  if (step === undefined || step === '') return [file];
  await appendFile(step, `\n${markdown}`);
  return [file, step];
}
