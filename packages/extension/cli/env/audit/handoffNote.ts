/**
 * The handoff note an apply writes once it ended: what it did to the org, in
 * Markdown, for whoever takes the sandbox from there — the testers, the admin
 * who points its endpoints away from production — and what is left to do, in
 * the order a refresh's checklist does it.
 *
 * It is made from what this machine holds, and reads nothing of the org: the
 * apply's answer, the audits it read once it wrote, and, when given, what
 * `output` reads back of the state. It names resources, objects, fields,
 * counts, ids, users by their usernames, jobs by their names and endpoints by
 * their hosts — never a value of a record, never a URL, never a word a script
 * or the org said: those may quote what a record holds. A note names
 * usernames: kept as a CI artifact, it is kept a short time, and never
 * committed.
 *
 * The sections no environment is needed for — the title and the org, what
 * is left to do, what SandForge does not touch — are the extension's
 * (`src/modules/audit/handoffSections.ts`), where the panel can reach them.
 *
 * Beside it, the attestation of each masking the apply verified, in JSON and
 * in Markdown, as `sandforge dataops --out` writes it: counts and names,
 * never a value nor a record Id. The note cites the SHA-256 of its JSON.
 *
 * ```
 * <journal>/handoff/                                          0700
 *   <env>/<instant>-<organizationId>.md                       0600
 *   <env>/<instant>-<organizationId>.<resource>.attestation.json|md   0600
 * ```
 */

import { randomBytes } from 'node:crypto';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
  usersApplyAnswerSchema,
  type EnvMaskingSet,
  type EnvOutput,
  type EnvResource,
  type EnvRunResult,
  type EnvStepResult,
  type MaskingTiedVerified,
  type UsersAppliedUser,
  type UsersChange,
} from '@sandforge/shared';
import {
  attestationJson,
  attestationMarkdown,
} from '../../../src/modules/dataops/maskingAttestation.js';
import {
  lateNotCountedWords,
  notReachedWords,
  type SetShort,
} from '../../../src/modules/dataops/slices/setReach.js';
import { tiedInShort } from '../../../src/modules/dataops/tiedWords.js';
import {
  code,
  handoffTitleOf,
  notTouchedLines,
  orgLineOf,
  secondOf,
  stillToDoLines,
} from '../../../src/modules/audit/handoffSections.js';
import { organizationKey } from '../../../src/modules/checkpoint/OrgCheckpointStore.js';
import { commandOf, typedWord } from '../../invocation.js';
import { readMaskRun } from '../kinds/mask.js';
import type { AuditOrgInput } from './auditVerb.js';

/** What a folder of the notes is made with: its owner alone lists them. */
export const HANDOFF_DIR_MODE = 0o700;

/** What a note is written with: its owner alone reads it. */
export const HANDOFF_FILE_MODE = 0o600;

/** How long the link Salesforce sends to an address asked back is said to stay good. */
export const ADDRESS_LINK_HOURS = 72;

/** What the note is made of. */
export interface HandoffInput {
  /** The apply's answer, its audits with it when it read them. */
  run: EnvRunResult;
  org: AuditOrgInput;
  /** The file as the line named it, for the line that resets the org. */
  file: string;
  /** When the apply ended. */
  at: string;
  sandforgeVersion: string;
  /** What `output` reads back of the state: what each mask resource masked, and its snapshot. */
  output?: EnvOutput;
  /** The file's resources: a mask's rules, a replay's owners. */
  resources?: Readonly<Record<string, EnvResource>>;
  /** The file's sets of masking rules, which a mask resource names. */
  masking?: Readonly<Record<string, EnvMaskingSet>>;
  /** The attestations kept beside the note: {@link writeHandoffAttestations}. */
  attestations?: readonly HandoffAttestation[];
}

/** An attestation kept beside a note: the masking it is of, its two files, the SHA-256 of its JSON. */
export interface HandoffAttestation {
  resource: string;
  json: string;
  markdown: string;
  sha256: string;
}

/** Counts by object, in words: `Account 40, Contact 120`. */
function countsOf(counts: ReadonlyArray<[string, number]>): string {
  return counts.map(([object, count]) => `${object} ${count}`).join(', ');
}

/** A change to a user, in words: never a value beyond the names the file gives. */
function changeWords(change: UsersChange): string {
  switch (change.what) {
    case 'email':
      return 'address asked back, awaiting its owner';
    case 'active':
      return change.to ? 'activated' : 'deactivated';
    case 'frozen':
      return change.to ? 'frozen' : 'unfrozen';
    case 'profile':
      return `profile ${code(change.to)}`;
    case 'permissionSet':
      return `${change.to === 'added' ? 'permission set' : 'permission set taken off:'} ${code(change.name)}`;
    case 'permissionSetGroup':
      return `${change.to === 'added' ? 'permission set group' : 'permission set group taken off:'} ${code(change.name)}`;
    case 'permissionSetLicense':
      return `${change.to === 'added' ? 'permission set license' : 'permission set license taken off:'} ${code(change.name)}`;
    case 'group': {
      const what = change.type === 'Queue' ? 'queue' : 'public group';
      return `${change.to === 'added' ? what : `${what} taken off:`} ${code(change.name)}`;
    }
  }
}

/** The users a users step set up, from its script's answer; undefined when it does not read. */
function usersOf(step: EnvStepResult): UsersAppliedUser[] | undefined {
  const parsed = usersApplyAnswerSchema.safeParse(step.answer);
  return parsed.success ? parsed.data.users : undefined;
}

/** The last run step of a resource: what the apply did to it. */
function runStepOf(run: EnvRunResult, resource: string): EnvStepResult | undefined {
  return run.steps.filter((step) => step.resource === resource && step.phase === 'run').at(-1);
}

/** How a step left its resource, in words. */
function statusWords(step: EnvStepResult): string {
  switch (step.status) {
    case 'applied':
      return 'applied';
    case 'partial':
      return 'applied in part';
    case 'failed':
      return 'failed';
    default:
      return 'stopped part way';
  }
}

/**
 * The Access section: per user, what was done; the addresses awaiting their
 * owner apart, each link dated from the apply that sent it: this one's, or
 * an earlier one's, which the note does not date.
 */
function accessLines(input: HandoffInput): string[] {
  const lines: string[] = ['## Access', ''];
  const awaiting: Array<{ username: string; sentNow: boolean }> = [];
  const due = new Date(Date.parse(input.at) + ADDRESS_LINK_HOURS * 3_600_000).toISOString();
  const actions = input.run.plan.actions.filter((action) => action.kind === 'users');
  if (actions.length === 0) {
    lines.push('- No users resource: SandForge set up no user.');
  }
  for (const action of actions) {
    const step = runStepOf(input.run, action.resource);
    if (step === undefined) {
      lines.push(
        `- ${code(action.resource)}: ${action.action === 'keep' ? 'kept, as the last apply left its users' : 'not run'}.`,
      );
      // Its plan read each address: one still awaiting its owner is said all the same.
      for (const user of action.action === 'keep' ? (action.users ?? []) : []) {
        if (user.address === 'awaiting') awaiting.push({ username: user.username, sentNow: false });
      }
      continue;
    }
    const users = usersOf(step);
    if (users === undefined) {
      lines.push(
        `- ${code(action.resource)}: ${statusWords(step)}; what it did to each user does not read ` +
          `from its answer: ${commandOf('env')} output names its users.`,
      );
      continue;
    }
    for (const user of users) {
      const done = user.done.map(changeWords);
      // What the org no longer held when the run came to take it back.
      const gone = (user.alreadyGone ?? []).map((one) => `${changeWords(one)} (gone already)`);
      const refused = (user.refused ?? []).map((one) => {
        const words = changeWords(one.change);
        if (one.unanswered)
          return `${words}, no answer came back (${one.code}): the org may have done it`;
        return one.code === 'NOT_SENT' ? `${words} not sent` : `${words} refused (${one.code})`;
      });
      const words = [...done, ...gone, ...refused];
      lines.push(
        `- ${code(user.username)}: ${words.length > 0 ? words.join('; ') : 'as the file says already'}.`,
      );
      if (user.address === 'awaiting') {
        awaiting.push({
          username: user.username,
          sentNow: user.done.some((change) => change.what === 'email'),
        });
      }
    }
  }
  if (awaiting.length > 0) {
    lines.push('', '### Addresses awaiting their owner', '');
    for (const { username, sentNow } of awaiting) {
      lines.push(
        `- ${code(username)}: the address stays under \`.invalid\` until its owner follows the link ` +
          (sentNow
            ? `Salesforce sent to it, by about ${secondOf(due)} (${ADDRESS_LINK_HOURS} hours).`
            : `Salesforce sent to it by an earlier apply, within ${ADDRESS_LINK_HOURS} hours of it.`),
      );
    }
  }
  lines.push(
    '',
    'SandForge resets no password: a user without one sets it by **Forgot your password?** on ' +
      "the sandbox's login page, once the address is theirs again.",
  );
  return lines;
}

/** The fields a mask resource's rules mask, as the file names them; undefined when it names a template. */
function maskedFieldsOf(input: HandoffInput, resource: string): string | undefined {
  const declared = input.resources?.[resource];
  if (declared?.kind !== 'mask') return undefined;
  if (typeof declared.rules !== 'string')
    return `the rules of the template ${code(declared.rules.template)}`;
  const set = input.masking?.[declared.rules];
  if (set === undefined) return undefined;
  const fields = [...new Set(set.rules.map((rule) => rule.fieldPattern))];
  return fields.length > 0 ? fields.map(code).join(', ') : undefined;
}

/** The counts of an attestation a note says: values left in the fields masked, and elsewhere. */
type AttestedTotals = Partial<
  Record<'valuesLeft' | 'foundElsewhere' | 'gone' | 'notRead' | 'notKept', number>
>;

/**
 * Whether a masking was verified, in words: masked and verified, masked with
 * values left, or masked, not verified — and where its attestation is, with
 * the SHA-256 of its JSON. Never the words its verification said, which may
 * quote a record.
 */
function verifiedWords(step: EnvStepResult, kept: HandoffAttestation | undefined): string {
  const found = step.verification;
  if (found === undefined) {
    return 'masked, not verified: `verify: true` reads each record it masked again once it ran';
  }
  if ('unread' in found) return 'masked, not verified: its verification said nothing';
  const totals = (found.attestation['totals'] ?? {}) as AttestedTotals;
  const slices = found.attestation['slices'] as SetShort | undefined;
  const notReached = notReachedWords(slices);
  const notCounted = lateNotCountedWords(slices);
  // Left as they were, whatever the rest of them came to: never said masked.
  const unmasked =
    ((totals.notKept ?? 0) > 0
      ? `; ${totals.notKept ?? 0} record(s) it kept no copy of were not masked`
      : '') + (notReached.length > 0 ? `; not masked: ${notReached.join(', ')}` : '');
  const uncounted = notCounted.length > 0 ? `; ${notCounted.join(', ')}` : '';
  const allReadAgain = (totals.gone ?? 0) + (totals.notRead ?? 0) === 0;
  const words =
    found.verdict === 'clean'
      ? 'masked and verified: every record it masked read again, no value left'
      : found.verdict === 'left'
        ? `masked, and its verification found values left: ${totals.valuesLeft ?? 0} in the ` +
          `fields it masked, ${totals.foundElsewhere ?? 0} elsewhere in its records${unmasked}` +
          uncounted
        : found.attestation['leftUnsaid'] === true
          ? `masked, not verified whole: its run did not say every record it left as it was${unmasked}`
          : unmasked !== '' && allReadAgain
            ? `masked in part, no value found left in the records it masked${unmasked}${uncounted}`
            : allReadAgain && notCounted.length > 0
              ? `masked, not verified whole: ${notCounted.join(', ')}`
              : 'masked, not verified whole: records it masked were not read again' +
                `${unmasked}${uncounted}`;
  const beside = tiedInShort(found.attestation['tied'] as MaskingTiedVerified[] | undefined);
  const said = beside === undefined ? words : `${words}; ${beside}`;
  return kept !== undefined
    ? `${said}; attestation ${code(basename(kept.markdown))} beside this note, SHA-256 of its ` +
        `JSON ${code(kept.sha256)}`
    : `${said}; its attestation's SHA-256 ${code(found.sha256)}, in the apply's answer`;
}

/** The Data section: what each resource wrote, by counts, and the starting point to reset to. */
function dataLines(input: HandoffInput): string[] {
  const lines: string[] = ['## Data', ''];
  const actions = input.run.plan.actions.filter((action) => action.kind !== 'users');
  if (actions.length === 0) lines.push('- No data resource.');
  for (const action of actions) {
    const name = `${code(action.resource)} (${action.kind})`;
    const step = runStepOf(input.run, action.resource);
    // Masked by the run it goes by now, it would read as if nothing else were there.
    const stays = input.run.personalDataLeft?.find((one) => one.resource === action.resource);
    const left =
      stays !== undefined
        ? '; records of earlier runs stay with the personal data a lower mode wrote: ' +
          countsOf(stays.objects.map((one) => [one.object, one.records]))
        : '';
    if (step === undefined) {
      const skipped = input.run.skipped?.some((one) => one.resource === action.resource) === true;
      lines.push(
        `- ${name}: ` +
          (action.action === 'keep'
            ? 'kept, as applied before'
            : action.action === 'blocked'
              ? 'not applied: refused before it wrote'
              : skipped
                ? 'not run: a resource it depends on did not end whole'
                : 'not run') +
          left,
      );
      continue;
    }
    const parts: string[] = [statusWords(step)];
    if (action.kind === 'mask') {
      const output = input.output?.resources[action.resource];
      const counts: Array<[string, number]> = output?.masked
        ? Object.entries(output.masked)
        : step.objects.flatMap((one): Array<[string, number]> =>
            one.masked !== undefined ? [[one.object, one.masked]] : [],
          );
      // One whose records all held nothing to mask masked none of them.
      const none = step.status === 'applied' && counts.every(([, count]) => count === 0);
      const masked = none ? [] : counts;
      if (masked.length > 0) parts.push(`masked ${countsOf(masked)}`);
      const fields = maskedFieldsOf(input, action.resource);
      if (fields !== undefined) parts.push(`fields ${fields}`);
      if (output?.snapshotId !== undefined) {
        parts.push(`snapshot ${code(output.snapshotId)}, taken first`);
      }
      // A masking that failed or was stopped masked nothing to say verified;
      // one applied that masked no record found none to mask.
      if (none) {
        parts.push('no record to mask, so nothing to verify');
      } else if (step.status === 'applied' || step.status === 'partial') {
        parts.push(
          verifiedWords(
            step,
            input.attestations?.find((one) => one.resource === action.resource),
          ),
        );
      }
    } else {
      const created = step.objects.filter((one) => one.created > 0);
      if (created.length > 0) {
        parts.push(`created ${countsOf(created.map((one) => [one.object, one.created]))}`);
      }
      const refused = step.objects.filter((one) => one.refused > 0);
      if (refused.length > 0) {
        parts.push(`refused ${countsOf(refused.map((one) => [one.object, one.refused]))}`);
      }
      const declared = input.resources?.[action.resource];
      if (declared?.kind === 'replay' && declared.owners !== undefined) {
        parts.push(
          declared.owners === 'same'
            ? 'owners kept as the checkpoint names them'
            : 'owned by the user the apply connected as',
        );
      }
    }
    lines.push(`- ${name}: ${parts.join('; ')}${left}.`);
  }
  const after = input.run.checkpoints?.find((one) => one.step === 'after');
  const planned = input.run.plan.checkpoints?.find((one) => one.step === 'after');
  if (after !== undefined || planned !== undefined) {
    lines.push('', '### Starting point', '');
    const org = input.org.alias ?? input.org.organizationId;
    if (after?.checkpoint !== undefined) {
      const records =
        planned?.estimate !== undefined ? `, about ${planned.estimate.records} records` : '';
      lines.push(
        `- Checkpoint ${planned !== undefined ? `${code(planned.name)} ` : ''}` +
          `${code(after.checkpoint)}${records}: the org as the testers get it.`,
        `- Back to it between two test runs: \`${commandOf('env')} reset --file ${typedWord(input.file)} --org ${org}\``,
      );
    } else {
      lines.push(
        `- The checkpoint ${planned !== undefined ? `${code(planned.name)} ` : ''}was not taken` +
          `${after !== undefined ? ` (exit ${after.exitCode})` : ''}: no reset returns to this apply's end.`,
      );
    }
  }
  return lines;
}

/** The line that reads an audit the apply did not. */
function auditLine(input: HandoffInput): string {
  const org = input.org.alias ?? input.org.organizationId;
  return `\`${commandOf('env')} audit --file ${typedWord(input.file)} --org ${org}\``;
}

/** The section of what is left, with the command line that reads an audit the apply did not. */
function toDoLines(input: HandoffInput): string[] {
  return stillToDoLines(input.run.audits, {
    endpoints: `${auditLine(input)} lists those that still name production.`,
    schedules: `${auditLine(input)} compares them with their inventory.`,
  });
}

/**
 * The note, in Markdown: the environment, the access, the data, what is
 * left to do and what SandForge does not touch.
 */
export function handoffNoteOf(input: HandoffInput): string {
  const { run, org } = input;
  const lines: string[] = [
    handoffTitleOf(run.plan.env, org),
    '',
    '## Environment',
    '',
    `- Environment: ${code(run.plan.env)}, state serial ${run.state.serial}.`,
    orgLineOf(org),
    `- Applied: ${secondOf(input.at)}, by SandForge ${input.sandforgeVersion}; it ended ${run.status}.`,
    '',
    ...accessLines(input),
    '',
    ...dataLines(input),
    '',
    ...toDoLines(input),
    '',
    ...notTouchedLines(),
  ];
  return `${lines.join('\n')}\n`;
}

/** Where an apply's note is kept by default, in the journal directory. */
export function handoffPathOf(
  journalDir: string,
  input: { env: string; organizationId: string; at: string },
): string {
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(input.env))
    throw new Error(`Not an environment's name: "${input.env}"`);
  const stamp = new Date(input.at).toISOString().replace(/[-:.]/g, '');
  return join(
    resolve(journalDir),
    'handoff',
    input.env,
    `${stamp}-${organizationKey(input.organizationId)}.md`,
  );
}

/** Where the attestation of a resource's masking is kept beside the note at `notePath`. */
export function attestationPathsOf(
  notePath: string,
  resource: string,
): { json: string; markdown: string } {
  const stem = notePath.replace(/\.md$/, '');
  return {
    json: `${stem}.${resource}.attestation.json`,
    markdown: `${stem}.${resource}.attestation.md`,
  };
}

/**
 * Write beside the note the attestation of each masking the apply verified,
 * in JSON and in Markdown, each its owner's alone: made from the
 * verification its run's own summary keeps — what the script answered —, so
 * that they are, byte for byte, those `--out` writes. A summary that does
 * not read leaves its masking without one, which the note says.
 *
 * @param summaryOf - A run's summary, by the path the step names it with.
 */
export async function writeHandoffAttestations(
  notePath: string,
  run: EnvRunResult,
  summaryOf: (relativePath: string) => Promise<string>,
): Promise<HandoffAttestation[]> {
  const kept: HandoffAttestation[] = [];
  for (const step of run.steps) {
    if (step.phase !== 'run' || step.summary === undefined) continue;
    if (step.verification === undefined || 'unread' in step.verification) continue;
    let verification;
    try {
      verification = readMaskRun(await summaryOf(step.summary)).verification;
    } catch {
      continue;
    }
    if (verification === undefined) continue;
    const { text, sha256 } = attestationJson(verification);
    const paths = attestationPathsOf(notePath, step.resource);
    await writeHandoffNote(paths.json, text);
    await writeHandoffNote(paths.markdown, attestationMarkdown(verification));
    kept.push({ resource: step.resource, ...paths, sha256 });
  }
  return kept;
}

/**
 * Write a note whole: into a file of its own beside it, its owner's alone,
 * flushed to the disk, then renamed into place. Its folder is made its
 * owner's alone when new.
 */
export async function writeHandoffNote(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: HANDOFF_DIR_MODE });
  const temp = `${path}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  const handle = await open(temp, 'wx', HANDOFF_FILE_MODE);
  try {
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, path);
  } catch (err: unknown) {
    await rm(temp, { force: true });
    throw err;
  }
}
