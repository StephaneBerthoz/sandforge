import { describe, it, expect, vi, afterEach } from 'vitest';
import { join } from 'node:path';
import { DEPLOYABLE_COMPONENT_TYPES } from '@sandforge/shared';
import type { CompareItem, CompareResult, DeploymentReport } from '@sandforge/shared';
import type { PanelAnswer } from './panelHost.js';
import {
  changesOf,
  compareExitCode,
  uncomparedGateLine,
  parseArgs,
  modifiedByType,
  describeCoverage,
  describeAnswer,
  describeDeployment,
  PAGE_COMPONENT_TYPES,
} from './sandforge-compare.js';

/** A command line, as `process.argv` hands it over. */
function argv(...args: string[]): string[] {
  return ['node', 'sandforge-compare.ts', ...args];
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** Run a parse that is meant to be refused, and report the exit. */
function refuse(...args: string[]): { code: number | undefined; message: string } {
  let code: number | undefined;
  let message = '';
  vi.spyOn(process, 'exit').mockImplementation(((c?: number) => {
    code = c;
    throw new Error('exit');
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    message += chunk;
    return true;
  }) as never);
  try {
    parseArgs(argv(...args));
  } catch {
    // `process.exit` is stubbed to throw so the parse stops where it would.
  }
  return { code, message };
}

describe('parseArgs', () => {
  it('reads the two orgs and the categories to diff', () => {
    const args = parseArgs(
      argv('--source', 'SRC', '--target', 'TGT', '--type', 'ApexClass', '--type', 'Flow'),
    );
    expect(args.source).toBe('SRC');
    expect(args.target).toBe('TGT');
    expect(args.types).toEqual(['ApexClass', 'Flow']);
    expect(args.operations).toEqual(['execute', 'permissions', 'snapshots', 'drift']);
  });

  it('compares what a managed package installed unless told to leave it out, as the page does', () => {
    const base = ['--source', 'SRC', '--target', 'TGT', '--type', 'ApexClass'];
    expect(parseArgs(argv(...base)).includeManaged).toBe(true);
    expect(parseArgs(argv(...base, '--exclude-managed')).includeManaged).toBe(false);
  });

  it('sends every category the page offers for --all-types, as "Select all" does', () => {
    const args = parseArgs(argv('--source', 'SRC', '--target', 'TGT', '--all-types'));
    expect(args.types).toEqual([...PAGE_COMPONENT_TYPES]);
  });

  it('runs only the operations asked for, and needs no category without execute', () => {
    const args = parseArgs(argv('--source', 'SRC', '--target', 'TGT', '--op', 'drift'));
    expect(args.operations).toEqual(['drift']);
    expect(args.types).toEqual([]);
  });

  it('refuses a diff asked for with no category, as the page keeps Run disabled', () => {
    const { code, message } = refuse('--source', 'SRC', '--target', 'TGT', '--op', 'execute');
    expect(code).toBe(2);
    expect(message).toContain('--type');
  });

  it('leaves the diff out of the operations it runs by default when no category is given, where it refused the line its help gave as the default', () => {
    const args = parseArgs(argv('--source', 'SRC', '--target', 'TGT'));
    expect(args.operations).toEqual(['permissions', 'snapshots', 'drift']);
    expect(args.diffLeftOut).toBe(true);
    expect(parseArgs(argv('--source', 'SRC', '--target', 'TGT', '--all-types')).diffLeftOut).toBe(
      false,
    );
  });

  it.each([['--fail-on-drift'], ['--exclude-managed']])(
    'refuses %s with no category, which a run that leaves the diff out would read nothing of',
    (flag) => {
      const { code, message } = refuse('--source', 'SRC', '--target', 'TGT', flag);
      expect(code).toBe(2);
      expect(message).toContain(`${flag} goes with a diff`);
      expect(message).toContain('--type');
    },
  );

  it('reads the components a diff reads by content from each org, and none unless asked', () => {
    const base = ['--source', 'SRC', '--target', 'TGT', '--type', 'CustomField'];
    expect(parseArgs(argv(...base)).readBudget).toBeUndefined();
    expect(parseArgs(argv(...base, '--read-budget', '13425')).readBudget).toBe(13_425);
  });

  it.each([['0'], ['30001'], ['2.5'], ['many']])(
    'refuses --read-budget %s, past what it reads or no whole number',
    (value) => {
      const { code, message } = refuse(
        '--source',
        'SRC',
        '--target',
        'TGT',
        '--all-types',
        '--read-budget',
        value,
      );
      expect(code).toBe(2);
      expect(message).toContain('--read-budget takes a whole number of components, 1 to 30000');
    },
  );

  it('refuses --read-budget beside a run that sends no diff', () => {
    const { code, message } = refuse(
      '--source',
      'SRC',
      '--target',
      'TGT',
      '--op',
      'drift',
      '--read-budget',
      '2000',
    );
    expect(code).toBe(2);
    expect(message).toContain('--read-budget goes with a diff');
    expect(refuse('--source', 'S', '--target', 'T', '--read-budget', '2000').code).toBe(2);
  });

  it('gates the settings with --fail-on-drift only when --op drift is named, not when the default sends it', () => {
    const named = parseArgs(
      argv('--source', 'SRC', '--target', 'TGT', '--op', 'drift', '--fail-on-drift'),
    );
    expect(named.driftGated).toBe(true);
    const byDefault = parseArgs(
      argv('--source', 'SRC', '--target', 'TGT', '--type', 'ApexClass', '--fail-on-drift'),
    );
    expect(byDefault.operations).toContain('drift');
    expect(byDefault.driftGated).toBe(false);
    expect(parseArgs(argv('--source', 'SRC', '--target', 'TGT', '--op', 'drift')).driftGated).toBe(
      false,
    );
  });

  it('refuses --fail-on-drift beside permissions or snapshots alone, which it gates nothing of', () => {
    for (const op of ['permissions', 'snapshots']) {
      const { code, message } = refuse(
        '--source',
        'S',
        '--target',
        'T',
        '--op',
        op,
        '--fail-on-drift',
      );
      expect(code).toBe(2);
      expect(message).toContain('--fail-on-drift gates a diff (execute), the data (data)');
      expect(message).toContain('--op drift');
    }
  });

  it('refuses --fail-on-drift beside a validation alone in the words of that run, where it spoke of permissions and snapshots the run never sends', () => {
    const { code, message } = refuse(
      '--source',
      'S',
      '--target',
      'T',
      '--validate',
      'ApexClass:Invoicing',
      '--fail-on-drift',
    );
    expect(code).toBe(2);
    expect(message).toContain('a validation exits 3 on its own failure');
    expect(message).not.toContain('permissions');
    expect(message).toContain('--op execute --op validate-deployment --type <Type>');

    // The ways out it names: the flag left out, or a diff beside the validation.
    const alone = parseArgs(argv('--source', 'S', '--target', 'T', '--validate', 'ApexClass:A'));
    expect(alone.operations).toEqual(['validate-deployment']);
    const beside = parseArgs(
      argv(
        '--source',
        'S',
        '--target',
        'T',
        '--op',
        'execute',
        '--op',
        'validate-deployment',
        '--type',
        'ApexClass',
        '--validate',
        'ApexClass:Invoicing',
        '--fail-on-drift',
      ),
    );
    expect(beside.operations).toEqual(['execute', 'validate-deployment']);
    expect(beside.failOnDrift).toBe(true);
  });

  it('says both reasons when the run sends a validation and permissions, and neither gates', () => {
    const { code, message } = refuse(
      '--source',
      'S',
      '--target',
      'T',
      '--op',
      'permissions',
      '--op',
      'validate-deployment',
      '--validate',
      'ApexClass:Invoicing',
      '--fail-on-drift',
    );
    expect(code).toBe(2);
    expect(message).toContain('a validation exits 3 on its own failure');
    expect(message).toContain('permissions and snapshots are read and said');
  });

  it('refuses a category the page does not offer', () => {
    expect(refuse('--source', 'S', '--target', 'T', '--type', 'CustomSetting').code).toBe(2);
  });

  it('lists the categories it takes when it refuses one', () => {
    const { message } = refuse('--source', 'S', '--target', 'T', '--type', 'CustomSetting');
    expect(message).toContain(`One of: ${PAGE_COMPONENT_TYPES.join(', ')}.`);
  });

  it('names --deploy when asked for the deploy operation, which goes only after a validation', () => {
    const { code, message } = refuse('--source', 'S', '--target', 'T', '--op', 'deploy');
    expect(code).toBe(2);
    expect(message).toContain('--deploy Type:Name');
  });

  it('refuses one org compared with itself', () => {
    expect(refuse('--source', 'S', '--target', 'S', '--op', 'drift').code).toBe(2);
  });

  it('refuses a line with an org missing', () => {
    expect(refuse('--source', 'S', '--op', 'drift').code).toBe(2);
  });

  it('refuses an operation the page does not send', () => {
    expect(refuse('--source', 'S', '--target', 'T', '--op', 'deploy').code).toBe(2);
  });
});

describe('parseArgs, validating a deployment', () => {
  const base = ['--source', 'SRC', '--target', 'TGT'];

  it('validates the components named, alone, with no tests unless asked', () => {
    const args = parseArgs(
      argv(...base, '--validate', 'ApexClass:Invoicing', '--validate', 'Layout:Order-Order Layout'),
    );
    expect(args.operations).toEqual(['validate-deployment']);
    expect(args.validation).toEqual({
      components: [
        { componentType: 'ApexClass', fullName: 'Invoicing' },
        { componentType: 'Layout', fullName: 'Order-Order Layout' },
      ],
      testLevel: 'NoTestRun',
      runTests: [],
    });
  });

  it('runs the test classes named for RunSpecifiedTests', () => {
    const args = parseArgs(
      argv(
        ...base,
        '--validate',
        'ApexClass:Invoicing',
        '--tests',
        'RunSpecifiedTests',
        '--run-test',
        'InvoicingTest',
      ),
    );
    expect(args.validation.testLevel).toBe('RunSpecifiedTests');
    expect(args.validation.runTests).toEqual(['InvoicingTest']);
  });

  it('sends no deployment from --op: a validation is the furthest an operation goes', () => {
    const every = parseArgs(
      argv(
        ...base,
        '--type',
        'ApexClass',
        '--validate',
        'ApexClass:Invoicing',
        ...['execute', 'permissions', 'snapshots', 'drift', 'validate-deployment'].flatMap((op) => [
          '--op',
          op,
        ]),
      ),
    );
    expect(every.operations.map((op) => `compare:${op}`)).not.toContain('compare:deploy');
  });

  it.each([
    ['a type a deployment does not carry', ['--validate', 'Profile:Admin']],
    ['a component with no name', ['--validate', 'ApexClass:']],
    ['named tests with none named', ['--validate', 'ApexClass:A', '--tests', 'RunSpecifiedTests']],
    ['a test named at another level', ['--validate', 'ApexClass:A', '--run-test', 'ATest']],
    [
      'a test that is no class name',
      ['--validate', 'ApexClass:A', '--tests', 'RunSpecifiedTests', '--run-test', 'A;B'],
    ],
    ['a level the Metadata API does not name', ['--validate', 'ApexClass:A', '--tests', 'All']],
    ['a validation of nothing', ['--op', 'validate-deployment']],
  ])('refuses %s', (_what, extra) => {
    expect(refuse(...base, ...extra).code).toBe(2);
  });

  it('lists the types a deployment carries when it refuses one', () => {
    const { message } = refuse(...base, '--validate', 'Profile:Admin');
    expect(message).toContain(`One of: ${DEPLOYABLE_COMPONENT_TYPES.join(', ')}.`);
  });
});

describe('describeDeployment', () => {
  it('prints the verdict, each component with where it fails, and each failed test', () => {
    const lines = describeDeployment({
      deployId: '0Af000000000001',
      checkOnly: true,
      status: 'Failed',
      success: false,
      sourceOrgId: 'src',
      targetOrgId: 'tgt',
      testLevel: 'RunSpecifiedTests',
      runTests: ['InvoicingTest'],
      components: [
        {
          componentType: 'ApexClass',
          fullName: 'Invoicing',
          outcome: 'failed',
          problem: 'Variable does not exist: total',
          line: 12,
          column: 5,
        },
        { componentType: 'Layout', fullName: 'Order-Order Layout', outcome: 'changed' },
      ],
      counts: {
        componentsTotal: 2,
        componentsDeployed: 1,
        componentErrors: 1,
        testsTotal: 1,
        testsCompleted: 0,
        testErrors: 1,
      },
      testFailures: [
        {
          className: 'InvoicingTest',
          methodName: 'charges',
          message: 'Assertion Failed',
          line: 21,
        },
      ],
      coverageWarnings: [],
    });

    expect(lines).toEqual([
      '  validation 0Af000000000001: Failed, no success',
      '  components: 1 of 2 without an error, 1 with one; tests (RunSpecifiedTests: InvoicingTest): ' +
        '0 of 1 passed, 1 failed',
      '    failed           ApexClass Invoicing — Variable does not exist: total (line 12, column 5)',
      '    would change     Layout Order-Order Layout',
      '    test failed  InvoicingTest.charges (line 21) — Assertion Failed',
    ]);
  });

  /** A report of three components: one the target lacks, one it holds otherwise, one it holds alike. */
  const threeComponents = (checkOnly: boolean): DeploymentReport => ({
    deployId: '0Af000000000001',
    checkOnly,
    status: 'Succeeded',
    success: true,
    sourceOrgId: 'src',
    targetOrgId: 'tgt',
    testLevel: 'NoTestRun',
    runTests: [],
    components: [
      { componentType: 'CustomField', fullName: 'Account.Region__c', outcome: 'created' },
      { componentType: 'ApexClass', fullName: 'Invoicing', outcome: 'changed' },
      { componentType: 'Layout', fullName: 'Order-Order Layout', outcome: 'unchanged' },
    ],
    counts: {
      componentsTotal: 3,
      componentsDeployed: 3,
      componentErrors: 0,
      testsTotal: 0,
      testsCompleted: 0,
      testErrors: 0,
    },
    testFailures: [],
    coverageWarnings: [],
  });

  it('says what a validation would create or change, as the Deploy tab does, where it said created and changed', () => {
    // A validation is check-only: the target kept nothing, and the line said
    // "created" of a field it does not hold.
    expect(describeDeployment(threeComponents(true)).slice(2)).toEqual([
      '    would be created CustomField Account.Region__c',
      '    would change     ApexClass Invoicing',
      '    unchanged        Layout Order-Order Layout',
    ]);
  });

  it('says what a deployment created and changed, which the target keeps', () => {
    expect(describeDeployment(threeComponents(false)).slice(2)).toEqual([
      '    created       CustomField Account.Region__c',
      '    changed       ApexClass Invoicing',
      '    unchanged     Layout Order-Order Layout',
    ]);
  });

  it('names the API version the source packed the components at and the target took them at', () => {
    const lines = describeDeployment({ ...threeComponents(true), apiVersion: '66.0' });

    expect(lines[2]).toBe('  packed in the source and sent to the target at API version 66.0');
    expect(lines.slice(3, 4)).toEqual(['    would be created CustomField Account.Region__c']);
  });
});

/** One component of a diff. */
function item(
  componentType: CompareItem['componentType'],
  fullName: string,
  status: CompareItem['status'],
  notComparedReason?: CompareItem['notComparedReason'],
): CompareItem {
  return {
    componentType,
    fullName,
    status,
    ...(notComparedReason ? { notComparedReason } : {}),
    severity: 'info',
    deployable: false,
  };
}

/** A diff answer, as the page receives it. */
const RESULT: CompareResult = {
  configId: 'cfg',
  sourceOrgId: 'src',
  targetOrgId: 'tgt',
  mode: 'metadata',
  summary: {
    totalItems: 6,
    added: 1,
    removed: 0,
    modified: 2,
    unchanged: 1,
    notCompared: 2,
    byType: {},
  },
  content: {
    compared: 3,
    notCompared: { unreadable: 1, read_failed: 0, over_budget: 1 },
    budget: { components: 500, seconds: 90 },
  },
  diffs: [
    item('ApexClass', 'Billing', 'modified'),
    item('ApexClass', 'Invoicing', 'unchanged'),
    item('ApexClass', 'pkg__Engine', 'not_compared', 'unreadable'),
    item('ApexClass', 'Tax', 'added'),
    item('Flow', 'Onboarding', 'modified'),
    item('CustomField', 'Account.Region__c', 'not_compared', 'over_budget'),
  ],
  timestamp: '2026-09-22T10:00:00.000Z',
  duration: 1000,
};

describe('modifiedByType', () => {
  it('names the components called modified, by type', () => {
    expect(modifiedByType(RESULT.diffs)).toEqual(
      new Map([
        ['ApexClass', ['Billing']],
        ['Flow', ['Onboarding']],
      ]),
    );
  });
});

describe('describeCoverage', () => {
  it('says how many of the components in both orgs were compared by content, and why the rest were not', () => {
    expect(describeCoverage(RESULT)).toBe(
      '  content compared for 3 of 5 in both orgs; not compared: 1 over the budget ' +
        '(500 per org, 90 s; --read-budget raises it, up to 30000, a readMetadata call per ' +
        '10 more in each org), 1 unreadable, 0 read failed',
    );
  });

  it('names --read-budget only while it can read more of what it left over the budget', () => {
    // 12,925 components both orgs held were left "over the budget", and
    // nothing said a run could read more of them.
    const none = {
      ...RESULT,
      content: {
        ...RESULT.content,
        notCompared: { ...RESULT.content.notCompared, over_budget: 0 },
      },
    };
    expect(describeCoverage(none)).toContain('0 over the budget (500 per org, 90 s), ');
    const widest = {
      ...RESULT,
      content: { ...RESULT.content, budget: { components: 30_000, seconds: 5400 } },
    };
    expect(describeCoverage(widest)).toContain('1 over the budget (30000 per org, 5400 s), ');
  });
});

describe('describeCoverage with the API version', () => {
  it('names the API version both orgs were listed and read at', () => {
    const read = { ...RESULT, content: { ...RESULT.content, apiVersion: '66.0' } };
    expect(describeCoverage(read)).toBe(
      '  content compared for 3 of 5 in both orgs; not compared: 1 over the budget ' +
        '(500 per org, 90 s; --read-budget raises it, up to 30000, a readMetadata call per ' +
        '10 more in each org), 1 unreadable, 0 read failed; both orgs read at API version 66.0',
    );
  });
});

describe('describeCoverage with managed packages left out', () => {
  it('says how many components a managed package installed the run left out', () => {
    const leftOut = { ...RESULT, content: { ...RESULT.content, managedLeftOut: 8 } };
    expect(describeCoverage(leftOut)).toBe(
      '  content compared for 3 of 5 in both orgs; not compared: 1 over the budget ' +
        '(500 per org, 90 s; --read-budget raises it, up to 30000, a readMetadata call per ' +
        '10 more in each org), 1 unreadable, 0 read failed; left out, as asked: 8 installed by ' +
        'a managed package',
    );
  });
});

describe('describeAnswer', () => {
  it('counts each type in each org with the components it did not compare', () => {
    const lines = describeAnswer('execute', {
      outcome: 'answered',
      message: { id: 'r', type: 'compare:execute:response', timestamp: 0, payload: RESULT },
      elapsedMs: 1200,
      late: false,
    });

    // Tax is in the target alone (`added`): the page marks it -, as a
    // deployment leaves it there.
    expect(lines).toContain(
      '  mode metadata, 6 item(s): +0 only in the source  -1 only in the target  ~2 modified  ' +
        '=1 unchanged  ?2 not compared',
    );
    // Three classes in the source, four in the target: the one it hides counts in both.
    expect(lines).toContain(
      `    ${'ApexClass'.padEnd(26)} source     3  target     4   +0 -1 ~1 =1 ?1`,
    );
    expect(lines).toContain('  only in the target ApexClass: Tax');
    expect(lines).toContain('  modified ApexClass: Billing');
  });

  it('marks a component only the source holds +, as the page does, where it said "-1 removed"', () => {
    const sourceOnly: CompareResult = {
      ...RESULT,
      summary: {
        ...RESULT.summary,
        totalItems: 2,
        added: 0,
        removed: 1,
        modified: 0,
        notCompared: 0,
      },
      diffs: [
        item('CustomField', 'Account.Gate__c', 'removed'),
        item('CustomField', 'Account.Region__c', 'unchanged'),
      ],
    };
    const lines = describeAnswer('execute', {
      outcome: 'answered',
      message: { id: 'r', type: 'compare:execute:response', timestamp: 0, payload: sourceOnly },
      elapsedMs: 1200,
      late: false,
    });

    expect(lines).toContain(
      '  mode metadata, 2 item(s): +1 only in the source  -0 only in the target  ~0 modified  ' +
        '=1 unchanged  ?0 not compared',
    );
    expect(lines).toContain(
      `    ${'CustomField'.padEnd(26)} source     2  target     1   +1 -0 ~0 =1 ?0`,
    );
    expect(lines).toContain('  only in the source CustomField: Account.Gate__c');
    // What each sign means for a deployment, in the page's words.
    expect(lines.join('\n')).toContain('+ a deployment creates it in the target');
    expect(lines.join('\n')).not.toMatch(/\badded\b|\bremoved\b/);
  });
});

describe('changesOf', () => {
  it('names each change as the page reads it, in the Type:Name form --deploy takes', () => {
    expect(changesOf(RESULT)).toEqual({
      onlyInSource: [],
      onlyInTarget: ['ApexClass:Tax'],
      modified: ['ApexClass:Billing', 'Flow:Onboarding'],
    });
  });
});

/** A validation that succeeded, as the page receives its report. */
const VALIDATED: DeploymentReport = {
  deployId: '0Af000000000002',
  checkOnly: true,
  status: 'Succeeded',
  success: true,
  sourceOrgId: 'src',
  targetOrgId: 'tgt',
  testLevel: 'NoTestRun',
  runTests: [],
  components: [{ componentType: 'ApexClass', fullName: 'Invoicing', outcome: 'changed' }],
  counts: {
    componentsTotal: 1,
    componentsDeployed: 1,
    componentErrors: 0,
    testsTotal: 0,
    testsCompleted: 0,
    testErrors: 0,
  },
  testFailures: [],
  coverageWarnings: [],
};

describe('describeAnswer, when a request does not come back as asked', () => {
  it('says to give a longer --wait, or fewer --type, when a diff did not come back in time', () => {
    const lines = describeAnswer('execute', {
      outcome: 'unanswered',
      elapsedMs: 300_000,
      late: true,
    });
    expect(lines).toContain('  nothing came back in 300 s: give a longer --wait, or fewer --type');
  });

  it('says to give a longer --wait when a validation did not come back in time', () => {
    const lines = describeAnswer('validate-deployment', {
      outcome: 'unanswered',
      elapsedMs: 1_260_000,
      late: true,
    });
    expect(lines).toContain('  nothing came back in 1260 s: give a longer --wait');
  });

  it('names the --validate to drop for what a managed package owns, where it said to untick them', () => {
    const lines = describeAnswer('validate-deployment', {
      outcome: 'failed',
      message: {
        id: 'e',
        type: 'compare:error',
        timestamp: 0,
        payload: {
          code: 'MANAGED',
          message:
            'A managed package installed ApexClass pkg__Tax in the source, and it owns them.',
          managed: [
            { componentType: 'ApexClass', fullName: 'pkg__Tax' },
            { componentType: 'Flow', fullName: 'pkg__Route' },
          ],
        },
      },
      elapsedMs: 4000,
      late: false,
    });
    const said = lines.join('\n');
    expect(said).toContain(
      'drop --validate ApexClass:pkg__Tax --validate Flow:pkg__Route from the line and run it again',
    );
    expect(said).not.toContain('untick');
  });

  it('no longer says this tool never deploys once a validation succeeds', () => {
    const lines = describeAnswer('validate-deployment', {
      outcome: 'answered',
      message: {
        id: 'r',
        type: 'compare:validate-deployment:response',
        timestamp: 0,
        payload: { report: { ...VALIDATED } },
      },
      elapsedMs: 4000,
      late: false,
    });
    expect(lines.join('\n')).not.toContain('never deploys');
  });

  it('names the --deploy to drop for what a managed package owns, when --deploy named it', () => {
    const lines = describeAnswer(
      'validate-deployment',
      {
        outcome: 'failed',
        message: {
          id: 'e',
          type: 'compare:error',
          timestamp: 0,
          payload: {
            code: 'MANAGED',
            message: 'A managed package installed ApexClass pkg__Tax in the source.',
            managed: [{ componentType: 'ApexClass', fullName: 'pkg__Tax' }],
          },
        },
        elapsedMs: 4000,
        late: false,
      },
      '--deploy',
    );
    expect(lines.join('\n')).toContain('drop --deploy ApexClass:pkg__Tax from the line');
  });

  it('says a deployment nothing came back from may go on in the target, and where to follow it', () => {
    const lines = describeAnswer('deploy', {
      outcome: 'unanswered',
      elapsedMs: 1_860_000,
      late: true,
    });
    expect(lines.join('\n')).toContain(
      'the deployment may go on in the target, whose Setup › Deployment Status follows it',
    );
  });
});

describe('the exit code of a comparison', () => {
  /** An answer to `type`, settled with `payload`. */
  const answered = (type: string, payload: unknown, outcome: PanelAnswer['outcome'] = 'answered') =>
    ({
      outcome,
      message: { id: 'r', type, timestamp: 0, payload },
      elapsedMs: 10,
      late: false,
    }) as PanelAnswer;
  /** A validation's report, a success unless `over` says otherwise. */
  const report = (over: Partial<DeploymentReport> = {}, counts = {}) => ({
    report: {
      deployId: '0Af000000000001',
      checkOnly: true,
      status: 'Succeeded',
      success: true,
      testLevel: 'NoTestRun',
      runTests: [],
      components: [],
      testFailures: [],
      coverageWarnings: [],
      ...over,
      counts: {
        componentsTotal: 1,
        componentsDeployed: 1,
        componentErrors: 0,
        testsTotal: 0,
        testsCompleted: 0,
        testErrors: 0,
        ...counts,
      },
    },
  });

  it('exits 3 when a validation fails to compile, or its tests fail, where it exited 0 and passed the gate', () => {
    const validate = (payload: unknown) => [
      {
        op: 'validate-deployment' as const,
        answer: answered('compare:validate-deployment:response', payload),
      },
    ];
    expect(compareExitCode(validate(report()))).toBe(0);
    expect(compareExitCode(validate(report({ success: false, status: 'Failed' })))).toBe(3);
    expect(compareExitCode(validate(report({}, { componentErrors: 1 })))).toBe(3);
    expect(compareExitCode(validate(report({}, { testErrors: 2 })))).toBe(3);
    expect(compareExitCode(validate({}))).toBe(3);
  });

  it('exits 1 when a request failed, was refused or was not answered', () => {
    for (const outcome of ['failed', 'refused', 'unanswered'] as const) {
      expect(
        compareExitCode([{ op: 'drift', answer: answered('compare:error', {}, outcome) }]),
      ).toBe(1);
    }
  });

  /** A diff that found no difference, `left` of what both orgs hold not compared, by reason. */
  const alike = (
    left: Partial<CompareResult['content']['notCompared']>,
    readFailures?: string[],
    readFailuresLeftOut?: number,
  ) => [
    {
      op: 'execute' as const,
      answer: answered('compare:execute:response', {
        ...RESULT,
        summary: { ...RESULT.summary, added: 0, removed: 0, modified: 0 },
        content: {
          ...RESULT.content,
          notCompared: { unreadable: 0, read_failed: 0, over_budget: 0, ...left },
          ...(readFailures ? { readFailures } : {}),
          ...(readFailuresLeftOut ? { readFailuresLeftOut } : {}),
        },
      }),
    },
  ];

  it('reads a diff whatever it found, unless --fail-on-drift', () => {
    const diff = [{ op: 'execute' as const, answer: answered('compare:execute:response', RESULT) }];
    expect(compareExitCode(diff)).toBe(0);
    expect(compareExitCode(diff, true)).toBe(3);
    expect(compareExitCode(alike({ unreadable: 1 }), true)).toBe(0);
  });

  it('exits 3 with --fail-on-drift when a diff left what it could read uncompared, over the budget or a read that failed, where it passed on what it never read', () => {
    expect(compareExitCode(alike({ read_failed: 40 }), true)).toBe(3);
    expect(compareExitCode(alike({ over_budget: 3000 }), true)).toBe(3);
    // Managed or hidden code, which no run reads: counted, every run on an
    // org with a managed package would fail.
    expect(compareExitCode(alike({ unreadable: 12 }), true)).toBe(0);
    expect(compareExitCode(alike({ read_failed: 40 }))).toBe(0);
  });

  it('says why the gate failed on what it did not compare, and the way to read it', () => {
    expect(uncomparedGateLine(alike({ read_failed: 40, over_budget: 2 }), true)).toBe(
      '  --fail-on-drift: exit 3, 42 component(s) both orgs hold were not compared (2 over the ' +
        'budget, 40 whose read failed), and the gate does not pass on what it did not read. ' +
        '--read-budget reads more of them; a read that failed may pass on a run again.',
    );
    expect(uncomparedGateLine(alike({ read_failed: 3 }), true)).toBe(
      '  --fail-on-drift: exit 3, 3 component(s) both orgs hold were not compared (0 over the ' +
        'budget, 3 whose read failed), and the gate does not pass on what it did not read. ' +
        'A read that failed may pass on a run again.',
    );
    const refused = alike({ read_failed: 3 }, ['Profile in the target: INSUFFICIENT_ACCESS']);
    expect(uncomparedGateLine(refused, true)).toBe(
      '  --fail-on-drift: exit 3, 3 component(s) both orgs hold were not compared (0 over the ' +
        'budget, 3 whose read failed), and the gate does not pass on what it did not read. ' +
        'The reads failed on Profile in the target: INSUFFICIENT_ACCESS — settle that, then run again.',
    );
    // Five are given of the reasons: the others are counted, never passed over.
    const many = alike({ read_failed: 9 }, ['Profile in the target: INSUFFICIENT_ACCESS'], 2);
    expect(uncomparedGateLine(many, true)).toContain(
      'The reads failed on Profile in the target: INSUFFICIENT_ACCESS; and 2 more reason(s) — ' +
        'settle that, then run again.',
    );
    expect(uncomparedGateLine(alike({ unreadable: 12 }), true)).toBeUndefined();
    expect(uncomparedGateLine(alike({ read_failed: 40 }), false)).toBeUndefined();
  });

  /** A drift answer with `driftCount` settings held differently and `missingCount` one org lacks. */
  const drift = (driftCount: number, missingCount = 0) => [
    {
      op: 'drift' as const,
      answer: answered('compare:drift:response', {
        drift: { items: [], totalChecked: 5, driftCount, matchCount: 5 - driftCount, missingCount },
      }),
    },
  ];

  it('exits 3 on settings the two orgs hold differently with --fail-on-drift and --op drift named, where it exited 0 whatever they held', () => {
    expect(compareExitCode(drift(7), true, true)).toBe(3);
    expect(compareExitCode(drift(0, 1), true, true)).toBe(3);
    expect(compareExitCode(drift(0), true, true)).toBe(0);
    // Sent by default beside a diff, the settings are read and said, not gated.
    expect(compareExitCode(drift(7), true, false)).toBe(0);
    expect(compareExitCode(drift(7))).toBe(0);
  });

  it('counts no drift for the name of the org, which each org has of its own, and says so on its line', () => {
    const settings = (timeZone: string) => {
      const items = [
        {
          setting: 'Organization.Name',
          sourceValue: 'Dev',
          targetValue: 'UAT',
          status: 'drift' as const,
        },
        {
          setting: 'Organization.TimeZoneSidKey',
          sourceValue: 'Europe/Paris',
          targetValue: timeZone,
          status: timeZone === 'Europe/Paris' ? ('match' as const) : ('drift' as const),
        },
      ];
      const driftCount = items.filter((item) => item.status === 'drift').length;
      return answered('compare:drift:response', {
        drift: { items, totalChecked: 2, driftCount, matchCount: 2 - driftCount, missingCount: 0 },
      });
    };
    const gate = (timeZone: string): number =>
      compareExitCode([{ op: 'drift', answer: settings(timeZone) }], true, true);

    expect(gate('Europe/Paris')).toBe(0);
    expect(gate('America/New_York')).toBe(3);
    expect(describeAnswer('drift', settings('Europe/Paris'))).toEqual(
      expect.arrayContaining([
        "  drift          Organization.Name: Dev | UAT (each org's own: --fail-on-drift does not count it)",
        '  match          Organization.TimeZoneSidKey: Europe/Paris | Europe/Paris',
      ]),
    );
  });

  it('refuses --validate=Type:Name, which it dropped, and a misspelt flag', () => {
    const line = ['--source', 'SRC', '--target', 'TGT', '--op', 'drift'];
    expect(refuse(...line, '--validate=ApexClass:A').code).toBe(2);
    expect(refuse(...line, '--all-type').code).toBe(2);
    expect(refuse(...line).code).toBeUndefined();
  });

  it('keeps its store in the folder SANDFORGE_JOURNAL_DIR names, where it was a shared temp folder', () => {
    const args = parseArgs(argv('--source', 'SRC', '--target', 'TGT', '--op', 'drift'));
    expect(args.storeDir).toBe(join(String(process.env['SANDFORGE_JOURNAL_DIR']), 'compare'));
    expect(
      parseArgs(argv('--source', 'SRC', '--target', 'TGT', '--op', 'drift', '--store', 'mine'))
        .storeDir,
    ).toBe('mine');
  });
});
