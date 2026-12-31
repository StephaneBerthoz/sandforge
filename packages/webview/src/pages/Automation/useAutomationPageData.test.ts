import { beforeAll, describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderHook, act } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import type { NotificationInput } from '../../stores/useNotificationStore';
import type { VSCodeApi } from '../../hooks/useVSCodeApi';
import type { PipelineDefinition, PipelineTriggerStatus, SalesforceOrg } from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import {
  hasUnsavedChanges,
  newPipelineName,
  useAutomationPageData,
  nextTriggerRefreshDelay,
} from './useAutomationPageData';
import { loadStepRules } from './stepRulesLoader';
import { loadStepWords } from './stepWordsLoader';

// The rules of pipeline steps load on their own, once the page has painted
// (stepRulesLoader.ts): these tests read the verdicts with them loaded.
beforeAll(async () => {
  await loadStepRules();
  // A run that ends says why in the interface language, once the words of the steps are in.
  await loadStepWords();
});

/** Options captured from every useBridgeMutation call, keyed by request type. */
const mutationOptions = new Map<string, Record<string, unknown> | undefined>();

/** Mutable double standing in for one useBridgeMutation return value. */
interface MutationDouble {
  mutate: ReturnType<typeof vi.fn>;
  data: unknown;
  loading: boolean;
  error: string | null;
  reset: ReturnType<typeof vi.fn>;
  /** Id of the request the last `mutate` sent. */
  requestId: string | null;
}

/**
 * One double per request type, kept across re-renders.
 *
 * The identity has to be stable so a test can land a reply the way the bridge
 * does — set `data`, re-render — and have the hook's effects see a changed
 * dependency rather than a brand-new object every render.
 */
const mutationDoubles = new Map<string, MutationDouble>();

/** The double for `type`, created on first use. */
function mutationFor(type: string): MutationDouble {
  const existing = mutationDoubles.get(type);
  if (existing) return existing;
  const created: MutationDouble = {
    mutate: vi.fn(),
    data: null,
    loading: false,
    error: null,
    reset: vi.fn(),
    requestId: null,
  };
  mutationDoubles.set(type, created);
  return created;
}

/** Every notification the hook raised during the current test. */
const notifications: NotificationInput[] = [];

/**
 * Stable across renders, like the real zustand action.
 *
 * A fresh function per render would re-fire every effect that lists it as a
 * dependency, doubling the notifications the assertions count.
 */
const addNotification = (input: NotificationInput): string => {
  notifications.push(input);
  return 'test-notification';
};

const notificationStoreSlice = { addNotification };

vi.mock('../../stores/useNotificationStore', () => ({
  useNotificationStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) => selector(notificationStoreSlice),
    { getState: () => ({ notifications: [], ...notificationStoreSlice }) },
  ),
}));

/**
 * One refetch spy per query type, kept across re-renders so a test can count
 * how often the hook asked a given channel again.
 */
const queryRefetches = new Map<string, ReturnType<typeof vi.fn>>();

/** The refetch spy for `type`, created on first use. */
function refetchFor(type: string): ReturnType<typeof vi.fn> {
  const existing = queryRefetches.get(type);
  if (existing) return existing;
  const created = vi.fn();
  queryRefetches.set(type, created);
  return created;
}

/** What each query answered, by request type; nothing until a test sets it. */
const queryData = new Map<string, unknown>();

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string) => ({
    data: queryData.get(type) ?? null,
    loading: false,
    error: null,
    refetch: refetchFor(type),
  }),
}));

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string, options?: Record<string, unknown>) => {
    mutationOptions.set(type, options);
    return mutationFor(type);
  },
}));

/** What the page posts to the extension, as the VS Code API receives it. */
const posted = vi.fn();
const vscodeApi: VSCodeApi = {
  postMessage: posted,
  getState: () => undefined,
  setState: () => undefined,
};
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => vscodeApi,
  getVscodeApi: () => vscodeApi,
}));

/** A message from the extension, as the window hands it to the page. */
function receive(type: string, payload: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: `ext-${type}-${String(payload.stepId)}`, type, timestamp: Date.now(), payload },
      }),
    );
  });
}

/** `sandforge.pipeline.timeout`'s default and maximum, read from the extension manifest. */
function manifestPipelineTimeout(): { default: number; maximum: number } {
  // vitest may be started from the workspace root or from packages/webview.
  const manifestPath = [
    resolve(process.cwd(), '../extension/package.json'),
    resolve(process.cwd(), 'packages/extension/package.json'),
  ].find((candidate) => existsSync(candidate));
  if (!manifestPath) {
    throw new Error('extension manifest not found from ' + process.cwd());
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    contributes: {
      configuration: { properties: Record<string, { default?: unknown; maximum?: unknown }> };
    };
  };
  const setting = manifest.contributes.configuration.properties['sandforge.pipeline.timeout'];
  if (typeof setting?.default !== 'number' || typeof setting.maximum !== 'number') {
    throw new Error(
      'sandforge.pipeline.timeout has no numeric default and maximum in the extension manifest',
    );
  }
  return { default: setting.default, maximum: setting.maximum };
}

beforeEach(() => {
  mutationOptions.clear();
  mutationDoubles.clear();
  queryRefetches.clear();
  queryData.clear();
  notifications.length = 0;
  posted.mockClear();
});

describe('useAutomationPageData — pipeline execution timeout', () => {
  it('should not give up on a run before the host does, whatever budget the host is given', () => {
    renderHook(() => useAutomationPageData());

    const timeoutMs = mutationOptions.get('pipeline:execute')?.timeoutMs;
    // A 30 s UI deadline reported a 45 s pipeline as failed while the host was
    // still running it under a 300 s budget; a deadline equal to that budget
    // starts first and ends first, before the host's answer to a run the
    // budget stopped. The host answers every run, so the page waits out the
    // longest budget the setting accepts.
    expect(typeof timeoutMs).toBe('number');
    expect(timeoutMs as number).toBeGreaterThan(manifestPipelineTimeout().maximum);
  });

  it('should still listen on the pipeline:run:response channel', () => {
    renderHook(() => useAutomationPageData());

    expect(mutationOptions.get('pipeline:execute')?.responseType).toBe('pipeline:run:response');
  });

  it('should read a numeric default and maximum for sandforge.pipeline.timeout from the manifest', () => {
    // Guards the assertion above: if the setting is renamed or dropped, this
    // fails loudly instead of the comparison silently passing on undefined.
    const { default: byDefault, maximum } = manifestPipelineTimeout();
    expect(byDefault).toBeGreaterThan(0);
    expect(maximum).toBeGreaterThanOrEqual(byDefault);
  });
});

/** Notifications carrying `message`, whatever their level. */
function messages(message: string): NotificationInput[] {
  return notifications.filter((n) => n.message === message);
}

describe('useAutomationPageData — the save is announced only when acknowledged', () => {
  const savedMessage = i18n.t('automation.pipelineSaved');

  it('should stay silent between the click and the reply', () => {
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleCreatePipeline());

    act(() => result.current.handleSavePipeline());

    // The request left; nothing has come back yet.
    expect(mutationFor('pipeline:save').mutate).toHaveBeenCalledTimes(1);
    // The toast used to fire on the line after mutate(), so the user read
    // "saved" before a single byte had been written.
    expect(messages(savedMessage)).toEqual([]);
  });

  it('should announce the save once pipeline:save:response acknowledges it', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleCreatePipeline());
    act(() => result.current.handleSavePipeline());
    expect(messages(savedMessage)).toEqual([]);

    mutationFor('pipeline:save').data = { success: true, id: 'pipe-1' };
    rerender();

    expect(messages(savedMessage)).toHaveLength(1);
    expect(messages(savedMessage)[0].level).toBe('success');
  });

  it('should report the failure instead of the success when the host rejects the save', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleCreatePipeline());
    act(() => result.current.handleSavePipeline());

    // handlePipelineSave replies on `pipeline:error`, the mutation's default
    // error channel; useBridgeMutation surfaces it as `error`.
    mutationFor('pipeline:save').error = 'ConfigStore is read-only';
    rerender();

    expect(messages(savedMessage)).toEqual([]);
    expect(messages('ConfigStore is read-only')).toHaveLength(1);
    expect(messages('ConfigStore is read-only')[0].level).toBe('error');
    expect(result.current.error).toBe('ConfigStore is read-only');
  });
});

describe('useAutomationPageData — the AI-generated pipeline reaches the canvas', () => {
  it('should load the generated pipeline when the response arrives', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());
    act(() => result.current.setGenDescription('sync accounts nightly'));
    act(() => result.current.handleGenSubmit());

    expect(mutationFor('ai:generate-pipeline').mutate).toHaveBeenCalledWith({
      description: 'sync accounts nightly',
    });
    // Before the reply there is nothing to show — that part was never the bug.
    expect(result.current.pipeline).toBeUndefined();

    mutationFor('ai:generate-pipeline').data = {
      success: true,
      pipeline: {
        name: 'Pipeline_SyncAccountsNightly',
        description: 'sync accounts nightly',
        steps: [{ name: 'Sync accounts', type: 'sync', config: { objects: ['Account'] } }],
        schedule: '0 2 * * *',
      },
    };
    rerender();

    // The response used to be dropped: the user waited, then got nothing.
    expect(result.current.pipeline?.name).toBe('Pipeline_SyncAccountsNightly');
    expect(result.current.stepCount).toBe(1);
    expect(result.current.pipeline?.steps[0].type).toBe('sync');
    expect(result.current.pipeline?.steps[0].config).toEqual({ objects: ['Account'] });
    expect(result.current.pipeline?.triggers[0]).toMatchObject({
      type: 'schedule',
      enabled: true,
      // In the reader's time zone, as a schedule added by hand.
      config: { cron: '0 2 * * *', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    });
    expect(result.current.activeTab).toBe('canvas');
  });

  it('leaves out a step of a type no release has, and names it beside the draft', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    // A draft step of a type that is not a PipelineStepType member ('dataops')
    // used to land as a Script step, a type that never ran and is gone. A
    // trigger string that names no trigger type ('error_detected') is dropped.
    mutationFor('ai:generate-pipeline').data = {
      success: true,
      pipeline: {
        name: 'Nightly refresh',
        steps: [
          { name: 'Anonymize PII', type: 'dataops', config: {} },
          { name: 'Wait', type: 'delay', config: { seconds: 1 } },
        ],
        triggers: ['error_detected', 'sandbox_refresh'],
      },
    };
    rerender();

    expect(result.current.pipeline?.steps.map((step) => step.type)).toEqual(['delay']);
    expect(result.current.draftSuggestions).toEqual([
      { code: 'STEP_NOT_RUNNABLE', stepType: 'dataops' },
    ]);
    expect(result.current.pipeline?.triggers.map((tr) => tr.type)).toEqual(['sandbox_refresh']);
  });

  it('keeps a step of a type SandForge no longer has, for the canvas to mark', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    mutationFor('marketplace:install').data = {
      success: true,
      pipeline: {
        name: 'Old template',
        steps: [{ name: 'Run tests', type: 'script', config: { language: 'apex' } }],
      },
    };
    rerender();

    expect(result.current.pipeline?.steps.map((step) => step.type)).toEqual(['script']);
    expect(result.current.runBlockers.map((blocked) => blocked.blocker)).toEqual([
      'noLongerSupported',
    ]);
  });

  it('loads nothing and says nothing when the draft was stopped', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    mutationFor('ai:generate-pipeline').data = { success: false, code: 'CANCELLED' };
    rerender();

    expect(result.current.pipeline).toBeUndefined();
    expect(result.current.error).toBeNull();
    expect(notifications).toEqual([]);
  });

  it('should explain a refused generation instead of failing silently', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    mutationFor('ai:generate-pipeline').data = {
      success: false,
      error: 'AI not configured. Set your API key in Settings > AI to enable this feature.',
    };
    rerender();

    const reason = 'AI not configured. Set your API key in Settings > AI to enable this feature.';
    expect(result.current.pipeline).toBeUndefined();
    expect(messages(reason)).toHaveLength(1);
    expect(messages(reason)[0].level).toBe('error');
    expect(result.current.error).toBe(reason);
  });

  it('keeps beside the draft what it leaves out until another pipeline replaces it', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    // "compare then sync": the generator keeps the comparison and sends the
    // sync to its page, as a code — the page used to show nothing of it.
    mutationFor('ai:generate-pipeline').data = {
      success: true,
      pipeline: {
        name: 'Pipeline_CompareThenSync',
        steps: [{ name: 'compare_step', type: 'compare', config: {} }],
      },
      suggestions: [
        { code: 'WRITES_TO_ORG', page: 'sync' },
        { code: 'STEP_NOT_RUNNABLE', stepType: 'monitor' },
        // An English sentence from an older host is not shown.
        'run it from the Sync page',
      ],
    };
    rerender();

    expect(result.current.stepCount).toBe(1);
    expect(result.current.draftSuggestions).toEqual([
      { code: 'WRITES_TO_ORG', page: 'sync' },
      { code: 'STEP_NOT_RUNNABLE', stepType: 'monitor' },
    ]);
    expect(result.current.error).toBeNull();

    // The draft was never saved: New asks before it takes the draft's place.
    act(() => result.current.handleCreatePipeline());
    expect(result.current.pendingSwitch).toEqual({ kind: 'new' });
    expect(result.current.stepCount).toBe(1);
    act(() => result.current.handleConfirmDiscard());
    expect(result.current.draftSuggestions).toEqual([]);
    expect(result.current.stepCount).toBe(0);
  });

  it('answers a request that drew no step with the suggestions in the reader’s language', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      const { result, rerender } = renderHook(() => useAutomationPageData());

      mutationFor('ai:generate-pipeline').data = {
        success: false,
        error: 'The draft leaves out the Sync work, which writes to an org: …',
        suggestions: [{ code: 'WRITES_TO_ORG', page: 'sync' }],
      };
      rerender();

      expect(result.current.pipeline).toBeUndefined();
      expect(result.current.error).toBe(
        "Le brouillon laisse de côté le travail de Sync, qui écrit dans une org : lancez-le depuis la page Sync, où Production Guard peut l'arrêter ou demander confirmation d'abord.",
      );
      expect(notifications.map((n) => n.message)).toEqual([result.current.error]);
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('should surface a generation that failed on the bridge itself', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    // `ai:error` and the 30 s timeout had no reader at all on this page.
    mutationFor('ai:generate-pipeline').error = "Bridge mutation 'ai:generate-pipeline' timed out";
    rerender();

    expect(result.current.error).toBe("Bridge mutation 'ai:generate-pipeline' timed out");
    expect(messages("Bridge mutation 'ai:generate-pipeline' timed out")).toHaveLength(1);
  });
});

describe('useAutomationPageData — a request the extension did not do', () => {
  it.each(['marketplace:install', 'pipeline:rewind-grant', 'pipeline:rewind-revoke'])(
    'says why %s came to nothing',
    (type) => {
      const { result, rerender } = renderHook(() => useAutomationPageData());
      mutationFor(type).error = `${type} was not done`;
      rerender();
      expect(result.current.error).toBe(`${type} was not done`);
      expect(messages(`${type} was not done`)).toHaveLength(1);
    },
  );
});

describe('useAutomationPageData — marketplace install', () => {
  const template = {
    id: 'tpl-nightly',
    name: 'Nightly sandbox refresh',
    description: 'Refresh then reseed',
  };

  it('should ask the host to install, and claim nothing before it answers', () => {
    // It used to build an EMPTY pipeline wearing the template's name and toast
    // "Template installed as new pipeline" — the steps never crossed the bridge.
    const { result } = renderHook(() => useAutomationPageData());

    act(() => result.current.handleInstallTemplate(template));

    expect(mutationFor('marketplace:install').mutate).toHaveBeenCalledWith({
      templateId: 'tpl-nightly',
    });
    expect(result.current.pipeline).toBeUndefined();
    expect(messages(i18n.t('automation.templateInstalled'))).toEqual([]);
    expect(notifications.some((n) => n.level === 'success')).toBe(false);
  });

  it('should load the installed pipeline once the host returns it', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    act(() => result.current.handleInstallTemplate(template));

    mutationFor('marketplace:install').data = {
      success: true,
      pipeline: { name: 'Nightly sandbox refresh', steps: [{ id: 's1', type: 'seed' }] },
    };
    rerender();

    expect(result.current.pipeline?.steps).toHaveLength(1);
    expect(messages(i18n.t('automation.templateInstalled'))).toHaveLength(1);
  });

  it('should report the host refusal instead of a success', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    act(() => result.current.handleInstallTemplate(template));

    mutationFor('marketplace:install').data = {
      success: false,
      error: 'Template "tpl-nightly" not found.',
    };
    rerender();

    expect(result.current.pipeline).toBeUndefined();
    expect(result.current.error).toBe('Template "tpl-nightly" not found.');
    expect(notifications.some((n) => n.level === 'success')).toBe(false);
  });
});

describe('useAutomationPageData — the History tab follows the runs', () => {
  it('should ask for the history again once a run answers', () => {
    // The host writes the run when it ends but only answers pipeline:history
    // on request; fetched once on mount, the tab stayed empty after a run.
    const { result, rerender } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleCreatePipeline());
    act(() => result.current.handleRunPipeline());
    expect(refetchFor('pipeline:history')).not.toHaveBeenCalled();

    mutationFor('pipeline:execute').data = { runId: 'run-1', status: 'failed' };
    rerender();

    expect(refetchFor('pipeline:history')).toHaveBeenCalledTimes(1);
  });

  it('should not ask again while no run has answered', () => {
    const { rerender } = renderHook(() => useAutomationPageData());
    rerender();

    expect(refetchFor('pipeline:history')).not.toHaveBeenCalled();
  });
});

describe('useAutomationPageData — a Sync step', () => {
  it('refuses to send a Sync into an org the guard asks about until an Approval step comes before it', () => {
    queryData.set('pipeline:sync-configs', {
      configs: [
        {
          id: 'cfg-1',
          name: 'Accounts',
          valid: true,
          sourceOrgId: 'org-a',
          targetOrgId: 'org-b',
          guard: 'asks',
        },
      ],
    });
    useOrgStore.setState({
      orgs: [
        { id: 'org-a', alias: 'uat', username: 'u1', orgType: 'Sandbox' },
        { id: 'org-b', alias: 'prod', username: 'u2', orgType: 'Production' },
      ] as unknown as SalesforceOrg[],
    });
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleCreatePipeline());
    act(() => result.current.handleAddStep('sync'));
    const [sync] = result.current.pipeline?.steps ?? [];
    act(() => result.current.handleUpdateStep(sync.id, { config: { configId: 'cfg-1' } }));

    expect(result.current.runBlockers.map((blocked) => blocked.blocker)).toEqual([
      'syncNeedsApproval',
    ]);
    act(() => result.current.handleRunPipeline());
    expect(mutationFor('pipeline:execute').mutate).not.toHaveBeenCalled();

    // An Approval step after the Sync is no answer to its question.
    act(() => result.current.handleAddStep('approval'));
    expect(result.current.runBlockers.map((blocked) => blocked.stepId)).toEqual([sync.id]);
    useOrgStore.setState({ orgs: [] });
  });
});

describe('useAutomationPageData — a run that writes over or deletes', () => {
  /**
   * A pipeline that runs a Sync which deletes in its target, and no question to
   * the guard; with `read` false, on a page the Sync configurations have not
   * come to yet.
   */
  function deleting(read = true) {
    if (read)
      queryData.set('pipeline:sync-configs', {
        configs: [
          {
            id: 'cfg-1',
            name: 'Accounts',
            valid: true,
            sourceOrgId: 'org-a',
            targetOrgId: 'org-b',
            guard: 'allowed',
            deletes: { carried: true },
          },
        ],
      });
    useOrgStore.setState({
      orgs: [
        { id: 'org-a', alias: 'uat', username: 'u1', orgType: 'Sandbox' },
        { id: 'org-b', alias: 'dev', username: 'u2', orgType: 'Sandbox' },
      ] as unknown as SalesforceOrg[],
    });
    const hook = renderHook(() => useAutomationPageData());
    act(() => hook.result.current.handleCreatePipeline());
    act(() => hook.result.current.handleAddStep('sync'));
    const [sync] = hook.result.current.pipeline?.steps ?? [];
    act(() => hook.result.current.handleUpdateStep(sync.id, { config: { configId: 'cfg-1' } }));
    expect(hook.result.current.runBlockers).toEqual([]);
    return { ...hook, stepId: sync.id };
  }

  afterEach(() => {
    useOrgStore.setState({ orgs: [] });
    queryData.delete('pipeline:sync-configs');
  });

  it('asks before the first step, and carries the steps it named once answered', () => {
    const { result, stepId } = deleting();
    act(() => result.current.handleRunPipeline());

    expect(mutationFor('pipeline:execute').mutate).not.toHaveBeenCalled();
    expect(result.current.runQuestion).toMatchObject({
      open: true,
      acts: [{ stepId, act: 'sync' }],
    });

    act(() => result.current.handleRunConfirmed());
    expect(result.current.runQuestion.open).toBe(false);
    expect(mutationFor('pipeline:execute').mutate).toHaveBeenCalledWith(
      expect.objectContaining({ confirmed: [stepId] }),
    );
  });

  it('runs nothing once the question is left, and asks nothing of a dry run', () => {
    const { result } = deleting();
    act(() => result.current.handleRunPipeline());
    act(() => result.current.closeRunQuestion());
    expect(mutationFor('pipeline:execute').mutate).not.toHaveBeenCalled();

    act(() => result.current.handleDryRunPipeline());
    expect(result.current.runQuestion.open).toBe(false);
    expect(mutationFor('pipeline:execute').mutate).toHaveBeenCalledWith(
      expect.objectContaining({ dryRun: true }),
    );
  });

  it('says a run refused for a step changed since, and reads the Sync configurations again', () => {
    const { result, rerender } = deleting();
    act(() => result.current.handleRunPipeline());
    act(() => result.current.handleRunConfirmed());
    Object.assign(mutationFor('pipeline:execute'), {
      error: 'The pipeline "Nightly" was not run: its step "Copy" writes over records.',
      errorCode: 'RUN_NOT_CONFIRMED',
    });
    rerender();

    expect(result.current.error).toBe(i18n.t('automation.runConfirm.changed'));
    expect(refetchFor('pipeline:sync-configs')).toHaveBeenCalledTimes(1);
  });

  it('speaks of no confirmation to someone who pressed Run before the Sync configurations were read, and was asked nothing', () => {
    const { result, rerender } = deleting(false);
    act(() => result.current.handleRunPipeline());
    expect(result.current.runQuestion.open).toBe(false);
    expect(mutationFor('pipeline:execute').mutate).toHaveBeenCalledTimes(1);
    Object.assign(mutationFor('pipeline:execute'), {
      error: 'The pipeline "Nightly" was not run: its step "Copy" writes over records.',
      errorCode: 'RUN_NOT_CONFIRMED',
    });
    rerender();

    expect(result.current.error).toBe(
      'Nothing ran: a step writes over records or deletes some, which you were not asked about. ' +
        'Run it again and read what each step will do.',
    );
  });
});

describe('useAutomationPageData — the steps a click under Steps adds', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('starts a pipeline with the step when none is open, rather than dropping the click', () => {
    // The click was dropped without a word until Create Pipeline was pressed,
    // beside a canvas that said to drag the step.
    const { result } = renderHook(() => useAutomationPageData());
    expect(result.current.pipeline).toBeUndefined();
    act(() => result.current.handleAddStep('delay'));
    expect(result.current.pipeline?.name).toBe('New pipeline');
    expect(result.current.pipeline?.steps.map((step) => step.type)).toEqual(['delay']);
    act(() => result.current.handleAddStep('backup'));
    expect(result.current.stepCount).toBe(2);
  });

  it('names a new step after its type in the reader’s language, numbering the next ones', () => {
    // A step was named after its raw type id: "approval", in every language.
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleCreatePipeline());
    act(() => result.current.handleAddStep('approval'));
    act(() => result.current.handleAddStep('approval'));
    act(() => result.current.handleAddStep('precheck'));
    expect(result.current.pipeline?.steps.map((step) => step.name)).toEqual([
      'Approval',
      'Approval 2',
      'Pre-Check',
    ]);
  });

  it('names a new step in French on a French page', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(() => i18n.changeLanguage('fr'));
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleAddStep('approval'));
    expect(result.current.pipeline?.name).toBe('Nouveau pipeline');
    expect(result.current.pipeline?.steps[0]?.name).toBe('Approbation');
  });
});

describe('useAutomationPageData — a trigger added with no pipeline open', () => {
  it('starts a pipeline with it, rather than dropping the click', () => {
    const { result } = renderHook(() => useAutomationPageData());
    expect(result.current.pipeline).toBeUndefined();
    act(() => result.current.handleAddTrigger('schedule'));
    expect(result.current.pipeline?.name).toBe('New pipeline');
    expect(result.current.pipeline?.triggers.map((trigger) => trigger.type)).toEqual(['schedule']);
  });
});

describe('useAutomationPageData — a pipeline with a step that cannot run is not sent', () => {
  it('does not add a step of a type that cannot run', () => {
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleCreatePipeline());

    act(() => result.current.handleAddStep('delete'));
    act(() => result.current.handleAddStep('restore'));
    expect(result.current.stepCount).toBe(0);

    act(() => result.current.handleAddStep('delay'));
    act(() => result.current.handleAddStep('condition'));
    act(() => result.current.handleAddStep('approval'));
    act(() => result.current.handleAddStep('sync'));
    expect(result.current.stepCount).toBe(4);
  });

  it('marks every step of an AI draft that cannot run, and refuses to send it', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    mutationFor('ai:generate-pipeline').data = {
      success: true,
      pipeline: {
        name: 'Nightly refresh',
        steps: [
          { name: 'Copy accounts', type: 'sync', config: {} },
          { name: 'Mask PII', type: 'anonymize', config: {} },
        ],
      },
    };
    rerender();

    expect(
      result.current.runBlockers.map((blocked) => [blocked.stepName, blocked.blocker]),
    ).toEqual([
      // A Sync step runs a saved configuration, and this one names none;
      // an Anonymize step masks a chosen org with a chosen template.
      ['Copy accounts', 'syncNeedsConfig'],
      ['Mask PII', 'needsOrg'],
    ]);

    act(() => result.current.handleRunPipeline());
    expect(mutationFor('pipeline:execute').mutate).not.toHaveBeenCalled();
  });

  it('marks an installed template that holds a step that cannot run', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    mutationFor('marketplace:install').data = {
      success: true,
      pipeline: {
        name: 'API Limit Monitoring',
        steps: [
          { name: 'Check API Usage', type: 'precheck', config: {} },
          // A condition written in `config` is no condition at all.
          { name: 'Evaluate Thresholds', type: 'condition', config: { field: 'x' } },
        ],
      },
    };
    rerender();

    expect(result.current.runBlockers.map((blocked) => blocked.blocker)).toEqual([
      'needsOrg',
      'conditionNeedsCondition',
    ]);
  });

  it('keeps the condition an installed Condition step carries, so it can run', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    // The API Limit Monitoring template as the host exports it now.
    mutationFor('marketplace:install').data = {
      success: true,
      pipeline: {
        name: 'API Limit Monitoring',
        steps: [
          { name: 'Check API Usage', type: 'precheck', config: { checks: ['apiLimits'] } },
          {
            name: 'Evaluate Thresholds',
            type: 'condition',
            config: {},
            condition: { field: 'apiUsagePercent', operator: 'gt', value: 60 },
          },
          {
            name: 'Show Notification',
            type: 'notification',
            config: { message: 'API usage has passed 60% of the daily limit.' },
          },
        ],
      },
    };
    rerender();

    expect(result.current.pipeline?.steps[1].condition).toEqual({
      field: 'apiUsagePercent',
      operator: 'gt',
      value: 60,
    });
    // Only the org the pre-check reads is left to choose.
    expect(
      result.current.runBlockers.map((blocked) => [blocked.stepName, blocked.blocker]),
    ).toEqual([['Check API Usage', 'needsOrg']]);
  });

  it('sends a pipeline whose every step can run', () => {
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleCreatePipeline());
    act(() => result.current.handleAddStep('delay'));
    const [step] = result.current.pipeline?.steps ?? [];
    act(() => result.current.handleUpdateStep(step.id, { config: { seconds: 1 } }));

    expect(result.current.runBlockers).toEqual([]);
    act(() => result.current.handleRunPipeline());
    expect(mutationFor('pipeline:execute').mutate).toHaveBeenCalledTimes(1);
  });
});

describe('useAutomationPageData — a stopped run says so', () => {
  it('names the step it stopped at, as news and not as an error', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    mutationFor('pipeline:execute').data = {
      id: 'run-1',
      status: 'cancelled',
      stepResults: [
        { stepId: 'a', stepName: 'Snapshot', status: 'completed' },
        { stepId: 'b', stepName: 'Pause', status: 'stopped', error: 'Stopped before it finished.' },
      ],
    };
    rerender();

    const message = 'The pipeline run was stopped at step "Pause": the steps after it did not run.';
    expect(messages(message)).toHaveLength(1);
    expect(messages(message)[0].level).toBe('info');
    expect(result.current.error).toBeNull();
  });

  it('says it stopped between two steps when no step was going', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    mutationFor('pipeline:execute').data = {
      id: 'run-2',
      status: 'cancelled',
      stepResults: [{ stepId: 'a', stepName: 'Snapshot', status: 'completed' }],
    };
    rerender();

    expect(messages('The pipeline run was stopped: the steps left did not run.')).toHaveLength(1);
    expect(result.current.error).toBeNull();
  });
});

describe('useAutomationPageData — a failed run says why', () => {
  it('reports the host reason under a translated headline', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());
    mutationFor('pipeline:execute').data = {
      id: 'run-1',
      status: 'failed',
      error:
        'Pipeline did not start: Step "Load" is a seed step, and this step type cannot run in a pipeline yet.',
    };
    rerender();

    const message =
      'The pipeline run failed: The pipeline did not start: Step "Load" is of a type no pipeline runs yet.';
    expect(result.current.error).toBe(message);
    expect(messages(message)).toHaveLength(1);
    expect(messages(message)[0].level).toBe('error');
  });

  it("says why in the reader's language, with the words of the step that failed", async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(() => i18n.changeLanguage('fr'));
    const { result, rerender } = renderHook(() => useAutomationPageData());
    mutationFor('pipeline:execute').data = {
      id: 'run-9',
      status: 'failed',
      stepResults: [
        { stepId: 'a', status: 'failed', error: 'Step "Pause" timed out after 1000 ms.' },
      ],
    };
    rerender();
    const said = result.current.error;
    await act(() => i18n.changeLanguage('en'));
    expect(said).toContain("L'étape « Pause » a dépassé son délai de");
  });

  it("falls back to the first failed step's error when the run carries none", () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    mutationFor('pipeline:execute').data = {
      id: 'run-2',
      status: 'failed',
      stepResults: [
        { stepId: 'a', status: 'completed' },
        { stepId: 'b', status: 'failed', error: 'Step execution timed out' },
      ],
    };
    rerender();

    expect(result.current.error).toBe('The pipeline run failed: Step execution timed out');
  });

  it("says in the reader's language a run refused for a step type SandForge does not have, naming the step", async () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    mutationFor('pipeline:execute').data = {
      id: 'run-4',
      status: 'failed',
      error:
        'Pipeline did not start: Step "Archive cases" is a "archive" step, a step type this ' +
        'release of SandForge does not have.',
      stepResults: [
        { stepId: 's2', stepName: 'Archive cases', stepType: 'archive', status: 'failed' },
      ],
    };
    rerender();

    expect(result.current.error).toBe(
      'The pipeline did not start: step "Archive cases" is a "archive" step, a step type ' +
        'SandForge does not have. Remove the step, or update SandForge.',
    );

    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    try {
      mutationFor('pipeline:execute').data = {
        id: 'run-5',
        status: 'failed',
        stepResults: [{ stepName: 'Archiver', stepType: 'archive', status: 'failed' }],
      };
      rerender();
      expect(result.current.error).toBe(
        fr.automation.runRefusedUnknownType
          .replace('{{step}}', 'Archiver')
          .replace('{{type}}', 'archive'),
      );
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('adds nothing to a run that completed', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());

    mutationFor('pipeline:execute').data = { id: 'run-3', status: 'completed', stepResults: [] };
    rerender();

    expect(result.current.error).toBeNull();
    expect(notifications.some((n) => n.level === 'error')).toBe(false);
    expect(refetchFor('pipeline:history')).toHaveBeenCalledTimes(1);
  });
});

describe('useAutomationPageData — a run in progress', () => {
  /** A pipeline of two steps, running under the request `wv-run-1`. */
  function startRun(): { result: { current: ReturnType<typeof useAutomationPageData> } } {
    const hook = renderHook(() => useAutomationPageData());
    act(() => hook.result.current.handleCreatePipeline());
    act(() => hook.result.current.handleAddStep('delay'));
    act(() => hook.result.current.handleAddStep('delay'));
    const [first, second] = hook.result.current.pipeline?.steps ?? [];
    act(() => hook.result.current.handleUpdateStep(first.id, { config: { seconds: 1 } }));
    act(() => hook.result.current.handleUpdateStep(second.id, { config: { seconds: 1 } }));
    act(() => hook.result.current.handleRunPipeline());
    mutationFor('pipeline:execute').loading = true;
    mutationFor('pipeline:execute').requestId = 'wv-run-1';
    hook.rerender();
    return hook;
  }

  it('follows each step as the extension reports it, and no other run', () => {
    const { result } = startRun();
    const [first, second] = result.current.pipeline?.steps ?? [];
    expect(result.current.executionData?.steps.map((s) => s.status)).toEqual([
      'pending',
      'pending',
    ]);

    receive('pipeline:step', { operationId: 'wv-run-1', stepId: first.id, status: 'running' });
    expect(result.current.executionData?.steps.map((s) => s.status)).toEqual([
      'running',
      'pending',
    ]);

    receive('pipeline:step', {
      operationId: 'wv-run-1',
      stepId: first.id,
      status: 'completed',
      duration: 1000,
      summary: 'Waited 1 s.',
    });
    // Another run's step, reported to every panel, is not this run's.
    receive('pipeline:step', { operationId: 'wv-other', stepId: second.id, status: 'failed' });

    expect(result.current.executionData?.steps.map((s) => s.status)).toEqual([
      'completed',
      'pending',
    ]);
    expect(result.current.executionData?.steps[0].summary).toBe('Waited 1 s.');
    expect(result.current.executionData?.progress).toBe(50);
  });

  it('counts a stopped step among the steps that ended, and shows it stopped', () => {
    const { result } = startRun();
    const [first] = result.current.pipeline?.steps ?? [];

    receive('pipeline:step', {
      operationId: 'wv-run-1',
      stepId: first.id,
      status: 'stopped',
      error: 'Step was stopped before it finished.',
    });

    expect(result.current.executionData?.steps.map((s) => s.status)).toEqual([
      'stopped',
      'pending',
    ]);
    expect(result.current.executionData?.progress).toBe(50);
  });

  it('cancels its own run on execution:abort, which stops the run in the extension', () => {
    const { result } = startRun();

    act(() => result.current.handleCancelRun());

    expect(posted).toHaveBeenCalledOnce();
    const envelope = posted.mock.calls[0][0] as {
      payload: { type: string; payload: { operationId: string } };
    };
    expect(envelope.payload.type).toBe('execution:abort');
    expect(envelope.payload.payload.operationId).toBe('wv-run-1');
  });

  it('offers Approve and Reject beside an Approval step that waits, until the extension says it ended', () => {
    const { result } = startRun();
    const [first] = result.current.pipeline?.steps ?? [];

    receive('pipeline:step', {
      operationId: 'wv-run-1',
      stepId: first.id,
      status: 'running',
      approval: { message: 'Check the diff.', expiresAt: '2026-10-13T09:00:00.000Z' },
    });
    expect(result.current.executionData?.steps[0].awaitingApproval).toEqual({
      message: 'Check the diff.',
      expiresAt: '2026-10-13T09:00:00.000Z',
    });

    receive('pipeline:step', { operationId: 'wv-run-1', stepId: first.id, status: 'completed' });
    expect(result.current.executionData?.steps[0].awaitingApproval).toBeUndefined();
  });

  it('answers an Approval step of its own run on pipeline:approval', () => {
    const { result } = startRun();

    act(() => result.current.handleAnswerApproval('step-9', 'rejected'));

    const envelope = posted.mock.calls[0][0] as {
      payload: { type: string; payload: Record<string, unknown> };
    };
    expect(envelope.payload.type).toBe('pipeline:approval');
    expect(envelope.payload.payload).toEqual({
      operationId: 'wv-run-1',
      stepId: 'step-9',
      decision: 'rejected',
    });
  });

  it('sends no cancel before a run has started', () => {
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleCancelRun());
    expect(posted).not.toHaveBeenCalled();
  });
});

describe('useAutomationPageData — triggers', () => {
  /** A saved pipeline with one schedule trigger. */
  function saved(id: string, cron = '0 2 * * *'): PipelineDefinition {
    return {
      id,
      name: `Pipeline ${id}`,
      description: '',
      version: 1,
      steps: [],
      triggers: [
        { id: `${id}-t`, type: 'schedule', enabled: true, config: { cron, timezone: 'UTC' } },
      ],
      variables: [],
      tags: [],
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    };
  }

  /** What the extension says of the schedule of the saved pipeline `id`. */
  function statusOf(id: string, nextRunAt: string): PipelineTriggerStatus {
    return {
      pipelineId: id,
      triggerId: `${id}-t`,
      type: 'schedule',
      armed: true,
      timezone: 'UTC',
      nextRunAt,
    };
  }

  afterEach(() => {
    vi.useRealTimers();
    useOrgStore.setState({ orgs: [] });
  });

  it('gives the trigger panel what the extension says of the pipeline on the canvas, and of no other', () => {
    const p1 = saved('p1');
    const p2 = saved('p2');
    queryData.set('pipeline:list', {
      pipelines: [p1, p2],
      triggers: [
        statusOf('p1', '2099-01-01T02:00:00.000Z'),
        statusOf('p2', '2099-01-01T02:00:00.000Z'),
      ],
    });
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleLoadPipeline(p1));

    expect(result.current.triggerStatuses.map((status) => status.pipelineId)).toEqual(['p1']);
    expect(result.current.savedTriggers).toEqual(p1.triggers);
    // The Scheduler tab lists the schedule of every saved pipeline.
    expect(
      result.current.pipelineSchedules.map((row) => [row.pipelineName, row.status?.pipelineId]),
    ).toEqual([
      ['Pipeline p1', 'p1'],
      ['Pipeline p2', 'p2'],
    ]);
  });

  it('asks for the saved pipelines again once a save is acknowledged, so what a trigger does follows the save', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleCreatePipeline());
    act(() => result.current.handleSavePipeline());
    expect(refetchFor('pipeline:list')).not.toHaveBeenCalled();

    mutationFor('pipeline:save').data = { success: true, id: 'p1' };
    rerender();
    expect(refetchFor('pipeline:list')).toHaveBeenCalledTimes(1);
  });

  it('asks for the history again when a run a trigger started ends, and for no other operation', () => {
    renderHook(() => useAutomationPageData());
    receive('operation:completed', { operationId: 'pipeline:trigger:6f1c', result: {} });
    expect(refetchFor('pipeline:history')).toHaveBeenCalledTimes(1);
    expect(refetchFor('pipeline:list')).toHaveBeenCalledTimes(1);

    receive('operation:failed', {
      operationId: 'pipeline:trigger:7a2d',
      error: 'x',
      retryable: false,
    });
    expect(refetchFor('pipeline:history')).toHaveBeenCalledTimes(2);

    // A sync, or a run from a page, is not a run a trigger started.
    receive('operation:completed', { operationId: 'sync:schedule:1', result: {} });
    receive('operation:failed', { operationId: 'wv-1', error: 'x', retryable: false });
    expect(refetchFor('pipeline:history')).toHaveBeenCalledTimes(2);
  });

  it('asks again a moment after the soonest planned start, when its run is in the history', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-23T01:59:00.000Z'));
    queryData.set('pipeline:list', {
      pipelines: [saved('p1'), saved('p2', '0 3 * * *')],
      triggers: [
        statusOf('p1', '2026-09-23T02:00:00.000Z'),
        statusOf('p2', '2026-09-23T03:00:00.000Z'),
      ],
    });
    renderHook(() => useAutomationPageData());

    act(() => vi.advanceTimersByTime(60_000));
    expect(refetchFor('pipeline:history')).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(5_000));
    expect(refetchFor('pipeline:history')).toHaveBeenCalledTimes(1);
    expect(refetchFor('pipeline:list')).toHaveBeenCalledTimes(1);
  });

  it('works out when to ask again from the armed schedules only', () => {
    const now = Date.parse('2026-09-23T01:59:00.000Z');
    expect(nextTriggerRefreshDelay([], now)).toBeUndefined();
    expect(
      nextTriggerRefreshDelay(
        [{ ...statusOf('p1', '2026-09-23T02:00:00.000Z'), armed: false, idle: 'disabled' }],
        now,
      ),
    ).toBeUndefined();
    expect(nextTriggerRefreshDelay([statusOf('p1', '2026-09-23T02:00:00.000Z')], now)).toBe(65_000);
    // A start already past is asked about once the extension has looked at it,
    // within a minute; a far one no later than six hours.
    expect(nextTriggerRefreshDelay([statusOf('p1', '2026-09-23T01:00:00.000Z')], now)).toBe(65_000);
    expect(nextTriggerRefreshDelay([statusOf('p1', '2026-12-25T00:00:00.000Z')], now)).toBe(
      6 * 60 * 60_000,
    );
  });

  it('adds a schedule read in the time zone of the person who writes it', () => {
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleCreatePipeline());
    act(() => result.current.handleAddTrigger('schedule'));
    act(() => result.current.handleAddTrigger('sandbox_refresh'));
    const [schedule, refresh] = result.current.pipeline?.triggers ?? [];
    expect(schedule.config).toEqual({
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    expect(refresh.config).toEqual({});
  });

  it('changes the expression and the time zone of a trigger, one field at a time', () => {
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleCreatePipeline());
    act(() => result.current.handleAddTrigger('schedule'));
    const id = result.current.pipeline?.triggers[0].id ?? '';
    act(() => result.current.handleUpdateTriggerConfig(id, { cron: '0 2 * * *' }));
    act(() => result.current.handleUpdateTriggerConfig(id, { timezone: 'Asia/Tokyo' }));
    expect(result.current.pipeline?.triggers[0].config).toEqual({
      cron: '0 2 * * *',
      timezone: 'Asia/Tokyo',
    });
  });

  it('offers the registered sandboxes to a sandbox refresh trigger, and no other org', () => {
    useOrgStore.setState({
      orgs: [
        { id: 'org-uat', alias: 'uat', username: 'u1', orgType: 'Sandbox' },
        { id: 'org-prod', alias: 'prod', username: 'u2', orgType: 'Production' },
        {
          id: 'org-dev',
          alias: '',
          username: 'admin@example.test.dev',
          orgId: '00D000000000003AAA',
          orgType: 'Sandbox',
        },
      ] as unknown as SalesforceOrg[],
    });
    const { result } = renderHook(() => useAutomationPageData());
    // A sandbox with no alias is named by its Organization Id, never its username.
    expect(result.current.sandboxes).toEqual([
      { id: 'org-uat', alias: 'uat' },
      { id: 'org-dev', alias: '00D000000000003AAA' },
    ]);
  });
});

describe('useAutomationPageData — the steps that write, and the confirmation of a Rewind step', () => {
  const REWIND = { orgId: 'org-dev', checkpointId: 'ck-20261030-020000-abcd', maxRecords: 100 };
  /** A saved pipeline holding one Rewind step, as `pipeline:list` answers it. */
  function savedPipeline(config: Record<string, unknown> = REWIND): PipelineDefinition {
    return {
      id: 'p-reset',
      name: 'Nightly reset',
      description: '',
      version: 1,
      steps: [{ id: 'step-r', name: 'Reset', type: 'rewind', config, continueOnError: false }],
      triggers: [],
      variables: [],
      tags: [],
      createdAt: '2026-10-30T00:00:00.000Z',
      updatedAt: '2026-10-30T00:00:00.000Z',
    };
  }

  beforeEach(() => {
    useOrgStore.setState({
      orgs: [
        { id: 'org-dev', alias: 'training', username: 'u1', orgType: 'Sandbox' },
        { id: 'org-prod', alias: 'prod', username: 'u2', orgType: 'Production' },
      ] as unknown as SalesforceOrg[],
    });
  });

  it('runs a saved Rewind step the extension says is confirmed for its configuration', () => {
    queryData.set('pipeline:list', { pipelines: [savedPipeline()] });
    queryData.set('pipeline:rewind-steps', {
      pipelineId: 'p-reset',
      steps: [
        {
          stepId: 'step-r',
          checkpointId: REWIND.checkpointId,
          valid: true,
          granted: { at: '2026-10-29T09:00:00.000Z', digestMatches: true },
        },
      ],
    });
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleLoadPipeline(savedPipeline()));
    expect(result.current.runBlockers).toEqual([]);
  });

  it('blocks a Rewind step until saved as it stands, and until the extension says it is confirmed', () => {
    queryData.set('pipeline:list', { pipelines: [savedPipeline()] });
    const { result } = renderHook(() => useAutomationPageData());
    // Loaded, the extension not having said yet: no confirmation is assumed.
    act(() => result.current.handleLoadPipeline(savedPipeline()));
    expect(result.current.runBlockers.map((blocked) => blocked.blocker)).toEqual([
      'rewindNotConfirmed',
    ]);
    // Changed on the canvas: the confirmation would be of the saved one.
    act(() => result.current.handleUpdateStep('step-r', { config: { ...REWIND, maxRecords: 5 } }));
    expect(result.current.runBlockers.map((blocked) => blocked.blocker)).toEqual([
      'rewindNotSaved',
    ]);
  });

  it('confirms with what was typed, for the pipeline as saved, and asks for its Rewind steps again', () => {
    queryData.set('pipeline:list', { pipelines: [savedPipeline()] });
    const { result, rerender } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleLoadPipeline(savedPipeline()));

    act(() => result.current.handleConfirmRewind('step-r', 'training'));
    expect(mutationFor('pipeline:rewind-grant').mutate).toHaveBeenCalledWith({
      pipelineId: 'p-reset',
      stepId: 'step-r',
      typed: 'training',
    });
    refetchFor('pipeline:rewind-steps').mockClear();
    mutationFor('pipeline:rewind-grant').data = {
      granted: true,
      pipelineId: 'p-reset',
      stepId: 'step-r',
      step: { stepId: 'step-r', valid: true },
    };
    rerender();
    expect(refetchFor('pipeline:rewind-steps')).toHaveBeenCalled();

    act(() => result.current.handleRevokeRewind('step-r'));
    expect(mutationFor('pipeline:rewind-revoke').mutate).toHaveBeenCalledWith({
      pipelineId: 'p-reset',
      stepId: 'step-r',
    });
  });

  it('sends no confirmation for a pipeline never saved', () => {
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleCreatePipeline());
    act(() => result.current.handleAddStep('rewind'));
    act(() => result.current.handleConfirmRewind(result.current.pipeline!.steps[0].id, 'training'));
    expect(mutationFor('pipeline:rewind-grant').mutate).not.toHaveBeenCalled();
  });

  it('blocks a Seed step into a production org, whatever is before it, from the org it names', () => {
    queryData.set('pipeline:seed-templates', {
      templates: [{ id: 'tpl-ok', name: 'Ok', builtIn: false, valid: true, usesAi: false }],
    });
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleCreatePipeline());
    act(() => result.current.handleAddStep('approval'));
    act(() => result.current.handleAddStep('seed'));
    const seed = result.current.pipeline!.steps[1];
    act(() =>
      result.current.handleUpdateStep(seed.id, {
        config: { orgId: 'org-prod', templateId: 'tpl-ok' },
      }),
    );
    expect(result.current.runBlockers.map((blocked) => blocked.blocker)).toEqual([
      'writeRefusedOnProduction',
    ]);
    act(() =>
      result.current.handleUpdateStep(seed.id, {
        config: { orgId: 'org-dev', templateId: 'tpl-ok' },
      }),
    );
    expect(result.current.runBlockers).toEqual([]);
  });
});

/** A pipeline as `pipeline:list` lists it: with the key and the date the extension stamps. */
function listed(id: string, name: string, extra: Partial<PipelineDefinition> = {}) {
  return {
    key: `pipeline:saved:${id}`,
    savedAt: '2026-11-01T09:00:00.000Z',
    id,
    name,
    description: '',
    version: 1,
    steps: [
      {
        id: `${id}-step`,
        name: 'Wait',
        type: 'delay',
        config: { seconds: 5 },
        continueOnError: false,
      },
    ],
    triggers: [],
    variables: [],
    tags: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...extra,
  } as PipelineDefinition;
}

describe('hasUnsavedChanges — compared by id with the saved pipelines', () => {
  const saved = [listed('pipe-1', 'Nightly'), listed('pipe-2', 'Weekly')];

  it('finds none with no pipeline open', () => {
    expect(hasUnsavedChanges(undefined, saved)).toBe(false);
  });

  it('finds none in a pipeline as saved, whatever the page or the extension stamped on it', () => {
    const open = {
      ...saved[0],
      updatedAt: '2026-11-01T10:00:00.000Z',
      // The same step, its keys in another order, as an edit merged it back.
      steps: [
        {
          config: { seconds: 5 },
          continueOnError: false,
          type: 'delay',
          name: 'Wait',
          id: 'pipe-1-step',
        },
      ],
    } as PipelineDefinition;
    delete (open as Partial<{ key: string }>).key;
    expect(hasUnsavedChanges(open, saved)).toBe(false);
  });

  it.each([
    ['renamed', { name: 'Nightly refresh' }],
    ['with a step changed', { steps: [{ ...saved[0].steps[0], config: { seconds: 6 } }] }],
    [
      'with a trigger added',
      { triggers: [{ id: 't', type: 'schedule', enabled: true, config: {} }] },
    ],
  ] as const)('finds some in a saved pipeline %s', (_change, edit) => {
    expect(hasUnsavedChanges({ ...saved[0], ...edit } as PipelineDefinition, saved)).toBe(true);
  });

  it('finds none in a pipeline never saved that holds nothing but its name', () => {
    const blank = { ...listed('pipe-new', 'Renamed'), steps: [] };
    expect(hasUnsavedChanges(blank, saved)).toBe(false);
  });

  it('finds some in a pipeline never saved once it holds a step', () => {
    expect(hasUnsavedChanges(listed('pipe-new', 'New pipeline'), saved)).toBe(true);
  });
});

describe('newPipelineName', () => {
  it('names a new pipeline "New pipeline", numbered past the names already saved', () => {
    expect(newPipelineName(['Nightly'], i18n.t)).toBe('New pipeline');
    expect(newPipelineName(['New pipeline'], i18n.t)).toBe('New pipeline 2');
    expect(newPipelineName(['New pipeline', 'New pipeline 2', 'New pipeline 4'], i18n.t)).toBe(
      'New pipeline 3',
    );
  });
});

describe('useAutomationPageData — renaming, opening, starting and deleting a pipeline', () => {
  beforeEach(() => {
    queryData.set('pipeline:list', {
      pipelines: [listed('pipe-1', 'Nightly'), listed('pipe-2', 'Weekly')],
    });
  });

  it('renames the pipeline on the canvas, which then holds unsaved changes', () => {
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleLoadPipeline(listed('pipe-1', 'Nightly')));
    expect(result.current.unsavedChanges).toBe(false);

    act(() => result.current.handleRenamePipeline('Nightly refresh'));

    expect(result.current.pipeline?.name).toBe('Nightly refresh');
    expect(result.current.unsavedChanges).toBe(true);
  });

  it('opens another saved pipeline at once when the one open is as saved', () => {
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleLoadPipeline(listed('pipe-1', 'Nightly')));

    act(() => result.current.handleLoadPipeline(listed('pipe-2', 'Weekly')));

    expect(result.current.pendingSwitch).toBeNull();
    expect(result.current.pipeline?.id).toBe('pipe-2');
  });

  it('asks before opening another over unsaved changes, and keeps them when told to', () => {
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleLoadPipeline(listed('pipe-1', 'Nightly')));
    act(() => result.current.handleRenamePipeline('Nightly refresh'));

    act(() => result.current.handleLoadPipeline(listed('pipe-2', 'Weekly')));
    expect(result.current.pendingSwitch).toMatchObject({ kind: 'open' });
    expect(result.current.pipeline?.name).toBe('Nightly refresh');

    act(() => result.current.handleKeepEditing());
    expect(result.current.pendingSwitch).toBeNull();
    expect(result.current.pipeline?.name).toBe('Nightly refresh');

    act(() => result.current.handleLoadPipeline(listed('pipe-2', 'Weekly')));
    act(() => result.current.handleConfirmDiscard());
    expect(result.current.pipeline?.id).toBe('pipe-2');
    expect(result.current.unsavedChanges).toBe(false);
  });

  it('starts a new pipeline under a name no saved one has, asking first over unsaved changes', () => {
    queryData.set('pipeline:list', {
      pipelines: [listed('pipe-1', 'New pipeline'), listed('pipe-2', 'Weekly')],
    });
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleLoadPipeline(listed('pipe-2', 'Weekly')));
    act(() => result.current.handleRenamePipeline('Weekly backup'));

    act(() => result.current.handleCreatePipeline());
    expect(result.current.pendingSwitch).toEqual({ kind: 'new' });
    act(() => result.current.handleConfirmDiscard());

    expect(result.current.pipeline?.name).toBe('New pipeline 2');
    expect(result.current.pipeline?.steps).toEqual([]);
    expect(result.current.unsavedChanges).toBe(false);
  });

  it('sends no install and opens no draft prompt over unsaved changes until told they may go', () => {
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleLoadPipeline(listed('pipe-1', 'Nightly')));
    act(() => result.current.handleRenamePipeline('Nightly refresh'));

    act(() =>
      result.current.handleInstallTemplate({ id: 'tpl-1', name: 'Template', description: '' }),
    );
    expect(mutationFor('marketplace:install').mutate).not.toHaveBeenCalled();
    act(() => result.current.handleConfirmDiscard());
    expect(mutationFor('marketplace:install').mutate).toHaveBeenCalledWith({
      templateId: 'tpl-1',
    });

    act(() => result.current.handleGeneratePipeline());
    expect(result.current.showGenPrompt).toBe(false);
    expect(result.current.pendingSwitch).toEqual({ kind: 'generate' });
    act(() => result.current.handleConfirmDiscard());
    expect(result.current.showGenPrompt).toBe(true);
  });

  it('deletes a saved pipeline by its id, and says so once the extension has', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleLoadPipeline(listed('pipe-2', 'Weekly')));

    act(() => result.current.handleDeletePipeline(listed('pipe-1', 'Nightly')));
    expect(mutationFor('pipeline:delete').mutate).toHaveBeenCalledWith({ id: 'pipe-1' });
    expect(messages('“Nightly” deleted.')).toHaveLength(0);

    mutationFor('pipeline:delete').data = { id: 'pipe-1', deleted: true };
    rerender();

    expect(messages('“Nightly” deleted.')).toHaveLength(1);
    expect(refetchFor('pipeline:list')).toHaveBeenCalled();
    // Another pipeline was open: it stays.
    expect(result.current.pipeline?.id).toBe('pipe-2');
  });

  it('takes the deleted pipeline off the canvas when it was the one there', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleLoadPipeline(listed('pipe-1', 'Nightly')));

    act(() => result.current.handleDeletePipeline(listed('pipe-1', 'Nightly')));
    mutationFor('pipeline:delete').data = { id: 'pipe-1', deleted: true };
    rerender();

    expect(result.current.pipeline).toBeUndefined();
  });

  it('says in the reader’s words, naming it, that a pipeline a run holds is not deleted', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleDeletePipeline(listed('pipe-1', 'Nightly')));

    Object.assign(mutationFor('pipeline:delete'), {
      error: 'Pipeline "Nightly" is running: the run started by its schedule at … has not ended.',
      errorCode: 'PIPELINE_RUNNING',
    });
    rerender();

    expect(result.current.error).toBe('“Nightly” is running: delete it once its run has ended.');
  });

  it('finds the pipeline it had on the canvas, unsaved changes and all, after the panel went to another page', () => {
    let kept: unknown;
    const getState = vscodeApi.getState;
    const setState = vscodeApi.setState;
    vscodeApi.getState = () => kept;
    vscodeApi.setState = (state) => {
      kept = state;
    };
    try {
      const first = renderHook(() => useAutomationPageData());
      act(() => first.result.current.handleLoadPipeline(listed('pipe-1', 'Nightly')));
      act(() => first.result.current.handleRenamePipeline('Nightly refresh'));
      first.unmount();

      const again = renderHook(() => useAutomationPageData());

      expect(again.result.current.pipeline?.id).toBe('pipe-1');
      expect(again.result.current.pipeline?.name).toBe('Nightly refresh');
      expect(again.result.current.unsavedChanges).toBe(true);
    } finally {
      vscodeApi.getState = getState;
      vscodeApi.setState = setState;
    }
  });
});

describe('useAutomationPageData — a dry run', () => {
  beforeEach(() => {
    queryData.set('pipeline:list', { pipelines: [listed('pipe-1', 'Nightly')] });
  });

  /** The pipeline `pipe-1` on the canvas, its dry run asked for and going. */
  function startDryRun() {
    const hook = renderHook(() => useAutomationPageData());
    act(() => hook.result.current.handleLoadPipeline(listed('pipe-1', 'Nightly')));
    act(() => hook.result.current.handleDryRunPipeline());
    Object.assign(mutationFor('pipeline:execute'), { loading: true, requestId: 'wv-dry-1' });
    hook.rerender();
    return hook;
  }

  it('asks the run’s own route with dryRun, and says the run going is a dry run', () => {
    const { result } = startDryRun();

    expect(mutationFor('pipeline:execute').mutate).toHaveBeenCalledWith(
      expect.objectContaining({ dryRun: true, variables: {} }),
    );
    expect(result.current.dryRunning).toBe(true);
    expect(result.current.executionData?.dryRun).toBe(true);
  });

  it('sends a run with no dryRun, and draws it as a run', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleLoadPipeline(listed('pipe-1', 'Nightly')));
    act(() => result.current.handleRunPipeline());
    mutationFor('pipeline:execute').loading = true;
    rerender();

    expect(mutationFor('pipeline:execute').mutate.mock.calls[0][0]).not.toHaveProperty('dryRun');
    expect(result.current.dryRunning).toBe(false);
    expect(result.current.executionData?.dryRun).toBeUndefined();
  });

  it('keeps what the dry run would do once it ends, asks no history, and says nothing was written', () => {
    const { result, rerender } = startDryRun();
    refetchFor('pipeline:history').mockClear();

    Object.assign(mutationFor('pipeline:execute'), {
      loading: false,
      data: {
        pipelineId: 'pipe-1',
        pipelineName: 'Nightly',
        status: 'completed',
        dryRun: true,
        duration: 2_000,
        startTime: '2026-11-20T02:00:00.000Z',
        stepResults: [
          {
            stepId: 'pipe-1-step',
            stepName: 'Wait',
            stepType: 'delay',
            status: 'completed',
            summary: 'Would wait 5 seconds: a simulation does not wait.',
            output: { dryRun: true },
          },
        ],
      },
    });
    rerender();

    const kept = result.current.dryRunResult;
    expect(kept?.dryRun).toBe(true);
    expect(kept?.status).toBe('completed');
    expect(kept?.steps[0].summary).toBe('Would wait 5 seconds: a simulation does not wait.');
    expect(refetchFor('pipeline:history')).not.toHaveBeenCalled();
    expect(messages('The simulation of “Nightly” ended: nothing was written.')).toHaveLength(1);
    expect(result.current.error).toBeNull();

    act(() => result.current.dismissDryRun());
    expect(result.current.dryRunResult).toBeUndefined();
  });

  it('says where a dry run would stop, as news, not as a failure of the page', () => {
    const { result, rerender } = startDryRun();
    Object.assign(mutationFor('pipeline:execute'), {
      loading: false,
      data: {
        pipelineId: 'pipe-1',
        status: 'failed',
        dryRun: true,
        stepResults: [
          {
            stepId: 'pipe-1-step',
            stepName: 'Seed',
            stepType: 'seed',
            status: 'failed',
            error: 'Seed "Seed" would be refused: the org has 2 MB left.',
          },
        ],
      },
    });
    rerender();

    const [said] = notifications.filter((n) => n.message.startsWith('The simulation of “Nightly”'));
    expect(said.level).toBe('warning');
    expect(said.message).toBe(
      'The simulation of “Nightly” stops where its run would stop, and wrote nothing: Seed "Seed" would be refused: the org has 2 MB left.',
    );
    expect(result.current.error).toBeNull();
    expect(result.current.dryRunResult?.steps[0].status).toBe('failed');
  });

  it('keeps a dry run’s result for its own pipeline, not for the next one on the canvas', () => {
    queryData.set('pipeline:list', {
      pipelines: [listed('pipe-1', 'Nightly'), listed('pipe-2', 'Weekly')],
    });
    const { result, rerender } = startDryRun();
    Object.assign(mutationFor('pipeline:execute'), {
      loading: false,
      data: { pipelineId: 'pipe-1', status: 'completed', dryRun: true, stepResults: [] },
    });
    rerender();
    expect(result.current.dryRunResult).toBeDefined();

    act(() => result.current.handleLoadPipeline(listed('pipe-2', 'Weekly')));
    expect(result.current.dryRunResult).toBeUndefined();
  });

  it('says in the reader’s words that a simulation is not available yet', () => {
    const { result, rerender } = startDryRun();
    Object.assign(mutationFor('pipeline:execute'), {
      loading: false,
      error: 'A simulation of a pipeline is not available here: nothing ran.',
      errorCode: 'DRY_RUN_UNAVAILABLE',
    });
    rerender();

    expect(result.current.error).toBe(
      'A simulation is not available yet, and nothing ran: try again once SandForge has finished starting.',
    );
  });

  it('says in the reader’s words, naming it, that a run on this machine already holds the pipeline', () => {
    const { result, rerender } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleLoadPipeline(listed('pipe-1', 'Nightly')));
    act(() => result.current.handleRunPipeline());
    Object.assign(mutationFor('pipeline:execute'), {
      error:
        'Pipeline "Nightly" is already running on this machine: a run of the command line started at …',
      errorCode: 'PIPELINE_RUNNING',
    });
    rerender();

    expect(result.current.error).toBe(
      '“Nightly” is already running on this machine, from another window or from the command line: run it again once that run has ended.',
    );
  });
});

describe('useAutomationPageData — a schedule handed over to a launcher', () => {
  const OUTSIDE = {
    since: '2026-11-20T08:00:00.000Z',
    runner: 'cron' as const,
    file: 'nightly.sandforge-pipeline.json',
    digest: `sha256:${'a'.repeat(64)}`,
  };
  const schedule = {
    id: 'tr-1',
    type: 'schedule' as const,
    enabled: true,
    config: { cron: '0 2 * * *', timezone: 'UTC' },
  };

  it('exports only a pipeline saved as the canvas holds it', () => {
    queryData.set('pipeline:list', { pipelines: [listed('pipe-1', 'Nightly')] });
    const { result } = renderHook(() => useAutomationPageData());

    act(() => result.current.handleCreatePipeline());
    expect(result.current.exportable).toBe(false);

    act(() => result.current.handleLoadPipeline(listed('pipe-1', 'Nightly')));
    expect(result.current.exportable).toBe(true);
    expect(result.current.savedPipeline?.id).toBe('pipe-1');

    act(() => result.current.handleRenamePipeline('Nightly refresh'));
    expect(result.current.exportable).toBe(false);
  });

  it('takes the pipeline as handed over onto the canvas, so a later Save keeps its schedule off', () => {
    queryData.set('pipeline:list', {
      pipelines: [listed('pipe-1', 'Nightly', { triggers: [schedule] })],
    });
    const { result } = renderHook(() => useAutomationPageData());
    act(() =>
      result.current.handleLoadPipeline(listed('pipe-1', 'Nightly', { triggers: [schedule] })),
    );
    refetchFor('pipeline:list').mockClear();

    const handedOver = listed('pipe-1', 'Nightly', {
      triggers: [{ ...schedule, enabled: false }],
      runsOutside: OUTSIDE,
    });
    act(() => result.current.handleHandedOver(handedOver));

    expect(refetchFor('pipeline:list')).toHaveBeenCalled();
    expect(result.current.pipeline?.runsOutside).toEqual(OUTSIDE);
    act(() => result.current.handleSavePipeline());
    const [{ config }] = mutationFor('pipeline:save').mutate.mock.calls[0] as [
      { config: PipelineDefinition },
    ];
    expect(config.triggers[0].enabled).toBe(false);
    expect(config.runsOutside).toEqual(OUTSIDE);
  });

  it('gives the schedule back on the canvas, and says what started it until the pipeline changes', () => {
    const handedOver = listed('pipe-1', 'Nightly', {
      triggers: [{ ...schedule, enabled: false }],
      runsOutside: OUTSIDE,
    });
    queryData.set('pipeline:list', { pipelines: [handedOver, listed('pipe-2', 'Weekly')] });
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleLoadPipeline(handedOver));

    act(() => result.current.handleResumeSchedule());

    expect(result.current.pipeline?.runsOutside).toBeUndefined();
    expect(result.current.pipeline?.triggers[0].enabled).toBe(true);
    expect(result.current.resumedFrom).toBe('cron');
    // Given back once saved: until then the canvas holds unsaved changes.
    expect(result.current.unsavedChanges).toBe(true);

    act(() => result.current.handleConfirmDiscard());
    act(() => result.current.handleLoadPipeline(listed('pipe-2', 'Weekly')));
    act(() => result.current.handleConfirmDiscard());
    expect(result.current.resumedFrom).toBeUndefined();
  });

  it('says the exported file lacks what was saved since, for the pipeline on the canvas alone', () => {
    const handedOver = listed('pipe-1', 'Nightly', { runsOutside: OUTSIDE });
    queryData.set('pipeline:list', {
      pipelines: [handedOver, listed('pipe-2', 'Weekly')],
      outside: [{ pipelineId: 'pipe-1', matches: false }],
    });
    const { result } = renderHook(() => useAutomationPageData());

    act(() => result.current.handleLoadPipeline(handedOver));
    expect(result.current.outsideStale).toBe(true);
    expect(result.current.historyOutside).toEqual([
      { pipelineId: 'pipe-1', name: 'Nightly', runsOutside: OUTSIDE },
    ]);

    act(() => result.current.handleLoadPipeline(listed('pipe-2', 'Weekly')));
    expect(result.current.outsideStale).toBe(false);
  });

  it('finds the exported file up to date when the extension says it matches', () => {
    const handedOver = listed('pipe-1', 'Nightly', { runsOutside: OUTSIDE });
    queryData.set('pipeline:list', {
      pipelines: [handedOver],
      outside: [{ pipelineId: 'pipe-1', matches: true, digest: OUTSIDE.digest }],
    });
    const { result } = renderHook(() => useAutomationPageData());
    act(() => result.current.handleLoadPipeline(handedOver));
    expect(result.current.outsideStale).toBe(false);
  });
});
