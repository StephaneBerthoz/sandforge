import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import type { BaseMessage } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { useAppStore } from '../../stores/useAppStore';
import { ForgeInput } from './ForgeInput';
import { useForgeStore } from '../../stores/useForgeStore';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';

/* ---- Bridge double: what the form posts, and a way to answer it ---- */

const mockPostMessage = vi.fn();
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};
/*
 * The input step's other panels come in chunks of their own
 * (forgeInputPanels.test.tsx); here they are drawn at once.
 */
const historyUnreadable = vi.hoisted(() => ({ value: false }));
/** Set once the step draws the question asked before a template goes. */
const questionDrawn = vi.hoisted(() => ({ value: false }));
vi.mock('./forgeInputPanels', async () => {
  // The question itself, as the user meets it: the stub of DangerConfirm
  // below stands in for it everywhere else.
  const { DangerConfirm } = await vi.importActual<
    typeof import('../../components/ui/DangerConfirm')
  >('../../components/ui/DangerConfirm');
  const { ForgeHistoryPanel } = await import('./ForgeHistoryPanel');
  return {
    ForgeHistoryPanel: (props: React.ComponentProps<typeof ForgeHistoryPanel>) => {
      // The panel's chunk could not be fetched, as on a remote window that dropped.
      if (historyUnreadable.value) {
        throw new TypeError(
          'Failed to fetch dynamically imported module: https://file+.vscode-resource.vscode-cdn.net/x/assets/chunks/ForgeHistoryPanel-a1.js',
        );
      }
      return <ForgeHistoryPanel {...props} />;
    },
    ForgeTemplatePanel: (await import('./ForgeTemplatePanel')).ForgeTemplatePanel,
    ForgeAIPanel: (await import('./ForgeAIPanel')).ForgeAIPanel,
    ForgeRecordAsApex: (await import('./ForgeRecordAsApex')).ForgeRecordAsApex,
    // The part fetched the first time it is drawn (forgeInputPanels.test.tsx),
    // noted as it is.
    TemplateDeleteQuestion: (
      props: React.ComponentProps<typeof import('../../components/ui/DangerConfirm').DangerConfirm>,
    ) => {
      questionDrawn.value = true;
      return <DangerConfirm {...props} />;
    },
  };
});

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

/** The payloads of every message of `type` the form posted. */
function sent<T>(type: string): T[] {
  return mockPostMessage.mock.calls
    .map((call) => call[0] as { payload: BaseMessage & { payload: T } })
    .filter((envelope) => envelope.payload.type === type)
    .map((envelope) => envelope.payload.payload);
}

/** Answer the last `requestType` message the form posted, the way the handler does. */
function replyTo(requestType: string, payload: unknown): void {
  const request = mockPostMessage.mock.calls
    .map((call) => call[0] as { payload: BaseMessage })
    .filter((envelope) => envelope.payload.type === requestType)
    .pop();
  if (!request) throw new Error(`no '${requestType}' message was sent`);
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `resp-${requestType}`,
          type: `${requestType}:response`,
          timestamp: Date.now(),
          correlationId: request.payload.id,
          payload,
        },
      }),
    );
  });
}

/* ---- Store mocks ---- */

const mockSetConfig = vi.fn();
const mockSetPhase = vi.fn();
const mockSetTemplates = vi.fn();
const mockUpsertTemplate = vi.fn();
const mockRemoveTemplate = vi.fn();
const mockSetAnonymizationRules = vi.fn();
const mockSetAnonymizationPresetId = vi.fn();
const mockAwaitDirectRun = vi.fn();
const mockAwaitDiscovery = vi.fn();

/* Mutable user-template list — tests push into it before rendering. */
const mockTemplates = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }));

vi.mock('../../stores/useForgeStore', () => {
  const defaultState = {
    phase: 'input' as const,
    config: null,
    templates: mockTemplates.list,
    graph: null,
    result: null,
    history: [],
    setConfig: (...args: unknown[]) => mockSetConfig(...args),
    awaitDirectRun: (...args: unknown[]) => mockAwaitDirectRun(...args),
    awaitDiscovery: (...args: unknown[]) => mockAwaitDiscovery(...args),
    setPhase: (...args: unknown[]) => mockSetPhase(...args),
    setTemplates: (...args: unknown[]) => mockSetTemplates(...args),
    upsertTemplate: (...args: unknown[]) => mockUpsertTemplate(...args),
    removeTemplate: (...args: unknown[]) => mockRemoveTemplate(...args),
    setAnonymizationRules: (...args: unknown[]) => mockSetAnonymizationRules(...args),
    setAnonymizationPresetId: (...args: unknown[]) => mockSetAnonymizationPresetId(...args),
    setAnonymizeFieldChoices: vi.fn(),
    dropTemplateChoice: vi.fn(),
    anonymizeChoicesFrom: null,
    anonymizeChoicesOf: null,
    setFileCopy: vi.fn(),
    setGraph: vi.fn(),
    updateNodeStatus: vi.fn(),
    toggleNodeIncluded: vi.fn(),
    toggleAnonymizeField: vi.fn(),
    reset: vi.fn(),
    // Opened anew, and what it is left as kept for its way back.
    formLeft: null,
    keepForm: vi.fn(),
    // No clone of the whole org asked for again from its results.
    takeWholeOrgAgain: () => null,
    // No table handed over by Compare's Data section.
    takeHandedOverTable: () => null,
  };

  const store = Object.assign(
    (selector: (state: typeof defaultState) => unknown) => selector(defaultState),
    { getState: () => defaultState },
  );

  return { useForgeStore: store };
});

vi.mock('../../stores/useNotificationStore', () => ({
  useNotificationStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ addNotification: vi.fn() }),
}));

vi.mock('../../components/ui/DangerConfirm', () => {
  return {
    DangerConfirm: ({
      open,
      onConfirm,
      title,
    }: {
      open: boolean;
      onConfirm: () => void;
      title: string;
    }) =>
      open ? (
        <div data-testid="danger-confirm">
          <span>{title}</span>
          <button onClick={onConfirm}>Confirm</button>
        </div>
      ) : null,
  };
});

vi.mock('../../stores/useOrgStore', () => ({
  useOrgStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      orgs: [
        {
          id: 'org-src',
          alias: 'SourceOrg',
          username: 'src@test.com',
          instanceUrl: 'https://src.salesforce.com',
          status: 'connected',
          orgType: 'Sandbox',
          sandboxType: 'Developer',
          safetyTier: 'low',
        },
        {
          id: 'org-tgt',
          alias: 'TargetOrg',
          username: 'tgt@test.com',
          instanceUrl: 'https://tgt.salesforce.com',
          status: 'connected',
          orgType: 'Sandbox',
          safetyTier: 'low',
        },
        {
          id: 'org-prod',
          alias: 'ProdOrg',
          username: 'prod@test.com',
          instanceUrl: 'https://prod.salesforce.com',
          status: 'connected',
          orgType: 'Production',
          safetyTier: 'critical',
        },
      ],
      selectedOrgId: 'org-src',
    }),
}));

/* ---- Tests ---- */

/** Helper to select an org from the OrgDropdown custom component.
 * Use orgId='empty' to select the placeholder (clear selection).
 */
function selectOrg(testId: string, orgId: string): void {
  const trigger = screen.getByTestId(testId);
  fireEvent.click(trigger);
  const optionTestId = orgId === 'empty' ? `${testId}-option-empty` : `${testId}-option-${orgId}`;
  fireEvent.click(screen.getByTestId(optionTestId));
}

describe('ForgeInput', () => {
  beforeEach(() => {
    mockSetConfig.mockClear();
    mockSetPhase.mockClear();
    mockSetTemplates.mockClear();
    mockUpsertTemplate.mockClear();
    mockRemoveTemplate.mockClear();
    mockSetAnonymizationRules.mockClear();
    mockSetAnonymizationPresetId.mockClear();
    mockAwaitDirectRun.mockClear();
    mockAwaitDiscovery.mockClear();
    mockPostMessage.mockClear();
    mockTemplates.list.length = 0;
  });

  afterEach(() => {
    useAppStore.setState({ aiAvailable: false });
  });

  it('keeps a history panel whose chunk could not be fetched to its place, and the input up', () => {
    // The page's boundary caught it: the whole input step went with it.
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    historyUnreadable.value = true;
    try {
      render(<ForgeInput />);

      expect(screen.getByTestId('forge-history-failed').textContent).toContain(
        'This part did not load',
      );
      expect(screen.getAllByRole('tab').length).toBeGreaterThan(0);
    } finally {
      historyUnreadable.value = false;
    }
  });

  it('should render 4 tabs', () => {
    render(<ForgeInput />);
    expect(screen.getByTestId('forge-tab-record')).toBeDefined();
    expect(screen.getByTestId('forge-tab-soql')).toBeDefined();
    expect(screen.getByTestId('forge-tab-template')).toBeDefined();
    expect(screen.getByTestId('forge-tab-ai')).toBeDefined();
  });

  describe('the AI tab', () => {
    const DRAFT = "SELECT Id, Name FROM Account WHERE Industry = 'Energy'";

    /** Open the AI tab with a provider set up and a target picked. */
    function openAiTab(): void {
      useAppStore.setState({ aiAvailable: true });
      render(<ForgeInput />);
      selectOrg('forge-target-org', 'org-tgt');
      fireEvent.mouseDown(screen.getByTestId('forge-tab-ai'));
    }

    /** Draft from a prompt, and answer with a verdict. */
    function draftAndAnswer(payload: Record<string, unknown>): void {
      fireEvent.change(screen.getByTestId('forge-input-ai'), {
        target: { value: 'energy accounts' },
      });
      fireEvent.click(screen.getByTestId('forge-ai-draft-btn'));
      replyTo('ai:forge-plan', payload);
    }

    const CHECKED = {
      success: true,
      soql: DRAFT,
      explanation: 'Accounts in the energy industry',
      rootObject: 'Account',
      rootLabel: 'Account',
      fieldsChecked: 3,
      problems: [],
    };

    it('opens, and says how to set up a provider when none is', () => {
      const navigate = vi.fn();
      useAppStore.setState({ navigate });
      render(<ForgeInput />);
      const aiTab = screen.getByTestId('forge-tab-ai') as HTMLButtonElement;

      expect(aiTab.disabled).toBe(false);
      expect(aiTab.textContent).not.toContain(i18n.t('common.comingSoon'));
      fireEvent.mouseDown(aiTab);

      expect(screen.getByTestId('forge-ai-not-configured').textContent).toContain(
        i18n.t('forge.ai.notConfiguredTitle'),
      );
      expect(screen.queryByTestId('forge-input-ai')).toBeNull();
      // On the AI tab of Settings, where the key is set: it opened General.
      fireEvent.click(screen.getByTestId('forge-ai-open-settings'));
      expect(navigate).toHaveBeenCalledWith('settings', { settingsTab: 'ai' });
    });

    it('sends the prompt to be drafted against the source org, and runs nothing', () => {
      openAiTab();

      draftAndAnswer(CHECKED);

      expect(sent<Record<string, unknown>>('ai:forge-plan')).toEqual([
        { orgId: 'org-src', prompt: 'energy accounts' },
      ]);
      expect((screen.getByTestId('forge-ai-query') as HTMLTextAreaElement).value).toBe(DRAFT);
      expect(screen.getByTestId('forge-ai-root').textContent).toBe(
        i18n.t('forge.ai.rootObject', { label: 'Account', object: 'Account' }),
      );
      expect(screen.getByTestId('forge-ai-checked').textContent).toBe(
        i18n.t('forge.ai.checked', { object: 'Account', count: 3 }),
      );
      // Checked is not run: discovery waits for the user's click.
      expect(mockSetConfig).not.toHaveBeenCalled();
      expect(sent('forge:discover')).toEqual([]);
    });

    it('discovers from the checked draft as the SOQL run it is, on the click', () => {
      openAiTab();
      draftAndAnswer(CHECKED);
      fireEvent.change(screen.getByTestId('forge-record-limit'), { target: { value: 'all' } });

      fireEvent.click(screen.getByTestId('forge-discover-btn'));

      expect(mockSetConfig).toHaveBeenCalledTimes(1);
      const config = mockSetConfig.mock.calls[0][0];
      expect(config.inputMode).toBe('soql');
      expect(config.soqlQuery).toBe(DRAFT);
      // The records the draft chooses, each with what its clone copies: its
      // WHERE filters no read, and "All" is no cap, as for one record.
      expect(config.queryScope).toBe('records');
      expect(config.objectSoqlFilters).toBeUndefined();
      expect(config.maxRecordsPerObject).toBeUndefined();
      expect(sent<{ config: { inputMode: string } }>('forge:discover')[0].config.inputMode).toBe(
        'soql',
      );
      expect(mockSetPhase).toHaveBeenCalledWith('discovery');
    });

    it('holds discovery back once the checked query is edited, until it is checked again', () => {
      openAiTab();
      draftAndAnswer(CHECKED);
      const edited = "SELECT Id, Name FROM Account WHERE Industry = 'Energy' AND Rating = 'Hot'";

      fireEvent.change(screen.getByTestId('forge-ai-query'), { target: { value: edited } });

      expect(screen.getByTestId('forge-ai-stale')).toBeDefined();
      expect((screen.getByTestId('forge-discover-btn') as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByTestId('forge-discover-hint').textContent).toBe(
        i18n.t('forge.hintAiUnchecked'),
      );

      fireEvent.click(screen.getByTestId('forge-ai-recheck'));
      // A check of an edited query goes without the prompt: the model is not asked again.
      expect(sent<Record<string, unknown>>('ai:forge-plan')[1]).toEqual({
        orgId: 'org-src',
        soql: edited,
      });
      replyTo('ai:forge-plan', { ...CHECKED, soql: edited, fieldsChecked: 4 });

      expect(screen.queryByTestId('forge-ai-stale')).toBeNull();
      expect((screen.getByTestId('forge-discover-btn') as HTMLButtonElement).disabled).toBe(false);
    });

    it('says what the check found wrong, and keeps Discover off', () => {
      openAiTab();

      draftAndAnswer({
        success: false,
        soql: 'SELECT Id, Tier__c FROM Account',
        rootObject: 'Account',
        rootLabel: 'Account',
        fieldsChecked: 2,
        problems: [{ kind: 'field-missing', object: 'Account', field: 'Tier__c' }],
      });

      const problems = screen.getByTestId('forge-ai-problems');
      expect(problems.getAttribute('role')).toBe('alert');
      expect(problems.textContent).toContain(
        i18n.t('forge.ai.problem.fieldMissing', { object: 'Account', field: 'Tier__c' }),
      );
      expect((screen.getByTestId('forge-discover-btn') as HTMLButtonElement).disabled).toBe(true);
    });
  });

  it('asks for a record id, a query or a template, not a prompt', () => {
    render(<ForgeInput />);
    selectOrg('forge-target-org', 'org-tgt');

    const hint = screen.getByTestId('forge-discover-hint').textContent ?? '';
    expect(hint).not.toMatch(/prompt/i);
    expect(hint).toMatch(/template/i);
  });

  it('says what Smart applies: no cap, to one record as to the records a query chooses', () => {
    // It said "Detected org with N records" of the root object's whole table,
    // then a cap of 100 of each object to a run from a query.
    render(<ForgeInput />);

    expect(screen.getByTestId('forge-record-limit-smart-hint').textContent).toBe(
      i18n.t('forge.recordLimitSmartRecord'),
    );
    fireEvent.mouseDown(screen.getByTestId('forge-tab-soql'));
    expect(screen.getByTestId('forge-record-limit-smart-hint').textContent).toBe(
      i18n.t('forge.recordLimitSmartSoql'),
    );
    fireEvent.change(screen.getByTestId('forge-record-limit'), { target: { value: '50' } });
    expect(screen.queryByTestId('forge-record-limit-smart-hint')).toBeNull();
  });

  it('offers every records per object to a run from a query, as to a clone of one record', () => {
    // 500, 1000 and All were greyed, and every object held to 200, the
    // related ones read from their whole tables.
    render(<ForgeInput />);
    fireEvent.mouseDown(screen.getByTestId('forge-tab-soql'));
    const option = (value: string): HTMLOptionElement =>
      screen
        .getByTestId('forge-record-limit')
        .querySelector(`option[value="${value}"]`) as HTMLOptionElement;

    expect(option('500').disabled).toBe(false);
    expect(option('1000').disabled).toBe(false);
    expect(option('all').disabled).toBe(false);
    expect(screen.queryByTestId('forge-record-limit-soql')).toBeNull();
    expect(screen.getByTestId('forge-record-limit').getAttribute('aria-describedby')).toBe(
      'forge-record-limit-hint',
    );
  });

  it('says in plain words how wide discovery may go and what Smart reads, its number written the English way', () => {
    // The Objects hint said "depth says how far, this says how wide"; the
    // Smart one said "no cap" then "up to 50 000 rows", a French separator
    // in English.
    render(<ForgeInput />);

    expect(document.getElementById('forge-max-nodes-hint')?.textContent).toBe(
      '— Max objects discovery may include (empty ones not counted).',
    );
    const smart = screen.getByTestId('forge-record-limit-smart-hint').textContent ?? '';
    expect(smart).toBe(
      'Smart: reads only what the record reaches, at most 50,000 rows per object, and asks before a large write.',
    );
    expect(smart).not.toContain('no cap');
  });

  it('names the SOQL query field, whose placeholder was all a screen reader had', () => {
    render(<ForgeInput />);
    fireEvent.mouseDown(screen.getByTestId('forge-tab-soql'));

    expect(screen.getByRole('textbox', { name: 'SOQL query' })).toBe(
      screen.getByTestId('forge-input-soql'),
    );
  });

  it('sends a SOQL query as the records it chooses, its WHERE filtering no read of their object', () => {
    // Its WHERE went as the filter of the object after FROM, every related
    // object read from its whole table, 200 rows at most.
    render(<ForgeInput />);
    fireEvent.mouseDown(screen.getByTestId('forge-tab-soql'));
    fireEvent.change(screen.getByTestId('forge-input-soql'), {
      target: { value: "SELECT Id, Name FROM Account WHERE Industry = 'X' ORDER BY Name" },
    });
    selectOrg('forge-target-org', 'org-tgt');
    fireEvent.click(screen.getByTestId('forge-discover-btn'));

    expect(mockSetConfig).toHaveBeenCalledTimes(1);
    const config = mockSetConfig.mock.calls[0][0];
    expect(config.inputMode).toBe('soql');
    expect(config.queryScope).toBe('records');
    expect(config.objectSoqlFilters).toBeUndefined();
    expect(config.maxRecordsPerObject).toBeUndefined();
  });

  it('sends no filter for a SOQL query without a WHERE clause', () => {
    render(<ForgeInput />);
    fireEvent.mouseDown(screen.getByTestId('forge-tab-soql'));
    fireEvent.change(screen.getByTestId('forge-input-soql'), {
      target: { value: 'SELECT Id FROM Account' },
    });
    selectOrg('forge-target-org', 'org-tgt');
    fireEvent.click(screen.getByTestId('forge-discover-btn'));

    expect(mockSetConfig.mock.calls[0][0].objectSoqlFilters).toBeUndefined();
    expect(mockSetConfig.mock.calls[0][0].queryScope).toBe('records');
  });

  it.each([
    ['longer than 512 characters', `Name = '${'x'.repeat(510)}'`],
    ['containing a comment marker, even quoted', "Name LIKE '%--%'"],
  ])('refuses to discover with a WHERE clause %s, and says why', (_label, where) => {
    render(<ForgeInput />);
    fireEvent.mouseDown(screen.getByTestId('forge-tab-soql'));
    fireEvent.change(screen.getByTestId('forge-input-soql'), {
      target: { value: `SELECT Id FROM Account WHERE ${where}` },
    });
    selectOrg('forge-target-org', 'org-tgt');

    const refusal = screen.getByTestId('forge-roots-issue').textContent ?? '';
    expect(refusal).toContain('512');
    expect(refusal).toContain('--');
    expect(screen.queryByTestId('forge-roots-info')).toBeNull();
    expect((screen.getByTestId('forge-discover-btn') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('forge-discover-hint').textContent).toMatch(/WHERE/);
    fireEvent.click(screen.getByTestId('forge-discover-btn'));
    expect(mockSetConfig).not.toHaveBeenCalled();
  });

  it('names the FROM clause, not the WHERE one, when an alias leads nowhere', () => {
    // `x` is declared by nothing, so `a.Name` cannot be rewritten and the run
    // is held back. The WHERE clause itself breaks none of the filter rules:
    // telling the user to shorten it names the wrong clause.
    render(<ForgeInput />);
    fireEvent.mouseDown(screen.getByTestId('forge-tab-soql'));
    fireEvent.change(screen.getByTestId('forge-input-soql'), {
      target: { value: "SELECT Id FROM Contact c, x.Account a WHERE a.Name = 'X'" },
    });
    selectOrg('forge-target-org', 'org-tgt');

    expect(screen.getByTestId('forge-roots-issue').textContent).toBe(
      i18n.t('forge.roots.issue.alias'),
    );
    expect((screen.getByTestId('forge-discover-btn') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('forge-discover-hint').textContent).toBe(
      i18n.t('forge.hintSoqlAliasRefused'),
    );
  });

  it('says the query chooses the records to clone, with what they reach', () => {
    render(<ForgeInput />);
    fireEvent.mouseDown(screen.getByTestId('forge-tab-soql'));
    fireEvent.change(screen.getByTestId('forge-input-soql'), {
      target: { value: "SELECT Id FROM Account WHERE Industry = 'X'" },
    });

    expect(screen.getByTestId('forge-roots-info').textContent).toBe(
      i18n.t('forge.roots.info', { object: 'Account' }),
    );
  });

  it('refuses to discover with a query whose clause changes the rows it returns, and says which', () => {
    render(<ForgeInput />);
    fireEvent.mouseDown(screen.getByTestId('forge-tab-soql'));
    fireEvent.change(screen.getByTestId('forge-input-soql'), {
      target: { value: 'SELECT Id FROM Account LIMIT 10 OFFSET 20' },
    });
    selectOrg('forge-target-org', 'org-tgt');

    expect(screen.getByTestId('forge-roots-issue').textContent).toBe(
      i18n.t('forge.roots.issue.refused', { clause: 'OFFSET' }),
    );
    expect((screen.getByTestId('forge-discover-btn') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('forge-discover-hint').textContent).toBe(
      i18n.t('forge.hintRootsQuery'),
    );
  });

  it('refuses to discover when the name after FROM is not an API name', () => {
    // The clause is fine; the name it would travel under is not, and Discover
    // was refused by the extension with nothing shown under the query.
    render(<ForgeInput />);
    fireEvent.mouseDown(screen.getByTestId('forge-tab-soql'));
    fireEvent.change(screen.getByTestId('forge-input-soql'), {
      target: { value: 'SELECT Id FROM 1Account WHERE Name = null' },
    });
    selectOrg('forge-target-org', 'org-tgt');

    expect(screen.getByTestId('forge-roots-issue').textContent).toContain('1Account');
    expect(screen.queryByTestId('forge-roots-info')).toBeNull();
    expect((screen.getByTestId('forge-discover-btn') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('forge-discover-btn'));
    expect(mockSetConfig).not.toHaveBeenCalled();
  });

  it('should have record tab active by default', () => {
    render(<ForgeInput />);
    const recordTab = screen.getByTestId('forge-tab-record');
    expect(recordTab.getAttribute('data-state')).toBe('active');
  });

  it('should render the record input field', () => {
    render(<ForgeInput />);
    expect(screen.getByTestId('forge-input-record')).toBeDefined();
  });

  it('should allow typing in record ID field', () => {
    render(<ForgeInput />);
    const input = screen.getByTestId('forge-input-record') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '001XXXXXXXXXXXXXXX' } });
    expect(input.value).toBe('001XXXXXXXXXXXXXXX');
  });

  it('should have SOQL tab as a clickable trigger', () => {
    render(<ForgeInput />);
    const soqlTab = screen.getByTestId('forge-tab-soql');
    // Verify it exists and has the correct role for accessibility
    expect(soqlTab.getAttribute('role')).toBe('tab');
    // Initially the record tab is active and SOQL is inactive
    expect(soqlTab.getAttribute('data-state')).toBe('inactive');
    expect(screen.getByTestId('forge-tab-record').getAttribute('data-state')).toBe('active');
  });

  it('should render depth selectors', () => {
    render(<ForgeInput />);
    expect(screen.getByTestId('forge-depth-direct')).toBeDefined();
    expect(screen.getByTestId('forge-depth-full')).toBeDefined();
    expect(screen.getByTestId('forge-depth-custom')).toBeDefined();
    expect(screen.getByTestId('forge-depth-all')).toBeDefined();
  });

  it('should render source and target org selectors', () => {
    render(<ForgeInput />);
    expect(screen.getByTestId('forge-source-org')).toBeDefined();
    expect(screen.getByTestId('forge-target-org')).toBeDefined();
  });

  it('should render option toggles', () => {
    render(<ForgeInput />);
    expect(screen.getByTestId('forge-anonymize-toggle')).toBeDefined();
    expect(screen.getByTestId('forge-skip-empty-toggle')).toBeDefined();
  });

  it('neutralizes the contact points of a run by default, and keeps them as read once asked, with a warning', () => {
    render(<ForgeInput />);
    fireEvent.change(screen.getByTestId('forge-input-record'), {
      target: { value: '001XXXXXXXXXXXXXXX' },
    });
    selectOrg('forge-target-org', 'org-tgt');

    fireEvent.click(screen.getByTestId('forge-discover-btn'));
    expect(mockSetConfig.mock.calls[0][0].keepContactPoints).toBe(false);
    expect(screen.queryByTestId('forge-keep-contact-points-warning')).toBeNull();

    fireEvent.click(screen.getByTestId('forge-keep-contact-points-toggle'));
    expect(screen.getByTestId('forge-keep-contact-points-warning').textContent).toBe(
      i18n.t('runResults.contactPoints.keepWarning'),
    );
    fireEvent.click(screen.getByTestId('forge-discover-btn'));
    expect(mockSetConfig.mock.calls[1][0].keepContactPoints).toBe(true);
  });

  it('should expand a user template into its saved record input when discovering', () => {
    // The extension cannot resolve a bare templateId (templates live in the
    // webview store) — handleDiscover must expand the template's saved root
    // input into the outgoing config.
    mockTemplates.list.push({
      id: 'tpl-rec',
      name: 'Account pack',
      description: '',
      config: { inputMode: 'record', recordId: '001XXXXXXXXXXXXXXX', depth: 'full' },
      objectCount: 0,
      recordCount: 0,
      createdAt: new Date().toISOString(),
      lastUsedAt: new Date().toISOString(),
    });
    render(<ForgeInput />);

    // Radix tabs activate on mouseDown (automatic mode), not click.
    fireEvent.mouseDown(screen.getByTestId('forge-tab-template'));
    fireEvent.click(screen.getByText('Account pack'));
    selectOrg('forge-target-org', 'org-tgt');
    fireEvent.click(screen.getByTestId('forge-discover-btn'));

    expect(mockSetConfig).toHaveBeenCalledTimes(1);
    const config = mockSetConfig.mock.calls[0][0];
    expect(config.inputMode).toBe('record');
    expect(config.recordId).toBe('001XXXXXXXXXXXXXXX');
    expect(config.templateId).toBeUndefined();
    expect(mockSetPhase).toHaveBeenCalledWith('discovery');
  });

  /**
   * A SOQL template runs its saved query exactly as the SOQL tab would, so the
   * picker has to carry the same two verdicts. It used to show neither: the
   * warnings were derived from the typed query alone, which is empty here.
   */
  describe('a selected SOQL template carries the verdicts of its query', () => {
    function pickTemplate(soqlQuery: string): void {
      mockTemplates.list.push({
        id: 'tpl-soql',
        name: 'Filtered accounts',
        description: '',
        config: { inputMode: 'soql', soqlQuery, depth: 'full' },
        objectCount: 0,
        recordCount: 0,
        createdAt: new Date().toISOString(),
        lastUsedAt: new Date().toISOString(),
      });
      render(<ForgeInput />);
      fireEvent.mouseDown(screen.getByTestId('forge-tab-template'));
      fireEvent.click(screen.getByText('Filtered accounts'));
    }

    it('says which object its query chooses the records of', () => {
      pickTemplate("SELECT Id FROM Account WHERE Industry = 'X'");

      expect(screen.getByTestId('forge-roots-info').textContent).toContain('Account');
      expect(screen.queryByTestId('forge-roots-issue')).toBeNull();
    });

    it('says a template saved before 1.81.0 now clones the records its query chooses, to be simulated first', () => {
      // Saved with no queryScope: it read each related table whole.
      pickTemplate("SELECT Id FROM Account WHERE Industry = 'X'");

      expect(screen.getByTestId('forge-roots-before-181').textContent).toBe(
        i18n.t('forge.roots.before181'),
      );
    });

    it('refuses a clause the run would reject, and says nothing else of the query', () => {
      pickTemplate("SELECT Id FROM Account WHERE Name LIKE '%--%'");

      expect(screen.getByTestId('forge-roots-issue')).toBeDefined();
      expect(screen.queryByTestId('forge-roots-info')).toBeNull();
    });

    it('names the FROM clause when a saved query declares an alias that leads nowhere', () => {
      pickTemplate("SELECT Id FROM Contact c, x.Account a WHERE a.Name = 'X'");
      selectOrg('forge-target-org', 'org-tgt');

      expect(screen.getByTestId('forge-roots-issue').textContent).toBe(
        i18n.t('forge.roots.issue.alias'),
      );
      expect(screen.getByTestId('forge-discover-hint').textContent).toBe(
        i18n.t('forge.hintSoqlAliasRefused'),
      );
    });

    it('refuses a template whose query names no API name after FROM', () => {
      pickTemplate('SELECT Id FROM 1Account WHERE Name = null');
      selectOrg('forge-target-org', 'org-tgt');

      expect(screen.getByTestId('forge-roots-issue').textContent).toContain('1Account');
      expect(screen.queryByTestId('forge-roots-info')).toBeNull();
      expect((screen.getByTestId('forge-discover-btn') as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByTestId('forge-discover-hint').textContent).toBe(
        i18n.t('forge.hintSoqlObjectNameInvalid'),
      );
    });

    it('says nothing about a template that saved a record id', () => {
      mockTemplates.list.push({
        id: 'tpl-rec-2',
        name: 'One account',
        description: '',
        config: { inputMode: 'record', recordId: '001XXXXXXXXXXXXXXX', depth: 'full' },
        objectCount: 0,
        recordCount: 0,
        createdAt: new Date().toISOString(),
        lastUsedAt: new Date().toISOString(),
      });
      render(<ForgeInput />);
      fireEvent.mouseDown(screen.getByTestId('forge-tab-template'));
      fireEvent.click(screen.getByText('One account'));

      expect(screen.queryByTestId('forge-roots-info')).toBeNull();
      expect(screen.queryByTestId('forge-roots-issue')).toBeNull();
    });
  });

  it('should disable discover button when no input is provided', () => {
    render(<ForgeInput />);
    const btn = screen.getByTestId('forge-discover-btn') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('should call setConfig and setPhase when discover is clicked with valid input', () => {
    render(<ForgeInput />);

    // Fill in record ID
    const recordInput = screen.getByTestId('forge-input-record') as HTMLInputElement;
    fireEvent.change(recordInput, { target: { value: '001XXXXXXXXXXXXXXX' } });

    // Source org is auto-selected from selectedOrgId; just set target
    selectOrg('forge-target-org', 'org-tgt');

    // Click discover
    const btn = screen.getByTestId('forge-discover-btn') as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn);

    expect(mockSetConfig).toHaveBeenCalledTimes(1);
    expect(mockSetPhase).toHaveBeenCalledWith('discovery');

    const config = mockSetConfig.mock.calls[0][0];
    expect(config.inputMode).toBe('record');
    expect(config.recordId).toBe('001XXXXXXXXXXXXXXX');
    expect(config.sourceOrgId).toBe('org-src');
    expect(config.targetOrgId).toBe('org-tgt');
  });

  it('should extract record ID from a full Salesforce URL when discovering', () => {
    render(<ForgeInput />);

    const recordInput = screen.getByTestId('forge-input-record') as HTMLInputElement;
    fireEvent.change(recordInput, {
      target: {
        value: 'https://myorg.lightning.force.com/lightning/r/Account/001XXXXXXXXXXXXXXX/view',
      },
    });

    // Source is auto-selected; set target
    selectOrg('forge-target-org', 'org-tgt');

    fireEvent.click(screen.getByTestId('forge-discover-btn'));

    expect(mockSetConfig).toHaveBeenCalledTimes(1);
    const config = mockSetConfig.mock.calls[0][0];
    expect(config.recordId).toBe('001XXXXXXXXXXXXXXX');
  });

  it('draws no root record line before a record is previewed', () => {
    render(<ForgeInput />);
    expect(screen.queryByTestId('forge-root-record')).toBeNull();
  });

  it('says of a previewed record its object and field count, and no estimate of a graph not yet discovered', async () => {
    // One Account of a large org showed "Est. Records 180000 / 180.00 MB" and
    // "Objects 1": the root object's whole table, for a clone of a few rows.
    render(<ForgeInput />);

    // Simulate preview response
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'test-preview-1',
            type: 'forge:preview:response',
            timestamp: Date.now(),
            payload: {
              objectApiName: 'Account',
              objectLabel: 'Account',
              recordId: '001XXXXXXXXXXXXXXX',
              fields: [
                { name: 'Name', value: 'Test' },
                { name: 'Industry', value: 'Tech' },
                { name: 'Phone', value: '555-1234' },
              ],
              personalFields: [{ name: 'Phone' }],
              totalFieldCount: 63,
            },
          },
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('forge-root-record').textContent).toBe(
        'Root record · Account · 63 fields',
      );
    });
    const panel = screen.getByTestId('forge-root-record').parentElement as HTMLElement;
    expect(panel.textContent).not.toContain('MB');
    expect(screen.queryByText('Estimated Graph')).toBeNull();
    expect(screen.queryByTestId('est-objects')).toBeNull();
    // The banner told the user to anonymize "to protect sensitive data", as if
    // the phone number went out raw: it says what goes as it is instead.
    expect(screen.getByTestId('forge-pii-warning').textContent).toContain(
      'Names, birthdates and other personal fields go as they are; Anonymize PII masks those it finds.',
    );
  });

  it.each([
    [
      'RECORD_NOT_FOUND',
      'Record 003XXXXXXXXXXXXXXX is not in DEV-SOURCE, or the user connected there cannot see it',
    ],
    ['UNKNOWN_KEY_PREFIX', 'No object of DEV-SOURCE has ids starting "003"'],
  ])(
    'says a record the source does not hold (%s) in the page’s words, names the org, and holds Discover back with why',
    (code, words) => {
      // "Record not found: 003…" named no org, in English whatever the
      // page's language, and Discover went on all the same.
      render(<ForgeInput />);
      selectOrg('forge-target-org', 'org-tgt');
      fireEvent.change(screen.getByTestId('forge-input-record'), {
        target: { value: '003XXXXXXXXXXXXXXX' },
      });
      fireEvent.click(screen.getByTestId('forge-preview-btn'));
      const request = mockPostMessage.mock.calls
        .map((call) => call[0] as { payload: BaseMessage })
        .filter((envelope) => envelope.payload.type === 'forge:preview')
        .pop();
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'preview-refused',
              type: 'forge:preview:error',
              timestamp: Date.now(),
              correlationId: request?.payload.id,
              payload: { code, orgName: 'DEV-SOURCE', message: 'English words of the host' },
            },
          }),
        );
      });

      expect(screen.getByTestId('forge-preview-error').textContent).toContain(words);
      expect(screen.getByTestId('forge-preview-error').textContent).not.toContain(
        'English words of the host',
      );
      expect((screen.getByTestId('forge-discover-btn') as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByTestId('forge-discover-hint').textContent).toBe(
        i18n.t('forge.hintRecordNotInSource'),
      );
    },
  );

  it('says on the Template tab that the record a saved template clones is gone, and lets another take its place', async () => {
    // Nothing said it: the run was discovered from an empty table, and
    // refused once it was executed.
    const RECORD = '500AB00000AAAAAAAA';
    mockTemplates.list.push({
      id: 'tpl-gone',
      name: 'Open cases',
      description: '',
      config: {
        inputMode: 'record',
        recordId: RECORD,
        depth: 'direct',
        anonymizePII: false,
        skipEmpty: false,
        batchSize: 'auto',
        excludedObjects: ['Task'],
      },
      objectCount: 1,
      recordCount: 1,
      createdAt: '2026-09-01T08:00:00.000Z',
      lastUsedAt: '2026-09-01T08:00:00.000Z',
    });
    render(<ForgeInput />);
    selectOrg('forge-target-org', 'org-tgt');
    fireEvent.mouseDown(screen.getByTestId('forge-tab-template'));
    fireEvent.click(screen.getByTestId('forge-template-apply-tpl-gone'));
    const previewed = (): BaseMessage[] =>
      mockPostMessage.mock.calls
        .map(([envelope]) => (envelope as { payload: BaseMessage }).payload)
        .filter((message) => message.type === 'forge:preview');
    await waitFor(() => expect(previewed()).toHaveLength(1));
    const [request] = previewed();
    expect(request).toMatchObject({ payload: { recordId: RECORD, orgId: 'org-src' } });
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'preview-gone',
            type: 'forge:preview:error',
            timestamp: Date.now(),
            correlationId: request!.id,
            payload: { code: 'RECORD_NOT_FOUND', orgName: 'DEV-SOURCE', message: '' },
          },
        }),
      );
    });

    const said = screen.getByTestId('forge-template-record-error').textContent;
    expect(said).toContain(`Record ${RECORD} is not in DEV-SOURCE`);
    expect(said).toContain('The template “Open cases” clones that record.');
    const discover = screen.getByTestId('forge-discover-btn') as HTMLButtonElement;
    expect(discover.disabled).toBe(true);
    expect((screen.getByTestId('forge-clone-directly-btn') as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByTestId('forge-discover-hint').textContent).toBe(
      i18n.t('forge.hintRecordNotInSource'),
    );

    // The way out it names: another record, the template's other choices kept.
    fireEvent.mouseDown(screen.getByTestId('forge-tab-record'));
    fireEvent.change(screen.getByTestId('forge-input-record'), {
      target: { value: '500AB00000BBBBBBBB' },
    });
    expect(discover.disabled).toBe(false);
    fireEvent.click(discover);
    const sent = mockPostMessage.mock.calls
      .map(([envelope]) => (envelope as { payload: BaseMessage }).payload)
      .find((message) => message.type === 'forge:discover');
    expect(sent).toMatchObject({
      payload: { config: { recordId: '500AB00000BBBBBBBB', excludedObjects: ['Task'] } },
    });
  });

  it.each([
    ['access', 'Profile', 'A users resource of sandforge.yaml'],
    ['file', 'ContentVersion', 'Start from that record'],
    ['other', 'RecordType', 'Start from a record of data'],
  ])(
    'refuses a record of an object no clone writes (%s) in the page’s words, with the way to what it stands for, and holds Discover back',
    (rootKind, objectApiName, way) => {
      // The command line refuses a profile to start from; the panel
      // previewed it and Discover walked from it, to a run that would insert it.
      render(<ForgeInput />);
      selectOrg('forge-target-org', 'org-tgt');
      fireEvent.change(screen.getByTestId('forge-input-record'), {
        target: { value: '00eXXXXXXXXXXXXXXX' },
      });
      fireEvent.click(screen.getByTestId('forge-preview-btn'));
      const request = mockPostMessage.mock.calls
        .map((call) => call[0] as { payload: BaseMessage })
        .filter((envelope) => envelope.payload.type === 'forge:preview')
        .pop();
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              id: 'preview-root-refused',
              type: 'forge:preview:error',
              timestamp: Date.now(),
              correlationId: request?.payload.id,
              payload: {
                code: 'ROOT_NEVER_CLONED',
                orgName: 'DEV-SOURCE',
                objectApiName,
                rootKind,
                message: 'English words of the host',
              },
            },
          }),
        );
      });

      const said = screen.getByTestId('forge-preview-error').textContent ?? '';
      expect(said).toContain(objectApiName);
      expect(said).toContain(way);
      expect(said).not.toContain('English words of the host');
      expect((screen.getByTestId('forge-discover-btn') as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByTestId('forge-discover-hint').textContent).toBe(
        i18n.t('forge.hintRootNeverCloned'),
      );
    },
  );

  it('should pass plain 18-char ID as-is when discovering', () => {
    render(<ForgeInput />);

    const recordInput = screen.getByTestId('forge-input-record') as HTMLInputElement;
    fireEvent.change(recordInput, { target: { value: '003ABCDEFGHIJKLMNO' } });

    // Source is auto-selected; set target
    selectOrg('forge-target-org', 'org-tgt');

    fireEvent.click(screen.getByTestId('forge-discover-btn'));

    expect(mockSetConfig).toHaveBeenCalledTimes(1);
    const config = mockSetConfig.mock.calls[0][0];
    expect(config.recordId).toBe('003ABCDEFGHIJKLMNO');
  });

  /* ---- Auto-select source org on mount ---- */
  it('should auto-select source org from global selectedOrgId on mount', () => {
    render(<ForgeInput />);
    const sourceTrigger = screen.getByTestId('forge-source-org');
    // OrgDropdown shows the alias of the auto-selected org
    expect(sourceTrigger.textContent).toContain('SourceOrg');
  });

  /* ---- Same org guard ---- */
  it('should show warning and disable discover when source === target', () => {
    render(<ForgeInput />);
    // Source is auto-selected to org-src; set target to the same
    selectOrg('forge-target-org', 'org-src');
    // Fill input to isolate the guard
    const input = screen.getByTestId('forge-input-record') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '001XXXXXXXXXXXXXXX' } });
    expect(screen.getByTestId('forge-same-org-warning')).toBeDefined();
    expect((screen.getByTestId('forge-discover-btn') as HTMLButtonElement).disabled).toBe(true);
  });

  it('points at Seed where the form can only end on "Source and target must be different"', () => {
    const navigate = vi.fn();
    useAppStore.setState({ navigate });
    render(<ForgeInput />);
    expect(screen.queryByTestId('forge-seed-instead')).toBeNull();

    selectOrg('forge-target-org', 'org-src');
    fireEvent.click(screen.getByTestId('forge-seed-instead-action'));

    expect(navigate).toHaveBeenCalledWith('seed', {
      seedMode: 'quick-seed',
      targetOrgId: 'org-src',
    });
  });

  /* ---- Save as an Apex test class ---- */
  describe('Save as an Apex test class', () => {
    const RECORD = '500000000000001AAA';
    const openTheOthers = (): void =>
      void fireEvent.click(screen.getByTestId('forge-other-ways-toggle'));

    it('needs a record and the org that holds it, and no target org', () => {
      render(<ForgeInput />);
      expect(screen.queryByTestId('forge-as-apex')).toBeNull();
      openTheOthers();
      const button = screen.getByTestId('forge-as-apex-btn') as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.change(screen.getByTestId('forge-input-record'), { target: { value: RECORD } });

      expect((screen.getByTestId('forge-discover-btn') as HTMLButtonElement).disabled).toBe(true);
      expect(button.disabled).toBe(false);
      fireEvent.click(button);
      expect(sent<Record<string, unknown>>('forge:record-as-apex:request')).toEqual([
        { sourceOrgId: 'org-src', recordId: RECORD, depth: 'direct' },
      ]);
      // Folded, the others keep what this one is doing.
      openTheOthers();
      expect(screen.getByTestId('forge-as-apex-btn').getAttribute('aria-busy')).toBe('true');
    });

    it('is offered for one record: not for a query, a template or the whole org', () => {
      render(<ForgeInput />);
      openTheOthers();
      for (const tab of ['forge-tab-soql', 'forge-tab-template']) {
        fireEvent.mouseDown(screen.getByTestId(tab));
        expect(screen.queryByTestId('forge-as-apex')).toBeNull();
      }
      fireEvent.mouseDown(screen.getByTestId('forge-tab-record'));
      expect(screen.getByTestId('forge-as-apex')).toBeDefined();
      fireEvent.click(screen.getByTestId('forge-depth-all'));
      expect(screen.queryByTestId('forge-as-apex')).toBeNull();
    });
  });

  /* ---- Clone directly ---- */
  describe('Clone directly', () => {
    it('leaves Discover Graph the one way to start in sight, the others folded under Other ways to start', () => {
      // Clone directly took the whole width under Discover Graph, though it
      // skips Review and its gaps.
      render(<ForgeInput />);
      const toggle = screen.getByTestId('forge-other-ways-toggle');
      expect(toggle.textContent).toBe('Other ways to start');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      const folded = screen.getByTestId('forge-other-ways-list');
      expect(toggle.getAttribute('aria-controls')).toBe(folded.id);
      expect(folded.hidden).toBe(true);
      expect(folded.contains(screen.getByTestId('forge-clone-directly-btn'))).toBe(true);
      expect(folded.contains(screen.getByTestId('forge-clone-directly-hint'))).toBe(true);
      expect(folded.contains(screen.getByTestId('forge-discover-btn'))).toBe(false);
      // Discover Graph comes first, then the fold.
      expect(
        screen.getByTestId('forge-discover-btn').compareDocumentPosition(toggle) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(folded.hidden).toBe(false);
      fireEvent.click(toggle);
      expect(folded.hidden).toBe(true);
    });

    it('says the folded ways to start in French with no English left in them', () => {
      // « (skip discovery) » and « counts » stayed in English.
      expect(fr.forge.otherWaysToStart).toBe('Autres façons de lancer');
      expect(fr.forge.reuseLastGraph).not.toMatch(/skip|discovery/i);
      expect(fr.forge.quickStartTemplateHint).not.toMatch(/\bcounts?\b/);
    });

    it('says, where it is chosen, that it stops on neither screen and runs no metadata diff, though what fires on insert is still put to the user', () => {
      render(<ForgeInput />);

      const button = screen.getByTestId('forge-clone-directly-btn');
      const hint = screen.getByTestId('forge-clone-directly-hint');
      expect(button.getAttribute('aria-describedby')).toBe(hint.id);
      // One sentence, not the six that were the largest block of the screen:
      // what it skips, and the automation it still puts to the user.
      expect(hint.textContent).toBe(
        'Discovers and clones in one go, without Review: no gaps decided, no metadata diff; what the target runs on insert is still put to you first.',
      );
    });

    it('stays off where Discover does: no input, and two orgs that are one', () => {
      render(<ForgeInput />);
      const button = screen.getByTestId('forge-clone-directly-btn') as HTMLButtonElement;
      expect(button.disabled).toBe(true);

      fireEvent.change(screen.getByTestId('forge-input-record'), {
        target: { value: '001XXXXXXXXXXXXXXX' },
      });
      selectOrg('forge-target-org', 'org-src');
      expect(button.disabled).toBe(true);

      selectOrg('forge-target-org', 'org-tgt');
      expect(button.disabled).toBe(false);
    });

    it('discovers the config Discover would, as a discovery the run waits on', () => {
      render(<ForgeInput />);
      fireEvent.change(screen.getByTestId('forge-input-record'), {
        target: { value: '001XXXXXXXXXXXXXXX' },
      });
      selectOrg('forge-target-org', 'org-tgt');

      fireEvent.click(screen.getByTestId('forge-clone-directly-btn'));

      expect(mockAwaitDirectRun).toHaveBeenCalledTimes(1);
      expect(mockAwaitDiscovery).not.toHaveBeenCalled();
      expect(mockSetPhase).toHaveBeenCalledWith('discovery');
      const [discover] = sent<{ config: Record<string, unknown> }>('forge:discover');
      expect(discover.config).toEqual(mockSetConfig.mock.calls[0][0]);
      expect(discover.config).toMatchObject({
        inputMode: 'record',
        recordId: '001XXXXXXXXXXXXXXX',
        sourceOrgId: 'org-src',
        targetOrgId: 'org-tgt',
      });
    });

    it('is not a Clone directly when Discover is clicked, and waits on the discovery it sent', () => {
      render(<ForgeInput />);
      fireEvent.change(screen.getByTestId('forge-input-record'), {
        target: { value: '001XXXXXXXXXXXXXXX' },
      });
      selectOrg('forge-target-org', 'org-tgt');

      fireEvent.click(screen.getByTestId('forge-discover-btn'));

      expect(mockAwaitDirectRun).not.toHaveBeenCalled();
      const discover = mockPostMessage.mock.calls
        .map((call) => (call[0] as { payload: BaseMessage }).payload)
        .find((message) => message.type === 'forge:discover');
      expect(discover).toBeDefined();
      expect(mockAwaitDiscovery).toHaveBeenCalledWith(discover?.id);
    });
  });

  /* ---- Swap orgs ---- */
  it('should swap source and target orgs when swap button is clicked', () => {
    render(<ForgeInput />);
    // Source is auto-selected to org-src; set target to org-tgt
    selectOrg('forge-target-org', 'org-tgt');
    fireEvent.click(screen.getByTestId('forge-swap-orgs'));
    // After swap: source should show TargetOrg, target should show SourceOrg
    const sourceTrigger = screen.getByTestId('forge-source-org');
    const targetTrigger = screen.getByTestId('forge-target-org');
    expect(sourceTrigger.textContent).toContain('TargetOrg');
    expect(targetTrigger.textContent).toContain('SourceOrg');
  });

  /* ---- Disabled CTA hint ---- */
  it('should show hint message when discover button is disabled', () => {
    render(<ForgeInput />);
    // Clear source org that was auto-selected by selecting the empty option
    selectOrg('forge-source-org', 'empty');
    expect(screen.getByTestId('forge-discover-hint')).toBeDefined();
  });

  /* ---- Depth chip tooltips ---- */
  it('should render depth chips with title tooltips', () => {
    render(<ForgeInput />);
    const directChip = screen.getByTestId('forge-depth-direct');
    expect(directChip.getAttribute('title')).toBeTruthy();
    const fullChip = screen.getByTestId('forge-depth-full');
    expect(fullChip.getAttribute('title')).toBeTruthy();
    expect(screen.getByTestId('forge-depth-all').getAttribute('title')).toBeTruthy();
  });

  /* ---- Ctrl+Enter submit (SOQL textarea: plain Enter is a newline there) ---- */
  it('should launch discovery on Ctrl+Enter from the SOQL editor', () => {
    render(<ForgeInput />);
    fireEvent.mouseDown(screen.getByTestId('forge-tab-soql'));
    const editor = screen.getByTestId('forge-input-soql');
    fireEvent.change(editor, { target: { value: 'SELECT Id FROM Account' } });
    selectOrg('forge-target-org', 'org-tgt');

    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });

    expect(mockSetConfig).toHaveBeenCalledTimes(1);
    expect(mockSetConfig.mock.calls[0][0].inputMode).toBe('soql');
    expect(mockSetPhase).toHaveBeenCalledWith('discovery');
  });

  it('should launch discovery on Cmd+Enter from the SOQL editor', () => {
    // macOS sends metaKey, and the run must start there too.
    render(<ForgeInput />);
    fireEvent.mouseDown(screen.getByTestId('forge-tab-soql'));
    const editor = screen.getByTestId('forge-input-soql');
    fireEvent.change(editor, { target: { value: 'SELECT Id FROM Account' } });
    selectOrg('forge-target-org', 'org-tgt');

    fireEvent.keyDown(editor, { key: 'Enter', metaKey: true });

    expect(mockSetPhase).toHaveBeenCalledWith('discovery');
  });

  it('should leave a bare Enter in the SOQL editor alone', () => {
    // Enter writes a newline in a multi-line query; only the modifier submits.
    render(<ForgeInput />);
    fireEvent.mouseDown(screen.getByTestId('forge-tab-soql'));
    const editor = screen.getByTestId('forge-input-soql');
    fireEvent.change(editor, { target: { value: 'SELECT Id FROM Account' } });
    selectOrg('forge-target-org', 'org-tgt');

    fireEvent.keyDown(editor, { key: 'Enter' });

    expect(mockSetPhase).not.toHaveBeenCalled();
  });

  it('should not trigger discover on Ctrl+Enter when canDiscover is false', () => {
    render(<ForgeInput />);
    fireEvent.mouseDown(screen.getByTestId('forge-tab-soql'));
    const editor = screen.getByTestId('forge-input-soql');
    // A query, but no target org: there is nowhere to forge into.
    fireEvent.change(editor, { target: { value: 'SELECT Id FROM Account' } });

    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });

    expect(mockSetPhase).not.toHaveBeenCalled();
  });

  /* ---- Unreadable record id: caught here, not after the org round trip ---- */
  it('should flag an unreadable record id and refuse to discover with it', () => {
    render(<ForgeInput />);
    const input = screen.getByTestId('forge-input-record') as HTMLInputElement;
    // A paste that lost a chunk in the middle: extractRecordId returns null,
    // so the config would travel with recordId: undefined.
    fireEvent.change(input, { target: { value: '001XXXX XXXXXXXXXX' } });
    selectOrg('forge-target-org', 'org-tgt');

    expect(screen.getByTestId('forge-record-id-error')).toBeDefined();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect((screen.getByTestId('forge-discover-btn') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId('forge-discover-btn'));
    expect(mockSetConfig).not.toHaveBeenCalled();
    expect(mockSetPhase).not.toHaveBeenCalled();
  });

  it('should not flag a record id the parser can read', () => {
    render(<ForgeInput />);
    const input = screen.getByTestId('forge-input-record') as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        value: 'https://myorg.lightning.force.com/lightning/r/Account/001XXXXXXXXXXXXXXX/view',
      },
    });
    expect(screen.queryByTestId('forge-record-id-error')).toBeNull();
    // 15-char ids are legal too — the executor resolves the object from the prefix.
    fireEvent.change(input, { target: { value: '001XXXXXXXXXXXX' } });
    expect(screen.queryByTestId('forge-record-id-error')).toBeNull();
  });

  /* ---- Enter submits from the record field (SOQL/AI tabs already did) ---- */
  it('should launch discovery on Enter from the record field', () => {
    render(<ForgeInput />);
    const input = screen.getByTestId('forge-input-record') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '001XXXXXXXXXXXXXXX' } });
    selectOrg('forge-target-org', 'org-tgt');

    fireEvent.keyDown(input, { key: 'Enter' });

    expect(mockSetConfig).toHaveBeenCalledTimes(1);
    expect(mockSetConfig.mock.calls[0][0].recordId).toBe('001XXXXXXXXXXXXXXX');
    expect(mockSetPhase).toHaveBeenCalledWith('discovery');
  });

  it('should not launch discovery on Enter when the record id is unreadable', () => {
    render(<ForgeInput />);
    const input = screen.getByTestId('forge-input-record') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'not-an-id' } });
    selectOrg('forge-target-org', 'org-tgt');

    fireEvent.keyDown(input, { key: 'Enter' });

    expect(mockSetPhase).not.toHaveBeenCalled();
  });

  /* ---- Preview panel shows record-mode text by default ---- */
  it('should show record-mode preview placeholder on record tab', () => {
    render(<ForgeInput />);
    // On the record tab with a source org auto-selected, the placeholder should show recordIdPlaceholder text
    const previewArea = document.querySelector(
      '[data-testid="forge-input"] .rounded-lg.border-dashed',
    );
    expect(previewArea).toBeDefined();
    // Should NOT show SOQL/AI/Template hints when on the record tab
    expect(previewArea?.textContent).not.toContain('SOQL');
    expect(previewArea?.textContent).not.toContain('AI');
  });

  it('keeps the keyboard on the refresh button while the record is read', () => {
    render(<ForgeInput />);
    fireEvent.change(screen.getByTestId('forge-input-record'), {
      target: { value: '003XXXXXXXXXXXXXXX' },
    });
    const refresh = screen.getByTestId('forge-preview-btn');
    pressFromTheKeyboard(refresh);
    expect(refresh.getAttribute('aria-busy')).toBe('true');
    expect(keyboardOn()).toBe('forge-preview-btn');
  });

  /* ---- Refresh button exists ---- */
  it('should render a refresh preview button', () => {
    render(<ForgeInput />);
    const previewBtn = screen.getByTestId('forge-preview-btn');
    expect(previewBtn.getAttribute('aria-label')).toContain('efresh');
  });

  /* ---- Saved templates ---- */
  describe('saved templates', () => {
    const WEEKLY = {
      id: 'tpl-weekly',
      name: 'Weekly accounts',
      description: 'Account 360 for the dev sandbox',
      config: {
        inputMode: 'record',
        recordId: '001XXXXXXXXXXXXXXX',
        depth: 'full',
        maxNodes: 200,
        anonymizePII: true,
        skipEmpty: true,
        expandOrphanParents: true,
        batchSize: 'auto',
        maxRecordsPerObject: 500,
      },
      targetOrgId: 'org-tgt',
      anonymization: { presetId: 'preset:gdpr-default', rules: { email: 'hash' } },
      objectCount: 6,
      recordCount: 312,
      createdAt: '2026-09-01T08:00:00.000Z',
      lastUsedAt: '2026-09-01T08:00:00.000Z',
    };

    function openTemplateTab(): void {
      render(<ForgeInput />);
      fireEvent.mouseDown(screen.getByTestId('forge-tab-template'));
    }

    it('asks the extension for the templates it keeps', () => {
      render(<ForgeInput />);

      expect(sent('forge:templates:list')).toHaveLength(1);
    });

    it('offers no form that would save a template without an input, and says where one comes from', () => {
      openTemplateTab();

      expect(screen.queryByTestId('forge-template-create')).toBeNull();
      expect(screen.getByTestId('forge-templates-empty').textContent).toBe(
        i18n.t('forge.noTemplates'),
      );
    });

    it('lists each saved template with what it clones and where it writes', () => {
      mockTemplates.list.push(WEEKLY);
      openTemplateTab();

      expect(screen.getByTestId('forge-template-summary-tpl-weekly').textContent).toBe(
        [
          i18n.t('forge.recordTab'),
          '001XXXXXXXXXXXXXXX',
          i18n.t('forge.depthFull'),
          i18n.t('forge.savedTemplate.summaryTarget', { org: 'TargetOrg' }),
        ].join(' · '),
      );
      expect(
        screen.getByTestId('forge-template-apply-tpl-weekly').getAttribute('aria-pressed'),
      ).toBe('false');
    });

    it('applies a template: its scope, toggles, anonymization and target org go in the form', () => {
      mockTemplates.list.push(WEEKLY);
      openTemplateTab();

      fireEvent.click(screen.getByTestId('forge-template-apply-tpl-weekly'));

      expect(
        screen.getByTestId('forge-template-apply-tpl-weekly').getAttribute('aria-pressed'),
      ).toBe('true');
      expect(screen.getByTestId('forge-depth-full').getAttribute('aria-checked')).toBe('true');
      expect((screen.getByTestId('forge-record-limit') as HTMLSelectElement).value).toBe('500');
      expect((screen.getByTestId('forge-max-nodes') as HTMLSelectElement).value).toBe('200');
      expect(mockSetAnonymizationRules).toHaveBeenCalledWith({ email: 'hash' });
      expect(mockSetAnonymizationPresetId).toHaveBeenCalledWith('preset:gdpr-default', 'standard');
      expect(screen.getByTestId('forge-template-applied').textContent).toBe(
        `${i18n.t('forge.savedTemplate.applied', { name: 'Weekly accounts' })} ${i18n.t(
          'forge.savedTemplate.targetSet',
          { org: 'TargetOrg' },
        )}`,
      );

      // Nothing was picked by hand: the run goes where the template wrote.
      fireEvent.click(screen.getByTestId('forge-discover-btn'));
      const config = mockSetConfig.mock.calls[0][0];
      expect(config).toMatchObject({
        inputMode: 'record',
        recordId: '001XXXXXXXXXXXXXXX',
        depth: 'full',
        maxNodes: 200,
        anonymizePII: true,
        skipEmpty: true,
        expandOrphanParents: true,
        maxRecordsPerObject: 500,
        sourceOrgId: 'org-src',
        targetOrgId: 'org-tgt',
      });
    });

    it('leaves the target to pick when the org a template wrote to is not connected here', () => {
      mockTemplates.list.push({ ...WEEKLY, targetOrgId: 'org-on-another-machine' });
      openTemplateTab();

      expect(screen.getByTestId('forge-template-summary-tpl-weekly').textContent).toContain(
        i18n.t('forge.savedTemplate.summaryTarget', {
          org: i18n.t('forge.savedTemplate.targetNotConnected'),
        }),
      );
      fireEvent.click(screen.getByTestId('forge-template-apply-tpl-weekly'));

      expect(screen.getByTestId('forge-template-applied').textContent).toContain(
        i18n.t('forge.savedTemplate.targetMissing'),
      );
      expect(screen.getByTestId('forge-discover-hint').textContent).toBe(
        i18n.t('forge.hintNoTarget'),
      );
    });

    // The step drew it closed, and every panel showing Forge parsed its 15 kB
    // of rich text before it painted, for a question asked as a template goes.
    it('draws the question asked before a template goes once a delete is asked, from its own part', async () => {
      questionDrawn.value = false;
      mockTemplates.list.push(WEEKLY);
      openTemplateTab();
      expect(questionDrawn.value).toBe(false);

      fireEvent.click(screen.getByTestId('forge-template-delete-tpl-weekly'));

      expect(await screen.findByTestId('danger-title')).toBeDefined();
      expect(questionDrawn.value).toBe(true);
    });

    // It asked to type the word Delete — 削除 in Japanese, typed through an
    // input method — under "Are you sure you want to delete this template?",
    // which named no template, for a delete that writes to no org.
    it('asks before a template goes with a plain question naming it, nothing to type, its button deleting it', async () => {
      mockTemplates.list.push(WEEKLY);
      openTemplateTab();
      fireEvent.click(screen.getByTestId('forge-template-delete-tpl-weekly'));

      const confirm = (await screen.findByTestId('danger-confirm-btn')) as HTMLButtonElement;
      expect(screen.queryByTestId('danger-input')).toBeNull();
      expect(confirm.textContent).toBe('Delete template “Weekly accounts”');
      expect(confirm.disabled).toBe(false);
      expect(screen.getByRole('dialog').textContent).toContain(
        '“Weekly accounts” leaves Your templates. No org is touched',
      );
      fireEvent.click(confirm);

      expect(sent('forge:templates:delete')).toEqual([{ templateId: 'tpl-weekly' }]);
    });

    it('names the template each rename and delete button acts on', () => {
      mockTemplates.list.push(WEEKLY);
      openTemplateTab();

      expect(screen.getByTestId('forge-template-edit-tpl-weekly').getAttribute('aria-label')).toBe(
        i18n.t('forge.savedTemplate.renameLabel', { name: 'Weekly accounts' }),
      );
      expect(
        screen.getByTestId('forge-template-delete-tpl-weekly').getAttribute('aria-label'),
      ).toBe(i18n.t('forge.savedTemplate.deleteLabel', { name: 'Weekly accounts' }));
    });
  });

  /* ---- Depth chips radiogroup ---- */
  it('should have role="radiogroup" on depth chips container', () => {
    render(<ForgeInput />);
    const radiogroup = screen.getByRole('radiogroup');
    expect(radiogroup).toBeDefined();
  });

  it('should have aria-checked on depth radio chips', () => {
    render(<ForgeInput />);
    const direct = screen.getByTestId('forge-depth-direct');
    const full = screen.getByTestId('forge-depth-full');
    const custom = screen.getByTestId('forge-depth-custom');
    const all = screen.getByTestId('forge-depth-all');
    expect(direct.getAttribute('aria-checked')).toBe('true');
    expect(full.getAttribute('aria-checked')).toBe('false');
    expect(custom.getAttribute('aria-checked')).toBe('false');
    expect(all.getAttribute('aria-checked')).toBe('false');
  });

  it('goes from Custom depth to ALL, and from ALL back to Direct only, with ArrowRight', () => {
    render(<ForgeInput />);
    fireEvent.click(screen.getByTestId('forge-depth-custom'));
    fireEvent.keyDown(screen.getByTestId('forge-depth-custom'), { key: 'ArrowRight' });
    expect(screen.getByTestId('forge-depth-all').getAttribute('aria-checked')).toBe('true');

    fireEvent.keyDown(screen.getByTestId('forge-depth-all'), { key: 'ArrowRight' });
    expect(screen.getByTestId('forge-depth-direct').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('forge-depth-all').getAttribute('aria-checked')).toBe('false');
  });

  it('should navigate depth chips with ArrowRight key', () => {
    render(<ForgeInput />);
    const direct = screen.getByTestId('forge-depth-direct');
    // Initially "direct" is selected
    expect(direct.getAttribute('aria-checked')).toBe('true');
    // Press ArrowRight on direct -> should select full
    fireEvent.keyDown(direct, { key: 'ArrowRight' });
    const full = screen.getByTestId('forge-depth-full');
    expect(full.getAttribute('aria-checked')).toBe('true');
    expect(direct.getAttribute('aria-checked')).toBe('false');
  });
});

/* ---- ALL: a clone of the whole org ---- */
describe('ForgeInput with ALL picked', () => {
  /** What the store holds as the form comes back to it, which the form carries. */
  const storeState = useForgeStore.getState() as {
    config: Record<string, unknown> | null;
    formLeft: Record<string, unknown> | null;
  };

  beforeEach(() => {
    mockSetConfig.mockClear();
    mockSetPhase.mockClear();
    mockPostMessage.mockClear();
    mockTemplates.list.length = 0;
  });

  afterEach(() => {
    storeState.config = null;
    storeState.formLeft = null;
  });

  /** The form with both orgs picked, apart, and ALL picked. */
  function renderAll(): void {
    render(<ForgeInput />);
    selectOrg('forge-target-org', 'org-tgt');
    fireEvent.click(screen.getByTestId('forge-depth-all'));
  }

  it('greys out the four tabs, and says on each why ALL starts from none of them', () => {
    renderAll();

    for (const id of ['forge-tab-record', 'forge-tab-soql', 'forge-tab-template', 'forge-tab-ai']) {
      const tab = screen.getByTestId(id);
      expect(tab.hasAttribute('data-disabled'), id).toBe(true);
      expect(tab.getAttribute('title'), id).toBe(
        'ALL copies the whole source org, so it starts from no record, query, template or AI draft. Pick another depth to use them.',
      );
    }
  });

  it('says so in place of the input, which is gone', () => {
    renderAll();

    const note = screen.getByTestId('forge-input-all-note');
    expect(note.getAttribute('role')).toBe('note');
    expect(note.textContent).toContain(
      'ALL copies the whole source org, so it starts from no record',
    );
    expect(screen.queryByTestId('forge-input-record')).toBeNull();
    expect(screen.queryByTestId('forge-input-all-carried')).toBeNull();
    expect(screen.queryByTestId('forge-clear-carried')).toBeNull();
  });

  it('greys out Objects, set to every object, and says why', () => {
    renderAll();

    const objects = screen.getByTestId('forge-max-nodes') as HTMLSelectElement;
    expect(objects.disabled).toBe(true);
    expect(objects.selectedOptions[0].textContent).toBe('Every object');
    expect(objects.getAttribute('aria-describedby')).toContain('forge-max-nodes-all');
    expect(screen.getByTestId('forge-max-nodes-all').textContent).toBe(
      'ALL takes every object the target can create: there is no object cap.',
    );
  });

  // A whole org rarely fits a Developer sandbox: the choice of a sample that
  // fits is offered where the records per object are set, never imposed.
  it('offers every record or a sample that fits the target under Records per object, every record first', () => {
    renderAll();

    const records = screen.getByTestId('forge-record-limit') as HTMLSelectElement;
    expect(records.disabled).toBe(false);
    expect([...records.options].map((option) => option.textContent)).toEqual([
      'Every record',
      'A sample that fits the target',
    ]);
    expect(records.selectedOptions[0].textContent).toBe('Every record');
    expect(records.getAttribute('aria-describedby')).toContain('forge-record-limit-all');
    expect(screen.getByTestId('forge-record-limit-all').textContent).toBe(
      'ALL copies every record of each object: there is no cap per object.',
    );
    // Smart announces at most 50,000 rows per object, which ALL reads past.
    expect(screen.queryByTestId('forge-record-limit-smart-hint')).toBeNull();

    fireEvent.change(records, { target: { value: 'sample' } });

    expect(records.selectedOptions[0].textContent).toBe('A sample that fits the target');
    expect(screen.getByTestId('forge-record-limit-all').textContent).toBe(
      'Records drawn from each object, with their children and the records they name, as many as the target has room for: none left without a record it needs. Review reads the room, and sets how they are drawn.',
    );
    fireEvent.click(screen.getByTestId('forge-discover-btn'));
    const [discover] = sent<{ config: Record<string, unknown> }>('forge:discover');
    expect(discover.config).toMatchObject({ inputMode: 'org', depth: 'all', sample: {} });
    expect(discover.config.maxRecordsPerObject).toBeUndefined();
  });

  it('keeps the records per object set before for the next run walked from a root', () => {
    renderAll();
    fireEvent.change(screen.getByTestId('forge-record-limit'), { target: { value: 'sample' } });

    fireEvent.click(screen.getByTestId('forge-depth-direct'));

    const records = screen.getByTestId('forge-record-limit') as HTMLSelectElement;
    expect(records.value).toBe('smart');
    expect([...records.options].map((option) => option.value)).not.toContain('sample');
  });

  it('greys out Auto-fetch parents, every parent being in the run already', () => {
    renderAll();

    const toggle = screen.getByTestId('forge-expand-orphan-parents-toggle') as HTMLInputElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.checked).toBe(false);
    expect(screen.getByTestId('forge-expand-orphan-parents-all').textContent).toBe(
      'ALL copies every table whole, so every parent is already in the run.',
    );
    // The other choices still apply to the whole org.
    expect((screen.getByTestId('forge-anonymize-toggle') as HTMLInputElement).disabled).toBe(false);
  });

  it('lets Discover go with the two orgs alone, with no cap, no orphan parent and no file', () => {
    renderAll();

    expect((screen.getByTestId('forge-discover-btn') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('forge-discover-btn'));
    const [discover] = sent<{ config: Record<string, unknown> }>('forge:discover');
    expect(discover.config).toMatchObject({
      inputMode: 'org',
      depth: 'all',
      expandOrphanParents: false,
    });
    expect(discover.config.recordId).toBeUndefined();
    expect(discover.config.maxNodes).toBeUndefined();
    expect(discover.config.maxRecordsPerObject).toBeUndefined();
    expect(discover.config.customDepth).toBeUndefined();
  });

  // Review lists what a clone of the whole org leaves out and the personal
  // fields it copies as they are: it is not started without them seen.
  it('offers no Clone directly, and says why under it', () => {
    renderAll();

    const direct = screen.getByTestId('forge-clone-directly-btn') as HTMLButtonElement;
    expect(direct.disabled).toBe(true);
    expect(screen.getByTestId('forge-clone-directly-hint').textContent).toBe(
      'A clone of the whole org is not started from here: Discover it, and run it from Review, which lists what it leaves out and the personal fields it copies as they are.',
    );
    fireEvent.click(direct);
    expect(sent('forge:discover')).toEqual([]);
  });

  it('turns Anonymize PII on when the source is a production org, and leaves it to the user after', () => {
    render(<ForgeInput />);
    const anonymize = screen.getByTestId('forge-anonymize-toggle') as HTMLInputElement;
    expect(anonymize.checked).toBe(false);
    // A clone of a record from it anonymizes too, and the preview says why.
    selectOrg('forge-source-org', 'org-prod');
    selectOrg('forge-target-org', 'org-tgt');
    expect(anonymize.checked).toBe(true);
    expect(screen.getByTestId('forge-real-data').textContent).toContain('ProdOrg');

    fireEvent.click(screen.getByTestId('forge-depth-all'));
    expect(anonymize.checked).toBe(true);
    expect(screen.getByTestId('forge-all-real-data').textContent).toContain('ProdOrg');
    expect(screen.queryByTestId('forge-real-data')).toBeNull();

    fireEvent.click(anonymize);
    expect(anonymize.checked).toBe(false);
    fireEvent.click(screen.getByTestId('forge-discover-btn'));
    const [discover] = sent<{ config: Record<string, unknown> }>('forge:discover');
    expect(discover.config.anonymizePII).toBe(false);
  });

  it('turns Anonymize PII on for a production source picked after a template that anonymizes nothing, and says why', () => {
    mockTemplates.list.push({
      id: 'tpl-plain',
      name: 'Plain accounts',
      description: '',
      config: {
        inputMode: 'record',
        recordId: '001XXXXXXXXXXXXXXX',
        depth: 'direct',
        anonymizePII: false,
        skipEmpty: true,
        batchSize: 'auto',
      },
      objectCount: 1,
      recordCount: 1,
      createdAt: '2026-09-01T08:00:00.000Z',
      lastUsedAt: '2026-09-01T08:00:00.000Z',
    });
    render(<ForgeInput />);
    fireEvent.mouseDown(screen.getByTestId('forge-tab-template'));
    fireEvent.click(screen.getByTestId('forge-template-apply-tpl-plain'));
    const anonymize = screen.getByTestId('forge-anonymize-toggle') as HTMLInputElement;
    expect(anonymize.checked).toBe(false);

    selectOrg('forge-source-org', 'org-prod');

    expect(anonymize.checked).toBe(true);
    expect(screen.getByTestId('forge-real-data').textContent).toContain('ProdOrg');
  });

  it('leaves Anonymize PII as it is for a sandbox source', () => {
    renderAll();

    expect((screen.getByTestId('forge-anonymize-toggle') as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByTestId('forge-all-real-data')).toBeNull();
  });

  it('asks for the org it lacks, never for an input', () => {
    render(<ForgeInput />);
    fireEvent.click(screen.getByTestId('forge-depth-all'));
    selectOrg('forge-source-org', 'empty');

    const hint = screen.getByTestId('forge-discover-hint');
    expect(hint.textContent).toBe('Select a source org');
    expect(hint.textContent).not.toBe('Enter a record ID or a query, or pick a template');
  });

  it('draws the card of the whole org in the preview, from which org into which', () => {
    renderAll();

    expect(screen.getByTestId('forge-all-preview-body').textContent).toBe(
      'Discovery lists every object of SourceOrg that TargetOrg can create, and counts their records.',
    );
  });

  it('lists the choices carried from a past run that still narrow it, and drops them on request', () => {
    storeState.config = {
      inputMode: 'record',
      recordId: '001AB00000ABCDEFGH',
      depth: 'direct',
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
    };
    storeState.formLeft = {
      keptChoices: {
        by: 'run',
        name: '',
        choices: {
          excludedObjects: ['Task', 'Event'],
          objectSoqlFilters: { Case: "Status = 'Closed'" },
        },
      },
    };
    renderAll();

    const carried = screen.getByTestId('forge-input-all-carried');
    expect(carried.textContent).toContain(
      'Choices carried from a template or a past run still narrow this clone of the whole org:',
    );
    expect(carried.textContent).toContain('Objects filtered: Case');
    expect(carried.textContent).toContain('Objects left out: Task, Event');

    fireEvent.click(screen.getByTestId('forge-clear-carried'));
    expect(screen.queryByTestId('forge-input-all-carried')).toBeNull();
    fireEvent.click(screen.getByTestId('forge-discover-btn'));
    const [discover] = sent<{ config: Record<string, unknown> }>('forge:discover');
    expect(discover.config.excludedObjects).toBeUndefined();
    expect(discover.config.objectSoqlFilters).toBeUndefined();
  });

  it('says above Discover the choices a run of a record takes from before it, and drops one on request', () => {
    storeState.config = {
      inputMode: 'record',
      recordId: '500AB00000AAAAAAAA',
      depth: 'direct',
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
      excludedObjects: ['Contact'],
      ignoredGaps: ['validation_rule|Task|||Needs_Subject'],
    };
    render(<ForgeInput />);

    expect(screen.getByTestId('forge-carried-excluded-review').textContent).toBe(
      'Objects left out: Contact (chosen on the run before)',
    );
    expect(screen.getByTestId('forge-carried-writing-review')).toBeDefined();
    fireEvent.click(screen.getByTestId('forge-carried-drop-excluded-review'));
    expect(screen.queryByTestId('forge-carried-excluded-review')).toBeNull();
    fireEvent.click(screen.getByTestId('forge-discover-btn'));
    const [discover] = sent<{ config: Record<string, unknown> }>('forge:discover');
    expect(discover.config.excludedObjects).toBeUndefined();
    expect(discover.config.ignoredGaps).toEqual(['validation_rule|Task|||Needs_Subject']);
  });

  it('gives the tabs back once another depth is picked', () => {
    renderAll();
    fireEvent.click(screen.getByTestId('forge-depth-direct'));

    expect(screen.getByTestId('forge-tab-record').hasAttribute('data-disabled')).toBe(false);
    expect(screen.queryByTestId('forge-input-all-note')).toBeNull();
    expect(screen.getByTestId('forge-input-record')).toBeDefined();
    expect((screen.getByTestId('forge-max-nodes') as HTMLSelectElement).disabled).toBe(false);
  });
});
