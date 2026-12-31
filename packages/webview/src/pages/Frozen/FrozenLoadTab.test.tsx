import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import type {
  FrozenLoadPlanInfo,
  FrozenLoadProgress,
  FrozenLoadReportInfo,
  FrozenStatusInfo,
} from '@sandforge/shared';
import { FrozenLoadTab } from './FrozenLoadTab';
import { useFrozenStore } from '../../stores/useFrozenStore';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { WRITE_RUN_TIMEOUT_MS } from '../../hooks/writeRunTimeout';
import { confirmFromTheKeyboard, keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';

const ORGS = [
  { id: 'org-dev', alias: 'DEV-SANDBOX', status: 'connected', orgType: 'Sandbox', tags: [] },
  { id: 'org-qa', alias: 'QA-SANDBOX', status: 'connected', orgType: 'Sandbox', tags: [] },
];

vi.mock('../../stores/useOrgStore', () => ({
  useOrgStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ orgs: ORGS, selectedOrgId: 'org-dev' }),
}));

/** What each bridge request answers, by its type, as the tab reads it. */
interface Answer {
  data?: unknown;
  loading?: boolean;
  error?: string | null;
  requestId?: string | null;
}
const answers: Record<string, Answer> = {};
const mutate = vi.fn();
/** The options each request was asked with, by its type. */
const askedWith: Record<string, unknown> = {};

/** What the tab's mute boxes ask the host directly: whether the target's user may assign permission sets. */
const posted = vi.hoisted(() => [] as Array<{ payload: { id: string; type: string } }>);
vi.mock('../../hooks/useVSCodeApi', () => {
  const api = {
    postMessage: (message: unknown) =>
      posted.push(message as { payload: { id: string; type: string } }),
    getState: () => undefined,
    setState: () => undefined,
  };
  return { useVSCodeApi: () => api, getVscodeApi: () => api };
});

/** Answer every `org:assign-right` the tab sent, as the host does each. */
function answerRights(payload: { orgId: string; cannotAssign?: true }): void {
  const asked = posted.filter((envelope) => envelope.payload.type === 'org:assign-right');
  if (asked.length === 0) throw new Error('The tab asked no org:assign-right');
  act(() => {
    for (const envelope of asked) {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: `host-${envelope.payload.id}`,
            type: 'org:assign-right:response',
            timestamp: Date.now(),
            correlationId: envelope.payload.id,
            payload,
          },
        }),
      );
    }
  });
}

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (requestType: string, options?: unknown) => ({
    ...((askedWith[requestType] = options), {}),
    mutate: (payload?: Record<string, unknown>) => mutate(requestType, payload),
    data: answers[requestType]?.data ?? null,
    loading: answers[requestType]?.loading ?? false,
    error: answers[requestType]?.error ?? null,
    requestId: answers[requestType]?.requestId ?? null,
    reset: vi.fn(),
  }),
}));

/** A load recorded in `orgId`, as `frozen:status` counts it. */
function loadInto(orgId: string, loadedAt: string, accounts: number) {
  return {
    orgId,
    loadedAt,
    created: [{ objectApiName: 'Account', count: accounts }],
    linked: 0,
    recorded: true,
  };
}

const STATUS: FrozenStatusInfo = {
  configured: true,
  sasDir: '/sas',
  datasetDir: '/sas/dataset',
  salt: { present: true, fingerprint: 'abc123def456' },
  mockDetectionConfigured: true,
  selection: null,
  manifest: {
    version: '1.0.0',
    status: 'frozen',
    frozenAt: '2026-09-24T09:00:00.000Z',
    source: { orgId: 'org-src', decisionDate: '2026-09-24' },
    saltFingerprint: 'abc123def456',
    rulesVersion: '1.0.0',
    volumetry: { budgetMax: 100, measured: { Account: 3 }, measuredAt: '2026-09-24' },
    controls: {
      nonReidentification: { passed: true, checks: [], author: 'qa', checkedAt: '2026-09-24' },
      dryRunLoad: null,
      author: 'qa',
      date: '2026-09-24',
    },
  },
  lastLoad: null,
  lastLoads: [],
  lastVerifies: [],
  loadRecords: [
    loadInto('org-dev', '2026-09-24T10:05:00.000Z', 1),
    loadInto('org-qa', '2026-09-24T11:05:00.000Z', 4),
  ],
};

const PLAN: FrozenLoadPlanInfo = {
  orgId: 'org-dev',
  mode: { pilot: false, reload: true },
  plannedAt: '2026-10-09T10:00:00.000Z',
  perObject: [
    {
      objectApiName: 'Account',
      fromFiles: 3,
      toInsert: 1,
      reusedByKeys: 2,
      reusedFromCatalog: 0,
      fieldsDropped: 1,
      picklistsRewritten: 0,
      notSent: 0,
      toPurge: 5,
      toDeactivate: 0,
    },
    {
      objectApiName: 'Pricebook2',
      fromFiles: 1,
      toInsert: 0,
      reusedByKeys: 0,
      reusedFromCatalog: 1,
      fieldsDropped: 0,
      picklistsRewritten: 3,
      notSent: 0,
      toPurge: 0,
      toDeactivate: 0,
    },
  ],
  excludedObjects: [],
  removals: [],
  placeholders: [
    {
      objectApiName: 'Contact',
      field: 'Owner__c',
      placeholderObjectApiName: 'Owner__c',
      placeholderName: 'PLACEHOLDER',
      affectedRecords: 2,
    },
  ],
  requiredDefaults: [],
  recordTypeIssues: 0,
  personContacts: 0,
  earlierLoads: 2,
};

/** The report of a load that wrote nothing worth a line. */
const REPORT: FrozenLoadReportInfo = {
  status: 'completed',
  orgId: 'org-dev',
  mode: { pilot: false, reload: false },
  startedAt: '2026-10-09T10:00:00.000Z',
  durationMs: 10,
  alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
  placeholders: [],
  requiredDefaults: [],
  perObject: [],
  pass2: { resolved: 0, unresolved: [] },
  personContact: { restored: 0, unresolved: [] },
  purge: { deleted: {}, deactivated: {}, failures: [] },
  mappingPath: '',
  contractPath: '',
};

const tab = () => <FrozenLoadTab onRefetchStatus={vi.fn()} />;

/** The cells of each row of the preview table, the header row first. */
function previewRows(): string[][] {
  return within(screen.getByTestId('frozen-preview'))
    .getAllByRole('row')
    .map((row) =>
      Array.from(row.querySelectorAll('th, td')).map((cell) => cell.textContent?.trim() ?? ''),
    );
}

describe('FrozenLoadTab', () => {
  beforeEach(() => {
    for (const key of Object.keys(answers)) delete answers[key];
    mutate.mockReset();
    posted.length = 0;
    useNotificationStore.setState({ notifications: [] });
    // A target picked: the tab offers none until one is (see "the target").
    useFrozenStore.setState({
      status: STATUS,
      targetOrgId: 'org-dev',
      progress: [],
      loadReport: null,
      verdict: null,
      lastError: null,
    });
  });

  it('says in the ribbon what the dataset was frozen from and where the load writes', async () => {
    render(tab());
    const ribbon = await screen.findByTestId('org-ribbon');
    expect(ribbon.textContent).toContain('Frozen from');
    expect(ribbon.textContent).toContain('Written into');
    expect(screen.getByTestId('org-ribbon-target-name').textContent).toBe('DEV-SANDBOX');
    // This machine no longer holds the source, and the manifest kept no alias:
    // said in words, its id second. Printed as its name, the id read as an
    // alias nobody had given.
    expect(screen.getByTestId('org-ribbon-source-name').textContent).toBe(
      'An org this machine no longer holds',
    );
    expect(screen.getByTestId('org-ribbon-source-id').textContent).toBe('org-src');
  });

  it('names the source by the alias the manifest kept, and says a target not picked yet', async () => {
    const manifest = STATUS.manifest;
    if (manifest === null || manifest === undefined) throw new Error('the fixture has a manifest');
    useFrozenStore.setState({
      status: {
        ...STATUS,
        manifest: { ...manifest, source: { ...manifest.source, orgAlias: 'Frozen-Source' } },
      },
      targetOrgId: '',
    });
    render(tab());
    expect((await screen.findByTestId('org-ribbon-source-name')).textContent).toBe('Frozen-Source');
    expect(screen.getByTestId('org-ribbon-target-name').textContent).toBe('Not chosen');
  });

  it('lists the guards a load meets in plain words, without the salt, which only an extraction needs', () => {
    render(tab());

    const guards = screen.getByTestId('frozen-guards').textContent ?? '';
    expect(guards).toContain('Never a production org');
    expect(guards).toContain('Checks the target mocks its callouts');
    expect(guards).not.toMatch(/salt/i);
    expect(guards).not.toContain('Sandbox only');
  });

  it('says what the orgs listed as protected change, none included', () => {
    // "0 protected orgs" under "Safety checks" read as a protection missing.
    render(tab());
    const guards = screen.getByTestId('frozen-guards');
    expect(guards.textContent).toContain('No other org refused: none is listed as protected');
    expect(guards.textContent).not.toMatch(/\b0\b/);

    act(() =>
      useFrozenStore.setState((state) => ({
        config: { ...state.config, protectedOrgIds: ['org-a', 'org-b'] } as typeof state.config,
      })),
    );
    expect(guards.textContent).toContain('Refuses 2 other orgs, listed as protected');
  });

  describe('the last load, and taking it back', () => {
    // One mapping per sas, a load into a second org replaced the first org's,
    // and the card offered only the load the sas held last.
    it('shows the load into the selected target', () => {
      render(tab());

      expect(screen.getByTestId('frozen-removal-loaded').textContent).toContain('DEV-SANDBOX');
    });

    it('shows the load into another target once it is selected, and removes that one', () => {
      render(tab());

      fireEvent.click(screen.getByTestId('frozen-load-target'));
      fireEvent.click(screen.getByTestId('frozen-load-target-option-org-qa'));

      expect(screen.getByTestId('frozen-removal-loaded').textContent).toContain('QA-SANDBOX');
      fireEvent.click(screen.getByTestId('frozen-removal-remove'));
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'QA-SANDBOX' } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      expect(mutate).toHaveBeenCalledWith('frozen:remove', {
        targetOrgId: 'org-qa',
        loadedAt: '2026-09-24T11:05:00.000Z',
      });
    });

    it('shows beside the last load the one a call alone is left of, each with its own way out', () => {
      const at = '2026-09-24T12:05:00.000Z';
      useFrozenStore.setState({
        status: {
          ...STATUS,
          loadRecords: [
            loadInto('org-dev', '2026-09-24T11:05:00.000Z', 4),
            {
              ...loadInto('org-dev', at, 0),
              created: [],
              forItsCall: true,
              inFlightCall: { objectApiName: 'Contact', rows: 150, at, datable: true },
            },
          ],
        },
      });

      render(tab());

      const [call, last] = screen.getAllByTestId('frozen-removal');
      expect(call?.textContent).toContain("Delete what a load's call left");
      expect(call?.textContent).toContain('Delete what the call left');
      expect(last?.textContent).toContain('Delete the records this load created');
      expect(last?.textContent).not.toContain('stopped during');
    });

    it('shows no load for a target none went into', () => {
      useFrozenStore.setState({
        status: { ...STATUS, loadRecords: [loadInto('org-qa', '2026-09-24T11:05:00.000Z', 4)] },
      });

      render(tab());

      expect(screen.queryByTestId('frozen-removal')).toBeNull();
    });
  });

  describe('cancelling the load it started', () => {
    it('waits on a load as long as any write run, and never offers to try it again', () => {
      render(tab());

      expect(askedWith['frozen:load']).toMatchObject({
        timeoutMs: WRITE_RUN_TIMEOUT_MS,
        runOutlivesWait: true,
      });
    });

    it('offers no cancel while no load runs', () => {
      render(tab());

      expect(screen.queryByTestId('frozen-load-cancel')).toBeNull();
    });

    it('sends execution:abort with the id of the load, and is not offered twice', () => {
      answers['frozen:load'] = { loading: true, requestId: 'req-load-7' };
      render(tab());

      fireEvent.click(screen.getByTestId('frozen-load-cancel'));

      expect(mutate).toHaveBeenCalledWith('execution:abort', { operationId: 'req-load-7' });
      expect(screen.getByTestId('frozen-load-cancel').getAttribute('aria-disabled')).toBe('true');
      expect(screen.getByTestId('frozen-load-stopping').textContent).toContain('next write');
      fireEvent.click(screen.getByTestId('frozen-load-cancel'));
      expect(mutate.mock.calls.filter(([type]) => type === 'execution:abort')).toHaveLength(1);
    });

    it('keeps the keyboard on Load, then on the title of the progress, then on the report or on why it failed', () => {
      const { rerender } = render(tab());
      const step = (state: Partial<ReturnType<typeof useFrozenStore.getState>>): void => {
        act(() => useFrozenStore.setState(state));
        rerender(tab());
      };
      const PROGRESS: FrozenLoadProgress = {
        phase: 'insert',
        status: 'started',
        message: 'Inserting Account',
        progress: 40,
      };
      const start = (): void => {
        pressFromTheKeyboard(screen.getByTestId('frozen-load-run'));
        answers['frozen:load'] = { loading: true, requestId: 'req-load-7' };
        step({ progress: [] });
        expect(keyboardOn()).toBe('frozen-load-run');
        step({ progress: [PROGRESS] });
        expect(keyboardOn()).toBe('frozen-load-progress-title');
      };

      start();
      answers['frozen:load'] = {};
      step({ loadReport: REPORT });
      expect(keyboardOn()).toBe('frozen-load-report-title');

      start();
      // Its Stop goes with the load: what became of it has the keyboard.
      act(() => screen.getByTestId('frozen-load-cancel').focus());
      answers['frozen:load'] = {};
      step({
        lastError: {
          source: 'frozen:load',
          message: 'Cancelled.',
          code: 'LOAD_CANCELLED',
          retryable: false,
        },
      });
      expect(keyboardOn()).toBe('frozen-error');
    });

    it('says so when the extension refuses the cancel, and offers it again', () => {
      answers['frozen:load'] = { loading: true, requestId: 'req-load-7' };
      const { rerender } = render(tab());
      fireEvent.click(screen.getByTestId('frozen-load-cancel'));

      answers['execution:abort'] = { data: { success: false, error: 'Operation not found' } };
      rerender(tab());

      expect(useNotificationStore.getState().notifications).toEqual([
        expect.objectContaining({ level: 'warning', title: 'Could not stop the load' }),
      ]);
      expect(screen.getByTestId('frozen-load-cancel').getAttribute('aria-disabled')).toBeNull();
    });
  });

  describe('a dataset that does not say it left out the encrypted fields it read masked', () => {
    const WITH_COVERAGE = (encryptedNotKept?: string[]): FrozenStatusInfo => ({
      ...STATUS,
      manifest: STATUS.manifest && {
        ...STATUS.manifest,
        coverage: {
          objects: 2,
          truncated: false,
          maxNodes: 50,
          unboundedObjects: [],
          filesLeftOut: [],
          ...(encryptedNotKept ? { encryptedNotKept } : {}),
        },
      },
    });

    it('offers to write the fields the target encrypts as the dataset holds them, and asks the load and its preview to once ticked', () => {
      useFrozenStore.setState({ status: WITH_COVERAGE() });
      render(tab());

      fireEvent.click(screen.getByTestId('frozen-load-preview'));
      fireEvent.click(screen.getByTestId('frozen-load-write-encrypted'));
      fireEvent.click(screen.getByTestId('frozen-load-preview'));
      fireEvent.click(screen.getByTestId('frozen-load-run'));

      expect(mutate.mock.calls).toEqual([
        ['frozen:load:preview', { targetOrgId: 'org-dev' }],
        ['frozen:load:preview', { targetOrgId: 'org-dev', writeEncrypted: true }],
        ['frozen:load', { targetOrgId: 'org-dev', writeEncrypted: true }],
      ]);
      expect(screen.getByText(/may hold masks such as \*\*\*\*1234/)).toBeDefined();
    });

    it('offers beside Load the box that mutes the target’s automation, and asks the load to once ticked', () => {
      useFrozenStore.setState({ status: WITH_COVERAGE([]) });
      render(tab());
      expect((screen.getByTestId('frozen-load-mute-toggle') as HTMLInputElement).checked).toBe(
        false,
      );
      fireEvent.click(screen.getByTestId('frozen-load-run'));

      fireEvent.click(screen.getByTestId('frozen-load-mute-toggle'));
      fireEvent.click(screen.getByTestId('frozen-load-preview'));
      fireEvent.click(screen.getByTestId('frozen-load-run'));

      expect(mutate.mock.calls).toEqual([
        ['frozen:load', { targetOrgId: 'org-dev' }],
        // Its preview writes nothing and assigns nothing: it plans the mute,
        // as a dry run with --mute-automation does, to say what still sends.
        ['frozen:load:preview', { targetOrgId: 'org-dev', muteAutomation: true }],
        ['frozen:load', { targetOrgId: 'org-dev', muteAutomation: true }],
      ]);
    });

    it('offers beside Load no mute to a user the target says cannot assign permission sets, says why, and loads unmuted', () => {
      useFrozenStore.setState({ status: WITH_COVERAGE([]) });
      render(tab());
      fireEvent.click(screen.getByTestId('frozen-load-mute-toggle'));
      expect(
        posted
          .filter((envelope) => envelope.payload.type === 'org:assign-right')
          .map((envelope) => (envelope.payload as { payload?: unknown }).payload),
      ).toEqual([{ orgId: 'org-dev' }]);

      answerRights({ orgId: 'org-dev', cannotAssign: true });

      expect(screen.queryByTestId('frozen-load-mute-toggle')).toBeNull();
      expect(screen.getByTestId('frozen-load-mute-no-right').textContent).toMatch(
        /^Muting isn't offered: it assigns permission sets to the user the run writes as in DEV-SANDBOX/,
      );
      fireEvent.click(screen.getByTestId('frozen-load-preview'));
      fireEvent.click(screen.getByTestId('frozen-load-run'));
      expect(mutate.mock.calls).toEqual([
        ['frozen:load:preview', { targetOrgId: 'org-dev' }],
        ['frozen:load', { targetOrgId: 'org-dev' }],
      ]);
    });

    it('offers under it the box that accepts the emails, never ticked, and asks the load and its preview with it', () => {
      // A load sent the emails of what still ran with no question.
      useFrozenStore.setState({ status: WITH_COVERAGE([]) });
      render(tab());
      const box = screen.getByTestId('frozen-load-accept-emails') as HTMLInputElement;
      expect(box.checked).toBe(false);
      expect(box.closest('label')?.textContent).toBe(
        'Load even though DEV-SANDBOX delivers the emails its automation sends as the load ' +
          'writes, or would not say whether it does',
      );

      fireEvent.click(box);
      fireEvent.click(screen.getByTestId('frozen-load-preview'));
      fireEvent.click(screen.getByTestId('frozen-load-run'));

      expect(mutate.mock.calls).toEqual([
        ['frozen:load:preview', { targetOrgId: 'org-dev', acceptEmails: true }],
        ['frozen:load', { targetOrgId: 'org-dev', acceptEmails: true }],
      ]);
    });

    it('offers the box that accepts what the target runs as the records go in, never ticked, and asks the load and its preview with it', () => {
      // A load asked nothing of what runs as it inserts: a flow that deleted
      // each record the second it went in ran unasked.
      useFrozenStore.setState({ status: WITH_COVERAGE([]) });
      render(tab());
      const box = screen.getByTestId('frozen-load-accept-automation') as HTMLInputElement;
      expect(box.checked).toBe(false);
      expect(box.closest('label')?.textContent).toBe(
        'Load although DEV-SANDBOX runs automation as the records go in',
      );

      fireEvent.click(screen.getByTestId('frozen-load-run'));
      fireEvent.click(box);
      fireEvent.click(screen.getByTestId('frozen-load-preview'));
      fireEvent.click(screen.getByTestId('frozen-load-run'));

      expect(mutate.mock.calls).toEqual([
        ['frozen:load', { targetOrgId: 'org-dev' }],
        ['frozen:load:preview', { targetOrgId: 'org-dev', acceptAutomation: true }],
        ['frozen:load', { targetOrgId: 'org-dev', acceptAutomation: true }],
      ]);
    });

    it('says in the preview what the target runs as the load writes, and that a load would be refused for it', () => {
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            mode: { pilot: false, reload: false },
            automation: {
              firing: [
                {
                  objectApiName: 'OpportunityLineItem',
                  kind: 'flow',
                  name: 'GC Gate OLI Delete',
                  writes: ['insert'],
                },
              ],
              accepted: false,
              refused: { code: 'AUTOMATION_NOT_ACCEPTED', message: 'DEV-SANDBOX runs…' },
            },
          },
        },
      };
      render(tab());

      expect(screen.getByTestId('frozen-preview-automation-firing').textContent).toBe(
        'OpportunityLineItem — Flow: GC Gate OLI Delete, as its records are inserted',
      );
      expect(screen.getByTestId('frozen-preview-automation-verdict').textContent).toBe(
        'A load would be refused, nothing written, unless you tick “Load although DEV-SANDBOX ' +
          'runs automation as the records go in”, or mute it.',
      );
    });

    it('says in the preview what the emails come to, and that a load would be refused for them', () => {
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            mode: { pilot: false, reload: false },
            emails: {
              counted: [],
              verdict: 'asks',
              deliverability: { reading: { level: 'all' }, senders: [] },
              accepted: false,
              refused: { code: 'EMAILS_NOT_ACCEPTED', message: 'DEV-SANDBOX delivers…' },
            },
          },
        },
      };
      render(tab());

      expect(screen.getByTestId('frozen-preview-emails-verdict').textContent).toContain(
        'the load would be refused, nothing written, unless you tick “Load even though ' +
          'DEV-SANDBOX delivers the emails”',
      );
    });

    it('says in the preview the API requests a load would take, and that it would be refused for them', () => {
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            mode: { pilot: false, reload: false },
            apiRequests: {
              verdict: 'exceeds',
              estimate: 1830,
              remaining: 120,
              max: 15000,
              refused: { code: 'API_BUDGET_EXCEEDED', message: 'The run takes about 1830…' },
            },
          },
        },
      };
      render(tab());

      expect(screen.getByTestId('frozen-preview-api-requests').textContent).toBe(
        'API requests: about 1,830, more than the 120 DEV-SANDBOX has left of its 15,000 a ' +
          'day: the load would be refused.',
      );
    });

    it('says in the preview the data storage a load would take, that it would be refused past what is left, and the ways out', () => {
      // A preview of a dataset of 17.8 MB into a trap org of 5 MB said nothing
      // of the storage, and only the load was refused for it.
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            mode: { pilot: false, reload: false },
            storage: {
              estimateMB: 17.71,
              remainingMB: 5,
              maxMB: 5,
              refusal: {
                code: 'FROZEN_STORAGE_EXCEEDED',
                message: 'The load was refused before it wrote anything…',
              },
            },
          },
        },
      };
      render(tab());

      expect(screen.getByTestId('frozen-preview-storage').textContent).toBe(
        'Data storage: about 17.8 MB, more than the 5 MB DEV-SANDBOX has left of its 5 MB: the ' +
          'load would be refused. Load a pilot first, one root folder of it; or extract a smaller ' +
          'dataset: lower the budget in the configuration, then run the selection and the ' +
          'extraction again; or free data storage in DEV-SANDBOX.',
      );
    });

    it('says in the preview what its gate took off what the target has left: what another run from this machine is still writing', () => {
      // "0.5 MB, more than the 5 MB DEV-SANDBOX has left" read as a refusal
      // made in error: the gate had taken off what the other run was writing.
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            mode: { pilot: false, reload: false },
            storage: {
              estimateMB: 0.5,
              remainingMB: 5,
              maxMB: 5,
              uncountedWrites: { mb: 4.8, runs: 1, minutes: 2, writing: 1 },
              refusal: {
                code: 'FROZEN_STORAGE_EXCEEDED',
                message: 'The load was refused before it wrote anything…',
              },
            },
          },
        },
      };
      render(tab());

      expect(screen.getByTestId('frozen-preview-storage').textContent).toBe(
        'Data storage: about 0.5 MB, more than the 5 MB DEV-SANDBOX has left of its 5 MB: the ' +
          'load would be refused. Of what the org says it has left, about 4.8 MB is taken by ' +
          'what runs from this machine wrote to it in the last 10 minutes, or are still ' +
          'writing, which Salesforce has not counted yet. Load a pilot first, one root folder ' +
          'of it; or extract a smaller dataset: lower the budget in the configuration, then run ' +
          'the selection and the extraction again; or free data storage in DEV-SANDBOX.',
      );
    });

    it('says in the preview of a pilot the data storage of its root folder, and ways out that name no pilot', () => {
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            mode: { pilot: true, reload: false },
            storage: {
              estimateMB: 1.204,
              remainingMB: 1,
              maxMB: 5,
              pilot: true,
              refusal: {
                code: 'FROZEN_STORAGE_EXCEEDED',
                message: 'The pilot was refused before it wrote anything…',
              },
            },
          },
        },
      };
      render(tab());

      expect(screen.getByTestId('frozen-preview-storage').textContent).toBe(
        'Data storage: about 1.21 MB, more than the 1 MB DEV-SANDBOX has left of its 5 MB: the ' +
          'load would be refused. Extract a smaller dataset: lower the budget in the ' +
          'configuration, then run the selection and the extraction again; or free data ' +
          'storage in DEV-SANDBOX.',
      );
    });

    it('says in the preview the data storage a load that fits would take, and what a reload frees first', () => {
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            mode: { pilot: false, reload: true },
            storage: { estimateMB: 0.0123, remainingMB: 4, maxMB: 5, freedMB: 0.004 },
          },
        },
      };
      render(tab());

      expect(screen.getByTestId('frozen-preview-storage').textContent).toBe(
        'Data storage: about 0.02 MB, of the 4 MB DEV-SANDBOX has left of its 5 MB. The records ' +
          'the reload deletes free about 0.01 MB of it first.',
      );
    });

    it('offers nothing of it for a dataset that says which encrypted fields it left out, none or some', () => {
      for (const encryptedNotKept of [[], ['Contact.SSN__c']]) {
        useFrozenStore.setState({ status: WITH_COVERAGE(encryptedNotKept) });
        const { unmount } = render(tab());

        expect(screen.queryByTestId('frozen-load-write-encrypted')).toBeNull();
        unmount();
      }
    });

    it('names, in the preview and in the report, the fields it leaves out as they may hold masks', () => {
      const masked = {
        objectApiName: 'Contact',
        field: 'SSN__c',
        reason: 'may-hold-masks' as const,
        affectedRecords: 2,
      };
      answers['frozen:load:preview'] = { data: { plan: { ...PLAN, removals: [masked] } } };
      const report: FrozenLoadReportInfo = {
        status: 'completed',
        orgId: 'org-dev',
        mode: { pilot: false, reload: false },
        startedAt: '2026-10-09T10:00:00.000Z',
        durationMs: 10,
        alignment: {
          excludedObjects: [],
          removals: [masked],
          adjustments: [],
          recordTypeIssues: [],
        },
        placeholders: [],
        requiredDefaults: [],
        perObject: [],
        pass2: { resolved: 0, unresolved: [] },
        personContact: { restored: 0, unresolved: [] },
        purge: { deleted: {}, deactivated: {}, failures: [] },
        mappingPath: '',
        contractPath: '',
      };
      useFrozenStore.setState({ loadReport: report });

      render(tab());

      for (const testId of ['frozen-preview-may-hold-masks', 'frozen-report-may-hold-masks']) {
        expect(screen.getByTestId(testId).textContent).toContain(
          'Left out, encrypted in this org: Contact.SSN__c (2).',
        );
      }
      // Not asked to mute, the report says nothing of it.
      expect(screen.queryByTestId('frozen-load-report-muted')).toBeNull();
    });

    it('says by field, in the preview and in the report, the picklist values the org does not take', () => {
      const adjusted = {
        objectApiName: 'Contact',
        field: 'Level__c',
        referenceId: 'Contact-000001',
        value: 'Of the source alone',
        rule: { action: 'clear' as const },
        scope: 'global' as const,
      };
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            picklistValuesRewritten: [
              { objectApiName: 'Contact', field: 'Level__c', scope: 'global', records: 2 },
            ],
            requiredDefaults: [{ objectApiName: 'Contact', field: 'Site__c', affectedRecords: 4 }],
          },
        },
      };
      useFrozenStore.setState({
        loadReport: {
          status: 'completed',
          orgId: 'org-dev',
          mode: { pilot: false, reload: false },
          startedAt: '2026-10-09T10:00:00.000Z',
          durationMs: 10,
          alignment: {
            excludedObjects: [],
            removals: [],
            adjustments: [adjusted, { ...adjusted, referenceId: 'Contact-000002' }],
            recordTypeIssues: [],
          },
          placeholders: [],
          requiredDefaults: [
            { objectApiName: 'Contact', field: 'Site__c', affectedRecords: 4, value: 'Our own' },
          ],
          perObject: [],
          pass2: { resolved: 0, unresolved: [] },
          personContact: { restored: 0, unresolved: [] },
          purge: { deleted: {}, deactivated: {}, failures: [] },
          mappingPath: '',
          contractPath: '',
        },
      });
      const { container } = render(tab());

      for (const testId of ['frozen-preview-defaults', 'frozen-report-defaults']) {
        expect(screen.getByTestId(testId).textContent).toContain('Contact.Site__c (4)');
      }
      expect(
        screen.getAllByTestId('frozen-picklist-values-row').map((row) => row.textContent),
      ).toEqual([
        "Contact.Level__c on 2 records: not on the field's list, left out",
        "Contact.Level__c on 2 records: not on the field's list, left out",
      ]);
      expect(
        screen.getByRole('region', { name: 'Picklist values that would not be written as read' }),
      ).toBeDefined();
      expect(container.textContent).not.toContain('Of the source alone');
    });

    it('says in the report what the load muted of the target’s automation', () => {
      useFrozenStore.setState({
        loadReport: {
          status: 'completed',
          orgId: 'org-dev',
          mode: { pilot: false, reload: false },
          startedAt: '2026-10-09T10:00:00.000Z',
          durationMs: 10,
          alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
          placeholders: [],
          requiredDefaults: [],
          perObject: [],
          pass2: { resolved: 0, unresolved: [] },
          personContact: { restored: 0, unresolved: [] },
          purge: { deleted: {}, deactivated: {}, failures: [] },
          mappingPath: '',
          contractPath: '',
          mutedAutomation: {
            state: 'muted',
            assigned: ['Data_Load'],
            held: [],
            permissions: ['Load_Data'],
            silenced: [],
            stillRan: [],
            released: false,
          },
        },
      });
      render(tab());

      expect(screen.getByTestId('frozen-load-report-muted-said').textContent).toMatch(
        /^Data_Load was assigned to the user the run wrote as in /,
      );
      expect(screen.getByTestId('frozen-load-report-muted-not-released')).toBeDefined();
    });

    it('says what a reload’s sweep kept as changed since the load it swept, and what takes it', () => {
      useFrozenStore.setState({
        loadReport: {
          status: 'completed',
          orgId: 'org-dev',
          mode: { pilot: false, reload: true },
          startedAt: '2026-10-09T10:00:00.000Z',
          durationMs: 10,
          alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
          placeholders: [],
          requiredDefaults: [],
          perObject: [],
          pass2: { resolved: 0, unresolved: [] },
          personContact: { restored: 0, unresolved: [] },
          purge: { deleted: {}, deactivated: {}, failures: [] },
          mappingPath: '',
          contractPath: '',
          sweeps: [
            {
              loadedAt: '2026-10-01T10:05:00.000Z',
              result: {
                status: 'success',
                objects: [
                  {
                    objectApiName: 'Task',
                    found: 1,
                    deleted: 0,
                    alreadyGone: 0,
                    keptChanged: 1,
                    refused: 0,
                    reasons: [],
                  },
                ],
                unread: [],
                handWork: [],
              },
            },
          ],
        },
      });
      render(tab());

      expect(screen.getByTestId('frozen-report-sweeps-changed-kept').textContent).toMatch(
        /^Records kept, changed since that load, or by someone else while it was still writing: 1\. A reload with “Also delete what the sweep finds changed since” ticked deletes them/,
      );
    });
  });

  describe('previewing the load', () => {
    it('asks what a load with the options chosen would do', () => {
      render(tab());

      fireEvent.click(screen.getByTestId('frozen-load-reload'));
      fireEvent.click(screen.getByTestId('frozen-load-preview'));

      expect(mutate).toHaveBeenCalledWith('frozen:load:preview', {
        targetOrgId: 'org-dev',
        reload: true,
      });
      expect(mutate.mock.calls.map(([type]) => type)).not.toContain('frozen:load');
    });

    it('shows, per object, what the load would insert, link, drop, rewrite and purge', () => {
      answers['frozen:load:preview'] = { data: { plan: PLAN } };

      render(tab());

      expect(screen.getByTestId('frozen-preview').textContent).toContain(
        'What a load into DEV-SANDBOX would do',
      );
      expect(previewRows()).toEqual([
        [
          'Object',
          'In the dataset',
          'To insert',
          'Found by identity keys',
          'Found in the catalog',
          'Fields dropped',
          'Picklist values rewritten',
          'To delete',
          'To deactivate',
        ],
        ['Account', '3', '1', '2', '0', '1', '0', '5', '0'],
        ['Pricebook2', '1', '0', '0', '1', '0', '3', '0', '0'],
      ]);
      expect(screen.getByTestId('frozen-preview-reload').textContent).toContain('2 earlier loads');
      expect(screen.getByTestId('frozen-preview-placeholders').textContent).toContain(
        'Contact.Owner__c (2)',
      );
    });

    it('says the record type the target would give the records the load creates without one, and in the report the one read back', () => {
      const given = {
        objectApiName: 'Opportunity',
        rows: 2,
        why: { masterInSource: 1, dropped: 1 },
        predicted: {
          developerName: 'SFX_Retail',
          label: 'SFX Retail',
          basis: 'onlyOneOpen' as const,
        },
      };
      answers['frozen:load:preview'] = { data: { plan: { ...PLAN, recordTypesGiven: [given] } } };
      useFrozenStore.setState({
        loadReport: {
          status: 'completed',
          orgId: 'org-dev',
          mode: { pilot: false, reload: false },
          startedAt: '2026-10-09T10:00:00.000Z',
          durationMs: 10,
          alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
          placeholders: [],
          requiredDefaults: [],
          perObject: [],
          pass2: { resolved: 0, unresolved: [] },
          personContact: { restored: 0, unresolved: [] },
          purge: { deleted: {}, deactivated: {}, failures: [] },
          mappingPath: '',
          contractPath: '',
          recordTypesGiven: [
            {
              ...given,
              readBack: {
                read: 0,
                types: [],
                unread: 'INVALID_TYPE: sObject type RecordType is not supported.',
              },
            },
          ],
        },
      });

      render(tab());

      const preview = screen.getByTestId('frozen-preview-record-types');
      expect(within(preview).getByRole('heading').textContent).toBe(
        'Record types the target org would give',
      );
      expect(screen.getByTestId('frozen-preview-record-types-Opportunity').textContent).toMatch(
        new RegExp(
          '^2 Opportunity records to create without a record type, 1 on Master in the source ' +
            'and 1 whose source type was dropped, as the target org lacks it or keeps it from the ' +
            'user SandForge writes as: the target org would give them SFX_Retail \\(SFX Retail\\), ',
        ),
      );
      const report = screen.getByTestId('frozen-load-report-record-types-Opportunity');
      expect(report.textContent).toMatch(
        /What they hold could not be read back: INVALID_TYPE: sObject type RecordType is not supported\.$/,
      );
    });

    it('says nothing of record types when every record the load creates carries its own', () => {
      answers['frozen:load:preview'] = { data: { plan: PLAN } };

      render(tab());

      expect(screen.getByTestId('frozen-preview')).toBeDefined();
      expect(screen.queryByTestId('frozen-preview-record-types')).toBeNull();
    });

    it('says, in the preview and in the report, the opportunities it leaves unsynced with their quote, their products kept', () => {
      // Synced with a quote whose lines the dataset left out, an opportunity
      // lost the two products the load had just written, and nothing said so.
      const unsynced = [{ objectApiName: 'Opportunity', count: 1, note: '1 left unsynced' }];
      answers['frozen:load:preview'] = {
        data: { plan: { ...PLAN, quotesLeftUnsynced: unsynced } },
      };
      useFrozenStore.setState({
        loadReport: {
          status: 'completed',
          orgId: 'org-dev',
          mode: { pilot: false, reload: false },
          startedAt: '2026-10-09T10:00:00.000Z',
          durationMs: 10,
          alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
          placeholders: [],
          requiredDefaults: [],
          perObject: [],
          pass2: { resolved: 0, unresolved: [] },
          personContact: { restored: 0, unresolved: [] },
          purge: { deleted: {}, deactivated: {}, failures: [] },
          quotesLeftUnsynced: unsynced,
          mappingPath: '',
          contractPath: '',
        },
      });

      render(tab());

      expect(screen.getByTestId('frozen-preview-quotes-left-unsynced').textContent).toBe(
        "Would be left unsynced with their quote, their products kept — the load would write fewer of the quote's lines than of the opportunity's products, and syncing a quote replaces an opportunity's products with its lines: Opportunity (1)",
      );
      expect(screen.getByTestId('frozen-report-quotes-left-unsynced').textContent).toBe(
        "Left unsynced with their quote, their products kept — the load wrote fewer of the quote's lines than of the opportunity's products, and syncing a quote replaces an opportunity's products with its lines: Opportunity (1)",
      );
    });

    it('says, in the preview and in the report, the records no identity key was looked up for, their key left empty', () => {
      // Keyed on a name the rules cleared, a reload's preview counted the quote
      // to insert and said nothing of the key it never asked the target about.
      const keysLeftEmpty = [
        { objectApiName: 'Quote', fields: ['Description'], count: 1, note: '1 not looked up' },
      ];
      answers['frozen:load:preview'] = { data: { plan: { ...PLAN, keysLeftEmpty } } };
      useFrozenStore.setState({
        loadReport: {
          status: 'completed',
          orgId: 'org-dev',
          mode: { pilot: false, reload: true },
          startedAt: '2026-10-09T10:00:00.000Z',
          durationMs: 10,
          alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
          placeholders: [],
          requiredDefaults: [],
          perObject: [],
          pass2: { resolved: 0, unresolved: [] },
          personContact: { restored: 0, unresolved: [] },
          purge: { deleted: {}, deactivated: {}, failures: [] },
          keysLeftEmpty,
          mappingPath: '',
          contractPath: '',
        },
      });

      render(tab());

      expect(screen.getByTestId('frozen-preview-keys-left-empty').textContent).toBe(
        'Would be inserted without being looked up in the target by their identity keys — a key field stays empty in what the load would write, the dataset holding no value and no declared default filling it; keep the field in the rules, or key the object on a field the dataset holds: Quote (1: Description)',
      );
      expect(screen.getByTestId('frozen-report-keys-left-empty').textContent).toBe(
        'Sent to be inserted without being looked up in the target by their identity keys — a key field stayed empty in what the load wrote, the dataset holding no value and no declared default filling it; keep the field in the rules, or key the object on a field the dataset holds: Quote (1: Description)',
      );
    });

    it('says, in the preview and in the report, the records sharing a key the target holds fewer of', () => {
      // Linked to the one account the target held before, the second record
      // of the name is now inserted: the preview counted it, and said not why.
      const keysShared = [{ objectApiName: 'Account', count: 2, inserted: 1, note: '2 records' }];
      answers['frozen:load:preview'] = { data: { plan: { ...PLAN, keysShared } } };
      useFrozenStore.setState({
        loadReport: {
          status: 'completed',
          orgId: 'org-dev',
          mode: { pilot: false, reload: true },
          startedAt: '2026-10-09T10:00:00.000Z',
          durationMs: 10,
          alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
          placeholders: [],
          requiredDefaults: [],
          perObject: [],
          pass2: { resolved: 0, unresolved: [] },
          personContact: { restored: 0, unresolved: [] },
          purge: { deleted: {}, deactivated: {}, failures: [] },
          keysShared,
          mappingPath: '',
          contractPath: '',
        },
      });

      render(tab());

      expect(screen.getByTestId('frozen-preview-keys-shared').textContent).toBe(
        'Would be inserted though they share an identity key with a record the target holds: it holds fewer records of that key than the dataset, and each one it holds is reused for one record only — inserted / sharing the key: Account (1 / 2)',
      );
      expect(screen.getByTestId('frozen-report-keys-shared').textContent).toBe(
        'Inserted though they share an identity key with a record the target holds: it held fewer records of that key than the dataset, and each one it held was reused for one record only — inserted / sharing the key: Account (1 / 2)',
      );
    });

    it('says, in the preview and in the report, the prices a target of one currency does not take', () => {
      const pricesStoodFor = [
        {
          objectApiName: 'PricebookEntry',
          count: 2,
          note: '2 not sent',
          leftOutIn: ['EUR'],
          keptIn: ['GBP', 'USD'],
          writtenAs: 'USD',
        },
      ];
      answers['frozen:load:preview'] = { data: { plan: { ...PLAN, pricesStoodFor } } };
      useFrozenStore.setState({
        loadReport: {
          status: 'completed',
          orgId: 'org-dev',
          mode: { pilot: false, reload: false },
          startedAt: '2026-10-09T10:00:00.000Z',
          durationMs: 10,
          alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
          placeholders: [],
          requiredDefaults: [],
          perObject: [],
          pass2: { resolved: 0, unresolved: [] },
          personContact: { restored: 0, unresolved: [] },
          purge: { deleted: {}, deactivated: {}, failures: [] },
          pricesStoodFor,
          mappingPath: '',
          contractPath: '',
        },
      });

      render(tab());

      expect(screen.getByTestId('frozen-preview-prices-stood-for').textContent).toMatch(
        /^Would not be sent .*PricebookEntry \(2\)Left out in EUR, kept in GBP, USD\.The amounts kept in GBP are written as USD, unconverted\.$/,
      );
      expect(screen.getByTestId('frozen-report-prices-stood-for').textContent).toMatch(
        /^Not sent .*PricebookEntry \(2\)Left out in EUR, kept in GBP, USD\.The amounts kept in GBP are written as USD, unconverted\.$/,
      );
    });

    it('names in the preview the lookup filters of what the load inserts, which it cannot check', () => {
      // On the trap org, a filter on the contacts' preferred account refused
      // six records the preview had counted to insert, and nothing named it.
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            perObject: [
              {
                ...PLAN.perObject[0],
                lookupFilters: [
                  { field: 'Preferred_Account__c', referenceTo: ['Account'], records: 72 },
                ],
              },
              PLAN.perObject[1],
            ],
          },
        },
      };

      render(tab());

      expect(screen.getByTestId('frozen-preview-lookup-filters-Account').textContent).toBe(
        'Account: lookup filters of the target, which a simulation cannot check — a record whose ' +
          'lookup a filter refuses is refused, and what hangs from it: Preferred_Account__c → ' +
          'Account (72)',
      );
      expect(screen.queryByTestId('frozen-preview-lookup-filters-Pricebook2')).toBeNull();
    });

    it('says in the preview the contact roles the platform writes with their opportunity, counted to insert nowhere', () => {
      // Counted to insert, the role of the contact an opportunity goes in
      // with made the preview say one record more than the load then wrote.
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            perObject: [
              ...PLAN.perObject,
              {
                objectApiName: 'OpportunityContactRole',
                fromFiles: 1,
                toInsert: 0,
                reusedByKeys: 0,
                reusedFromCatalog: 0,
                writtenByThePlatform: 1,
                fieldsDropped: 0,
                picklistsRewritten: 0,
                notSent: 0,
                toPurge: 0,
                toDeactivate: 0,
              },
            ],
          },
        },
      };

      render(tab());

      expect(screen.getByTestId('frozen-preview-written-by-platform').textContent).toBe(
        'Written by the platform with the record they go with, and linked once it is in — not counted to insert: OpportunityContactRole (1)',
      );
      expect(previewRows().find((row) => row[0] === 'OpportunityContactRole')?.[2]).toBe('0');
    });

    it('counts apart the relations of emails of an address their email goes in without', () => {
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            perObject: [
              {
                ...PLAN.perObject[0],
                objectApiName: 'EmailMessageRelation',
                fromFiles: 11,
                toInsert: 5,
                notSent: 6,
                emailRelationsWithoutAddress: 5,
                emailRelationsTiedToNobody: 1,
              },
            ],
          },
        },
      };

      render(tab());

      expect(
        screen.getByTestId('frozen-preview-email-relations-without-address').textContent,
      ).toMatch(/^Email relations not written, .*: 5\. /);
      expect(
        screen.getByTestId('frozen-preview-email-relations-tied-to-nobody').textContent,
      ).toMatch(/no match being found in the target.*1/);
    });

    it('says what the load would give the relations the target makes with their contact, and what it gave them', () => {
      // Ended with errors for a role the target refused, a load whose report
      // named none left the reader to look for it.
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            perObject: [
              ...PLAN.perObject,
              {
                objectApiName: 'AccountContactRelation',
                fromFiles: 3,
                toInsert: 0,
                reusedByKeys: 0,
                reusedFromCatalog: 0,
                writtenByThePlatform: 3,
                relationsToGive: { records: 2, fields: ['IsActive', 'Roles'] },
                fieldsDropped: 0,
                picklistsRewritten: 0,
                notSent: 0,
                toPurge: 0,
                toDeactivate: 0,
              },
            ],
          },
        },
      };
      const { unmount } = render(tab());
      expect(screen.getByTestId('forge-results-direct-relations').textContent).toContain(
        "Would be given the source's fields they lack (IsActive, Roles): 2.",
      );
      unmount();

      delete answers['frozen:load:preview'];
      useFrozenStore.setState({
        loadReport: {
          status: 'completed-with-errors',
          orgId: 'org-dev',
          mode: { pilot: false, reload: false },
          startedAt: '2026-10-09T10:00:00.000Z',
          durationMs: 10,
          alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
          placeholders: [],
          requiredDefaults: [],
          perObject: [
            {
              objectApiName: 'AccountContactRelation',
              fromFiles: 3,
              inserted: 0,
              reused: 3,
              skippedDuplicates: [],
              failed: [],
              directRelations: {
                records: 3,
                given: 2,
                without: { records: 1, fields: ['Roles'], refusal: 'bad value for Roles' },
                kept: { records: 1, fields: ['IsActive'] },
              },
            },
            {
              objectApiName: 'OrderItem',
              fromFiles: 1,
              inserted: 1,
              reused: 0,
              skippedDuplicates: [],
              failed: [],
              listPricesLeftOut: 1,
            },
            {
              objectApiName: 'PricebookEntry',
              fromFiles: 3,
              inserted: 3,
              reused: 0,
              skippedDuplicates: [],
              failed: [],
              pricesAtStandard: 3,
            },
          ],
          pass2: { resolved: 0, unresolved: [] },
          personContact: { restored: 0, unresolved: [] },
          purge: { deleted: {}, deactivated: {}, failures: [] },
          mappingPath: '',
          contractPath: '',
        },
      });
      render(tab());
      const said = within(screen.getByTestId('frozen-load-report')).getByTestId(
        'forge-results-direct-relations',
      ).textContent;
      expect(said).toContain('without Roles, which the target refused');
      expect(said).toContain('bad value for Roles');
      expect(said).toContain('the target org held the contact before the run');
      expect(screen.getByTestId('frozen-report-list-prices').textContent).toContain(
        '1 order product goes in without the list price that was read',
      );
      expect(screen.getByTestId('frozen-report-list-prices-standard').textContent).toContain(
        '3 prices that use the standard price go in at the amount the target org holds that one at',
      );
    });

    it('says the tasks linked to those of their email went without a field, and the words of the target', () => {
      // Every task is in the target, so no count says what one is missing.
      useFrozenStore.setState({
        loadReport: {
          status: 'partial',
          orgId: 'org-dev',
          mode: { pilot: false, reload: false },
          startedAt: '2026-11-04T10:00:00.000Z',
          durationMs: 1000,
          alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
          placeholders: [],
          requiredDefaults: [],
          perObject: [
            {
              objectApiName: 'Task',
              fromFiles: 2,
              inserted: 0,
              reused: 2,
              writtenByThePlatform: 2,
              skippedDuplicates: [],
              failed: [],
              linkedWithout: [
                { field: 'Status', records: 1, why: 'refused', refusal: 'bad value: Waiting' },
              ],
            },
          ],
          pass2: { resolved: 0, unresolved: [] },
          personContact: { restored: 0, unresolved: [] },
          purge: { deleted: {}, deactivated: {}, failures: [] },
          mappingPath: '',
          contractPath: '',
        },
      });
      render(tab());
      const said = within(screen.getByTestId('frozen-load-report')).getByTestId('linked-without');
      expect(said.textContent).toContain('Status');
      expect(said.textContent).toContain('bad value: Waiting');
    });

    it('says what became of the tasks of the emails the target held that the load tied, in the language of the page', async () => {
      useFrozenStore.setState({
        loadReport: {
          status: 'partial',
          orgId: 'org-dev',
          mode: { pilot: false, reload: false },
          startedAt: '2026-11-04T10:00:00.000Z',
          durationMs: 1000,
          alignment: { excludedObjects: [], removals: [], adjustments: [], recordTypeIssues: [] },
          placeholders: [],
          requiredDefaults: [],
          perObject: [
            {
              objectApiName: 'EmailMessageRelation',
              fromFiles: 2,
              inserted: 2,
              reused: 0,
              skippedDuplicates: [],
              failed: [],
              emailsTiedLate: {
                emails: 1,
                notes: [
                  '1 task(s) the platform deleted as the load tied their emails: the ones it wrote ' +
                    'in their place were given what they held',
                  'of these, 1 linked without Status: the target refused the update, STATUS: no',
                ],
                short: true,
              },
            },
          ],
          pass2: { resolved: 0, unresolved: [] },
          personContact: { restored: 0, unresolved: [] },
          purge: { deleted: {}, deactivated: {}, failures: [] },
          mappingPath: '',
          contractPath: '',
        },
      });
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        render(tab());
        const said = await screen.findByTestId('frozen-report-emails-tied-late');
        await waitFor(() =>
          expect(
            within(said)
              .getAllByRole('listitem')
              .map((line) => line.textContent),
          ).toEqual([
            'EmailMessageRelation\u00a0: 1 tâche supprimée par la plateforme quand le chargement a ' +
              "rattaché son e-mail : celle qu'elle a écrite à la place a reçu ce qu'elle contenait.",
            'EmailMessageRelation\u00a0: 1 liée sans Status : la cible a refusé la mise à jour. STATUS: no',
          ]),
        );
      } finally {
        await i18n.changeLanguage('en');
      }
    });

    it('says why each field the target does not take was left out, in the language of the page', async () => {
      useFrozenStore.setState({
        loadReport: {
          status: 'completed',
          orgId: 'org-dev',
          mode: { pilot: false, reload: false },
          startedAt: '2026-11-04T10:00:00.000Z',
          durationMs: 1000,
          alignment: {
            excludedObjects: [],
            removals: [
              {
                objectApiName: 'Case',
                field: 'Legacy__c',
                reason: 'not-in-target',
                affectedRecords: 3,
              },
              {
                objectApiName: 'Case',
                field: 'Total__c',
                reason: 'not-createable',
                affectedRecords: 2,
              },
              {
                objectApiName: 'Case',
                field: 'Card__c',
                reason: 'may-hold-masks',
                affectedRecords: 1,
              },
            ],
            adjustments: [],
            recordTypeIssues: [],
          },
          placeholders: [],
          requiredDefaults: [],
          perObject: [],
          pass2: { resolved: 0, unresolved: [] },
          personContact: { restored: 0, unresolved: [] },
          purge: { deleted: {}, deactivated: {}, failures: [] },
          mappingPath: '',
          contractPath: '',
        },
      });
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        render(tab());
        const [, ...lines] = within(await screen.findByTestId('frozen-report-removals'))
          .getAllByRole('row')
          .map((row) => within(row).queryAllByRole('cell')[1]?.textContent);
        expect(lines).toEqual([
          "absent de l'org cible, ou invisible pour l'utilisateur qui charge",
          "l'org cible ne laisse pas l'utilisateur qui charge l'écrire à la création",
          'chiffré dans cette org : le jeu de données peut en contenir des masques',
        ]);
      } finally {
        await i18n.changeLanguage('en');
      }
    });

    it('calls a load its verification did not pass partial for the verification, and a sweep’s for the sweep', () => {
      // Said completed, a load whose products the platform deleted once
      // written drew a green badge above the verification's FAILED.
      const report = (verification?: 'failed'): FrozenLoadReportInfo => ({
        ...REPORT,
        status: 'partial',
        ...(verification ? { verification } : {}),
      });
      useFrozenStore.setState({ loadReport: report('failed') });
      const { unmount } = render(tab());

      expect(
        within(screen.getByTestId('frozen-load-report')).getByText(
          'Partial: the verification failed',
        ),
      ).toBeDefined();
      unmount();

      useFrozenStore.setState({ loadReport: report() });
      render(tab());
      expect(
        within(screen.getByTestId('frozen-load-report')).getByText(
          'Partial: the sweep left records',
        ),
      ).toBeDefined();
    });

    it('copies for the target’s admin what the objects it would not send need, in the preview and in the report', async () => {
      // Each object said "Deploy it to the target, or give the loading user
      // Read on it", in the extension's English, and the user wrote it out
      // again for whoever administers the target.
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('navigator', { clipboard: { writeText } });
      const excludedObjects = [
        {
          objectApiName: 'Invoice__c',
          reason: 'Not present in target org: NOT_FOUND. Deploy it to the target, …',
          cause: 'notInTarget' as const,
        },
        {
          objectApiName: 'ErrorLog__c',
          reason: 'Not createable in target org: 2 records of the dataset not loaded. …',
          cause: 'notCreateable' as const,
        },
      ];
      const copied = [
        'Changes to make in the Setup of DEV-SANDBOX for SandForge to write the records of these objects there:',
        '',
        '- Deploy Invoice__c to DEV-SANDBOX if it is not there (in SandForge: Compare, then Deploy from Diff), then give the user SandForge writes as Read and Create on Invoice__c (Setup > their profile or a permission set > Object Settings > Invoice__c).',
        '- Give the user SandForge writes as Create on ErrorLog__c (Setup > their profile or a permission set > Object Settings > ErrorLog__c).',
      ].join('\n');
      answers['frozen:load:preview'] = { data: { plan: { ...PLAN, excludedObjects } } };
      const { unmount } = render(tab());

      const preview = screen.getByTestId('frozen-preview-excluded');
      const copy = within(preview).getByTestId('frozen-preview-admin-copy');
      expect(copy.textContent).toBe("Copy for the target's admin");
      await act(async () => {
        fireEvent.click(copy);
      });
      expect(writeText).toHaveBeenLastCalledWith(copied);
      expect(screen.getByTestId('frozen-preview-admin-copy-copied').textContent).toBe('Copied');
      unmount();

      delete answers['frozen:load:preview'];
      useFrozenStore.setState({
        loadReport: {
          status: 'partial',
          orgId: 'org-dev',
          mode: { pilot: false, reload: false },
          startedAt: '2026-10-09T10:00:00.000Z',
          durationMs: 10,
          alignment: { excludedObjects, removals: [], adjustments: [], recordTypeIssues: [] },
          placeholders: [],
          requiredDefaults: [],
          perObject: [],
          pass2: { resolved: 0, unresolved: [] },
          personContact: { restored: 0, unresolved: [] },
          purge: { deleted: {}, deactivated: {}, failures: [] },
          mappingPath: '',
          contractPath: '',
        },
      });
      render(tab());
      const report = screen.getByTestId('frozen-report-excluded');
      await act(async () => {
        fireEvent.click(within(report).getByTestId('frozen-report-admin-copy'));
      });
      expect(writeText).toHaveBeenLastCalledWith(copied);
      vi.unstubAllGlobals();
    });

    it('says why each object is not sent in the page’s language, the target’s words quoted, and in English what a report kept before says', async () => {
      // The reason was the extension's English whatever the page's language,
      // though the cause it gives says which it is.
      i18n.addResourceBundle('fr', 'translation', fr, true, true);
      await i18n.changeLanguage('fr');
      try {
        answers['frozen:load:preview'] = {
          data: {
            plan: {
              ...PLAN,
              excludedObjects: [
                {
                  objectApiName: 'Invoice__c',
                  reason: 'Not present in target org: NOT_FOUND. Deploy it to the target, …',
                  cause: 'notInTarget' as const,
                  detail: "sObject type 'Invoice__c' is not supported.",
                },
                {
                  objectApiName: 'ErrorLog__c',
                  reason: 'Not createable in target org: 2 records of the dataset not loaded. …',
                  cause: 'notCreateable' as const,
                  records: 2,
                },
                {
                  objectApiName: 'Older__c',
                  reason: 'Not present in target org: NOT_FOUND. Deploy it to the target, …',
                  cause: 'notInTarget' as const,
                },
              ],
            },
          },
        };
        render(tab());

        const lines = within(screen.getByTestId('frozen-preview-excluded'))
          .getAllByRole('listitem')
          .map((li) => li.textContent);
        const notInTarget = (object: string): string =>
          `${object} : absent de l'org cible, ou invisible pour l'utilisateur qui charge. ` +
          'Déployez-le dans la cible, ou donnez à cet utilisateur le droit de lecture sur cet objet, puis ' +
          'chargez à nouveau ; ou laissez-le de côté dans la configuration (excludedObjects) et ' +
          'extrayez à nouveau.';
        expect(lines).toEqual([
          `${notInTarget('Invoice__c')} L'org cible a répondu : sObject type 'Invoice__c' is not supported.`,
          "ErrorLog__c : non créable dans l'org cible, 2 enregistrements du jeu de données non " +
            "chargés. Donnez le droit de création sur cet objet, dans un ensemble d'autorisations, à " +
            "l'utilisateur qui charge, là où la plateforme laisse un utilisateur le créer ; sinon " +
            'laissez-le de côté dans la configuration (excludedObjects) et extrayez à nouveau.',
          notInTarget('Older__c'),
        ]);
      } finally {
        await i18n.changeLanguage('en');
      }
    });

    it('keeps the English of a report kept before the cause was given', () => {
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            excludedObjects: [{ objectApiName: 'Invoice__c', reason: 'Not present in target org' }],
          },
        },
      };
      render(tab());

      expect(
        within(screen.getByTestId('frozen-preview-excluded')).getByRole('listitem').textContent,
      ).toBe('Invoice__c: Not present in target org');
    });

    it('offers no copy for the admin of an object left out for a reason it does not name', () => {
      // A report kept before the cause was given names none: what the admin
      // would do is not guessed from the extension's English.
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            excludedObjects: [{ objectApiName: 'Invoice__c', reason: 'Not present in target org' }],
          },
        },
      };
      render(tab());

      expect(screen.getByTestId('frozen-preview-excluded')).toBeDefined();
      expect(screen.queryByTestId('frozen-preview-admin-copy')).toBeNull();
    });

    it('says which records the load would leave out for a parent excludedObjects leaves out', () => {
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            heldForExcludedParents: [
              { objectApiName: 'FeedComment', count: 4, note: '4 left out' },
            ],
          },
        },
      };

      render(tab());

      expect(screen.getByTestId('frozen-preview-held-for-excluded').textContent).toContain(
        'no placeholder is asked for it: FeedComment (4)',
      );
    });

    it("lists the target's validation rules on each object it would insert, with the field each names", () => {
      // Run on a client sandbox, three loads in a row were each refused by
      // the next rule of the accounts: listed in the preview, all show at once.
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            perObject: PLAN.perObject.map((o) =>
              o.objectApiName === 'Account'
                ? {
                    ...o,
                    validationRules: [
                      {
                        name: 'Trap_Country_Required',
                        message: 'A country is required.',
                        field: 'BillingCountry',
                      },
                      { name: 'Trap_Industry_Required', message: 'Pick an industry.' },
                    ],
                  }
                : o,
            ),
          },
        },
      };

      render(tab());

      const rules = screen.getByTestId('frozen-preview-rules-Account');
      expect(rules.textContent).toContain(
        'Account: 2 active validation rules of the target, which a simulation cannot evaluate',
      );
      expect(
        within(rules)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual([
        'Trap_Country_Required (BillingCountry) — A country is required.',
        'Trap_Industry_Required — Pick an industry.',
      ]);
      expect(screen.queryByTestId('frozen-preview-rules-Pricebook2')).toBeNull();
      expect(screen.queryByTestId('frozen-preview-rules-unread')).toBeNull();
    });

    it('names the rules it leaves out of an insert, and lists those of an object that receives only a placeholder', () => {
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            perObject: PLAN.perObject.map((o) =>
              o.objectApiName === 'Account'
                ? { ...o, validationRulesOnChange: ['NoChangeFromStatusApproved', 'Locked'] }
                : o,
            ),
            placeholders: PLAN.placeholders.map((p) => ({
              ...p,
              validationRules: [
                { name: 'Code_Required', message: 'A code is required.', field: 'Code__c' },
              ],
            })),
          },
        },
      };

      render(tab());

      expect(screen.queryByTestId('frozen-preview-rules-Account')).toBeNull();
      expect(screen.getByTestId('frozen-preview-rules-on-change-Account').textContent).toBe(
        'Account: 2 rules left out — their formula holds only on a change of a record (ISCHANGED, PRIORVALUE, NOT(ISNEW())), which an insert never is: NoChangeFromStatusApproved, Locked',
      );
      const placeholder = PLAN.placeholders[0].placeholderObjectApiName;
      const rules = screen.getByTestId(`frozen-preview-placeholder-rules-${placeholder}`);
      expect(rules.textContent).toContain(
        `Placeholder of ${placeholder}: 1 active validation rule of the target, which a simulation cannot evaluate — a placeholder it refuses stops the load.`,
      );
      expect(
        within(rules)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual(['Code_Required (Code__c) — A code is required.']);
    });

    it("says when the target's validation rules could not be listed", () => {
      answers['frozen:load:preview'] = {
        data: { plan: { ...PLAN, validationRulesUnread: 'INSUFFICIENT_ACCESS' } },
      };

      render(tab());

      expect(screen.getByTestId('frozen-preview-rules-unread').textContent).toBe(
        "The target's validation rules could not be listed (INSUFFICIENT_ACCESS): any of them may refuse a record counted to insert.",
      );
    });

    it('says which defaults give each record a value of its own, and what the purge keeps', () => {
      answers['frozen:load:preview'] = {
        data: {
          plan: {
            ...PLAN,
            requiredDefaults: [
              {
                objectApiName: 'ServiceTerritory',
                field: 'Name',
                affectedRecords: 2,
                perRecord: 'unique',
                example: 'Frozen territory 1',
              },
              { objectApiName: 'Account', field: 'Rating__c', affectedRecords: 1 },
            ],
            keptByThePlatform: { BusinessHours: 1 },
            keptUnderDeactivated: { Account: 2 },
            othersUnderKept: { someones: { Contact: 1 }, untold: {} },
          },
        },
      };

      render(tab());

      const perRecord = screen.getByTestId('frozen-preview-defaults-per-record').textContent;
      expect(perRecord).toContain('ServiceTerritory.Name (“Frozen territory 1”…)');
      expect(perRecord).not.toContain('Rating__c');
      expect(screen.getByTestId('frozen-preview-kept-by-platform').textContent).toContain(
        'the platform does not delete these records',
      );
      expect(screen.getByTestId('frozen-preview-kept-by-platform').textContent).toContain(
        'BusinessHours (1)',
      );
      expect(screen.getByTestId('frozen-preview-kept-under-deactivated').textContent).toBe(
        'Kept beside what the reload inserts — records of an object it deactivates hang from them, and deleting them would delete those too, or be refused: Account (2)',
      );
      expect(
        screen.getByTestId('frozen-preview-kept-under-deactivated-someones').textContent,
      ).toContain('Contact (1)');
    });

    it('leaves out the purge of a load that is not a reload', () => {
      answers['frozen:load:preview'] = {
        data: { plan: { ...PLAN, mode: { pilot: false, reload: false } } },
      };

      render(tab());

      expect(previewRows()[0]).not.toContain('To delete');
      expect(screen.queryByTestId('frozen-preview-reload')).toBeNull();
    });
  });

  describe('a reload refused for the records it would leave', () => {
    /** What the extension refuses the reload with, in its words. */
    const REFUSAL =
      'A removal of the loads this reload replaces would leave 1 of their records in the org — ' +
      'Account (1: 1 changed since the load): loaded again, the dataset would stand beside ' +
      'them, and the reload would delete what was changed since. Nothing was written. Delete ' +
      'the records of the load first — those changed since are deleted too when the removal ' +
      'is told to include them — then load the dataset again.';

    /** The extension's answer to the request `requestType` sent under `id`, on its error channel. */
    function refuse(
      requestType: string,
      id: string,
      code = 'REPLACE_LEAVES_RECORDS',
      message = REFUSAL,
    ): void {
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: `err-${id}`,
              type: `${requestType}:error`,
              timestamp: Date.now(),
              correlationId: id,
              payload: {
                message,
                code,
                retryable: false,
                leaves: [
                  {
                    loadedAt: '2026-09-24T10:05:00.000Z',
                    objects: [
                      {
                        objectApiName: 'Account',
                        count: 1,
                        withSweep: 1,
                        withChanged: 1,
                        withBoth: 1,
                      },
                    ],
                  },
                ],
              },
            },
          }),
        );
      });
    }

    describe('in another language than the extension’s', () => {
      beforeEach(async () => {
        i18n.addResourceBundle('fr', 'translation', fr, true, true);
        await i18n.changeLanguage('fr');
      });
      afterEach(async () => {
        await i18n.changeLanguage('en');
      });

      it('says why on the card in the language of the page, the names and the counts as they are', async () => {
        answers['frozen:load:preview'] = { requestId: 'req-preview-1' };
        render(tab());
        fireEvent.click(screen.getByTestId('frozen-load-reload'));
        fireEvent.click(screen.getByTestId('frozen-load-preview'));
        refuse(
          'frozen:load:preview',
          'req-preview-1',
          'REPLACE_LEAVES_RECORDS',
          'A removal of the loads this reload replaces would leave 3 of their records in the org — ' +
            'Account (3: 1 changed since the load, 2 kept for records that stay under them (Contact)): ' +
            'loaded again, the dataset would stand beside them, and the reload would delete what was ' +
            'changed since, and what stays under them along with them. Nothing was written. To delete ' +
            "nothing of anyone's, delete the records of the load with a removal that is not told to " +
            'include these: it leaves them, with what was changed and added since. Then load the ' +
            'dataset without reloading: it stands beside them.',
        );

        expect((await screen.findByTestId('frozen-reload-refused-why')).textContent).toBe(
          "Une suppression des chargements que ce rechargement remplace laisserait dans l'org une " +
            'partie de leurs enregistrements (3) : Account (3 : modifiés depuis le chargement : 1 ; ' +
            'gardés pour des enregistrements qui restent sous eux (Contact) : 2). Chargés de ' +
            "nouveau, les mêmes enregistrements s'y ajouteraient, et le rechargement supprimerait " +
            "ceux modifiés depuis, avec ce qui reste sous eux. Rien n'a été écrit. Pour ne rien " +
            "supprimer de ce qui est à d'autres, supprimez les enregistrements du chargement sans " +
            'inclure ceux-ci : ils restent, avec ce qui a été modifié et ajouté depuis. Chargez ' +
            "ensuite sans recharger : ce qui est écrit s'y ajoute.",
        );
      });

      it('says a load refused for a call an earlier one left open, at the reader’s hour', async () => {
        answers['frozen:load'] = { requestId: 'req-load-1' };
        answers['frozen:load:preview'] = { data: { plan: PLAN }, requestId: 'req-preview-0' };
        render(tab());
        fireEvent.click(screen.getByTestId('frozen-load-run'));
        refuse(
          'frozen:load',
          'req-load-1',
          'FROZEN_EARLIER_LOAD_OPEN',
          'An earlier load of this sas into DEV-SANDBOX stopped during a call: the load of ' +
            '2026-11-10T09:00:00.000Z stopped during a call of 1,200 Contact row(s), sent at ' +
            '2026-11-10T09:14:00.000Z. DEV-SANDBOX may hold records of it whose ids never came back, ' +
            'in no file: this load would write them a second time.',
        );

        const said = (await screen.findByTestId('frozen-error')).textContent;
        expect(said).toContain(
          'Un chargement précédent de ce sas dans DEV-SANDBOX a laissé un appel en suspens',
        );
        // 09:14 UTC, in Tokyo, where these tests run.
        expect(said).toMatch(/lignes Contact : 1\u202f200, envoyées le 10 nov\. 2026.* 18:14/);
        expect(said).not.toMatch(/\b(load|call|records|sent)\b/);
      });

      it('leaves what the org answered as it came', async () => {
        answers['frozen:load'] = { requestId: 'req-load-1' };
        answers['frozen:load:preview'] = { data: { plan: PLAN }, requestId: 'req-preview-0' };
        render(tab());
        fireEvent.click(screen.getByTestId('frozen-load-run'));
        refuse('frozen:load', 'req-load-1', 'LOAD_ERROR', 'UNABLE_TO_LOCK_ROW: try again');

        expect((await screen.findByTestId('frozen-error')).textContent).toContain(
          'UNABLE_TO_LOCK_ROW: try again',
        );
      });

      it('says each line of a verification', () => {
        useFrozenStore.setState({
          progress: [
            { phase: 'verify', status: 'started', progress: 0, message: 'Measuring org state' },
            {
              phase: 'verify',
              status: 'done',
              progress: 100,
              message: 'Post-load verification: passed (2 measurement(s))',
            },
          ],
        });
        render(tab());

        const said = screen.getByTestId('frozen-load-progress').textContent;
        expect(said).toContain("Relevé de l'état de l'org");
        expect(said).toContain('Chargement vérifié : réussi (relevés : 2)');
        expect(said).not.toMatch(/Measuring|verification|measurement/);
      });
    });

    it('says on the last load’s card what the reload would leave and why, in the extension’s words, and takes the load back first, the records changed since included, once the org’s name is typed', () => {
      answers['frozen:load'] = { requestId: 'req-load-1' };
      answers['frozen:load:preview'] = { data: { plan: PLAN }, requestId: 'req-preview-0' };
      render(tab());

      fireEvent.click(screen.getByTestId('frozen-load-reload'));
      fireEvent.click(screen.getByTestId('frozen-load-run'));
      // Asked first, with what the preview's plan purges; then sent.
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'DEV-SANDBOX' } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      expect(mutate).toHaveBeenCalledWith('frozen:load', { targetOrgId: 'org-dev', reload: true });
      refuse('frozen:load', 'req-load-1');

      const card = screen.getByTestId('frozen-removal');
      const refused = within(card).getByTestId('frozen-reload-refused');
      expect(within(refused).getByRole('heading').textContent).toBe(
        'Reload refused: nothing was written to DEV-SANDBOX',
      );
      expect(within(refused).getByTestId('frozen-reload-refused-why').textContent).toBe(REFUSAL);
      expect(within(refused).getByTestId('frozen-reload-refused-way-out').textContent).toContain(
        'the ones changed since, and what was added under them since, included',
      );
      // Said once, on the card: not in the banner above as well.
      expect(screen.queryByTestId('frozen-error')).toBeNull();

      // What stays, as the refusal counted it, reaches the question.
      fireEvent.click(screen.getByTestId('frozen-reload-take-back-leaving'));
      expect(screen.getByTestId('frozen-removal-stays-Account').textContent).toBe(
        'Account: 1 record',
      );
      fireEvent.click(screen.getByTestId('danger-dismiss-btn'));

      fireEvent.click(screen.getByTestId('frozen-reload-take-back'));
      const dialog = screen.getByRole('dialog');
      expect(
        (within(dialog).getByTestId('frozen-removal-include-changed') as HTMLInputElement).checked,
      ).toBe(true);
      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'DEV-SANDBOX' } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(mutate).toHaveBeenCalledWith('frozen:remove', {
        targetOrgId: 'org-dev',
        loadedAt: '2026-09-24T10:05:00.000Z',
        includeChanged: true,
      });
      expect(screen.queryByTestId('frozen-reload-refused')).toBeNull();
      // Taken back, nothing is loaded again until asked.
      expect(mutate.mock.calls.filter(([type]) => type === 'frozen:load')).toHaveLength(1);
    });

    it('has the keyboard of the reload it answers, confirmed or not', async () => {
      answers['frozen:load'] = { requestId: 'req-load-1' };
      answers['frozen:load:preview'] = { data: { plan: PLAN }, requestId: 'req-preview-0' };
      render(tab());
      fireEvent.click(screen.getByTestId('frozen-load-reload'));
      pressFromTheKeyboard(screen.getByTestId('frozen-load-run'));
      await confirmFromTheKeyboard('DEV-SANDBOX');
      expect(keyboardOn()).toBe('frozen-load-run');
      refuse('frozen:load', 'req-load-1');
      expect(keyboardOn()).toBe('frozen-reload-refused-title');
    });

    it('is said the same way when a preview of the reload is refused, and cancelled leaves the org as it is', () => {
      answers['frozen:load:preview'] = { requestId: 'req-preview-1' };
      render(tab());

      fireEvent.click(screen.getByTestId('frozen-load-reload'));
      fireEvent.click(screen.getByTestId('frozen-load-preview'));
      refuse('frozen:load:preview', 'req-preview-1');
      expect(screen.getByTestId('frozen-reload-refused-why').textContent).toBe(REFUSAL);

      fireEvent.click(screen.getByTestId('frozen-reload-cancel'));

      expect(screen.queryByTestId('frozen-reload-refused')).toBeNull();
      expect(screen.queryByTestId('frozen-error')).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(mutate.mock.calls.map(([type]) => type)).toEqual(['frozen:load:preview']);
    });

    it('offers only to cancel when the card cannot take the load back, and says why', () => {
      useFrozenStore.setState({
        status: {
          ...STATUS,
          loadRecords: [{ ...loadInto('org-dev', '2026-09-24T10:05:00.000Z', 1), recorded: false }],
        },
        lastError: {
          source: 'frozen:load',
          message: REFUSAL,
          code: 'REPLACE_LEAVES_RECORDS',
          retryable: false,
        },
      });
      render(tab());

      expect(screen.getByTestId('frozen-reload-refused-way-out').textContent).toContain(
        'cannot be deleted from here',
      );
      expect(screen.queryByTestId('frozen-reload-take-back')).toBeNull();
      expect(screen.getByTestId('frozen-removal-not-recorded')).toBeTruthy();
      expect(screen.getByTestId('frozen-reload-cancel')).toBeTruthy();
    });

    it('leaves the refusal behind once another org is picked, and says any other refusal of a load in the banner', () => {
      useFrozenStore.setState({
        lastError: {
          source: 'frozen:load',
          message: REFUSAL,
          code: 'REPLACE_LEAVES_RECORDS',
          retryable: false,
        },
      });
      const { unmount } = render(tab());
      expect(screen.getByTestId('frozen-reload-refused')).toBeTruthy();

      fireEvent.click(screen.getByTestId('frozen-load-target'));
      fireEvent.click(screen.getByTestId('frozen-load-target-option-org-qa'));

      expect(screen.queryByTestId('frozen-reload-refused')).toBeNull();
      expect(useFrozenStore.getState().lastError).toBeNull();
      unmount();

      useFrozenStore.setState({
        lastError: {
          source: 'frozen:load',
          message: 'No frozen dataset found',
          code: 'LOAD_ERROR',
          retryable: true,
        },
      });
      render(tab());
      expect(screen.getByTestId('frozen-error').textContent).toContain('No frozen dataset found');
      expect(screen.queryByTestId('frozen-reload-refused')).toBeNull();
    });
  });

  describe('the target', () => {
    /** The text of the element an `aria-describedby` names. */
    function describedBy(element: HTMLElement): string {
      return (element.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ');
    }

    // It took the side panel's org: the org the Extract tab had just read,
    // so the first click of the tab was a load into the dataset's source.
    it('is none until one is picked, and Simulate and Run load say so instead of running', () => {
      useFrozenStore.setState({ targetOrgId: '' });
      render(tab());

      expect(screen.getByTestId('frozen-load-target').textContent).toContain('Select an org');
      for (const id of ['frozen-load-preview', 'frozen-load-run']) {
        const button = screen.getByTestId(id);
        expect(button.getAttribute('aria-disabled')).toBe('true');
        expect(describedBy(button)).toBe('Pick the sandbox to fill.');
        fireEvent.click(button);
      }
      expect(mutate).not.toHaveBeenCalled();
      // The box names the org it would read: none yet.
      expect(screen.queryByTestId('frozen-load-mute')).toBeNull();
    });

    // Its session ended once it was picked, or before the notice of a load
    // cut short opened the tab on it: the picker said to select an org while
    // Run load was about to write into that one.
    it('names the target picked once its session has ended, as Run load does', () => {
      const target = ORGS[1];
      target.status = 'expired';
      try {
        useFrozenStore.setState({ targetOrgId: 'org-qa' });
        render(tab());

        const picker = screen.getByTestId('frozen-load-target');
        expect(picker.textContent).toContain('QA-SANDBOX');
        expect(picker.getAttribute('aria-label')).toContain('Session expired');
        fireEvent.click(picker);
        expect(
          screen.getByTestId('frozen-load-target-option-org-qa').getAttribute('aria-current'),
        ).toBe('true');
      } finally {
        target.status = 'connected';
      }
    });

    it("lists the dataset's source org without offering it, and says why beside it", () => {
      useFrozenStore.setState({
        targetOrgId: '',
        status: {
          ...STATUS,
          manifest: STATUS.manifest && {
            ...STATUS.manifest,
            source: { orgId: 'org-dev', decisionDate: '2026-09-24' },
          },
        },
      });
      render(tab());

      fireEvent.click(screen.getByTestId('frozen-load-target'));
      const source = screen.getByTestId('frozen-load-target-option-org-dev') as HTMLButtonElement;
      expect(source.disabled).toBe(true);
      expect(screen.getByTestId('frozen-load-target-option-org-dev-note').textContent).toBe(
        '(source of this dataset)',
      );
      fireEvent.click(source);
      expect(useFrozenStore.getState().targetOrgId).toBe('');

      fireEvent.click(screen.getByTestId('frozen-load-target-option-org-qa'));
      expect(useFrozenStore.getState().targetOrgId).toBe('org-qa');
      expect(screen.getByTestId('frozen-load-run').getAttribute('aria-disabled')).toBeNull();
    });

    it('says the target is the source when one picked before is, and runs nothing into it', () => {
      useFrozenStore.setState({
        targetOrgId: 'org-dev',
        status: {
          ...STATUS,
          manifest: STATUS.manifest && {
            ...STATUS.manifest,
            source: { orgId: 'org-dev', decisionDate: '2026-09-24' },
          },
        },
      });
      render(tab());

      expect(screen.getByTestId('frozen-load-pick-target').textContent).toBe(
        'DEV-SANDBOX is the org this dataset was extracted from: pick another sandbox.',
      );
      fireEvent.click(screen.getByTestId('frozen-load-run'));
      fireEvent.click(screen.getByTestId('frozen-load-preview'));
      expect(mutate).not.toHaveBeenCalled();
    });
  });

  describe('the options and the buttons', () => {
    it('says under Pilot and Reload what each does, read with its box', () => {
      render(tab());

      const pilot = screen.getByTestId('frozen-load-pilot');
      const reload = screen.getByTestId('frozen-load-reload');
      expect(pilot.parentElement?.textContent).toBe('Pilot (one root record first)');
      expect(
        document.getElementById(pilot.getAttribute('aria-describedby') ?? '')?.textContent,
      ).toBe(
        'Loads one root record and what hangs under it, to try the load before the whole dataset.',
      );
      expect(
        document.getElementById(reload.getAttribute('aria-describedby') ?? '')?.textContent,
      ).toBe(
        'Deletes from the target what earlier loads of this dataset created and this one does not find again, then loads.',
      );
    });

    // "Preview" and "Re-verify" here, "Simulate" and "Verify" on the replay of
    // a checkpoint, which runs the same load; and Re-verify before any check.
    it('calls the check that writes nothing Simulate and the check after a load Verify, as the replay does', () => {
      render(tab());
      expect(screen.getByTestId('frozen-load-preview').textContent).toBe('Simulate');
      expect(screen.getByTestId('frozen-verify-run').textContent).toBe('Verify');
    });

    it('groups the options in two: how the load runs, and what it accepts of the target', () => {
      render(tab());
      const options = screen.getByRole('group', { name: 'Run options' });
      const consents = screen.getByRole('group', { name: 'Consents for this target' });
      for (const id of [
        'frozen-load-pilot',
        'frozen-load-reload',
        'frozen-load-mute',
        'frozen-load-checkpoint-first',
      ]) {
        expect(options.contains(screen.getByTestId(id))).toBe(true);
      }
      for (const id of ['frozen-load-accept-emails', 'frozen-load-accept-automation']) {
        expect(consents.contains(screen.getByTestId(id))).toBe(true);
        expect(options.contains(screen.getByTestId(id))).toBe(false);
      }
      // The buttons come after both, the target picked above them.
      expect(
        consents.compareDocumentPosition(screen.getByTestId('frozen-load-run')) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('names the card of what a load meets before it writes Safety checks', () => {
      render(tab());
      expect(screen.getByRole('heading', { name: 'Safety checks' })).toBeTruthy();
      expect(screen.queryByText('Entry guards')).toBeNull();
    });

    it('puts Simulate, which writes nothing, before the run, and names the run by what it does', () => {
      render(tab());
      const preview = screen.getByTestId('frozen-load-preview');
      const run = screen.getByTestId('frozen-load-run');
      expect(preview.compareDocumentPosition(run) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(run.textContent).toBe('Run load');

      fireEvent.click(screen.getByTestId('frozen-load-reload'));
      expect(run.textContent).toBe('Delete and reload');
      // A pilot's reload purges nothing: it stays a pilot.
      fireEvent.click(screen.getByTestId('frozen-load-pilot'));
      expect(run.textContent).toBe('Run pilot');
    });

    it('stops a running load with "Stop the run", as its confirmation and Forge say it', () => {
      answers['frozen:load'] = { loading: true, requestId: 'req-load-7' };
      render(tab());
      expect(screen.getByTestId('frozen-load-cancel').textContent).toBe('Stop the run');
    });
  });

  describe('a reload', () => {
    it('reads the plan first, then asks with what it would delete and deactivate, and loads once the org is typed', () => {
      // As the bridge does, a request sent is in flight under its id.
      mutate.mockImplementation((requestType: string) => {
        if (requestType === 'frozen:load:preview') {
          answers[requestType] = { loading: true, requestId: 'req-preview-1' };
        }
      });
      const { rerender } = render(tab());

      fireEvent.click(screen.getByTestId('frozen-load-reload'));
      fireEvent.click(screen.getByTestId('frozen-load-run'));
      expect(mutate.mock.calls).toEqual([
        ['frozen:load:preview', { targetOrgId: 'org-dev', reload: true }],
      ]);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByTestId('frozen-load-run').getAttribute('aria-busy')).toBe('true');

      const withDeactivated: FrozenLoadPlanInfo = {
        ...PLAN,
        perObject: [
          ...PLAN.perObject,
          { ...PLAN.perObject[1], objectApiName: 'Asset', toDeactivate: 2 },
        ],
      };
      answers['frozen:load:preview'] = {
        data: { plan: withDeactivated },
        requestId: 'req-preview-1',
      };
      rerender(tab());

      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByTestId('danger-title').textContent).toBe(
        'Delete and load the same data again into DEV-SANDBOX',
      );
      expect(dialog.textContent).toContain(
        'This reload deletes from DEV-SANDBOX 5 records that earlier loads of this dataset created and this one does not find again, then loads the dataset.',
      );
      expect(screen.getByTestId('frozen-reload-confirm-deactivate').textContent).toBe(
        'It deactivates 2 more, of objects the platform does not delete.',
      );
      expect(screen.getByTestId('danger-confirm-btn')).toHaveProperty('disabled', true);
      expect(mutate.mock.calls.filter(([type]) => type === 'frozen:load')).toEqual([]);

      fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'DEV-SANDBOX' } });
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
      expect(mutate.mock.calls.filter(([type]) => type === 'frozen:load')).toEqual([
        ['frozen:load', { targetOrgId: 'org-dev', reload: true }],
      ]);
    });

    describe('what the target runs as its purge deletes', () => {
      const LOADED_AT = '2026-09-24T10:05:00.000Z';
      const FLOW = {
        apiName: 'Account_Guard',
        label: 'Account guard',
        timing: 'beforeSave',
        startsOn: 'delete',
        condition: 'read',
        permissions: [{ name: 'Load_Data', bypass: true }],
      };
      const AUTOMATION = {
        objectsRead: ['Account'],
        objects: [{ objectApiName: 'Account', flows: [FLOW], triggers: [] }],
        bypassGrants: [
          {
            permission: 'Load_Data',
            permissionSets: [{ name: 'Data_Load', label: 'Data load', grants: 1 }],
          },
        ],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 25,
        requests: 1,
      };
      const confirmation = () => {
        useFrozenStore.setState({
          status: { ...STATUS, loadRecords: [loadInto('org-dev', LOADED_AT, 5)] },
        });
        answers['frozen:load:preview'] = { data: { plan: PLAN }, requestId: 'req-preview-1' };
        answers['frozen:remove:automation'] = {
          data: {
            loadedAt: LOADED_AT,
            automation: AUTOMATION,
            steps: { setToDraft: [], delete: ['Account'] },
          },
        };
        render(tab());
        fireEvent.click(screen.getByTestId('frozen-load-reload'));
        fireEvent.click(screen.getByTestId('frozen-load-run'));
      };

      it('reads it as the confirmation opens, of a reload, and names it before the org is typed', () => {
        confirmation();

        expect(mutate).toHaveBeenCalledWith('frozen:remove:automation', {
          targetOrgId: 'org-dev',
          loadedAt: LOADED_AT,
          reload: true,
        });
        expect(screen.getByTestId('frozen-removal-automation').textContent).toContain(
          'Account guard',
        );
      });

      it('sends the load muted once the box of the confirmation is ticked', () => {
        confirmation();

        const box = within(screen.getByRole('dialog')).getByTestId(
          'frozen-removal-automation-mute',
        );
        fireEvent.click(within(box).getByRole('checkbox'));
        fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'DEV-SANDBOX' } });
        fireEvent.click(screen.getByTestId('danger-confirm-btn'));

        expect(mutate.mock.calls.filter(([type]) => type === 'frozen:load')).toEqual([
          ['frozen:load', { targetOrgId: 'org-dev', reload: true, muteAutomation: true }],
        ]);
      });

      it.each([
        ['while its read is on its way', { loading: true }],
        [
          'once its read found nothing a bypass silences on the purge',
          {
            data: {
              loadedAt: LOADED_AT,
              automation: { ...AUTOMATION, objects: [] },
              steps: { setToDraft: [], delete: ['Account'] },
            },
          },
        ],
      ])(
        'keeps the mute ticked beside Load %s, and sends the load muted',
        (_when, purgeRead: Answer) => {
          // The box of the confirmation, offered nothing yet, unticked the one
          // beside Load behind it: the purge and the inserts ran unmuted.
          useFrozenStore.setState({
            status: { ...STATUS, loadRecords: [loadInto('org-dev', LOADED_AT, 5)] },
          });
          answers['frozen:load:preview'] = { data: { plan: PLAN }, requestId: 'req-preview-1' };
          answers['frozen:remove:automation'] = purgeRead;
          render(tab());
          fireEvent.click(screen.getByTestId('frozen-load-mute-toggle'));
          fireEvent.click(screen.getByTestId('frozen-load-reload'));
          fireEvent.click(screen.getByTestId('frozen-load-run'));

          const box = within(screen.getByRole('dialog')).queryByTestId(
            'frozen-removal-automation-mute-toggle',
          ) as HTMLInputElement | null;
          const shownTicked = box?.checked;
          fireEvent.change(screen.getByTestId('danger-input'), {
            target: { value: 'DEV-SANDBOX' },
          });
          fireEvent.click(screen.getByTestId('danger-confirm-btn'));

          expect(mutate.mock.calls.filter(([type]) => type === 'frozen:load')).toEqual([
            ['frozen:load', { targetOrgId: 'org-dev', reload: true, muteAutomation: true }],
          ]);
          // The same box as beside Load, said in the confirmation.
          expect(shownTicked).toBe(true);
        },
      );

      it('offers no mute to a user the read found unable to assign the sets, says why, and sends the load unmuted', () => {
        // Offered as read at the start whatever the purge's read said, the
        // box was ticked for a user who cannot assign, and the load was refused.
        useFrozenStore.setState({
          status: { ...STATUS, loadRecords: [loadInto('org-dev', LOADED_AT, 5)] },
        });
        answers['frozen:load:preview'] = { data: { plan: PLAN }, requestId: 'req-preview-1' };
        answers['frozen:remove:automation'] = {
          data: {
            loadedAt: LOADED_AT,
            automation: { ...AUTOMATION, cannotAssign: true },
            steps: { setToDraft: [], delete: ['Account'] },
          },
        };
        render(tab());
        fireEvent.click(screen.getByTestId('frozen-load-mute-toggle'));
        fireEvent.click(screen.getByTestId('frozen-load-reload'));
        fireEvent.click(screen.getByTestId('frozen-load-run'));

        const dialog = within(screen.getByRole('dialog'));
        expect(dialog.queryByTestId('frozen-removal-automation-mute-toggle')).toBeNull();
        expect(dialog.getByTestId('frozen-removal-automation-mute-no-right').textContent).toMatch(
          /^Muting isn't offered: the user the run writes as in DEV-SANDBOX can't assign/,
        );
        fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'DEV-SANDBOX' } });
        fireEvent.click(screen.getByTestId('danger-confirm-btn'));

        expect(mutate.mock.calls.filter(([type]) => type === 'frozen:load')).toEqual([
          ['frozen:load', { targetOrgId: 'org-dev', reload: true }],
        ]);
      });

      it('offers in the confirmation no mute read as the load starts to a user the target says cannot assign permission sets, and says why', () => {
        // The purge's read found nothing a bypass silences: the box is the
        // one beside Load, read as the load starts, and asks the right alone.
        useFrozenStore.setState({
          status: { ...STATUS, loadRecords: [loadInto('org-dev', LOADED_AT, 5)] },
        });
        answers['frozen:load:preview'] = { data: { plan: PLAN }, requestId: 'req-preview-1' };
        answers['frozen:remove:automation'] = {
          data: {
            loadedAt: LOADED_AT,
            automation: { ...AUTOMATION, objects: [] },
            steps: { setToDraft: [], delete: ['Account'] },
          },
        };
        render(tab());
        fireEvent.click(screen.getByTestId('frozen-load-reload'));
        fireEvent.click(screen.getByTestId('frozen-load-run'));
        const dialog = within(screen.getByRole('dialog'));
        expect(dialog.getByTestId('frozen-removal-automation-mute-toggle')).toBeTruthy();

        answerRights({ orgId: 'org-dev', cannotAssign: true });

        expect(dialog.queryByTestId('frozen-removal-automation-mute-toggle')).toBeNull();
        expect(dialog.getByTestId('frozen-removal-automation-mute-no-right').textContent).toMatch(
          /^Muting isn't offered: it assigns permission sets to the user the run writes as in DEV-SANDBOX/,
        );
      });

      describe('and as a sweep ticked with it deletes what the automation made for the loads it replaces', () => {
        /** What the sweep would take for the load replaced: the task a flow opened on its contact. */
        const LISTED = {
          loadedAt: LOADED_AT,
          loads: [
            {
              loadedAt: LOADED_AT,
              listing: {
                looked: ['Account', 'Task'],
                found: [
                  {
                    objectApiName: 'Task',
                    count: 1,
                    names: ['Follow up'],
                    classes: { made: 1, madeOver: 0, late: 0, untied: 0 },
                  },
                ],
                unread: [],
                handWork: [],
                untied: { objects: [] },
              },
            },
          ],
        };
        const typeTheOrg = () =>
          fireEvent.change(screen.getByTestId('danger-input'), {
            target: { value: 'DEV-SANDBOX' },
          });
        const loadsSent = () => mutate.mock.calls.filter(([type]) => type === 'frozen:load');

        it('reloads with no sweep unticked: the purge alone, as before', () => {
          confirmation();
          typeTheOrg();
          fireEvent.click(screen.getByTestId('danger-confirm-btn'));

          expect(loadsSent()).toEqual([['frozen:load', { targetOrgId: 'org-dev', reload: true }]]);
          expect(mutate.mock.calls.some(([type]) => type === 'frozen:remove:sweep')).toBe(false);
        });

        it('cannot be confirmed while what the sweep takes is unread', () => {
          answers['frozen:remove:sweep'] = { loading: true };
          confirmation();
          fireEvent.click(screen.getByTestId('frozen-reload-sweep-toggle'));
          typeTheOrg();

          expect(mutate).toHaveBeenCalledWith('frozen:remove:sweep', {
            targetOrgId: 'org-dev',
            loadedAt: LOADED_AT,
            reload: true,
          });
          expect(screen.getByTestId('frozen-reload-sweep-loading')).toBeTruthy();
          expect((screen.getByTestId('danger-confirm-btn') as HTMLButtonElement).disabled).toBe(
            true,
          );
          expect(screen.getByRole('dialog').textContent).toContain(
            'Waiting for what the sweep deletes, and for what DEV-SANDBOX runs as it deletes it',
          );
        });

        it('lists it per load, reads what fires on what it takes with the purge, and sends the reload with it', () => {
          answers['frozen:remove:sweep'] = { data: LISTED };
          confirmation();
          answers['frozen:remove:automation'] = {
            data: {
              loadedAt: LOADED_AT,
              automation: AUTOMATION,
              steps: { setToDraft: [], delete: ['Account', 'Task'] },
            },
          };
          fireEvent.click(screen.getByTestId('frozen-reload-sweep-toggle'));

          expect(screen.getByTestId('frozen-reload-sweep-load').textContent).toContain(
            'Task: 1 record',
          );
          expect(mutate).toHaveBeenCalledWith('frozen:remove:automation', {
            targetOrgId: 'org-dev',
            loadedAt: LOADED_AT,
            sweptObjects: ['Task'],
            reload: true,
          });
          typeTheOrg();
          fireEvent.click(screen.getByTestId('danger-confirm-btn'));

          expect(loadsSent()).toEqual([
            ['frozen:load', { targetOrgId: 'org-dev', reload: true, sweep: true }],
          ]);
        });

        it('offers with the sweep the box that takes what it finds changed since, and sends the reload with it', () => {
          // A reload's sweep kept what changed since with no way to take it.
          answers['frozen:remove:sweep'] = { data: LISTED };
          confirmation();
          answers['frozen:remove:automation'] = {
            data: {
              loadedAt: LOADED_AT,
              automation: AUTOMATION,
              steps: { setToDraft: [], delete: ['Account', 'Task'] },
            },
          };
          expect(screen.queryByTestId('frozen-reload-include-changed')).toBeNull();
          fireEvent.click(screen.getByTestId('frozen-reload-sweep-toggle'));
          const box = screen.getByTestId('frozen-reload-include-changed') as HTMLInputElement;
          expect(box.checked).toBe(false);
          expect(box.closest('label')?.textContent).toBe(
            'Also delete what the sweep finds changed since the load it sweeps, and what was ' +
              'added to it since',
          );
          fireEvent.click(box);
          typeTheOrg();
          fireEvent.click(screen.getByTestId('danger-confirm-btn'));

          expect(loadsSent()).toEqual([
            [
              'frozen:load',
              { targetOrgId: 'org-dev', reload: true, sweep: true, includeChanged: true },
            ],
          ]);
        });
      });
    });

    it('loads at once when the plan it reads purges nothing', () => {
      const nothing: FrozenLoadPlanInfo = {
        ...PLAN,
        perObject: PLAN.perObject.map((o) => ({ ...o, toPurge: 0, toDeactivate: 0 })),
      };
      answers['frozen:load:preview'] = { data: { plan: nothing }, requestId: 'req-preview-1' };
      render(tab());

      fireEvent.click(screen.getByTestId('frozen-load-reload'));
      fireEvent.click(screen.getByTestId('frozen-load-run'));

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(mutate.mock.calls).toEqual([
        ['frozen:load', { targetOrgId: 'org-dev', reload: true }],
      ]);
    });

    it('asks nothing of a load or a pilot, which purge nothing', () => {
      render(tab());
      fireEvent.click(screen.getByTestId('frozen-load-run'));
      fireEvent.click(screen.getByTestId('frozen-load-reload'));
      fireEvent.click(screen.getByTestId('frozen-load-pilot'));
      fireEvent.click(screen.getByTestId('frozen-load-run'));

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(mutate.mock.calls).toEqual([
        ['frozen:load', { targetOrgId: 'org-dev' }],
        ['frozen:load', { targetOrgId: 'org-dev', pilot: true, reload: true }],
      ]);
    });
  });
});
