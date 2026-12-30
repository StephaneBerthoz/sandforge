import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import type {
  BaseMessage,
  SalesforceOrg,
  SeedExecutionResult,
  SeedAutomationPreview,
  SeedScenarioPreparation,
} from '@sandforge/shared';
import { RETAIL_ORDERS_PACK } from '@sandforge/shared';
import i18n from '../../../i18n';
import en from '../../../i18n/locales/en.json';
import es from '../../../i18n/locales/es.json';

const mockPostMessage = vi.fn();
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};
vi.mock('../../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import { keyboardOn, pressFromTheKeyboard } from '../../../test/keyboardFocus';
import { ScenarioFlow } from './ScenarioFlow';
import { useOrgStore } from '../../../stores/useOrgStore';
import { useRunDeletionStore } from '../../../stores/useRunDeletionStore';

function sent(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
  return mockPostMessage.mock.calls
    .map(
      (call) =>
        (call[0] as { payload: BaseMessage & { payload: Record<string, unknown> } }).payload,
    )
    .filter((message) => message.type === type);
}

function answer(requestType: string, type: string, payload: unknown): void {
  const request = sent(requestType).pop();
  if (!request) throw new Error(`no '${requestType}' was sent`);
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `resp-${Math.random()}`,
          type,
          timestamp: Date.now(),
          correlationId: request.id,
          payload,
        },
      }),
    );
  });
}

const DEV = {
  id: 'org-dev',
  alias: 'DEV-SCRATCH',
  username: 'dev@example.com',
  orgType: 'Scratch',
  status: 'connected',
} as unknown as SalesforceOrg;

const PREPARATION: SeedScenarioPreparation = {
  options: { seed: 1, caseStatus: { open: 'Received', closed: 'Resolved' } },
  objects: [
    { objectApiName: 'Account', recordCount: 10 },
    { objectApiName: 'Contact', recordCount: 10 },
    { objectApiName: 'Case', recordCount: 30 },
    { objectApiName: 'CaseComment', recordCount: 58 },
    { objectApiName: 'Knowledge__kav', recordCount: 6, optional: true },
  ],
  tests: 14,
  caseStatusFrom: { from: 'org' },
  knowledge: {
    available: false,
    why: 'absent',
    reason: 'Salesforce Knowledge is not turned on in it',
  },
};

/** An org that runs nothing as the records are created. */
const NOTHING_RUNS: SeedAutomationPreview = {
  org: 'dev',
  objectsRead: [],
  objects: [],
  emailsPerRecord: [],
  alertsAsSingle: false,
  bypasses: [],
  bypassesHeld: [],
  unread: [],
  blinded: false,
  conditionsNotRead: 0,
};

function result(
  companion: NonNullable<SeedExecutionResult['scenario']>['companion'],
): SeedExecutionResult {
  return {
    templateId: 'scenario-retail-orders',
    operationId: 'run-1',
    status: 'success',
    objectResults: [
      {
        objectApiName: 'Account',
        recordsCreated: 10,
        recordsFailed: 0,
        createdIds: [],
        errors: [],
      },
      {
        objectApiName: 'Knowledge__kav',
        recordsCreated: 0,
        recordsFailed: 0,
        createdIds: [],
        errors: ['Skipped: Knowledge__kav: Salesforce Knowledge is not turned on in it.'],
        optional: true,
      },
    ],
    totalRecordsCreated: 10,
    totalRecordsFailed: 0,
    duration: 1,
    timestamp: '2026-10-28T00:00:00.000Z',
    // As the host answers an org without Knowledge: no article, none published.
    knowledge: {
      skipped: 'Skipped: Knowledge__kav: Salesforce Knowledge is not turned on in it.',
    },
    scenario: {
      packId: 'retail-orders',
      packName: RETAIL_ORDERS_PACK.name,
      tests: 14,
      openCasesWritten: 10,
      openCases: 10,
      companion,
    },
  };
}

/** The pack prepared for an org whose Knowledge base was turned on afresh: Summary alone. */
const PREPARATION_WITH_KNOWLEDGE: SeedScenarioPreparation = {
  ...PREPARATION,
  options: { ...PREPARATION.options, articleBodyField: 'Summary', articleBodyLength: 1000 },
  knowledge: { available: true, bodyFields: ['Summary'] },
};

/** A run in that org: every article written, one the org would not publish. */
function resultWithKnowledge(): SeedExecutionResult {
  const base = result({ kind: 'kept' });
  return {
    ...base,
    status: 'partial',
    objectResults: [
      base.objectResults[0],
      {
        objectApiName: 'Knowledge__kav',
        recordsCreated: 6,
        recordsFailed: 0,
        createdIds: [],
        errors: [],
        optional: true,
      },
    ],
    knowledge: {
      publish: {
        asked: 6,
        done: 5,
        notDone: [
          {
            key: 'retail-orders-article-refund',
            reason:
              'Left a draft: INSUFFICIENT_ACCESS: You do not have the permission to publish articles.',
          },
        ],
      },
      links: { asked: 20, done: 20, notDone: [] },
    },
  };
}

describe('ScenarioFlow — a scenario from its review to its test file', () => {
  beforeEach(() => {
    mockPostMessage.mockClear();
    useOrgStore.setState({ orgs: [DEV], selectedOrgId: 'org-dev' });
    useRunDeletionStore.setState({ byRun: {} });
  });

  it('reads the org before the run, says what it writes there, seeds it with what it read, and offers the test file', async () => {
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    expect(sent('seed:scenario:prepare')).toEqual([]);

    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    expect(sent('seed:scenario:prepare')[0]?.payload).toEqual({
      orgId: 'org-dev',
      pack: RETAIL_ORDERS_PACK,
      seed: 1,
    });
    expect((screen.getByTestId('btn-scenario-start') as HTMLButtonElement).disabled).toBe(true);
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });

    expect(screen.getByTestId('scenario-plan').textContent).toContain('14 tests for the agent.');
    expect(screen.getByTestId('scenario-statuses').textContent).toBe(
      "Open cases are written as Received and closed ones as Resolved: the org's own statuses.",
    );
    expect(screen.getByTestId('scenario-knowledge-absent').textContent).toContain(
      'the agent will have no article to cite',
    );
    // How to turn it on, which it did not say.
    expect(screen.getByTestId('scenario-knowledge-absent').textContent).toContain(
      'tick Knowledge User on your user (Setup > Users), then enable Knowledge in Setup > ' +
        'Knowledge Settings: Salesforce does not let it be turned off again.',
    );
    expect(sent('seed:scenario:execute')).toEqual([]);

    fireEvent.click(screen.getByTestId('btn-scenario-start'));
    expect(sent('seed:scenario:execute')[0]?.payload).toEqual({
      orgId: 'org-dev',
      pack: RETAIL_ORDERS_PACK,
      options: PREPARATION.options,
    });
    answer('seed:scenario:execute', 'seed:execute:response', result({ kind: 'kept' }));

    expect(screen.getByTestId('scenario-results-tests').textContent).toContain(
      'Open cases the tests are about that were written: 10 of 10.',
    );
    // The articles' card says why they were skipped: nothing more is said of them.
    expect(screen.queryByTestId('scenario-results-knowledge')).toBeNull();
    // The org's agents are read for the test file, which the run did not write.
    expect(sent('seed:scenario:agents')[0]?.payload).toEqual({ orgId: 'org-dev' });
    // What it wrote is verified from here, as from the wizard's results.
    const verify = await screen.findByTestId('scenario-result-verify');
    fireEvent.click(within(verify).getByTestId('seed-verify-run'));
    expect(sent('seed:verify')[0]?.payload).toEqual({ runId: 'run-1' });
  });

  /** The page once the scenario ran in an org whose Knowledge its user may not write to. */
  const ranWithoutArticles = (): string => {
    const why =
      'Skipped: the user this seed runs as may not create Knowledge__kav records (an article ' +
      'needs the Knowledge User box ticked on the user, in Setup > Users, and Create on ' +
      'Knowledge in a permission set).';
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', {
      preparation: {
        ...PREPARATION,
        knowledge: { available: false, why: 'notCreateable', reason: 'may not create them' },
      },
    });
    return why;
  };

  it('tells before the run an org without Knowledge from one whose user may not write an article, each with its way out', () => {
    ranWithoutArticles();

    const said = screen.getByTestId('scenario-knowledge-not-createable').textContent;
    expect(said).toContain('This org has Knowledge, and your user may not create an article in it');
    expect(said).toContain(
      'tick Knowledge User on your user (Setup > Users) and give it Create on Knowledge in a ' +
        'permission set, then open this step again.',
    );
    expect(screen.queryByTestId('scenario-knowledge-absent')).toBeNull();
    expect(screen.queryByText(/not turned on/)).toBeNull();
  });

  it('counts the articles it skipped as the review did, and says why in the reader’s language', async () => {
    const why = ranWithoutArticles();
    fireEvent.click(screen.getByTestId('btn-scenario-start'));
    const base = result({ kind: 'kept' });
    answer('seed:scenario:execute', 'seed:execute:response', {
      ...base,
      objectResults: [
        base.objectResults[0],
        {
          objectApiName: 'Knowledge__kav',
          recordsCreated: 0,
          recordsFailed: 0,
          createdIds: [],
          errors: [why],
          skipped: [{ reason: why, records: 6 }],
          optional: true,
        },
      ],
      knowledge: { skipped: why },
    });

    const said = (): string | null =>
      screen.getByTestId('scenario-result-skipped-Knowledge__kav-0').textContent;
    await waitFor(() =>
      expect(said()).toBe(
        '6 × Skipped: the user this seed runs as may not create Knowledge__kav records. An ' +
          'article needs the Knowledge User box ticked on the user, in Setup > Users, and Create ' +
          'on Knowledge in a permission set.',
      ),
    );
    expect(screen.queryByText(/^1 ×/)).toBeNull();
    i18n.addResourceBundle('es', 'translation', es, true, true);
    await act(async () => {
      await i18n.changeLanguage('es');
    });
    expect(said()).toMatch(
      /^6 × Omitido: el usuario de esta ejecución no puede crear registros Knowledge__kav/,
    );
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says of a run deleted from this very page that its records are gone, and offers nothing of them', async () => {
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });
    fireEvent.click(screen.getByTestId('btn-scenario-start'));
    answer('seed:scenario:execute', 'seed:execute:response', result({ kind: 'kept' }));
    await screen.findByTestId('scenario-result-verify');
    answer('seed:scenario:agents', 'seed:scenario:agents:response', {
      orgId: 'org-dev',
      agents: { kind: 'no-agent', reason: 'none', message: 'none' },
      project: { kind: 'dx', dir: '/ws' },
    });
    expect(screen.getByTestId('scenario-tests-no-agent').textContent).not.toContain('records');
    const kept = {
      runId: 'run-1',
      targetOrgId: 'org-dev',
      startedAt: '2026-10-28T00:00:00.000Z',
      created: 10,
      left: [{ objectApiName: 'Account', count: 10 }],
    };
    await waitFor(() => expect(sent('seed:removal:info')).not.toEqual([]));
    answer('seed:removal:info', 'seed:removal:info:response', { info: kept });
    expect(screen.queryByTestId('scenario-result-deleted')).toBeNull();

    const removed = {
      removedAt: '2026-10-28T01:00:00.000Z',
      deleted: 4,
      alreadyGone: 0,
      kept: 0,
      refused: 0,
    };
    // Cancelled part way: what is left stays offered, and the tests are warned of.
    act(() =>
      useRunDeletionStore
        .getState()
        .note('run-1', { at: removed.removedAt, whole: false, callSettled: true }),
    );
    expect(screen.getByTestId('scenario-result-deleted').textContent).toContain('Part of');
    expect(screen.getByTestId('scenario-tests-stale-part').textContent).toContain(
      'a test may name a case that is gone',
    );
    expect(screen.getByTestId('scenario-result-verify')).toBeTruthy();

    act(() => useRunDeletionStore.getState().note('run-1', { at: removed.removedAt, whole: true }));
    expect(screen.getByTestId('scenario-result-deleted').textContent).toContain(
      'The records this run created were deleted on',
    );
    expect(screen.getByTestId('scenario-tests-stale')).toBeTruthy();
    expect(screen.queryByTestId('scenario-tests-no-agent')).toBeNull();
    expect(screen.queryByTestId('scenario-results-open-cases')).toBeNull();
    expect(screen.queryByTestId('scenario-result-verify')).toBeNull();
    expect(screen.queryByText(/records this run wrote stay|were written\.$/)).toBeNull();
  });

  it('says on the card of a role object what it linked to the roles the platform wrote, as the Seed results do', () => {
    // The card said it in its badge alone.
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });
    fireEvent.click(screen.getByTestId('btn-scenario-start'));
    const base = result({ kind: 'kept' });
    answer('seed:scenario:execute', 'seed:execute:response', {
      ...base,
      objectResults: [
        ...base.objectResults,
        {
          objectApiName: 'OpportunityContactRole',
          recordsCreated: 0,
          recordsFailed: 0,
          createdIds: [],
          errors: [],
          writtenByThePlatform: { records: 1, given: 1 },
        },
      ],
    });

    expect(
      screen.getByTestId('scenario-result-written-by-the-platform-OpportunityContactRole')
        .textContent,
    ).toBe(
      '1 contact role linked to the one the platform wrote with its opportunity, for the contact ' +
        'it went in with, not written; given the fields generated for it: 1.',
    );
  });

  it('says on the card of an object what a limit cost it, in the page’s language', async () => {
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });
    fireEvent.click(screen.getByTestId('btn-scenario-start'));
    const base = result({ kind: 'kept' });
    answer('seed:scenario:execute', 'seed:execute:response', {
      ...base,
      objectResults: [
        {
          ...base.objectResults[0],
          limitCost: {
            automation: 'Ledger_Trigger',
            limit: 'Too many SOQL queries',
            from: 10,
            size: 5,
            extraCalls: 2,
            refusedAlone: 0,
            notTried: 0,
            allowed: 500,
          },
        },
      ],
    });

    const said = () => screen.getByTestId('scenario-result-notes-Account-limit').textContent;
    expect(said()).toContain('sent them again 5 at a time, which took 2 more API requests');
    i18n.addResourceBundle('es', 'translation', es, true, true);
    await act(async () => {
      await i18n.changeLanguage('es');
    });
    expect(said()).toContain('Ledger_Trigger');
    expect(said()).not.toContain('API requests');
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says a scenario its own file stopped stopped, and why, on the screen and out loud, never cancelled', () => {
    const why =
      "The run's file could not take the line of a call of Contact (ENOSPC: no space left on " +
      'device, write): the call was not sent, nor any after it, and the run stopped there.';
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });
    fireEvent.click(screen.getByTestId('btn-scenario-start'));
    const base = result({ kind: 'kept' });
    answer('seed:scenario:execute', 'seed:execute:response', {
      ...base,
      status: 'partial',
      cancelled: true,
      stoppedByFile: why,
      objectResults: [
        base.objectResults[0],
        {
          objectApiName: 'Contact',
          recordsCreated: 0,
          recordsFailed: 0,
          createdIds: [],
          errors: [why],
        },
      ],
    });

    const spoken = screen.getByTestId('scenario-result-status').textContent;
    expect(spoken).toMatch(/^Stopped after creating \d+ of \d+ records in /);
    expect(spoken).toContain('Free some disk space, or restore the right to write there.');
    const summary = screen.getByTestId('scenario-result-summary').textContent;
    expect(summary).toContain('Stopped');
    expect(summary).not.toContain('Cancelled');
    expect(screen.getByTestId('scenario-result-stopped-by-file').textContent).toContain('ENOSPC');
    // Said once, for the run: no record of the object was refused for it.
    expect(screen.getAllByText(/^The call of Contact was not sent/)).toHaveLength(1);
    expect(screen.queryByText(why)).toBeNull();
  });

  it('says before the run that the bodies go to Summary and the articles are published and linked, then what was, and the article left a draft in the org’s words', () => {
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', {
      preparation: PREPARATION_WITH_KNOWLEDGE,
    });

    expect(screen.getByTestId('scenario-knowledge-body').textContent).toBe(
      "This org's Knowledge has no other field for an article body: each body goes to Summary, " +
        'within its 1,000 characters, every fact kept.',
    );
    expect(screen.getByTestId('scenario-knowledge-publication').textContent).toBe(
      'Once every record is written, the articles are published and each closed case is linked ' +
        "to the article that answers it: an agent's data library indexes published articles alone.",
    );
    expect(screen.queryByText(/drafts/)).toBeNull();

    fireEvent.click(screen.getByTestId('btn-scenario-start'));
    expect(sent('seed:scenario:execute')[0]?.payload).toMatchObject({
      options: { articleBodyField: 'Summary', articleBodyLength: 1000 },
    });
    answer('seed:scenario:execute', 'seed:execute:response', resultWithKnowledge());

    expect(screen.getByTestId('scenario-knowledge-published').textContent).toBe(
      'Articles published: 5 of 6' +
        'retail-orders-article-refund: Left a draft: INSUFFICIENT_ACCESS: You do not have the ' +
        'permission to publish articles.',
    );
    expect(screen.getByTestId('scenario-knowledge-linked').textContent).toBe(
      'Closed cases linked to the article that answers them: 20 of 20',
    );
    expect(screen.getByTestId('scenario-knowledge-drafts-left')).toBeTruthy();
  });

  it('asks what the org runs for a run that publishes its articles, the mute it offers planned as the run plans its own', () => {
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });

    expect(sent('seed:automation').map((m) => m.payload)).toEqual([
      {
        orgId: 'org-dev',
        objects: ['Account', 'Contact', 'Case', 'CaseComment', 'Knowledge__kav'],
        publishes: true,
      },
    ]);
  });

  it('names on the confirmation the org’s rules that may refuse the emails its rows give', () => {
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', {
      preparation: {
        ...PREPARATION,
        objects: PREPARATION.objects.map((object) => ({
          ...object,
          fields: object.objectApiName === 'Contact' ? ['LastName', 'Email'] : ['Name'],
        })),
      },
    });
    const rule = { name: 'Email_Format', message: 'Give a real address.', reads: ['Email'] };
    answer('seed:automation', 'seed:automation:response', {
      orgId: 'org-dev',
      objects: PREPARATION.objects.map(({ objectApiName }) => objectApiName),
      preview: {
        ...NOTHING_RUNS,
        contactPointRules: {
          rules: [
            { ...rule, objectApiName: 'Contact' },
            { ...rule, objectApiName: 'Account' },
          ],
        },
      },
    });

    expect(screen.getByTestId('seed-contact-rule-Contact-Email_Format').textContent).toContain(
      'Reads Email, which the run writes unreachable',
    );
    expect(screen.queryByTestId('seed-contact-rule-Account-Email_Format')).toBeNull();
  });

  it('offers both boxes on the confirmation, sends them, and names the checkpoint in the results', () => {
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });

    const toggle = screen.getByTestId('scenario-checkpoint-first-toggle') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByTestId('btn-scenario-start'));
    expect(sent('seed:scenario:execute')[0]?.payload).toMatchObject({ checkpointFirst: {} });

    answer('seed:scenario:execute', 'seed:execute:response', {
      ...result({ kind: 'kept' }),
      checkpoint: {
        state: 'taken',
        checkpointId: 'ck-20261028-000000-a1b2',
        name: 'Before Seed run 2026-10-28 00:00 UTC',
        takenAt: '2026-10-28T00:00:00.000Z',
        expiresAt: '2026-11-04T00:00:00.000Z',
        objects: ['Account'],
        records: 38,
        bytes: 2_200_000,
        requests: 68,
        added: [],
        notHeld: [{ objectApiName: 'Knowledge__kav', reason: 'Article versions are never held.' }],
      },
    });
    expect(screen.getByTestId('scenario-result-checkpoint-not-held').textContent).toContain(
      'Knowledge__kav',
    );
    expect(screen.getByTestId('scenario-result-checkpoint-action').textContent).toBe(
      'Rewind to before this run…',
    );
  });

  it('keeps the keyboard on the run, then on its result, or on why it was refused', () => {
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    pressFromTheKeyboard(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });
    pressFromTheKeyboard(screen.getByTestId('btn-scenario-start'));
    const run = screen.getByRole('group', { name: 'Seeding data...' });
    expect(run.contains(document.activeElement)).toBe(true);
    answer('seed:scenario:execute', 'seed:error', {
      message: 'Refused.',
      code: 'CHECKPOINT_REFUSED',
      checkpointRefusal: 'DISK',
    });
    expect(keyboardOn()).toBe('scenario-error');

    pressFromTheKeyboard(screen.getByTestId('btn-scenario-back-to-confirm'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });
    pressFromTheKeyboard(screen.getByTestId('btn-scenario-start'));
    answer('seed:scenario:execute', 'seed:execute:response', result({ kind: 'kept' }));
    expect(keyboardOn()).toBe('scenario-result-summary');
  });

  it('goes back from a refusal to the confirmation, where the box it names is still ticked', () => {
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });
    fireEvent.click(screen.getByTestId('scenario-checkpoint-first-toggle'));
    fireEvent.click(screen.getByTestId('btn-scenario-start'));
    answer('seed:scenario:execute', 'seed:error', {
      message: 'Refused.',
      code: 'CHECKPOINT_REFUSED',
      checkpointRefusal: 'DISK',
    });

    expect(screen.getByTestId('scenario-error').textContent).toContain(
      "This machine's disk has too little room for it.",
    );
    fireEvent.click(screen.getByTestId('btn-scenario-back-to-confirm'));
    // The org is read again for the run, as for every confirmation.
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });
    expect(
      (screen.getByTestId('scenario-checkpoint-first-toggle') as HTMLInputElement).checked,
    ).toBe(true);
  });

  it('shows under the error of a run that failed once it had written what it created, and its removal', () => {
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });
    fireEvent.click(screen.getByTestId('btn-scenario-start'));
    answer('seed:scenario:execute', 'seed:error', {
      message: 'INVALID_SESSION_ID: Session expired or invalid',
      code: 'HANDLER_ERROR',
      runId: 'run-1',
    });

    expect(screen.getByTestId('scenario-error').textContent).toContain('INVALID_SESSION_ID');
    expect(sent('seed:removal:info').map(({ payload }) => payload)).toEqual([{ runId: 'run-1' }]);
    answer('seed:removal:info', 'seed:removal:info:response', {
      info: {
        runId: 'run-1',
        targetOrgId: 'org-gone',
        startedAt: '2026-10-21T10:00:00.000Z',
        endedAt: '2026-10-21T10:01:00.000Z',
        created: 2,
        left: [{ objectApiName: 'Account', count: 2 }],
      },
    });
    expect(screen.getByTestId('seed-removal-created').textContent).toContain('2 records created');
    expect(screen.getByTestId('seed-removal-remove')).toBeDefined();
  });

  it('says no test file can be written from a run that wrote no open case', () => {
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });
    fireEvent.click(screen.getByTestId('btn-scenario-start'));
    answer('seed:scenario:execute', 'seed:execute:response', result({ kind: 'none' }));

    expect(screen.getByTestId('scenario-results-no-file').textContent).toBe(
      "No open case was written: no test file can be written from this run. Delete this seed's " +
        'records, then seed the scenario again.',
    );
    expect(sent('seed:scenario:agents')).toEqual([]);
  });

  it('says why no test file can be written from a run not kept, in the language of the page', async () => {
    i18n.addResourceBundle('es', 'translation', es, true, true);
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });
    fireEvent.click(screen.getByTestId('btn-scenario-start'));
    const message = 'The runs are not kept in this window.';
    answer('seed:scenario:execute', 'seed:execute:response', result({ kind: 'failed', message }));
    try {
      await act(() => i18n.changeLanguage('es'));
      const line = await screen.findByText(/\(las ejecuciones no se conservan en esta ventana\)/);
      expect(line.textContent).not.toContain(message);
    } finally {
      await act(() => i18n.changeLanguage('en'));
    }
  });

  it('seeds a drafted pack only once it is saved in the workspace', () => {
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'draft' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    const next = screen.getByTestId('btn-scenario-continue') as HTMLButtonElement;
    expect(next.disabled).toBe(true);

    fireEvent.click(screen.getByTestId('btn-scenario-save'));
    expect(sent('seed:scenario:save')[0]?.payload).toEqual({ pack: RETAIL_ORDERS_PACK });
    answer('seed:scenario:save', 'seed:scenario:save:response', {
      outcome: {
        kind: 'saved',
        path: '/ws/retail-orders.sandforge-scenario.json',
        relativePath: 'retail-orders.sandforge-scenario.json',
      },
    });

    expect(next.disabled).toBe(false);
    expect(screen.getByTestId('scenario-review').textContent).toContain(
      'From retail-orders.sandforge-scenario.json',
    );
  });

  it('names every issue of a pack the org cannot take, and starts nothing', () => {
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', {
      issues: ['options.articleBodyField: Title is not a field of Knowledge__kav'],
    });

    expect(screen.getByTestId('scenario-issues').textContent).toContain('options.articleBodyField');
    expect((screen.getByTestId('btn-scenario-start') as HTMLButtonElement).disabled).toBe(true);
  });

  it('names the number its draws start from Variant, says when to change it, and prepares the run with it', () => {
    // Labelled "Seed" under "Seed Retail orders", it read as the module, and
    // nothing said to change it before a second run in the same org.
    render(
      <ScenarioFlow
        picked={{ pack: RETAIL_ORDERS_PACK, source: { kind: 'built-in' } }}
        orgs={[DEV]}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('btn-scenario-continue'));
    answer('seed:scenario:prepare', 'seed:scenario:prepare:response', { preparation: PREPARATION });

    const variant = screen.getByLabelText(en.seed.scenario.confirm.variant);
    expect(variant).toBe(screen.getByTestId('scenario-seed'));
    expect(screen.queryByLabelText('Seed')).toBeNull();
    const hint = document.getElementById(variant.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toBe(en.seed.scenario.confirm.variantHint);
    expect(screen.getByTestId('scenario-plan').textContent).toContain(
      'Checked before writing: Production Guard, storage, automation and emails, duplicate rules.',
    );

    fireEvent.change(variant, { target: { value: '2' } });
    expect(sent('seed:scenario:prepare').pop()?.payload).toMatchObject({ seed: 2 });
  });
});
