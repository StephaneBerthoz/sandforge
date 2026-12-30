import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '../../i18n';
import { OrgSafetyTier } from '@sandforge/shared';
import type { SalesforceOrg, SeedTemplate } from '@sandforge/shared';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { useSeedWizardStore } from '../../stores/useSeedWizardStore';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { SeedGenerateFlow } from './SeedGenerateFlow';

/*
 * The wizard on its real hooks and steps, only the extension faked: what a
 * run sends, and what the page says of it, over several runs.
 */

interface Posted {
  id: string;
  type: string;
  payload: Record<string, unknown>;
}

const page = vi.hoisted(() => ({
  posted: [] as unknown[],
  /** What the panel kept from an earlier visit. */
  kept: undefined as Record<string, unknown> | undefined,
}));
const vscodeApi = {
  postMessage: (message: { payload?: { type?: string } }) => {
    // A request goes in the envelope of the bridge, its own message inside.
    page.posted.push(message.payload?.type ? message.payload : message);
  },
  getState: () => page.kept,
  setState: () => undefined,
};
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => vscodeApi,
  getVscodeApi: () => vscodeApi,
}));

function sent(type: string): Posted[] {
  return (page.posted as Posted[]).filter((message) => message.type === type);
}

/** The extension's answer to a request of this type, the last one unless said. */
async function answer(
  type: string,
  payload: unknown,
  at = -1,
  as = `${type}:response`,
): Promise<void> {
  const last = sent(type).at(at);
  if (!last) throw new Error(`no ${type} was sent`);
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `answer-${last.id}`,
          type: as,
          correlationId: last.id,
          timestamp: 1,
          payload,
        },
      }),
    );
  });
}

function org(id: string, alias: string): SalesforceOrg {
  return {
    id,
    alias,
    username: `user@${alias}.test`,
    instanceUrl: `https://${alias}.example.com`,
    orgId: '00D000000000001',
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#0070d2', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '59.0', edition: 'Developer Edition' },
    status: 'connected',
    lastConnected: '2024-01-01T00:00:00Z',
    tags: [],
  };
}

function field(fieldApiName: string, required = false): Record<string, unknown> {
  return {
    fieldApiName,
    label: fieldApiName,
    type: 'string',
    required,
    picklistValues: [],
    referenceTo: [],
    length: 80,
  };
}

const ACCOUNT = {
  objectApiName: 'Account',
  objectLabel: 'Account',
  fields: [field('Name', true)],
};

function runResult(created: number): Record<string, unknown> {
  return {
    templateId: 'tpl-1',
    operationId: 'op-1',
    status: 'success',
    totalRecordsCreated: created,
    totalRecordsFailed: 0,
    duration: 1000,
    timestamp: '2026-12-01T00:00:00.000Z',
    objectResults: [
      {
        objectApiName: 'Account',
        recordsCreated: created,
        recordsFailed: 0,
        createdIds: [],
        errors: [],
      },
    ],
  };
}

/** Next, once the step lets it be pressed. */
async function next(): Promise<void> {
  await waitFor(() =>
    expect(screen.getByTestId('seed-wizard-next').getAttribute('aria-disabled')).not.toBe('true'),
  );
  await act(async () => {
    fireEvent.click(screen.getByTestId('seed-wizard-next'));
  });
}

/** From the first step to Run, below five objects: Fields is passed over. */
async function toRun(): Promise<void> {
  await next();
  await waitFor(() =>
    expect(screen.getByTestId('seed-step-execute').getAttribute('aria-current')).toBe('step'),
  );
  await next();
  await waitFor(() =>
    expect(screen.getByTestId('seed-step-results').getAttribute('aria-current')).toBe('step'),
  );
}

/** A first run of 100 accounts, started and answered. */
async function firstRun(options: { checkpointFirst?: boolean } = {}): Promise<void> {
  render(
    <SeedGenerateFlow
      active
      onBack={vi.fn()}
      start={{ orgId: 'org-1', objects: ['Account'], ownObjects: [] }}
    />,
  );
  await next();
  await waitFor(() => expect(sent('seed:describe-object')).toHaveLength(1));
  await answer('seed:describe-object', ACCOUNT);
  if (options.checkpointFirst) {
    fireEvent.click(await screen.findByRole('checkbox', { name: /checkpoint/i }));
  }
  await next();
  fireEvent.click(await screen.findByTestId('seed-wizard-finish'));
  await waitFor(() => expect(sent('seed:execute')).toHaveLength(1));
  await answer('seed:execute', runResult(100));
  await screen.findByTestId('btn-seed-again');
}

describe('SeedGenerateFlow, one run after another', () => {
  beforeEach(() => {
    page.posted.length = 0;
    useOrgStore.setState({
      orgs: [org('org-1', 'deva'), org('org-2', 'devb')],
      selectedOrgId: null,
    });
  });

  it('keeps the keyboard on the progress of the run, then on the sentence that says how it ended', async () => {
    // Start seeding goes as the run starts: the focus fell to the page, and
    // stayed there once the run had ended.
    render(
      <SeedGenerateFlow
        active
        onBack={vi.fn()}
        start={{ orgId: 'org-1', objects: ['Account'], ownObjects: [] }}
      />,
    );
    await next();
    await waitFor(() => expect(sent('seed:describe-object')).toHaveLength(1));
    await answer('seed:describe-object', ACCOUNT);
    await next();
    pressFromTheKeyboard(await screen.findByTestId('seed-wizard-finish'));
    await waitFor(() => expect(sent('seed:execute')).toHaveLength(1));
    expect(keyboardOn()).toBe('seed-run-progress');
    await answer('seed:execute', runResult(100));
    expect(keyboardOn()).toBe('seed-result-sentence');
  });

  it('starts a second run after Seed again, and says nothing of the first one on its way there', async () => {
    // The first run's result stood on the last step, with no button to start
    // the second: "Seed complete" for a run that had never been sent.
    await firstRun();

    fireEvent.click(screen.getByTestId('btn-seed-again'));
    await screen.findByTestId('seed-wizard-next');
    await toRun();

    expect(screen.queryByTestId('btn-seed-again')).toBeNull();
    fireEvent.click(await screen.findByTestId('seed-wizard-finish'));
    await waitFor(() => expect(sent('seed:execute')).toHaveLength(2));
    await answer('seed:execute', runResult(7));
    expect((await screen.findByTestId('seed-step-content')).textContent).toContain('7');
    expect(screen.getByTestId('btn-seed-again')).toBeDefined();
  });

  it('shows under the error of a run that failed once it had written what it created, until the next run', async () => {
    render(
      <SeedGenerateFlow
        active
        onBack={vi.fn()}
        start={{ orgId: 'org-1', objects: ['Account'], ownObjects: [] }}
      />,
    );
    await next();
    await waitFor(() => expect(sent('seed:describe-object')).toHaveLength(1));
    await answer('seed:describe-object', ACCOUNT);
    await next();
    fireEvent.click(await screen.findByTestId('seed-wizard-finish'));
    await waitFor(() => expect(sent('seed:execute')).toHaveLength(1));
    await answer(
      'seed:execute',
      { message: 'INVALID_SESSION_ID: Session expired', code: 'HANDLER_ERROR', runId: 'run-1' },
      -1,
      'seed:error',
    );

    await waitFor(() => expect(sent('seed:removal:info')).toHaveLength(1));
    expect(sent('seed:removal:info')[0].payload).toEqual({ runId: 'run-1' });
    await answer('seed:removal:info', {
      info: {
        runId: 'run-1',
        targetOrgId: 'org-1',
        startedAt: '2026-10-21T10:00:00.000Z',
        endedAt: '2026-10-21T10:01:00.000Z',
        created: 60,
        left: [{ objectApiName: 'Account', count: 60 }],
      },
    });
    expect(screen.getByTestId('seed-removal-created').textContent).toBe(
      '60 records created in deva',
    );

    fireEvent.click(await screen.findByTestId('seed-wizard-finish'));
    await waitFor(() => expect(sent('seed:execute')).toHaveLength(2));
    expect(screen.queryByTestId('seed-removal-created')).toBeNull();
  });

  it('starts a second run when the steps are gone back to from the results', async () => {
    await firstRun();

    fireEvent.click(screen.getByTestId('seed-step-execute'));
    await next();

    expect(await screen.findByTestId('seed-wizard-finish')).toBeDefined();
    expect(screen.queryByTestId('btn-seed-again')).toBeNull();
  });

  it('takes a checkpoint before a second run only when it is asked again', async () => {
    await firstRun({ checkpointFirst: true });
    expect(sent('seed:execute')[0].payload).toHaveProperty('checkpointFirst');

    fireEvent.click(screen.getByTestId('btn-seed-again'));
    await screen.findByTestId('seed-wizard-next');
    await toRun();
    fireEvent.click(await screen.findByTestId('seed-wizard-finish'));

    await waitFor(() => expect(sent('seed:execute')).toHaveLength(2));
    const second = sent('seed:execute')[1].payload;
    expect(second).not.toHaveProperty('checkpointFirst');
    expect((second['template'] as SeedTemplate).objects[0].recordCount).toBe(100);
  });
});

describe('SeedGenerateFlow, another org chosen on the way back', () => {
  beforeEach(() => {
    page.posted.length = 0;
    useNotificationStore.setState({ notifications: [] });
    useOrgStore.setState({
      orgs: [org('org-1', 'deva'), org('org-2', 'devb')],
      selectedOrgId: null,
    });
  });

  const describedWith = (name: string): Record<string, unknown> => ({
    ...ACCOUNT,
    fields: [field('Name', true), field(name)],
    recordTypes: [],
  });

  /** The wizard on org-1 past its first step, its describe asked. */
  async function onOptions(): Promise<void> {
    render(
      <SeedGenerateFlow
        active
        onBack={vi.fn()}
        start={{ orgId: 'org-1', objects: ['Account'], ownObjects: [] }}
      />,
    );
    await next();
    await waitFor(() => expect(sent('seed:describe-object')).toHaveLength(1));
  }

  /** Back to the first step, org-2 chosen there, then on to the options again. */
  async function toOrg2(): Promise<void> {
    fireEvent.click(screen.getByTestId('seed-step-select'));
    fireEvent.change(await screen.findByTestId('org-selector'), { target: { value: 'org-2' } });
    await next();
    await waitFor(() =>
      expect(sent('seed:describe-object').at(-1)?.payload).toEqual({
        orgId: 'org-2',
        objectApiName: 'Account',
      }),
    );
  }

  /** What the run sends for Account: its fields, and the org it writes to. */
  async function runSent(): Promise<{ orgId: unknown; fields: string[]; relations: unknown }> {
    await next();
    fireEvent.click(await screen.findByTestId('seed-wizard-finish'));
    await waitFor(() => expect(sent('seed:execute')).toHaveLength(1));
    const { orgId, template } = sent('seed:execute')[0].payload;
    const { objects, relations } = template as SeedTemplate;
    return { orgId, relations, fields: objects[0].fieldRules.map((rule) => rule.fieldApiName) };
  }

  it('describes the objects again on that org, and writes its fields', async () => {
    // The first org's fields went to the second: one it lacks, and none of its own.
    await onOptions();
    await answer('seed:describe-object', describedWith('OnlyInA__c'));
    await toOrg2();
    await answer('seed:describe-object', describedWith('OnlyInB__c'));

    expect(await runSent()).toEqual({ orgId: 'org-2', fields: ['Name', 'OnlyInB__c'] });
    // Nothing had been set on the first org: there is nothing to say.
    expect(useNotificationStore.getState().notifications).toEqual([]);
  });

  it('takes no answer of the first org that comes once the second is chosen', async () => {
    await onOptions();
    await toOrg2();
    await answer('seed:describe-object', describedWith('OnlyInA__c'), 0);
    await answer('seed:describe-object', describedWith('OnlyInB__c'));

    expect((await runSent()).fields).toEqual(['Name', 'OnlyInB__c']);
  });

  it('says that what was set for the first org starts again', async () => {
    await onOptions();
    await answer('seed:describe-object', describedWith('OnlyInA__c'));
    act(() => useSeedWizardStore.getState().setRecordTypeChoice('Account', ['012A00000000001']));
    await toOrg2();
    await answer('seed:describe-object', describedWith('OnlyInB__c'));

    expect((await runSent()).fields).toEqual(['Name', 'OnlyInB__c']);
    expect(useNotificationStore.getState().notifications.map((n) => n.message)).toEqual([
      'The field rules, record types and relations you set were for deva: they start again from what devb has.',
    ]);
  });
});

describe('SeedGenerateFlow, reopened on the draft of an earlier visit', () => {
  beforeEach(() => {
    page.posted.length = 0;
    page.kept = {
      seedDraft: {
        currentStep: 3,
        selectedOrgId: 'org-1',
        selectedObjects: ['Account'],
        volumes: { Account: { count: 5, batchSize: 50 } },
      },
    };
    useOrgStore.setState({ orgs: [org('org-1', 'deva')], selectedOrgId: null });
  });
  afterEach(() => {
    page.kept = undefined;
  });

  it('opens on its first step, with the counts typed, and writes them', async () => {
    // It opened on Run, every count back to 100, one press from the org.
    render(<SeedGenerateFlow active onBack={vi.fn()} />);
    await waitFor(() =>
      expect(screen.getByTestId('seed-step-select').getAttribute('aria-current')).toBe('step'),
    );
    await answer('seed:describe-global', {
      objects: [{ apiName: 'Account', label: 'Account', recordCount: 3, dependencies: [] }],
    });
    const count = await screen.findByTestId('volume-Account');
    expect((count as HTMLInputElement).value).toBe('5');

    await next();
    await waitFor(() => expect(sent('seed:describe-object')).toHaveLength(1));
    await answer('seed:describe-object', ACCOUNT);
    await next();
    fireEvent.click(await screen.findByTestId('seed-wizard-finish'));
    await waitFor(() => expect(sent('seed:execute')).toHaveLength(1));
    const { template } = sent('seed:execute')[0].payload;
    expect((template as SeedTemplate).objects[0]).toMatchObject({ recordCount: 5, batchSize: 50 });
  });
});
