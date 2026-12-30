import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import i18n from '../../i18n';
import { OrgSafetyTier, SF_CLI_INSTALL_URL, SF_CLI_MISSING_MESSAGE } from '@sandforge/shared';
import type { SalesforceOrg } from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import { useAppStore } from '../../stores/useAppStore';
import { OrgManagerPage } from './OrgManagerPage';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';

/** The six catalogues, by language. */
const LOCALES = { de, en, es, fr, ja, 'pt-BR': ptBR };

/**
 * Mock the bridge hooks so tests do not depend on the real VSCode API.
 */
const mockRefetch = vi.fn();
const mockConnectMutate = vi.fn();
const mockConnectReset = vi.fn();
const mockDisconnectMutate = vi.fn();
const mockDisconnectReset = vi.fn();

let mockQueryState = {
  data: null as { orgs: SalesforceOrg[] } | null,
  loading: false,
  error: null as string | null,
  refetch: mockRefetch,
};

let mockConnectState = {
  mutate: mockConnectMutate,
  data: null as { orgId: string; status: string } | null,
  loading: false,
  error: null as string | null,
  errorCode: null as string | null,
  errorPayload: null as Record<string, unknown> | null,
  reset: mockConnectReset,
};

let mockDisconnectState = {
  mutate: mockDisconnectMutate,
  data: null as { orgId: string; status: string } | null,
  loading: false,
  error: null as string | null,
  reset: mockDisconnectReset,
};

const mockUpdateMutate = vi.fn();
const mockUpdateReset = vi.fn();

let mockUpdateState = {
  mutate: mockUpdateMutate,
  data: null as { orgs: SalesforceOrg[] } | null,
  loading: false,
  error: null as string | null,
  reset: mockUpdateReset,
};

const mockOpenMutate = vi.fn();

let mockOpenState = {
  mutate: mockOpenMutate,
  data: null as { status: 'opened' } | { status: 'error'; message: string } | null,
  loading: false,
  error: null as string | null,
  errorCode: null as string | null,
  reset: vi.fn(),
};

/** What `backup:list` answers for the org a disconnection asks about: null, not yet. */
let mockBackupsListed: { backups: Array<{ operationId: string }> } | null = { backups: [] };

/** What `checkpoint:list` answers for the org a disconnection asks about: null, not yet. */
let mockCheckpointsListed: { checkpoints: Array<{ checkpointId: string }> } | null = {
  checkpoints: [],
};

/** Why `backup:list` or `checkpoint:list` failed, by request: none unless set. */
let mockListsFailed: Record<string, string> = {};

/** What the deletions that go with a disconnection answered, by request type. */
const deletions: Record<
  string,
  { data: { deleted: string[]; busy?: string[] } | null; error: string | null }
> = {};

/** What the page asked the host to do beside the disconnection itself. */
const sentToHost = vi.hoisted(() => [] as Array<{ type: string; payload: unknown }>);
vi.mock('../../bridge/sendBridgeMessage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../bridge/sendBridgeMessage')>()),
  sendBridgeMessage: (type: string, payload: unknown) => {
    sentToHost.push({ type, payload });
    return `sent-${sentToHost.length}`;
  },
}));

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string) =>
    type === 'backup:list'
      ? {
          data: mockBackupsListed,
          loading: false,
          error: mockListsFailed[type] ?? null,
          refetch: vi.fn(),
        }
      : type === 'checkpoint:list'
        ? {
            data: mockCheckpointsListed,
            loading: false,
            error: mockListsFailed[type] ?? null,
            refetch: vi.fn(),
          }
        : mockQueryState,
}));

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (type: string) => {
    if (type === 'org:connect') {
      return mockConnectState;
    }
    if (type === 'org:disconnect') {
      return mockDisconnectState;
    }
    if (type === 'org:update') {
      return mockUpdateState;
    }
    if (type === 'org:open-in-browser') {
      return mockOpenState;
    }
    if (type === 'backup:delete' || type === 'checkpoint:delete') {
      return {
        mutate: (payload: unknown) => sentToHost.push({ type, payload }),
        data: deletions[type]?.data ?? null,
        loading: false,
        error: deletions[type]?.error ?? null,
        reset: vi.fn(),
      };
    }
    return {
      mutate: vi.fn(),
      data: null,
      loading: false,
      error: null,
      reset: vi.fn(),
    };
  },
}));

const mockOrg: SalesforceOrg = {
  id: 'org-1',
  alias: 'Dev Sandbox',
  username: 'dev@sandbox.com',
  instanceUrl: 'https://dev.my.salesforce.com',
  orgId: '00Dxx0000001gEQ',
  orgType: 'Sandbox',
  authMethod: 'oauth_web',
  safetyTier: OrgSafetyTier.LOW,
  appearance: { color: '#10B981', icon: 'cloud', position: 0 },
  metadata: { apiVersion: '59.0', edition: 'Developer' },
  status: 'connected',
  lastConnected: '2024-01-01T00:00:00Z',
  tags: [],
};

/** Build `count` distinct orgs — enough to cross the search threshold. */
const makeOrgs = (count: number): SalesforceOrg[] =>
  Array.from({ length: count }, (_, i) => ({
    ...mockOrg,
    id: `org-${String(i + 1)}`,
    alias: `org-${String(i + 1)}`,
    username: `user${String(i + 1)}@example.com`,
    instanceUrl: `https://org${String(i + 1)}.my.salesforce.com`,
    tags: [`team-${String(i + 1)}`],
  }));

// jsdom doesn't implement dialog.showModal/close natively
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  });
});

describe('OrgManagerPage', () => {
  beforeEach(() => {
    useOrgStore.setState({ orgs: [], selectedOrgId: null, isConnecting: false });
    vi.clearAllMocks();
    mockBackupsListed = { backups: [] };
    mockCheckpointsListed = { checkpoints: [] };
    mockListsFailed = {};

    // Reset mock states
    mockQueryState = {
      data: null,
      loading: false,
      error: null,
      refetch: mockRefetch,
    };
    mockConnectState = {
      mutate: mockConnectMutate,
      data: null,
      loading: false,
      error: null,
      errorCode: null,
      errorPayload: null,
      reset: mockConnectReset,
    };
    mockDisconnectState = {
      mutate: mockDisconnectMutate,
      data: null,
      loading: false,
      error: null,
      reset: mockDisconnectReset,
    };
    mockUpdateState = {
      mutate: mockUpdateMutate,
      data: null,
      loading: false,
      error: null,
      reset: mockUpdateReset,
    };
    mockOpenState = {
      mutate: mockOpenMutate,
      data: null,
      loading: false,
      error: null,
      errorCode: null,
      reset: vi.fn(),
    };
  });

  it('should render the page title', () => {
    render(<OrgManagerPage />);
    expect(screen.getByText('Organizations')).toBeDefined();
  });

  it('should show empty state when no orgs', () => {
    render(<OrgManagerPage />);
    expect(screen.getByText('No organizations connected')).toBeDefined();
  });

  it('should render org cards when orgs exist', () => {
    useOrgStore.setState({ orgs: [mockOrg] });
    render(<OrgManagerPage />);
    expect(screen.getByText('Dev Sandbox')).toBeDefined();
    expect(screen.getByText('dev@sandbox.com')).toBeDefined();
  });

  it('should show auth method buttons in the connect banner', () => {
    render(<OrgManagerPage />);
    // The banner shows inline auth method buttons instead of a dialog
    expect(screen.getByTestId('org-auth-sfdx_import')).toBeDefined();
    expect(screen.getByTestId('org-auth-oauth_web')).toBeDefined();
  });

  it('should select an org when card is clicked', () => {
    useOrgStore.setState({ orgs: [mockOrg] });
    render(<OrgManagerPage />);
    fireEvent.click(screen.getByTestId('org-card-org-1'));
    expect(useOrgStore.getState().selectedOrgId).toBe('org-1');
  });

  it('should not disconnect on the bare card click — it only opens the confirmation', () => {
    useOrgStore.setState({ orgs: [mockOrg] });
    render(<OrgManagerPage />);
    fireEvent.click(screen.getByText('Disconnect'));
    expect(screen.getByTestId('danger-title')).toBeDefined();
    expect(useOrgStore.getState().orgs).toHaveLength(1);
    expect(mockDisconnectMutate).not.toHaveBeenCalled();
  });

  it('should name the org in the confirmation and warn about the lost customisations', () => {
    useOrgStore.setState({ orgs: [mockOrg] });
    render(<OrgManagerPage />);
    fireEvent.click(screen.getByText('Disconnect'));
    // The alias also appears on the card behind the dialog, and on its button,
    // so scope the query to the sentence.
    const dialog = screen.getByTestId('danger-title').parentElement as HTMLElement;
    expect(within(dialog).getByText(/Staging mark/).textContent).toContain(
      'Disconnect Dev Sandbox?',
    );
  });

  it.each(Object.entries(LOCALES))(
    'names the Staging mark the disconnection deletes by the name of its box, in %s',
    (lng, bundle) => {
      // It said "safety tier", a term the extension shows nowhere else: the
      // Edit dialog's box is Staging, Préproduction in French.
      expect({ lng, text: bundle.org.disconnectConfirm }).toEqual({
        lng,
        text: expect.stringContaining(bundle.org.staging),
      });
      expect(bundle.org.disconnectConfirm).not.toMatch(/safety tier|niveau de sûreté/i);
    },
  );

  // It asked to type the word Disconnect — 切断 in Japanese, typed through an
  // input method — for a disconnection that deletes nothing kept on this
  // machine, and its button said Confirm.
  it('asks a plain question whose button names the org, nothing to type, and forgets the org from it', () => {
    useOrgStore.setState({ orgs: [mockOrg] });
    render(<OrgManagerPage />);
    fireEvent.click(screen.getByText('Disconnect'));

    expect(screen.queryByTestId('danger-input')).toBeNull();
    const confirm = screen.getByTestId('danger-confirm-btn') as HTMLButtonElement;
    expect(confirm.textContent).toBe('Disconnect Dev Sandbox');
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);

    expect(useOrgStore.getState().orgs).toHaveLength(0);
    expect(mockDisconnectMutate).toHaveBeenCalledWith({ orgId: 'org-1' });
  });

  // Its boxes come once the lists answer: a click before them forgot the org
  // without the question of its backups and checkpoints in clear being asked.
  it.each([
    ['backups', 'backup:list'],
    ['checkpoints', 'checkpoint:list'],
  ] as const)(
    'holds its button while the list of the org’s %s has not answered, and says what it waits for',
    (_kept, request) => {
      if (request === 'backup:list') mockBackupsListed = null;
      else mockCheckpointsListed = null;
      useOrgStore.setState({ orgs: [mockOrg] });
      render(<OrgManagerPage />);
      fireEvent.click(screen.getByText('Disconnect'));

      const confirm = screen.getByTestId('danger-confirm-btn') as HTMLButtonElement;
      expect(confirm.disabled).toBe(true);
      expect(screen.getByTestId('danger-held').textContent).toBe(
        "Waiting for the list of this org's backups and checkpoints kept on this machine.",
      );
      fireEvent.click(confirm);
      expect(mockDisconnectMutate).not.toHaveBeenCalled();
    },
  );

  it('says a list that could not be read, and asks for the org’s name before it forgets the org', () => {
    mockListsFailed = { 'backup:list': 'The request timed out.' };
    useOrgStore.setState({ orgs: [mockOrg] });
    render(<OrgManagerPage />);
    fireEvent.click(screen.getByText('Disconnect'));

    expect(screen.getByTestId('disconnect-backups-unread')).toBeDefined();
    expect(screen.queryByTestId('danger-held')).toBeNull();
    const confirm = screen.getByTestId('danger-confirm-btn') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'Dev Sandbox' } });
    fireEvent.click(confirm);

    expect(mockDisconnectMutate).toHaveBeenCalledWith({ orgId: 'org-1' });
  });

  // An org with no name of its own — an older entry known by its username,
  // without an Organization Id — named nothing to type, and an empty field
  // armed the button at once.
  it('asks an org with no name of its own for the word Disconnect, never an empty one', () => {
    mockBackupsListed = { backups: [{ operationId: 'bk-1' }] };
    const nameless = { ...mockOrg, alias: 'dev@sandbox.com', orgId: '' };
    useOrgStore.setState({ orgs: [nameless] });
    render(<OrgManagerPage />);
    fireEvent.click(screen.getByText('Disconnect'));
    expect((screen.getByTestId('danger-confirm-btn') as HTMLButtonElement).textContent).toBe(
      'Disconnect',
    );
    fireEvent.click(screen.getByTestId('disconnect-delete-backups'));

    const confirm = screen.getByTestId('danger-confirm-btn') as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'Disconnect' } });
    expect(confirm.disabled).toBe(false);
  });

  /** Type `word` in the field of the typed confirmation. */
  const typeInConfirmation = (word: string): void => {
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: word } });
  };

  describe("the org's backups on this machine", () => {
    beforeEach(() => {
      sentToHost.length = 0;
      mockBackupsListed = { backups: [{ operationId: 'bk-1' }, { operationId: 'bk-2' }] };
    });

    it('ticked, ask for the name of the org, the word Disconnect arming nothing, and go before the org is forgotten', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      render(<OrgManagerPage />);
      fireEvent.click(screen.getByText('Disconnect'));
      expect(screen.queryByTestId('danger-input')).toBeNull();
      fireEvent.click(screen.getByTestId('disconnect-delete-backups'));

      const confirm = screen.getByTestId('danger-confirm-btn') as HTMLButtonElement;
      expect(confirm.disabled).toBe(true);
      typeInConfirmation('Disconnect');
      expect(confirm.disabled).toBe(true);
      typeInConfirmation('Dev Sandbox');
      expect(confirm.textContent).toBe('Disconnect Dev Sandbox');
      fireEvent.click(confirm);

      expect(sentToHost).toContainEqual({ type: 'backup:delete', payload: { orgId: 'org-1' } });
      expect(mockDisconnectMutate).toHaveBeenCalledWith({ orgId: 'org-1' });
    });

    it('unticked again, leave the question plain', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      render(<OrgManagerPage />);
      fireEvent.click(screen.getByText('Disconnect'));
      fireEvent.click(screen.getByTestId('disconnect-delete-backups'));
      expect(screen.getByTestId('danger-input')).toBeDefined();
      fireEvent.click(screen.getByTestId('disconnect-delete-backups'));

      expect(screen.queryByTestId('danger-input')).toBeNull();
      expect((screen.getByTestId('danger-confirm-btn') as HTMLButtonElement).disabled).toBe(false);
    });

    it('are kept unless ticked, the way back a backup is', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      render(<OrgManagerPage />);
      fireEvent.click(screen.getByText('Disconnect'));
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sentToHost.filter((m) => m.type === 'backup:delete')).toEqual([]);
      expect(mockDisconnectMutate).toHaveBeenCalledWith({ orgId: 'org-1' });
    });
  });

  describe("the org's checkpoints on this machine", () => {
    beforeEach(() => {
      sentToHost.length = 0;
      mockBackupsListed = { backups: [] };
      mockCheckpointsListed = { checkpoints: [{ checkpointId: 'ck-20261020-140512-a1b2' }] };
    });
    afterEach(() => {
      mockCheckpointsListed = { checkpoints: [] };
    });

    // A checkpoint goes with the Undo of its rewinds: what deletes asks for the
    // org's name, as the backups' box does.
    it('ticked, ask for the name of the org, the word Disconnect arming nothing, and go before the org is forgotten', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      render(<OrgManagerPage />);
      fireEvent.click(screen.getByText('Disconnect'));
      expect(screen.queryByTestId('danger-input')).toBeNull();
      fireEvent.click(screen.getByTestId('disconnect-delete-checkpoints'));

      const confirm = screen.getByTestId('danger-confirm-btn') as HTMLButtonElement;
      expect(confirm.disabled).toBe(true);
      typeInConfirmation('Disconnect');
      expect(confirm.disabled).toBe(true);
      typeInConfirmation('Dev Sandbox');
      fireEvent.click(confirm);

      expect(sentToHost).toContainEqual({
        type: 'checkpoint:delete',
        payload: { checkpointIds: ['ck-20261020-140512-a1b2'] },
      });
      expect(mockDisconnectMutate).toHaveBeenCalledWith({ orgId: 'org-1' });
    });

    it('are kept unless ticked, the way back to a state of the org a checkpoint is', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      render(<OrgManagerPage />);
      fireEvent.click(screen.getByText('Disconnect'));
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));

      expect(sentToHost.filter((m) => m.type === 'checkpoint:delete')).toEqual([]);
    });

    it('start unticked at every disconnection asked, with nothing to type', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      render(<OrgManagerPage />);
      fireEvent.click(screen.getByText('Disconnect'));
      fireEvent.click(screen.getByTestId('disconnect-delete-checkpoints'));
      const dialog = screen.getByTestId('danger-title').parentElement as HTMLElement;
      fireEvent.click(within(dialog).getByText('Cancel'));
      fireEvent.click(screen.getByText('Disconnect'));
      expect(
        (screen.getByTestId('disconnect-delete-checkpoints') as HTMLInputElement).checked,
      ).toBe(false);
      expect(screen.queryByTestId('danger-input')).toBeNull();
    });
  });

  describe('a disconnection the extension did not finish', () => {
    afterEach(() => {
      delete deletions['backup:delete'];
      delete deletions['checkpoint:delete'];
      mockBackupsListed = { backups: [] };
      mockCheckpointsListed = { checkpoints: [] };
      mockDisconnectState = { ...mockDisconnectState, error: null };
    });

    /** Tick what goes with the org, type its name and disconnect it. */
    const disconnectWith = (...boxes: string[]): void => {
      fireEvent.click(screen.getByText('Disconnect'));
      for (const box of boxes) fireEvent.click(screen.getByTestId(box));
      if (boxes.length > 0) typeInConfirmation('Dev Sandbox');
      fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    };

    it('says why, and reads the list again so that the card comes back', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      const { rerender } = render(<OrgManagerPage />);
      disconnectWith();
      expect(screen.queryByTestId('org-disconnect-error')).toBeNull();
      mockRefetch.mockClear();

      mockDisconnectState = { ...mockDisconnectState, error: 'the org list cannot be written' };
      rerender(<OrgManagerPage />);

      expect(screen.getByTestId('org-disconnect-error').textContent).toBe(
        'Dev Sandbox was not disconnected: the org list cannot be written',
      );
      expect(mockRefetch).toHaveBeenCalledTimes(1);
    });

    it('says the backups that stay on this machine, which no page lists any more', () => {
      mockBackupsListed = { backups: [{ operationId: 'bk-1' }] };
      useOrgStore.setState({ orgs: [mockOrg] });
      const { rerender } = render(<OrgManagerPage />);
      disconnectWith('disconnect-delete-backups');

      deletions['backup:delete'] = { data: null, error: 'the folder is in use' };
      rerender(<OrgManagerPage />);

      expect(screen.getByTestId('org-disconnect-error').textContent).toBe(
        'The backups of Dev Sandbox are still on this machine: the folder is in use',
      );
    });

    it('says a checkpoint a run is using stays, though the deletion answered', () => {
      mockCheckpointsListed = {
        checkpoints: [{ checkpointId: 'ck-1' }, { checkpointId: 'ck-2' }],
      };
      useOrgStore.setState({ orgs: [mockOrg] });
      const { rerender } = render(<OrgManagerPage />);
      disconnectWith('disconnect-delete-checkpoints');

      deletions['checkpoint:delete'] = {
        data: { deleted: ['ck-1'], busy: ['ck-2'] },
        error: null,
      };
      rerender(<OrgManagerPage />);
      expect(screen.getByTestId('org-disconnect-error').textContent).toContain(
        'Checkpoints of Dev Sandbox are still on this machine: a run is using them.',
      );

      deletions['checkpoint:delete'] = { data: { deleted: ['ck-1', 'ck-2'] }, error: null };
      rerender(<OrgManagerPage />);
      expect(screen.queryByTestId('org-disconnect-error')).toBeNull();
    });
  });

  it('should keep the org when the confirmation is cancelled', () => {
    useOrgStore.setState({ orgs: [mockOrg] });
    render(<OrgManagerPage />);
    fireEvent.click(screen.getByText('Disconnect'));
    const dialog = screen.getByTestId('danger-title').parentElement as HTMLElement;
    fireEvent.click(within(dialog).getByText('Cancel'));
    expect(useOrgStore.getState().orgs).toHaveLength(1);
    expect(mockDisconnectMutate).not.toHaveBeenCalled();
  });

  it('should render the connect banner with auth methods', () => {
    render(<OrgManagerPage />);
    expect(screen.getByTestId('org-connect-banner')).toBeDefined();
    expect(screen.getByTestId('org-auth-methods')).toBeDefined();
  });

  it('should display error when org list query fails', () => {
    mockQueryState = {
      ...mockQueryState,
      error: 'Bridge query timed out',
    };
    render(<OrgManagerPage />);
    expect(screen.getByTestId('org-list-error')).toBeDefined();
    expect(screen.getByText('Bridge query timed out')).toBeDefined();
  });

  it('should call connectMutation.mutate when sfdx_import button is clicked', () => {
    render(<OrgManagerPage />);
    // The sfdx_import method triggers immediately on click
    fireEvent.click(screen.getByTestId('org-auth-sfdx_import'));

    expect(mockConnectMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: '',
        authMethod: 'sfdx_import',
      }),
    );
  });

  it('should keep the inline form open, with what was typed, when the connect fails', () => {
    const { rerender } = render(<OrgManagerPage />);
    fireEvent.click(screen.getByTestId('org-auth-more'));
    fireEvent.click(screen.getByTestId('org-auth-usernamePassword'));
    fireEvent.change(screen.getByTestId('inline-alias-input'), {
      target: { value: 'my-sandbox' },
    });
    fireEvent.change(screen.getByTestId('inline-username-input'), {
      target: { value: 'dev@sandbox.com' },
    });
    fireEvent.change(screen.getByTestId('inline-password-input'), {
      target: { value: 'hunter2' },
    });
    fireEvent.click(screen.getByTestId('org-inline-connect'));

    // Mutation in flight
    mockConnectState = { ...mockConnectState, loading: true };
    rerender(<OrgManagerPage />);

    // Host replies on org:error — loading drops and error is set in one batch
    mockConnectState = {
      ...mockConnectState,
      loading: false,
      error: 'INVALID_LOGIN: Invalid username, password, security token or expired password',
    };
    rerender(<OrgManagerPage />);

    expect(screen.getByTestId('org-inline-form')).toBeDefined();
    expect((screen.getByTestId('inline-alias-input') as HTMLInputElement).value).toBe('my-sandbox');
    expect((screen.getByTestId('inline-username-input') as HTMLInputElement).value).toBe(
      'dev@sandbox.com',
    );
    expect((screen.getByTestId('inline-password-input') as HTMLInputElement).value).toBe('hunter2');
  });

  it('should show the connect error message instead of failing silently', () => {
    const { rerender } = render(<OrgManagerPage />);
    fireEvent.click(screen.getByTestId('org-auth-sfdx_import'));

    mockConnectState = { ...mockConnectState, loading: true };
    rerender(<OrgManagerPage />);

    mockConnectState = {
      ...mockConnectState,
      loading: false,
      error: 'sf CLI not found on PATH',
    };
    rerender(<OrgManagerPage />);

    const banner = screen.getByTestId('org-connect-error');
    expect(banner.textContent).toContain('sf CLI not found on PATH');
    expect(banner.textContent).toContain('Connection Error');
  });

  it('says why the import or the sign-in failed in the language of the page, as its toast does', async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    try {
      mockConnectState = {
        ...mockConnectState,
        error: 'No access token from the Salesforce CLI, so not imported: uat (sf did not answer)',
        errorCode: 'SFDX_IMPORT_FAILED',
        errorPayload: {
          leftOut: [
            {
              org: 'uat',
              reason: { text: 'sf did not answer', code: 'cliTimedOut', params: { seconds: 30 } },
              next: 'importAgain',
            },
          ],
        },
      };
      render(<OrgManagerPage />);

      const banner = screen.getByTestId('org-connect-error');
      expect(banner.textContent).toContain(
        "uat (la CLI n'a pas répondu en 30 s). Relancez l'import",
      );
      expect(banner.textContent).not.toContain('No access token');
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('says once what to do of a sign-in whose certificate was refused, no hint repeating it', () => {
    mockConnectState = {
      ...mockConnectState,
      error:
        'Login failed: request to https://login.example/ failed, reason: self signed certificate',
      errorCode: 'AUTH_FAILED',
      errorPayload: {
        failure: {
          code: 'salesforceNotReached',
          reason: { text: 'self signed certificate', code: 'certificateNotTrusted' },
        },
      },
    };
    render(<OrgManagerPage />);

    const banner = screen.getByTestId('org-connect-error');
    expect(banner.textContent).toContain(
      'Salesforce was not reached: the certificate presented is not recognized.',
    );
    expect(banner.textContent?.split('NODE_EXTRA_CA_CERTS')).toHaveLength(2);
    expect(banner.textContent).not.toContain('login.example');
  });

  it('links to the CLI install page when the connect failed on a missing CLI', () => {
    // The toast with the install link dismisses; the notice is what stays on
    // screen, and says it once, not under a red error in English too.
    mockConnectState = {
      ...mockConnectState,
      loading: false,
      error: SF_CLI_MISSING_MESSAGE,
      errorCode: 'SF_CLI_NOT_FOUND',
    };
    render(<OrgManagerPage />);

    const link = screen.getByTestId('org-cli-install') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe(SF_CLI_INSTALL_URL);
    expect(link.textContent).toBe('Install the Salesforce CLI');
    expect(screen.queryByTestId('org-connect-error')).toBeNull();
  });

  it('offers no install link for a connect failure that is not about the CLI', () => {
    mockConnectState = { ...mockConnectState, loading: false, error: 'INVALID_LOGIN' };
    render(<OrgManagerPage />);

    expect(screen.getByTestId('org-connect-error')).toBeDefined();
    expect(screen.queryByTestId('org-cli-install')).toBeNull();
  });

  it('should collapse the inline form when the connect succeeds', () => {
    const { rerender } = render(<OrgManagerPage />);
    fireEvent.click(screen.getByTestId('org-auth-more'));
    fireEvent.click(screen.getByTestId('org-auth-usernamePassword'));
    fireEvent.change(screen.getByTestId('inline-alias-input'), {
      target: { value: 'my-sandbox' },
    });

    mockConnectState = { ...mockConnectState, loading: true };
    rerender(<OrgManagerPage />);

    mockConnectState = { ...mockConnectState, loading: false, error: null };
    rerender(<OrgManagerPage />);

    expect(screen.queryByTestId('org-inline-form')).toBeNull();
    expect(screen.queryByTestId('org-connect-error')).toBeNull();
  });

  it('should show a loading indicator instead of a blank panel while the org list is fetched', () => {
    mockQueryState = { ...mockQueryState, loading: true };
    render(<OrgManagerPage />);
    expect(screen.getByTestId('org-list-loading')).toBeDefined();
    expect(screen.queryByTestId('empty-state')).toBeNull();
  });

  it('should show a loading indicator while the CLI import runs on an empty list', () => {
    const { rerender } = render(<OrgManagerPage />);
    expect(screen.getByTestId('empty-state')).toBeDefined();

    mockConnectState = { ...mockConnectState, loading: true };
    rerender(<OrgManagerPage />);

    expect(screen.getByTestId('org-list-loading')).toBeDefined();
    expect(screen.queryByTestId('empty-state')).toBeNull();
  });

  it('should import from the CLI straight from the empty state', () => {
    render(<OrgManagerPage />);
    fireEvent.click(screen.getByTestId('empty-action-button'));
    expect(mockConnectMutate).toHaveBeenCalledWith(
      expect.objectContaining({ authMethod: 'sfdx_import' }),
    );
  });

  it('should not offer a search box for a list that already fits', () => {
    useOrgStore.setState({ orgs: makeOrgs(5) });
    render(<OrgManagerPage />);
    expect(screen.queryByTestId('org-search-input')).toBeNull();
  });

  it('should filter a long org list on alias, username, instance and tags', () => {
    useOrgStore.setState({ orgs: makeOrgs(8) });
    render(<OrgManagerPage />);

    const box = screen.getByTestId('org-search-input');
    fireEvent.change(box, { target: { value: 'org-3' } });
    expect(screen.getByTestId('org-card-org-3')).toBeDefined();
    expect(screen.queryByTestId('org-card-org-4')).toBeNull();

    // Username match
    fireEvent.change(box, { target: { value: 'user5@' } });
    expect(screen.getByTestId('org-card-org-5')).toBeDefined();
    expect(screen.queryByTestId('org-card-org-1')).toBeNull();

    // Tag match, case-insensitive
    fireEvent.change(box, { target: { value: 'TEAM-6' } });
    expect(screen.getByTestId('org-card-org-6')).toBeDefined();
    expect(screen.queryByTestId('org-card-org-2')).toBeNull();
  });

  it('should say so when the filter matches no org, rather than showing a bare gap', () => {
    useOrgStore.setState({ orgs: makeOrgs(8) });
    render(<OrgManagerPage />);
    fireEvent.change(screen.getByTestId('org-search-input'), { target: { value: 'zzzz' } });
    expect(screen.getByTestId('org-search-empty')).toBeDefined();
    expect(screen.queryByTestId('org-card-org-1')).toBeNull();
    // The box stays available so the query can be corrected.
    expect(screen.getByTestId('org-search-input')).toBeDefined();
  });

  it('should stop filtering when the list shrinks below the search threshold', () => {
    useOrgStore.setState({ orgs: makeOrgs(8) });
    const { rerender } = render(<OrgManagerPage />);
    fireEvent.change(screen.getByTestId('org-search-input'), { target: { value: 'org-7' } });
    expect(screen.queryByTestId('org-card-org-1')).toBeNull();

    // The user disconnects orgs until the search box disappears — the stale
    // query must not keep hiding the cards it can no longer be edited against.
    act(() => {
      useOrgStore.setState({ orgs: makeOrgs(3) });
    });
    rerender(<OrgManagerPage />);
    expect(screen.queryByTestId('org-search-input')).toBeNull();
    expect(screen.getByTestId('org-card-org-1')).toBeDefined();
  });

  describe('JWT and device flow cards', () => {
    it('offers two ways to connect, Username / Password, JWT and the device flow under More methods', () => {
      // JWT and the device flow need a connected app of the user's own, and
      // Username / Password sat at the weight of the two ways that need
      // nothing, where Help names two ways to connect.
      render(<OrgManagerPage />);
      expect(
        within(screen.getByTestId('org-auth-methods'))
          .getAllByRole('button')
          .map((button) => button.getAttribute('data-testid')),
      ).toEqual(['org-auth-sfdx_import', 'org-auth-oauth_web', 'org-auth-more']);

      const more = screen.getByTestId('org-auth-more');
      expect(more.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(more);

      expect(more.getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByTestId('org-auth-usernamePassword')).toBeDefined();
      expect(screen.getByTestId('org-auth-jwt')).toBeDefined();
      expect(screen.getByTestId('org-auth-oauth_device')).toBeDefined();
    });

    it('opens the Username / Password form of an org to reconnect, folded or not', () => {
      useOrgStore.setState({
        orgs: [{ ...mockOrg, status: 'expired', authMethod: 'usernamePassword' }],
      });
      render(<OrgManagerPage />);

      fireEvent.click(screen.getByTestId('org-reconnect-org-1'));

      expect(screen.getByTestId('org-auth-usernamePassword').className).toContain(
        'bg-(--sf-button-bg)',
      );
      expect((screen.getByTestId('inline-username-input') as HTMLInputElement).value).toBe(
        mockOrg.username,
      );
    });

    it.each([
      ['jwt', 'Log in with your own app'],
      ['oauth_device', 'Log in with a code you approve in a browser'],
    ])(
      'should offer %s under More methods, with a tooltip saying what it does',
      (method, tooltip) => {
        render(<OrgManagerPage />);
        fireEvent.click(screen.getByTestId('org-auth-more'));
        const card = screen.getByTestId(`org-auth-${method}`);

        expect(card.getAttribute('aria-disabled')).toBeNull();
        expect(card.getAttribute('title')).toContain(tooltip);
        expect(card.textContent).not.toContain('Coming soon');

        fireEvent.click(card);

        expect(mockConnectMutate).not.toHaveBeenCalled();
        expect(screen.getByTestId('org-inline-form')).toBeDefined();
      },
    );

    it('names the button that closes the method panel', () => {
      // An icon-only X: announced as "button" and nothing else.
      render(<OrgManagerPage />);
      fireEvent.click(screen.getByTestId('org-auth-more'));
      fireEvent.click(screen.getByTestId('org-auth-jwt'));
      const panel = screen.getByTestId('org-inline-form');
      expect(within(panel).getByRole('button', { name: 'Close' })).toBeDefined();
    });
  });

  it('should list production orgs first, then sandboxes, then scratch orgs', () => {
    useOrgStore.setState({
      orgs: [
        { ...mockOrg, id: 'sbx', alias: 'a-sandbox', orgType: 'Sandbox' },
        { ...mockOrg, id: 'scratch', alias: 'b-scratch', orgType: 'Scratch' },
        { ...mockOrg, id: 'prod', alias: 'z-production', orgType: 'Production' },
      ],
    });
    render(<OrgManagerPage />);

    const order = screen
      .getAllByTestId(/^org-card-/)
      .map((card) => card.getAttribute('data-testid'));
    expect(order).toEqual(['org-card-prod', 'org-card-sbx', 'org-card-scratch']);
  });

  describe('reconnecting an org whose session is gone', () => {
    it('should offer no reconnect on a connected org', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      render(<OrgManagerPage />);
      expect(screen.queryByTestId('org-reconnect-org-1')).toBeNull();
    });

    it('should reopen the browser login with the alias filled in for an expired OAuth org', () => {
      useOrgStore.setState({ orgs: [{ ...mockOrg, alias: 'dev-sandbox', status: 'expired' }] });
      render(<OrgManagerPage />);

      const reconnect = screen.getByTestId('org-reconnect-org-1');
      expect(reconnect.textContent).toBe('Try Reconnect');
      fireEvent.click(reconnect);

      expect(screen.getByTestId('org-inline-form')).toBeDefined();
      expect((screen.getByTestId('inline-alias-input') as HTMLInputElement).value).toBe(
        'dev-sandbox',
      );
      expect(mockConnectMutate).not.toHaveBeenCalled();
    });

    it('should give the browser login no alias the CLI refuses: the org keeps the one it has here', () => {
      useOrgStore.setState({ orgs: [{ ...mockOrg, alias: 'Dev Sandbox', status: 'expired' }] });
      render(<OrgManagerPage />);
      fireEvent.click(screen.getByTestId('org-reconnect-org-1'));
      expect((screen.getByTestId('inline-alias-input') as HTMLInputElement).value).toBe('');

      fireEvent.click(screen.getByTestId('org-inline-connect'));

      expect(mockConnectMutate).toHaveBeenCalledWith(
        expect.objectContaining({ authMethod: 'oauth_web', alias: '' }),
      );
    });

    const reconnecting = (org: Partial<SalesforceOrg>): void => {
      useOrgStore.setState({ orgs: [{ ...mockOrg, status: 'expired', ...org }] });
      render(<OrgManagerPage />);
      fireEvent.click(screen.getByTestId('org-reconnect-org-1'));
    };
    const loginChoice = (): string =>
      (screen.getByTestId('inline-login-url-select') as HTMLSelectElement).value;

    it("should sign in at the org's own My Domain, which an org that blocks the two login hosts needs", () => {
      reconnecting({ instanceUrl: 'https://acme.my.salesforce.com/' });

      expect(loginChoice()).toBe('custom');
      expect((screen.getByTestId('inline-my-domain-input') as HTMLInputElement).value).toBe(
        'https://acme.my.salesforce.com',
      );

      fireEvent.click(screen.getByTestId('org-inline-connect'));

      expect(mockConnectMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          authMethod: 'oauth_web',
          loginUrl: 'https://acme.my.salesforce.com',
        }),
      );
    });

    it("should send a sandbox's password login to its own URL rather than test.salesforce.com", () => {
      reconnecting({
        instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com',
        authMethod: 'usernamePassword',
      });
      fireEvent.change(screen.getByTestId('inline-password-input'), {
        target: { value: 'typed-again' },
      });

      fireEvent.click(screen.getByTestId('org-inline-connect'));

      expect(mockConnectMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          authMethod: 'usernamePassword',
          loginUrl: 'https://acme--uat.sandbox.my.salesforce.com',
        }),
      );
    });

    it.each([
      ['Sandbox', 'https://test.salesforce.com'],
      ['Scratch', 'https://test.salesforce.com'],
      ['Production', 'https://login.salesforce.com'],
    ] as const)(
      'should go by the type of a %s org on an old instance name, which has no My Domain',
      (orgType, host) => {
        reconnecting({ instanceUrl: 'https://na139.salesforce.com', orgType });

        expect(loginChoice()).toBe(host);
        expect(screen.queryByTestId('inline-my-domain-input')).toBeNull();
      },
    );

    it('should keep a login host named as the choice it is', () => {
      reconnecting({ instanceUrl: 'https://test.salesforce.com', orgType: 'Production' });

      expect(loginChoice()).toBe('https://test.salesforce.com');
      expect(screen.queryByTestId('inline-my-domain-input')).toBeNull();
    });

    it('should not leave the My Domain of the last org it reopened for the next', () => {
      useOrgStore.setState({
        orgs: [
          {
            ...mockOrg,
            status: 'expired',
            instanceUrl: 'https://acme.my.salesforce.com',
          },
          {
            ...mockOrg,
            id: 'org-2',
            status: 'expired',
            instanceUrl: 'https://na139.salesforce.com',
          },
        ],
      });
      render(<OrgManagerPage />);

      fireEvent.click(screen.getByTestId('org-reconnect-org-1'));
      fireEvent.click(screen.getByTestId('org-reconnect-org-2'));
      fireEvent.change(screen.getByTestId('inline-login-url-select'), {
        target: { value: 'custom' },
      });

      expect((screen.getByTestId('inline-my-domain-input') as HTMLInputElement).value).toBe('');
    });

    it('should prefill the username for an org in error that logged in with a password', () => {
      useOrgStore.setState({
        orgs: [{ ...mockOrg, status: 'error', authMethod: 'usernamePassword' }],
      });
      render(<OrgManagerPage />);

      fireEvent.click(screen.getByTestId('org-reconnect-org-1'));

      expect((screen.getByTestId('inline-username-input') as HTMLInputElement).value).toBe(
        'dev@sandbox.com',
      );
      expect((screen.getByTestId('inline-password-input') as HTMLInputElement).value).toBe('');
    });

    it('should import again from the CLI for an expired org that came from it', () => {
      useOrgStore.setState({
        orgs: [{ ...mockOrg, status: 'expired', authMethod: 'sfdx_import' }],
      });
      render(<OrgManagerPage />);

      fireEvent.click(screen.getByTestId('org-reconnect-org-1'));

      expect(mockConnectMutate).toHaveBeenCalledWith(
        expect.objectContaining({ authMethod: 'sfdx_import' }),
      );
    });
  });

  describe('editing an org', () => {
    const openEditAndSave = (alias: string): void => {
      fireEvent.click(within(screen.getByTestId('org-card-org-1')).getByText('Edit'));
      fireEvent.change(screen.getByTestId('edit-alias-input'), { target: { value: alias } });
      fireEvent.click(screen.getByText('Save'));
    };

    it('should send org:update with the alias, colour and tags, and no safety tier', () => {
      useOrgStore.setState({ orgs: [{ ...mockOrg, tags: ['dev'] }] });
      render(<OrgManagerPage />);

      openEditAndSave('QA sandbox');

      expect(mockUpdateMutate).toHaveBeenCalledWith({
        orgId: 'org-1',
        alias: 'QA sandbox',
        color: '#10B981',
        tags: ['dev'],
        staging: false,
      });
    });

    it('should send org:update with the Staging mark of a sandbox ticked in the dialog', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      render(<OrgManagerPage />);

      fireEvent.click(within(screen.getByTestId('org-card-org-1')).getByText('Edit'));
      fireEvent.click(screen.getByTestId('edit-staging-input'));
      fireEvent.click(screen.getByText('Save'));

      expect(mockUpdateMutate).toHaveBeenCalledWith(expect.objectContaining({ staging: true }));
    });

    it('should not rename the card before the host has saved the edit', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      render(<OrgManagerPage />);

      openEditAndSave('QA sandbox');

      expect(useOrgStore.getState().orgs[0].alias).toBe('Dev Sandbox');
    });

    it('should keep the saved edit when the host answers and the org list arrives again', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      const { rerender } = render(<OrgManagerPage />);
      openEditAndSave('QA sandbox');

      const saved = { ...mockOrg, alias: 'QA sandbox' };
      mockUpdateState = { ...mockUpdateState, data: { orgs: [saved] } };
      rerender(<OrgManagerPage />);
      expect(useOrgStore.getState().orgs[0].alias).toBe('QA sandbox');

      mockQueryState = { ...mockQueryState, data: { orgs: [saved] } };
      rerender(<OrgManagerPage />);
      expect(useOrgStore.getState().orgs[0].alias).toBe('QA sandbox');
      expect(screen.getByText('QA sandbox')).toBeDefined();
    });

    it('should say so when the host refuses the edit', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      mockUpdateState = { ...mockUpdateState, error: 'Unknown org: org-1' };
      render(<OrgManagerPage />);

      expect(screen.getByTestId('org-update-error').textContent).toContain('Unknown org: org-1');
      expect(useOrgStore.getState().orgs[0].alias).toBe('Dev Sandbox');
    });
  });

  describe('opening an org in the browser', () => {
    it('asks the host to open the org by its id alone, without selecting the card', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      render(<OrgManagerPage />);

      fireEvent.click(screen.getByTestId('org-open-org-1'));

      expect(mockOpenMutate).toHaveBeenCalledWith({ orgId: 'org-1' });
      expect(useOrgStore.getState().selectedOrgId).toBeNull();
    });

    it('says in the page language that an instance URL that is not HTTPS was refused', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      const { rerender } = render(<OrgManagerPage />);
      fireEvent.click(screen.getByTestId('org-open-org-1'));

      mockOpenState = {
        ...mockOpenState,
        error: 'Cannot open "Dev Sandbox": its instance URL must use HTTPS, got "http:".',
        errorCode: 'INVALID_INSTANCE_URL',
      };
      rerender(<OrgManagerPage />);

      expect(screen.getByTestId('org-open-error').textContent).toBe(
        'Dev Sandbox was not opened: its instance URL is not an HTTPS address.',
      );
    });

    it('says the browser did not open, with the reason VS Code gave', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      const { rerender } = render(<OrgManagerPage />);
      fireEvent.click(screen.getByTestId('org-open-org-1'));

      mockOpenState = {
        ...mockOpenState,
        data: { status: 'error', message: 'VS Code did not open the page.' },
      };
      rerender(<OrgManagerPage />);

      expect(screen.getByTestId('org-open-error').textContent).toBe(
        'The browser did not open Dev Sandbox: VS Code did not open the page.',
      );
    });

    it('shows nothing once the browser opened the org', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      mockOpenState = { ...mockOpenState, data: { status: 'opened' } };
      render(<OrgManagerPage />);
      expect(screen.queryByTestId('org-open-error')).toBeNull();
    });
  });

  describe('a sandbox whose refresh SandForge noticed', () => {
    /** What `recovery:status` answers for org-1: refreshed, three of eight steps done. */
    const statusOf = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
      orgId: 'org-1',
      alias: 'Dev Sandbox',
      tier: 'development',
      refresh: {
        detectedAt: '2026-11-17T09:00:00.000Z',
        evidence: 'connection',
        cachesForgotten: true,
      },
      steps: [],
      beforeNextRefresh: [],
      done: 3,
      total: 8,
      ...overrides,
    });

    /** The extension answering the page's `recovery:status` for org-1. */
    const answerStatus = (status: Record<string, unknown>): void => {
      const index = sentToHost.findIndex(
        (message) =>
          message.type === 'recovery:status' &&
          (message.payload as { orgId?: string }).orgId === 'org-1',
      );
      expect(index).toBeGreaterThanOrEqual(0);
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            data: {
              type: 'recovery:status:response',
              id: 'status-answer',
              correlationId: `sent-${index + 1}`,
              payload: { status },
            },
          }),
        );
      });
    };

    beforeEach(() => {
      sentToHost.length = 0;
      useAppStore.setState({ currentRoute: 'orgs', navigationIntent: null });
    });

    it('opens Back into service on it, selected first, from its card', () => {
      // A refreshed sandbox showed Session Expired and Try Reconnect, and
      // nothing on Organizations led to what follows a refresh.
      useOrgStore.setState({
        orgs: [
          { ...mockOrg, status: 'expired' },
          { ...mockOrg, id: 'org-2', alias: 'QA' },
        ],
        selectedOrgId: 'org-2',
      });
      render(<OrgManagerPage />);
      expect(screen.queryByTestId('org-bring-back-org-1')).toBeNull();

      answerStatus(statusOf());
      fireEvent.click(screen.getByTestId('org-bring-back-org-1'));

      expect(useOrgStore.getState().selectedOrgId).toBe('org-1');
      expect(sentToHost).toContainEqual({ type: 'org:select', payload: { orgId: 'org-1' } });
      expect(useAppStore.getState().currentRoute).toBe('recovery');
      expect(screen.queryByTestId('org-bring-back-org-2')).toBeNull();
    });

    it('offers it no more once the recovery is finished, nor without a refresh noticed', () => {
      useOrgStore.setState({ orgs: [mockOrg] });
      const { unmount } = render(<OrgManagerPage />);
      answerStatus(statusOf({ finishedAt: '2026-11-17T12:00:00.000Z' }));
      expect(screen.queryByTestId('org-bring-back-org-1')).toBeNull();
      unmount();

      sentToHost.length = 0;
      render(<OrgManagerPage />);
      answerStatus(statusOf({ refresh: undefined }));
      expect(screen.queryByTestId('org-bring-back-org-1')).toBeNull();
    });

    it('asks of the sandboxes alone', () => {
      useOrgStore.setState({
        orgs: [
          mockOrg,
          { ...mockOrg, id: 'prod', orgType: 'Production' },
          { ...mockOrg, id: 'scratch', orgType: 'Scratch' },
        ],
      });
      render(<OrgManagerPage />);

      expect(
        sentToHost
          .filter((message) => message.type === 'recovery:status')
          .map((message) => message.payload),
      ).toEqual([{ orgId: 'org-1' }]);
    });
  });

  it('should populate store when query data arrives', () => {
    mockQueryState = {
      ...mockQueryState,
      data: { orgs: [mockOrg] },
    };
    render(<OrgManagerPage />);
    expect(useOrgStore.getState().orgs).toHaveLength(1);
    expect(useOrgStore.getState().orgs[0].alias).toBe('Dev Sandbox');
  });
});
