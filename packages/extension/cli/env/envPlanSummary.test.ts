import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EnvAction, EnvPlan } from '@sandforge/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planSummaryMarkdown, writePlanSummary } from './envPlanSummary.js';

const ORG_ID = '00DFAKE000000000AAA';

function action(over: Partial<EnvAction> & Pick<EnvAction, 'resource'>): EnvAction {
  return {
    kind: 'seed',
    action: 'create',
    why: 'not in the state',
    objects: [],
    ...over,
  };
}

function plan(over: Partial<EnvPlan> = {}): EnvPlan {
  return {
    env: 'qa',
    org: {
      organizationId: ORG_ID,
      kind: 'scratch',
      alias: 'ci-env',
      host: 'fake.my.salesforce.com',
    },
    state: { found: true, serial: 4 },
    actions: [
      action({
        resource: 'accounts',
        objects: [
          { object: 'Account', wouldCreate: 20 },
          { object: 'Contact', wouldCreate: 40 },
        ],
      }),
      action({
        resource: 'cases',
        kind: 'forge',
        action: 'keep',
        why: 'applied, the org holds Case 3 as written',
        objects: [{ object: 'Case', present: 3 }],
      }),
    ],
    totals: { create: 1, keep: 1, replace: 0, delete: 0, drifted: 0, blocked: 0 },
    gates: {
      apiRequests: { estimate: 14, leftToday: 14_986, partial: false },
      storage: { bytes: 3 * 1_048_576, left: 197 * 1_048_576 },
      emails: [],
    },
    ...over,
  };
}

describe('the summary of an env plan, in Markdown', () => {
  it('names the environment, the org by its alias, and per resource its action and counts', () => {
    const text = planSummaryMarkdown(plan());
    expect(text).toContain('### sandforge env plan: qa on ci-env');
    expect(text).toContain('| Resource | Kind | Action | Records |');
    expect(text).toContain(
      '| accounts | seed | create | Account 20 to write; Contact 40 to write |',
    );
    expect(text).toContain('| cases | forge | keep | Case 3 in the org |');
    expect(text).toContain('1 to create, 0 to replace, 0 to delete, 1 kept, 0 drifted, 0 blocked');
    expect(text).toContain('about 14 API requests, 14986 left today');
    expect(text).toContain('about 3 MB of data storage');
    expect(text).toContain('An apply now would write or delete records.');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('says what a sandbox marked Staging is asked before, and whether the line accepted it', () => {
    const text = (accepted: boolean) =>
      planSummaryMarkdown(
        plan({ gates: { ...plan().gates, staging: { resources: ['accounts'], accepted } } }),
      );

    expect(text(false)).toContain('A sandbox marked Staging: asked before accounts.');
    expect(text(true)).toContain('A sandbox marked Staging: asked before accounts, accepted.');
    expect(planSummaryMarkdown(plan())).not.toContain('Staging');
  });

  it("never carries what the org or a script said: no Organization Id, no host, no why, no refusal's words, no username", () => {
    const text = planSummaryMarkdown(
      plan({
        actions: [
          action({
            resource: 'testers',
            kind: 'users',
            action: 'replace',
            why: 'qa.tester@example.test asked back',
            objects: [{ object: 'User', wouldCreate: 2 }],
            users: [{ username: 'qa.tester@example.test', changes: [] }],
            refusal: 'the target runs Flow Notify_Jane_Doe on User',
            refusalCodes: ['AUTOMATION_NOT_ACCEPTED'],
            notes: ['a value read: 4111 1111'],
          }),
        ],
        totals: { create: 0, keep: 0, replace: 1, delete: 0, drifted: 0, blocked: 1 },
        refusal: 'the org holds Jane Doe',
        refusalCodes: ['AUTOMATION_NOT_ACCEPTED', 'ENV_EMAILS_EXCEEDED'],
        warnings: ['an apply under way since 10:00 by jane'],
      }),
    );
    for (const said of [ORG_ID, 'fake.my.salesforce.com', 'qa.tester', 'Jane', '4111', 'jane']) {
      expect(text).not.toContain(said);
    }
    expect(text).toContain(
      '| testers | users | replace — refused (AUTOMATION_NOT_ACCEPTED) | User 2 to set up |',
    );
    // Its codes, which a reader looks up, never its words.
    expect(text).toContain(
      'An apply now would be refused (AUTOMATION_NOT_ACCEPTED, ENV_EMAILS_EXCEEDED): ' +
        "the job's log says why.",
    );
    expect(text).toContain("1 warning: the job's log says it.");
  });

  it('counts what stays with the personal data a lower mode wrote, and sends to the log for the rest', () => {
    const left = { personalDataLeft: [{ object: 'Account', records: 2 }], kind: 'forge' as const };
    const text = (kind: 'drifted' | 'replace') =>
      planSummaryMarkdown(
        plan({ actions: [action({ resource: 'cases', action: kind, why: 'said', ...left })] }),
      );
    expect(text('drifted')).toContain(
      'Records of cases stay in the org with the personal data a lower mode wrote (Account 2): ' +
        "the job's log says what takes them back.",
    );
    expect(text('replace')).toContain('Records of cases would stay in the org with');
    expect(planSummaryMarkdown(plan())).not.toContain('personal data');
  });

  it('names the org "the org" when the line named it by its username, which --org takes as sf does', () => {
    // A CI job logged in with no alias and gave --org its username: the
    // heading of the pull request's summary named it.
    const org = plan().org;
    const text = planSummaryMarkdown(plan({ org: { ...org, alias: 'ci-user@acme.example.uat' } }));

    expect(text).not.toContain('ci-user');
    expect(text).not.toContain('@');
    expect(text).toContain('### sandforge env plan: qa on the org\n');
  });

  it('says what the gate took off the data storage the org says it has left', () => {
    const text = planSummaryMarkdown(
      plan({
        gates: {
          ...plan().gates,
          storage: {
            bytes: 1_048_576,
            left: 1.5 * 1_048_576,
            said: {
              remainingMB: 5,
              maxMB: 5,
              uncountedWrites: { mb: 3, runs: 1, minutes: 2 },
            },
          },
        },
      }),
    );

    expect(text).toContain(
      'about 1 MB of data storage, 5 MB left (about 3 MB of it taken by what a run from this ' +
        'machine wrote to ci-env in the last 2 minute(s), which Salesforce has not counted yet)',
    );
  });

  it('says what drifted, from the counts alone', () => {
    const text = planSummaryMarkdown(
      plan({
        actions: [
          action({
            resource: 'accounts',
            action: 'drifted',
            objects: [{ object: 'Account', present: 17, gone: 2, changed: 1 }],
          }),
        ],
        totals: { create: 0, keep: 0, replace: 0, delete: 0, drifted: 1, blocked: 0 },
        drift: {
          checkpoint: 'env-qa-after',
          differs: true,
          toDelete: 4,
          toGiveBack: 1,
          toBringBack: 2,
        },
      }),
    );
    expect(text).toContain(
      '| accounts | seed | drifted | Account 17 in the org, 2 gone, 1 changed |',
    );
    expect(text).toContain(
      'The org no longer holds the environment as applied: 4 to delete, 1 to give back, 2 to bring back since the checkpoint after the last apply.',
    );
    expect(text).not.toContain('An apply now would write');
  });

  it('names a kept resource whose records could not be read, never as gone or changed', () => {
    const text = planSummaryMarkdown(
      plan({
        actions: [
          action({
            resource: 'accounts',
            action: 'blocked',
            refusal: 'what the org holds of it could not be read (run 1: Jane): plan again',
            heldUnread: true,
          }),
        ],
        refusal: 'A resource is blocked',
        refusalCodes: ['RESOURCE_BLOCKED'],
      }),
    );
    expect(text).toContain(
      'What the org holds of accounts could not be read: whether it is as applied is not known, ' +
        "and the job's log says why.",
    );
    expect(text).not.toContain('gone or changed');
    expect(text).not.toContain('Jane');
  });

  it('says an apply would change nothing only of a plan that read the org', () => {
    const kept: Partial<EnvPlan> = {
      actions: [action({ resource: 'accounts', action: 'keep', objects: [] })],
      totals: { create: 0, keep: 1, replace: 0, delete: 0, drifted: 0, blocked: 0 },
    };
    expect(planSummaryMarkdown(plan(kept))).toContain('An apply now would change nothing.');

    const quick = planSummaryMarkdown(plan({ ...kept, quick: true }));

    expect(quick).toContain('| accounts | seed | keep | not counted |');
    expect(quick).toContain('A quick plan: no dry run, no count of what the org holds.');
    expect(quick).toContain(
      'Whether an apply now would change anything is not known: plan without --quick.',
    );
    expect(quick).not.toContain('would change nothing');
  });

  it('says of a quick plan that writes what the file asks, not that an apply would go', () => {
    const quick = planSummaryMarkdown(plan({ quick: true }));

    expect(quick).toContain(
      'By the file and the state alone, an apply now would write or delete records. Whether it ' +
        'would be refused is not known: plan without --quick.',
    );
    expect(quick).not.toContain('\nAn apply now would write');
  });

  it('keeps a pipe or a backslash of a name inside its cell', () => {
    const text = planSummaryMarkdown(
      plan({
        actions: [action({ resource: 'a|b\\', objects: [{ object: 'Account', wouldCreate: 1 }] })],
      }),
    );
    expect(text).toContain('| a\\|b\\\\ | seed | create |');
  });
});

describe('writing the summary', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'sandforge-plan-summary-'));
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('writes the file, over an older one, and appends to the step summary GitHub names', async () => {
    const file = join(folder, 'plan.md');
    const step = join(folder, 'step-summary.md');
    writeFileSync(file, 'an older plan\n');
    writeFileSync(step, 'what an earlier step wrote\n');
    const written = await writePlanSummary(file, '### the plan\n', { GITHUB_STEP_SUMMARY: step });
    expect(written).toEqual([file, step]);
    expect(readFileSync(file, 'utf8')).toBe('### the plan\n');
    expect(readFileSync(step, 'utf8')).toBe('what an earlier step wrote\n\n### the plan\n');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o644);
  });

  it('writes the file alone where no step summary is named', async () => {
    const file = join(folder, 'plan.md');
    expect(await writePlanSummary(file, '### the plan\n', {})).toEqual([file]);
    expect(await writePlanSummary(file, '### the plan\n', { GITHUB_STEP_SUMMARY: '' })).toEqual([
      file,
    ]);
  });
});
