import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, act, fireEvent, within } from '@testing-library/react';
import { SidePanel } from './SidePanel';
import { useRecentOpsStore } from './stores/useRecentOpsStore';
import { useOrgStore } from './stores/useOrgStore';
import { useFavoritesStore } from './stores/useFavoritesStore';
import { OrgSafetyTier } from '@sandforge/shared';
import type { SalesforceOrg } from '@sandforge/shared';

const mockPostMessage = vi.fn();
const mockSyncLanguage = vi.fn();

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: string | Record<string, unknown>) => {
      if (typeof opts === 'string') return opts;
      if (opts && typeof opts === 'object') return key;
      return key;
    },
  }),
}));

vi.mock('./i18n', () => ({
  // Deferred closure: the factory evaluates during import resolution, before
  // the const above is initialized (TDZ) — only calls must see the spy.
  syncLanguageFromSettings: (...args: unknown[]) => mockSyncLanguage(...args),
}));

vi.mock('./hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => ({
    postMessage: mockPostMessage,
    getState: () => undefined,
    setState: () => undefined,
  }),
}));

const mockOrg: SalesforceOrg = {
  id: 'org-1',
  alias: 'DevSandbox',
  username: 'dev@test.com',
  instanceUrl: 'https://test.salesforce.com',
  orgId: '00D000000000001',
  orgType: 'Sandbox',
  authMethod: 'oauth_web',
  safetyTier: OrgSafetyTier.LOW,
  appearance: { color: '#0000ff', icon: '', position: 0 },
  metadata: { apiVersion: '59.0', edition: 'Developer' },
  status: 'connected',
  lastConnected: '2026-03-07T00:00:00.000Z',
  tags: [],
};

/** Deliver a message from the extension, as the launcher receives it. */
function fromExtension(data: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data }));
  });
}

/** The extension's answer with the registered orgs. */
function deliverOrgs(orgs: SalesforceOrg[], selectedOrgId: string | null = null): void {
  fromExtension({ type: 'org:list:response', payload: { orgs, selectedOrgId } });
}

const qaSandbox: SalesforceOrg = { ...mockOrg, id: 'org-2', alias: 'QASandbox' };

const prodOrg: SalesforceOrg = {
  ...mockOrg,
  id: 'org-prod',
  alias: 'Prod',
  orgType: 'Production',
  metadata: { apiVersion: '59.0', edition: 'Enterprise Edition' },
};

/** The routes of the rows in `container`, in their order. */
function routesIn(container: HTMLElement): string[] {
  return [...container.querySelectorAll('[data-testid^="sidepanel-nav-"]')].map((el) =>
    (el.getAttribute('data-testid') ?? '').replace('sidepanel-nav-', ''),
  );
}

describe('SidePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useRecentOpsStore.setState({ ops: [] });
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
    useFavoritesStore.setState({ favorites: [] });
  });

  it('renders the sidepanel root container', () => {
    render(<SidePanel />);
    expect(screen.getByTestId('sidepanel-root')).toBeInTheDocument();
  });

  it('says it is loading until the extension has answered', () => {
    // The view is recreated every time VS Code hides and shows the panel, so
    // the list starts empty each time. "No org connected" then stated
    // something false, several times a session, to a user whose orgs were all
    // connected.
    render(<SidePanel />);
    expect(screen.getByTestId('sidepanel-org')).toHaveTextContent('Loading orgs');
    expect(screen.getByTestId('sidepanel-org')).not.toHaveTextContent('No org connected');
  });

  it('renders no org connected once the answer is an empty list', () => {
    render(<SidePanel />);
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', { data: { type: 'org:list:response', payload: { orgs: [] } } }),
      );
    });
    expect(screen.getByTestId('sidepanel-org')).toHaveTextContent('No org connected');
  });

  it('renders selected org alias when org is selected', () => {
    useOrgStore.setState({ orgs: [mockOrg], selectedOrgId: 'org-1' });
    render(<SidePanel />);
    expect(screen.getByTestId('sidepanel-org')).toHaveTextContent('DevSandbox');
  });

  it('counts neither the orgs nor the operations: the switcher names the org, the activity line the run', () => {
    // ORGS said again what the switcher says, and OPS counted only the runs
    // this view had seen since VS Code last showed it.
    render(<SidePanel />);
    deliverOrgs([mockOrg, qaSandbox]);
    expect(screen.queryByTestId('sidepanel-metrics')).toBeNull();
    expect(screen.queryByTestId('sidepanel-metrics-toggle')).toBeNull();
  });

  it('renders forge hero button once two orgs are connected', () => {
    render(<SidePanel />);
    deliverOrgs([mockOrg, qaSandbox]);
    expect(screen.getByTestId('sidepanel-forge')).toBeInTheDocument();
    expect(screen.queryByTestId('sidepanel-seed-hero')).toBeNull();
  });

  it('describes Forge as the clone it opens, not as seeding, syncing and transforming', () => {
    render(<SidePanel />);
    deliverOrgs([mockOrg, qaSandbox]);
    expect(screen.getByTestId('sidepanel-forge')).toHaveTextContent('sidePanel.forgeDesc');
  });

  it('leads with filling the one org connected, not with Forge, which needs a second', () => {
    useOrgStore.setState({ selectedOrgId: null });
    render(<SidePanel />);
    deliverOrgs([mockOrg]);

    expect(screen.queryByTestId('sidepanel-forge')).toBeNull();
    const hero = screen.getByTestId('sidepanel-seed-hero');
    expect(hero).toHaveTextContent('sidePanel.fillOrg');

    fireEvent.click(hero);
    // The org is selected everywhere, so Seed opens on it, asked to fill it:
    // on its own objects that hold no record, which Seed reads, else on the
    // gallery.
    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'sidebar:selectOrg',
      payload: { orgId: 'org-1' },
    });
    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'sidebar:navigate',
      payload: { route: 'seed', intent: { seedMode: 'fill', targetOrgId: 'org-1' } },
    });
  });

  it('leads a copy of production connected alone to Back into service on it, never to demo data', () => {
    useOrgStore.setState({ selectedOrgId: null });
    render(<SidePanel />);
    deliverOrgs([{ ...mockOrg, sandboxType: 'Partial', sandboxTypeFrom: 'license' }]);

    expect(screen.queryByTestId('sidepanel-seed-hero')).toBeNull();
    const hero = screen.getByTestId('sidepanel-copy-hero');
    expect(hero).toHaveTextContent('sidePanel.copy.title');
    expect(hero).toHaveTextContent('sidePanel.copy.desc');

    fireEvent.click(hero);
    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'sidebar:selectOrg',
      payload: { orgId: 'org-1' },
    });
    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'sidebar:navigate',
      payload: { route: 'recovery' },
    });
  });

  it('with a production org alone, asks for the sandbox to fill rather than offering Forge, which needs one', () => {
    // Forge was offered, and could only refuse: it never writes to a
    // production org, and there was no other.
    render(<SidePanel />);
    deliverOrgs([prodOrg]);

    expect(screen.queryByTestId('sidepanel-seed-hero')).toBeNull();
    expect(screen.queryByTestId('sidepanel-forge')).toBeNull();
    const hero = screen.getByTestId('sidepanel-add-sandbox-hero');
    expect(hero).toHaveTextContent('sidePanel.addSandbox.title');

    fireEvent.click(hero);
    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'sidebar:navigate',
      payload: { route: 'orgs', intent: { orgAction: 'login-web' } },
    });
  });

  it('leads with reconnecting the selected org once its session has ended, not with Forge', () => {
    render(<SidePanel />);
    deliverOrgs([{ ...mockOrg, status: 'expired' }, qaSandbox], 'org-1');

    expect(screen.queryByTestId('sidepanel-forge')).toBeNull();
    const hero = screen.getByTestId('sidepanel-reconnect-hero');
    expect(hero).toHaveTextContent('sidePanel.reconnect.title');

    fireEvent.click(hero);
    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'sidebar:navigate',
      payload: { route: 'orgs', intent: { reconnectOrgId: 'org-1' } },
    });
  });

  describe('after a refresh of a sandbox', () => {
    /** A refresh noticed three hours ago on QASandbox, two of its nine steps done. */
    const progress = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
      orgId: 'org-2',
      alias: 'QASandbox',
      detectedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
      done: 2,
      total: 9,
      ...overrides,
    });

    it('leads with bringing the sandbox back into service, and opens that page on it', () => {
      render(<SidePanel />);
      deliverOrgs([mockOrg, qaSandbox], 'org-1');
      fromExtension({ type: 'sidebar:afterRefresh', payload: [progress()] });

      expect(screen.queryByTestId('sidepanel-forge')).toBeNull();
      const hero = screen.getByTestId('sidepanel-after-refresh-hero');
      expect(hero).toHaveTextContent('sidePanel.afterRefresh.title');
      expect(screen.getByTestId('sidepanel-after-refresh-bar')).toHaveStyle({
        width: `${(2 / 9) * 100}%`,
      });

      fireEvent.click(hero);
      // The sandbox is selected everywhere, so the page opens on it.
      expect(useOrgStore.getState().selectedOrgId).toBe('org-2');
      expect(mockPostMessage).toHaveBeenCalledWith({
        type: 'sidebar:selectOrg',
        payload: { orgId: 'org-2' },
      });
      expect(mockPostMessage).toHaveBeenCalledWith({
        type: 'sidebar:navigate',
        payload: { route: 'recovery' },
      });
    });

    it('gives the hero back to the other rules once every step is done, or when the answer is not one', () => {
      render(<SidePanel />);
      deliverOrgs([mockOrg, qaSandbox], 'org-1');
      fromExtension({ type: 'sidebar:afterRefresh', payload: [progress({ done: 9 })] });
      expect(screen.queryByTestId('sidepanel-after-refresh-hero')).toBeNull();
      expect(screen.getByTestId('sidepanel-forge')).toBeInTheDocument();

      fromExtension({ type: 'sidebar:afterRefresh', payload: [progress({ done: 'two' })] });
      expect(screen.queryByTestId('sidepanel-after-refresh-hero')).toBeNull();
    });
  });

  describe('after a fill of the one org connected', () => {
    const FILLED_AT = Date.now() - 10 * 60_000;

    /** The extension's two answers for the org selected: its last run that wrote, its latest checkpoint. */
    function tell(
      run: Record<string, unknown> | undefined,
      checkpoint: Record<string, unknown> | undefined | 'unread',
    ): void {
      fromExtension({
        type: 'sidebar:lastRun',
        payload: run ? { orgId: 'org-1', run } : { orgId: 'org-1' },
      });
      fromExtension({
        type: 'sidebar:lastCheckpoint',
        payload:
          checkpoint === 'unread'
            ? { orgId: 'org-1', unread: true }
            : checkpoint
              ? { orgId: 'org-1', checkpoint }
              : { orgId: 'org-1' },
      });
    }
    /** A checkpoint id, as the store names a take from this machine's clock as it begins (UTC). */
    const idAt = (machine: number): string => {
      const iso = new Date(machine).toISOString();
      return `ck-${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}-a1b2`;
    };
    const SEEDED = {
      id: 'e-seed',
      action: 'seed_execute',
      module: 'seed',
      outcome: 'success',
      timestamp: new Date(FILLED_AT).toISOString(),
    };
    const AFTER_FILL = {
      checkpointId: idAt(FILLED_AT + 60_000),
      name: 'After CRM Starter',
      takenAt: new Date(FILLED_AT + 60_000).toISOString(),
    };

    it('leads with a checkpoint of the org before testing, not with the fill again, and opens the take on it', () => {
      render(<SidePanel />);
      deliverOrgs([mockOrg], 'org-1');
      tell(SEEDED, undefined);

      expect(screen.queryByTestId('sidepanel-seed-hero')).toBeNull();
      const hero = screen.getByTestId('sidepanel-take-checkpoint-hero');
      expect(hero).toHaveTextContent('home.hero.takeCheckpoint');
      expect(hero).toHaveTextContent('home.hero.takeCheckpointDesc');

      fireEvent.click(hero);
      // Checkpoints, on the org: its take is there.
      expect(mockPostMessage).toHaveBeenCalledWith({
        type: 'sidebar:navigate',
        payload: { route: 'checkpoint' },
      });
    });

    it('once the checkpoint is taken, says so on one line, with Rewind… and Fill again', () => {
      render(<SidePanel />);
      deliverOrgs([mockOrg], 'org-1');
      tell(SEEDED, AFTER_FILL);

      expect(screen.queryByTestId('sidepanel-take-checkpoint-hero')).toBeNull();
      const state = screen.getByTestId('sidepanel-rewind-hero');
      expect(state).toHaveTextContent('home.hero.checkpointTaken');
      // The line under Checkpoints said the same checkpoint again.
      expect(screen.queryByTestId('sidepanel-last-checkpoint')).toBeNull();
      expect(screen.getByTestId('sidepanel-nav-checkpoint')).not.toHaveAttribute(
        'aria-describedby',
      );

      mockPostMessage.mockClear();
      fireEvent.click(within(state).getByTestId('sidepanel-rewind-hero-rewind'));
      // Checkpoints, on the org: its rewind is there.
      expect(mockPostMessage).toHaveBeenCalledWith({
        type: 'sidebar:navigate',
        payload: { route: 'checkpoint' },
      });
      mockPostMessage.mockClear();
      fireEvent.click(within(state).getByTestId('sidepanel-rewind-hero-fill'));
      // Fill again: Seed opens on its gallery, the org filled already.
      expect(mockPostMessage).toHaveBeenCalledWith({
        type: 'sidebar:navigate',
        payload: {
          route: 'seed',
          intent: { seedMode: 'fill', targetOrgId: 'org-1', fillAgain: true },
        },
      });
    });

    it('keeps the line of state after a rewind to the checkpoint, the last run that wrote', () => {
      render(<SidePanel />);
      deliverOrgs([mockOrg], 'org-1');
      tell(
        {
          id: 'e-rewind',
          action: 'checkpoint_rewind',
          module: 'checkpoint',
          outcome: 'success',
          timestamp: new Date().toISOString(),
        },
        AFTER_FILL,
      );
      expect(screen.getByTestId('sidepanel-rewind-hero')).toBeInTheDocument();
    });

    /** Every hero the launcher may lead with, by its testid. */
    const anyHero = (): HTMLElement[] =>
      screen.queryAllByTestId(/^sidepanel-(seed|take-checkpoint|rewind)-hero$/);

    it('leads with nothing until both answers are in: the fill showed, then gave way at each reveal', () => {
      render(<SidePanel />);
      deliverOrgs([mockOrg], 'org-1');
      expect(anyHero()).toEqual([]);
      fromExtension({ type: 'sidebar:lastRun', payload: { orgId: 'org-1', run: SEEDED } });
      expect(anyHero()).toEqual([]);

      fromExtension({ type: 'sidebar:lastCheckpoint', payload: { orgId: 'org-1' } });
      expect(screen.getByTestId('sidepanel-take-checkpoint-hero')).toBeInTheDocument();
    });

    it('offers the fill after a fill that failed, and after its removal', () => {
      render(<SidePanel />);
      deliverOrgs([mockOrg], 'org-1');
      tell({ ...SEEDED, outcome: 'failure' }, undefined);
      expect(screen.getByTestId('sidepanel-seed-hero')).toBeInTheDocument();

      // A removal files under Seed, as the seed it takes back.
      tell({ ...SEEDED, id: 'e-removal', action: 'cleanup_delete' }, undefined);
      expect(screen.getByTestId('sidepanel-seed-hero')).toBeInTheDocument();
    });

    it('offers the fill, as Home does, when the store of checkpoints could not be read', () => {
      render(<SidePanel />);
      deliverOrgs([mockOrg], 'org-1');
      tell(SEEDED, 'unread');
      expect(screen.getByTestId('sidepanel-seed-hero')).toBeInTheDocument();
      expect(screen.queryByTestId('sidepanel-take-checkpoint-hero')).toBeNull();
    });

    it('reads neither answer of another org, and waits on those of the org selected', () => {
      render(<SidePanel />);
      deliverOrgs([mockOrg], 'org-1');
      fromExtension({ type: 'sidebar:lastRun', payload: { orgId: 'org-2', run: SEEDED } });
      fromExtension({ type: 'sidebar:lastCheckpoint', payload: { orgId: 'org-2' } });
      expect(anyHero()).toEqual([]);

      tell(undefined, undefined);
      expect(screen.getByTestId('sidepanel-seed-hero')).toBeInTheDocument();
    });
  });

  describe('an org new in the CLI', () => {
    const NEW_ORG = { username: 'scratch@acme.test', name: 'feature-x', presumed: 'scratch' };

    it('is named under the org switcher once an org is registered, and nothing is imported unasked', () => {
      render(<SidePanel />);
      deliverOrgs([mockOrg], 'org-1');
      fromExtension({ type: 'sidebar:newCliOrgs', payload: { orgs: [NEW_ORG] } });

      const line = screen.getByTestId('sidepanel-new-cli-org');
      expect(line).toHaveTextContent('feature-x');
      // Under the switcher, above the hero.
      expect(
        screen.getByTestId('sidepanel-org').compareDocumentPosition(line) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(mockPostMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'sidebar:importCliOrg' }),
      );

      fireEvent.click(screen.getByTestId('sidepanel-new-cli-org-import'));
      expect(mockPostMessage).toHaveBeenCalledWith({
        type: 'sidebar:importCliOrg',
        payload: { username: 'scratch@acme.test' },
      });
    });

    it('is not named while no org is registered: the first card offers its import and fill', () => {
      render(<SidePanel />);
      deliverOrgs([]);
      fromExtension({ type: 'sidebar:newCliOrgs', payload: { orgs: [NEW_ORG] } });

      expect(screen.getByTestId('sidepanel-first-org')).toBeInTheDocument();
      expect(screen.getByTestId('sidepanel-first-org-fill')).toBeInTheDocument();
      expect(screen.queryByTestId('sidepanel-new-cli-org')).toBeNull();
    });
  });

  describe('the first card, with an org of the CLI to fill', () => {
    const SCRATCH = { username: 'scratch@acme.test', name: 'feature-x', presumed: 'scratch' };
    const DEVELOPER = { username: 'dev@acme.test', name: 'my-dev', presumed: 'developer' };

    it('leads with the import and fill of that org, its kind beside it, and imports it alone on one click', () => {
      render(<SidePanel />);
      deliverOrgs([]);
      fromExtension({ type: 'sidebar:cliOrgs', payload: { count: 3 } });
      fromExtension({ type: 'sidebar:newCliOrgs', payload: { orgs: [SCRATCH] } });

      const buttons = screen.getByTestId('sidepanel-first-org').querySelectorAll('button');
      expect([...buttons].map((button) => button.getAttribute('data-testid'))).toEqual([
        'sidepanel-first-org-fill',
        'sidepanel-first-org-import',
        'sidepanel-first-org-login',
      ]);
      expect(buttons[0]).toHaveTextContent('sidePanel.firstOrg.importAndFill');
      expect(buttons[0]).toHaveTextContent('common.orgType.scratch');
      expect(mockPostMessage).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'sidebar:importCliOrg' }),
      );

      fireEvent.click(buttons[0]);
      expect(mockPostMessage).toHaveBeenCalledWith({
        type: 'sidebar:importCliOrg',
        payload: { username: 'scratch@acme.test' },
      });
      expect(screen.getByTestId('sidepanel-first-org-fill')).toHaveAttribute(
        'aria-disabled',
        'true',
      );
    });

    it('offers a scratch org before a Developer Edition written since', () => {
      render(<SidePanel />);
      deliverOrgs([]);
      fromExtension({ type: 'sidebar:newCliOrgs', payload: { orgs: [DEVELOPER, SCRATCH] } });

      fireEvent.click(screen.getByTestId('sidepanel-first-org-fill'));
      expect(mockPostMessage).toHaveBeenCalledWith({
        type: 'sidebar:importCliOrg',
        payload: { username: 'scratch@acme.test' },
      });
    });

    it("keeps today's card when the CLI holds no org to fill: only sandboxes or production orgs", () => {
      render(<SidePanel />);
      deliverOrgs([]);
      fromExtension({ type: 'sidebar:cliOrgs', payload: { count: 2 } });
      fromExtension({ type: 'sidebar:newCliOrgs', payload: { orgs: [] } });

      expect(screen.queryByTestId('sidepanel-first-org-fill')).toBeNull();
      const buttons = screen.getByTestId('sidepanel-first-org').querySelectorAll('button');
      expect(buttons[0]).toHaveAttribute('data-testid', 'sidepanel-first-org-import');
    });

    it('says why the import failed on the card, and the click tries again', () => {
      render(<SidePanel />);
      deliverOrgs([]);
      fromExtension({ type: 'sidebar:newCliOrgs', payload: { orgs: [SCRATCH] } });
      fireEvent.click(screen.getByTestId('sidepanel-first-org-fill'));

      fromExtension({
        type: 'sidebar:cliOrgImported',
        payload: { username: 'scratch@acme.test', error: 'no access token' },
      });

      expect(screen.getByTestId('sidepanel-first-org-fill-failed')).toHaveTextContent(
        'sidePanel.newCliOrg.failed',
      );
      expect(screen.getByTestId('sidepanel-first-org-fill')).toBeEnabled();
    });

    it('still says an org imported from the card was not filled, once the line takes its place', () => {
      render(<SidePanel />);
      deliverOrgs([]);
      fromExtension({ type: 'sidebar:newCliOrgs', payload: { orgs: [SCRATCH] } });
      fireEvent.click(screen.getByTestId('sidepanel-first-org-fill'));

      // The extension tells the org list first, then how the import ended.
      deliverOrgs([{ ...mockOrg, id: 'org-new', orgType: 'Production' }], 'org-new');
      fromExtension({
        type: 'sidebar:cliOrgImported',
        payload: { username: 'scratch@acme.test', orgId: 'org-new', filling: false },
      });

      expect(screen.queryByTestId('sidepanel-first-org')).toBeNull();
      expect(screen.getByTestId('sidepanel-new-cli-org-not-filled')).toHaveTextContent(
        'sidePanel.newCliOrg.notFilled',
      );
    });
  });

  describe('with no org registered', () => {
    it('leads with a card to connect the first org, in place of the hero', () => {
      render(<SidePanel />);
      deliverOrgs([]);

      expect(screen.getByTestId('sidepanel-first-org')).toBeInTheDocument();
      expect(screen.queryByTestId('sidepanel-forge')).toBeNull();
      // A second org means nothing before the first.
      expect(screen.queryByTestId('sidepanel-needs-second-org')).toBeNull();
    });

    it('offers the orgs the CLI holds first, and opens Organizations on their import', () => {
      render(<SidePanel />);
      deliverOrgs([]);
      fromExtension({ type: 'sidebar:cliOrgs', payload: { count: 4 } });

      const card = screen.getByTestId('sidepanel-first-org');
      const buttons = card.querySelectorAll('button');
      expect(buttons[0]).toHaveAttribute('data-testid', 'sidepanel-first-org-import');
      expect(buttons[0]).toHaveTextContent('sidePanel.firstOrg.importCount');

      fireEvent.click(screen.getByTestId('sidepanel-first-org-import'));
      expect(mockPostMessage).toHaveBeenCalledWith({
        type: 'sidebar:navigate',
        payload: { route: 'orgs', intent: { orgAction: 'import-cli' } },
      });
    });

    it('leads with the browser sign-in when the CLI holds no org', () => {
      render(<SidePanel />);
      deliverOrgs([]);
      fromExtension({ type: 'sidebar:cliOrgs', payload: { count: 0 } });

      const buttons = screen.getByTestId('sidepanel-first-org').querySelectorAll('button');
      expect(buttons[0]).toHaveAttribute('data-testid', 'sidepanel-first-org-login');
      fireEvent.click(buttons[0]);
      expect(mockPostMessage).toHaveBeenCalledWith({
        type: 'sidebar:navigate',
        payload: { route: 'orgs', intent: { orgAction: 'login-web' } },
      });
    });

    it('says a free Developer Edition exists to someone whose CLI holds no org, and no longer once one is registered', () => {
      render(<SidePanel />);
      deliverOrgs([]);
      fromExtension({ type: 'sidebar:cliOrgs', payload: { count: 0 } });
      const link = within(screen.getByTestId('sidepanel-first-org-free')).getByRole('link');
      expect(link).toHaveAttribute('href', 'https://developer.salesforce.com/signup');

      deliverOrgs([mockOrg], 'org-1');
      expect(screen.queryByTestId('sidepanel-first-org-free')).toBeNull();
    });

    it('asks "No org yet?" of nobody whose CLI holds orgs, nor before the CLI has been read', () => {
      render(<SidePanel />);
      deliverOrgs([]);
      expect(screen.queryByTestId('sidepanel-first-org-free')).toBeNull();

      fromExtension({ type: 'sidebar:cliOrgs', payload: { count: 4 } });
      expect(screen.getByTestId('sidepanel-first-org-import')).toBeInTheDocument();
      expect(screen.queryByTestId('sidepanel-first-org-free')).toBeNull();
    });

    it('is not shown while orgs are registered, even when none is connected', () => {
      render(<SidePanel />);
      deliverOrgs([{ ...mockOrg, status: 'expired' }]);
      expect(screen.queryByTestId('sidepanel-first-org')).toBeNull();
    });
  });

  it('lists the modules in five groups named by what they are for, in a fixed order', () => {
    render(<SidePanel />);
    deliverOrgs([mockOrg, qaSandbox]);

    const groups = within(screen.getByTestId('sidepanel-modules')).getAllByRole('group');
    expect(groups.map((group) => group.getAttribute('data-testid'))).toEqual([
      'sidepanel-group-fill',
      'sidepanel-group-copy',
      'sidepanel-group-protect',
      'sidepanel-group-watch',
      'sidepanel-group-automate',
    ]);
    expect(groups.map((group) => routesIn(group))).toEqual([
      ['seed', 'frozen'],
      ['forge', 'sync', 'autopilot', 'migration'],
      ['recovery', 'checkpoint', 'dataops'],
      ['monitor', 'compare', 'reports'],
      ['automation', 'ai'],
    ]);
    // Each group is named by its heading, which a screen reader reads with it.
    for (const group of groups) {
      const id = (group.getAttribute('data-testid') ?? '').replace('sidepanel-group-', '');
      expect(group).toHaveAccessibleName(`sidePanel.group.${id}`);
    }
  });

  it('folds no module away: Masking and Compare, needed after a refresh, are listed with the others', () => {
    render(<SidePanel />);
    expect(screen.queryByTestId('sidepanel-advanced-toggle')).toBeNull();
    expect(screen.queryByTestId('sidepanel-advanced')).toBeNull();
    for (const route of ['compare', 'dataops', 'automation', 'migration', 'ai', 'reports']) {
      expect(screen.getByTestId(`sidepanel-nav-${route}`)).toBeInTheDocument();
    }
  });

  it('never lists Grappe, whose page is retired', () => {
    // The extension says nothing of the Grappe setting since: the launcher
    // has no word of it to read.
    render(<SidePanel />);
    expect(screen.getByTestId('sidepanel-nav-reports')).toBeInTheDocument();
    expect(screen.queryByTestId('sidepanel-nav-grappe')).toBeNull();
  });

  it('draws no empty Favorites list for a star left on the retired Grappe page', () => {
    // 1.82 let Grappe be starred; its page is gone, and the star is kept with
    // the others in the webview's state.
    useFavoritesStore.setState({ favorites: ['grappe'] });
    render(<SidePanel />);
    expect(screen.queryByTestId('sidepanel-favorites')).toBeNull();
  });

  it('lists Back into service once a sandbox is registered, the only kind of org a refresh happens to', () => {
    render(<SidePanel />);
    deliverOrgs([{ ...mockOrg, orgType: 'Developer' }]);
    expect(screen.queryByTestId('sidepanel-nav-recovery')).toBeNull();

    deliverOrgs([{ ...mockOrg, orgType: 'Developer' }, qaSandbox]);
    fireEvent.click(screen.getByTestId('sidepanel-nav-recovery'));
    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'sidebar:navigate',
      payload: { route: 'recovery' },
    });
  });

  it('says in each row’s title what its module does', () => {
    useFavoritesStore.setState({ favorites: ['sync'] });
    render(<SidePanel />);
    deliverOrgs([mockOrg, qaSandbox]);

    const rows = within(screen.getByTestId('sidepanel-modules')).getAllByTestId(/^sidepanel-nav-/);
    expect(rows).toHaveLength(14);
    for (const row of rows) {
      const id = (row.getAttribute('data-testid') ?? '').replace('sidepanel-nav-', '');
      expect(row).toHaveAttribute('title', `moduleSummary.${id}`);
    }
    expect(screen.getByTestId('sidepanel-fav-sync')).toHaveAttribute('title', 'moduleSummary.sync');
  });

  it('says under Copy between orgs that a second org is needed, while fewer than two are connected', () => {
    render(<SidePanel />);
    deliverOrgs([mockOrg, { ...qaSandbox, status: 'expired' }]);

    const needs = screen.getByTestId('sidepanel-needs-second-org');
    expect(screen.getByTestId('sidepanel-group-copy')).toContainElement(needs);
    expect(needs).toHaveTextContent('sidePanel.needsSecondOrg');
    fireEvent.click(needs);
    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'sidebar:navigate',
      payload: { route: 'orgs' },
    });

    deliverOrgs([mockOrg, qaSandbox]);
    expect(screen.queryByTestId('sidepanel-needs-second-org')).toBeNull();
  });

  it("names under Fill an org Seed's test data for an Agentforce agent, and opens Seed on it", () => {
    render(<SidePanel />);
    deliverOrgs([mockOrg]);

    const row = screen.getByTestId('sidepanel-agentforce-test-data');
    expect(screen.getByTestId('sidepanel-group-fill')).toContainElement(row);
    expect(row).toHaveTextContent('sidePanel.agentforceTestData');
    fireEvent.click(row);
    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'sidebar:navigate',
      payload: { route: 'seed', intent: { seedSection: 'scenario' } },
    });
    // No module of its own: no star, no favourite.
    expect(screen.queryByTestId('sidepanel-star-agentforce-test-data')).toBeNull();
  });

  it('opens under Automate how an AI agent reaches SandForge, folded until asked', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    render(<SidePanel />);
    deliverOrgs([mockOrg]);

    const toggle = screen.getByTestId('sidepanel-agent-toggle');
    expect(screen.getByTestId('sidepanel-group-automate')).toContainElement(toggle);
    expect(toggle).toHaveTextContent('sidePanel.agent.title');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).not.toHaveAttribute('aria-controls');
    expect(screen.queryByTestId('sidepanel-agent-setup')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const setup = screen.getByTestId('sidepanel-agent-setup');
    expect(toggle.getAttribute('aria-controls')).toBe(setup.parentElement?.id);
    expect(screen.getByTestId('sidepanel-agent-setup-line')).toHaveTextContent(
      'claude mcp add sandforge -- npx -y sandforge mcp',
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId('sidepanel-agent-setup-copy-line'));
    });
    expect(writeText).toHaveBeenCalledWith('claude mcp add sandforge -- npx -y sandforge mcp');
    // Nothing reaches the extension: the copy is the page's own.
    expect(mockPostMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'sidebar:navigate' }),
    );

    fireEvent.click(toggle);
    expect(screen.queryByTestId('sidepanel-agent-setup')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('puts the three tools in one bar: Organizations, Settings, Help', () => {
    render(<SidePanel />);
    const tools = screen.getByTestId('sidepanel-tools');
    expect(routesIn(tools)).toEqual(['orgs', 'settings', 'help']);
    // Side by side, each its icon over its name: a bar, not three more rows.
    expect(tools.className).toMatch(/\bflex-wrap\b/);
    for (const route of ['orgs', 'settings', 'help']) {
      expect(screen.getByTestId(`sidepanel-nav-${route}`).className).toMatch(/\bflex-col\b/);
    }
    // Last, under the modules.
    expect(
      screen.getByTestId('sidepanel-modules').compareDocumentPosition(tools) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('opens Home from a button named Home beside the mark', () => {
    // "Open Full UI" promised a fuller launcher, and opened Home.
    render(<SidePanel />);
    const home = screen.getByTestId('sidepanel-open-full');
    expect(home).toHaveTextContent('nav.home');
    expect(screen.getByTestId('sidepanel-brand')).toContainElement(home);
  });

  it('posts sidebar:navigate on module click', () => {
    render(<SidePanel />);
    fireEvent.click(screen.getByTestId('sidepanel-nav-monitor'));
    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'sidebar:navigate',
      payload: { route: 'monitor' },
    });
  });

  it('posts sidebar:openFull on a click on Home', () => {
    render(<SidePanel />);
    fireEvent.click(screen.getByTestId('sidepanel-open-full'));
    expect(mockPostMessage).toHaveBeenCalledWith({ type: 'sidebar:openFull' });
  });

  it('requests orgs and settings on mount', () => {
    render(<SidePanel />);
    expect(mockPostMessage).toHaveBeenCalledWith({ type: 'sidebar:requestOrgs' });
    expect(mockPostMessage).toHaveBeenCalledWith({ type: 'sidebar:requestSettings' });
  });

  it('syncs the UI language when a settings:response message arrives', () => {
    render(<SidePanel />);
    fireEvent(
      window,
      new MessageEvent('message', {
        data: {
          type: 'settings:response',
          payload: { settings: { settings: { language: 'fr' } } },
        },
      }),
    );
    expect(mockSyncLanguage).toHaveBeenCalledWith({ settings: { language: 'fr' } });
  });

  it('adopts org:selected broadcasts into the org store', () => {
    useOrgStore.setState({ orgs: [mockOrg], selectedOrgId: null });
    render(<SidePanel />);
    fireEvent(
      window,
      new MessageEvent('message', {
        data: { type: 'org:selected', payload: { orgId: 'org-1' } },
      }),
    );
    expect(useOrgStore.getState().selectedOrgId).toBe('org-1');
  });

  it('posts sidebar:openOrgInBrowser from the dropdown globe icon without selecting the org', () => {
    useOrgStore.setState({ orgs: [mockOrg], selectedOrgId: null });
    render(<SidePanel />);
    fireEvent.click(screen.getByTestId('sidepanel-org'));
    fireEvent.click(screen.getByTestId('sidepanel-org-open-org-1'));
    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'sidebar:openOrgInBrowser',
      payload: { orgId: 'org-1' },
    });
    // The icon must not trigger org selection
    expect(mockPostMessage).not.toHaveBeenCalledWith({
      type: 'sidebar:selectOrg',
      payload: { orgId: 'org-1' },
    });
    expect(useOrgStore.getState().selectedOrgId).toBeNull();
  });

  it('renders last operation when ops exist', () => {
    useRecentOpsStore.setState({
      ops: [
        {
          id: 'op-1',
          type: 'forge',
          label: 'Clone Accounts',
          status: 'success',
          timestamp: Date.now() - 120000,
        },
      ],
    });
    render(<SidePanel />);
    // The module and how the run ended, in the panel's language: the label
    // the extension gave the run is English, and in the present tense.
    const lastOp = screen.getByTestId('sidepanel-last-op');
    expect(lastOp).toHaveTextContent('nav.forge');
    expect(lastOp).toHaveTextContent('home.opStatus.success');
    expect(lastOp).not.toHaveTextContent('Clone Accounts');
  });

  it('opens the page of the module that ran the last operation when it is clicked', () => {
    // A red Last Operation led nowhere: it was a plain block.
    useRecentOpsStore.setState({
      ops: [
        {
          id: 'op-1',
          type: 'sync',
          label: 'Sync Contacts',
          status: 'failed',
          timestamp: Date.now() - 60000,
        },
      ],
    });
    render(<SidePanel />);

    const lastOp = screen.getByTestId('sidepanel-last-op');
    expect(lastOp.tagName).toBe('BUTTON');
    mockPostMessage.mockClear();
    fireEvent.click(lastOp);
    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'sidebar:navigate',
      payload: { route: 'sync' },
    });
  });

  it('says the last operation happened at an unknown time when its time is not a number', () => {
    // Every sum on it was NaN: the panel read "NaN h ago".
    useRecentOpsStore.setState({
      ops: [
        {
          id: 'op-1',
          type: 'forge',
          label: 'Clone Accounts',
          status: 'success',
          timestamp: undefined as unknown as number,
        },
      ],
    });
    render(<SidePanel />);

    const lastOp = screen.getByTestId('sidepanel-last-op');
    expect(lastOp).toHaveTextContent('common.dateUnknown');
    expect(lastOp).not.toHaveTextContent('NaN');
  });

  it('shows a partial last operation with its own icon, not the success tick', () => {
    useRecentOpsStore.setState({
      ops: [
        {
          id: 'op-1',
          type: 'seed',
          label: 'Seed Accounts',
          status: 'partial',
          timestamp: Date.now() - 60000,
        },
      ],
    });
    render(<SidePanel />);
    const lastOp = screen.getByTestId('sidepanel-last-op');
    expect(lastOp.querySelector('[data-testid="op-status-partial"]')).not.toBeNull();
    expect(lastOp.querySelector('[data-testid="op-status-success"]')).toBeNull();
  });

  it('shows a cancelled last operation with its own icon, not the success tick', () => {
    useRecentOpsStore.setState({
      ops: [
        {
          id: 'op-1',
          type: 'forge',
          label: 'Discovering object graph',
          status: 'cancelled',
          timestamp: Date.now() - 60000,
        },
      ],
    });
    render(<SidePanel />);
    const lastOp = screen.getByTestId('sidepanel-last-op');
    expect(lastOp.querySelector('[data-testid="op-status-cancelled"]')).not.toBeNull();
    expect(lastOp.querySelector('[data-testid="op-status-success"]')).toBeNull();
  });

  it('renders running operation indicator when an op is running', () => {
    useRecentOpsStore.setState({
      ops: [
        {
          id: 'op-run',
          type: 'forge',
          label: 'Syncing Contacts',
          status: 'running',
          timestamp: Date.now(),
        },
      ],
    });
    render(<SidePanel />);
    const running = screen.getByTestId('sidepanel-running-op');
    expect(running).toHaveTextContent('nav.forge');
    expect(running).toHaveTextContent('home.opStatus.running');
    expect(screen.queryByTestId('sidepanel-last-op')).toBeNull();

    // It could not be clicked: the run in flight led nowhere.
    expect(running.tagName).toBe('BUTTON');
    fireEvent.click(running);
    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'sidebar:navigate',
      payload: { route: 'forge' },
    });
  });

  it('opens dropdown with new org option when clicking org badge with no orgs', () => {
    render(<SidePanel />);
    fireEvent.click(screen.getByTestId('sidepanel-org'));
    expect(screen.getByTestId('sidepanel-org-dropdown')).toBeInTheDocument();
    expect(screen.getByTestId('sidepanel-org-new')).toBeInTheDocument();
  });

  it('navigates to orgs when clicking new org option', () => {
    render(<SidePanel />);
    fireEvent.click(screen.getByTestId('sidepanel-org'));
    fireEvent.click(screen.getByTestId('sidepanel-org-new'));
    expect(mockPostMessage).toHaveBeenCalledWith({
      type: 'sidebar:navigate',
      payload: { route: 'orgs' },
    });
  });

  it('opens org dropdown when clicking org badge with connected orgs', () => {
    const org2: SalesforceOrg = {
      ...mockOrg,
      id: 'org-2',
      alias: 'QA Sandbox',
      username: 'qa@test.com',
    };
    useOrgStore.setState({ orgs: [mockOrg, org2], selectedOrgId: 'org-1' });
    render(<SidePanel />);
    fireEvent.click(screen.getByTestId('sidepanel-org'));
    expect(screen.getByTestId('sidepanel-org-dropdown')).toBeInTheDocument();
  });

  it('renders favorite modules section when favorites exist', () => {
    useFavoritesStore.setState({ favorites: ['monitor'] });
    render(<SidePanel />);
    expect(screen.getByTestId('sidepanel-favorites')).toBeInTheDocument();
    expect(screen.getByTestId('sidepanel-fav-monitor')).toBeInTheDocument();
  });

  it('toggles favorite on star click', () => {
    render(<SidePanel />);
    fireEvent.click(screen.getByTestId('sidepanel-star-monitor'));
    expect(useFavoritesStore.getState().favorites).toContain('monitor');
  });

  it('posts sidebar:navigate for seed, forge, checkpoint, sync and autopilot entries', () => {
    render(<SidePanel />);
    for (const route of ['seed', 'forge', 'checkpoint', 'sync', 'autopilot']) {
      fireEvent.click(screen.getByTestId(`sidepanel-nav-${route}`));
      expect(mockPostMessage).toHaveBeenCalledWith({
        type: 'sidebar:navigate',
        payload: { route },
      });
    }
  });

  // Org switcher sorts connected first
  it('sorts connected orgs before disconnected in dropdown', () => {
    const disconnectedOrg: SalesforceOrg = {
      ...mockOrg,
      id: 'org-expired',
      alias: 'AAA-Expired',
      username: 'expired@test.com',
      status: 'expired',
    };
    const connectedOrg2: SalesforceOrg = {
      ...mockOrg,
      id: 'org-2',
      alias: 'ZZZ-Connected',
      username: 'connected2@test.com',
      status: 'connected',
    };
    useOrgStore.setState({ orgs: [disconnectedOrg, connectedOrg2], selectedOrgId: null });
    render(<SidePanel />);
    fireEvent.click(screen.getByTestId('sidepanel-org'));
    const dropdown = screen.getByTestId('sidepanel-org-dropdown');
    const buttons = dropdown.querySelectorAll('button[data-testid^="sidepanel-org-option"]');
    // Connected org should be first despite being alphabetically last
    expect(buttons[0]?.getAttribute('data-testid')).toBe('sidepanel-org-option-org-2');
    expect(buttons[1]?.getAttribute('data-testid')).toBe('sidepanel-org-option-org-expired');
  });

  // Status dot reflects selected org status
  it('shows red status dot when selected org is expired', () => {
    const expiredOrg: SalesforceOrg = {
      ...mockOrg,
      id: 'org-exp',
      status: 'expired',
    };
    useOrgStore.setState({ orgs: [expiredOrg], selectedOrgId: 'org-exp' });
    render(<SidePanel />);
    const orgButton = screen.getByTestId('sidepanel-org');
    const dot = orgButton.querySelector('span.rounded-full');
    // Should have red indicator classes, not green
    // The severity token, not a raw palette hue: the hardcoded one did not
    // follow a light theme and the design system has a scale for this.
    expect(dot?.className).toContain('bg-status-error');
    expect(dot?.className).not.toContain('bg-status-success');
  });

  // Favorite stars always visible
  it('renders favorite stars with visible opacity (not hidden)', () => {
    render(<SidePanel />);
    const starBtn = screen.getByTestId('sidepanel-star-monitor');
    // Should NOT have opacity-0 (hidden)
    expect(starBtn.className).not.toContain('opacity-0');
  });

  it('draws an unstarred favorite star in the description colour, never the disabled one', () => {
    render(<SidePanel />);
    const starBtn = screen.getByTestId('sidepanel-star-monitor');
    // The disabled foreground reads 2.1:1 on light themes: it is for disabled controls only.
    expect(starBtn.className).toContain('text-text-secondary');
    expect(starBtn.className).not.toContain('text-text-muted');
    expect(starBtn.className).not.toMatch(/(^|\s)opacity-(0|[1-9]0)(\s|$)/);
  });

  describe('compact mode on a short viewport', () => {
    const REAL_INNER_HEIGHT = window.innerHeight;

    function setViewportHeight(height: number): void {
      Object.defineProperty(window, 'innerHeight', {
        value: height,
        configurable: true,
        writable: true,
      });
    }

    afterEach(() => {
      setViewportHeight(REAL_INNER_HEIGHT);
    });

    it('draws the tall Forge hero in a panel with room for it', () => {
      setViewportHeight(800);
      render(<SidePanel />);
      deliverOrgs([mockOrg, qaSandbox]);

      expect(screen.getByTestId('sidepanel-forge')).toBeInTheDocument();
      expect(screen.queryByTestId('sidepanel-forge-compact')).not.toBeInTheDocument();
    });

    it('swaps in the one-line Forge button on a short panel', () => {
      // A docked sidebar in a split editor is this short, and the tall hero
      // pushed the module list below the fold.
      setViewportHeight(600);
      render(<SidePanel />);
      deliverOrgs([mockOrg, qaSandbox]);

      expect(screen.getByTestId('sidepanel-forge-compact')).toBeInTheDocument();
      expect(screen.queryByTestId('sidepanel-forge')).not.toBeInTheDocument();
    });

    it('switches to compact when the panel is dragged shorter', () => {
      setViewportHeight(800);
      render(<SidePanel />);
      deliverOrgs([mockOrg, qaSandbox]);
      expect(screen.getByTestId('sidepanel-forge')).toBeInTheDocument();

      setViewportHeight(600);
      fireEvent(window, new Event('resize'));

      expect(screen.getByTestId('sidepanel-forge-compact')).toBeInTheDocument();
      expect(screen.queryByTestId('sidepanel-forge')).not.toBeInTheDocument();
    });

    it('keeps the one-org Seed hero, in its compact row, on a short panel', () => {
      setViewportHeight(600);
      render(<SidePanel />);
      deliverOrgs([mockOrg]);

      expect(screen.getByTestId('sidepanel-seed-hero-compact')).toBeInTheDocument();
      expect(screen.queryByTestId('sidepanel-seed-hero')).not.toBeInTheDocument();
    });

    it('says the checkpoint to take, and the line that rewinds, in their short forms on a short panel', () => {
      setViewportHeight(600);
      render(<SidePanel />);
      deliverOrgs([mockOrg], 'org-1');
      const seeded = {
        id: 'e-seed',
        action: 'seed_execute',
        module: 'seed',
        outcome: 'success',
        timestamp: new Date(Date.now() - 600_000).toISOString(),
      };
      fromExtension({ type: 'sidebar:lastRun', payload: { orgId: 'org-1', run: seeded } });
      fromExtension({ type: 'sidebar:lastCheckpoint', payload: { orgId: 'org-1' } });

      const take = screen.getByTestId('sidepanel-take-checkpoint-hero-compact');
      expect(take).toHaveTextContent('home.checkpoint.take');
      expect(screen.queryByTestId('sidepanel-take-checkpoint-hero')).not.toBeInTheDocument();

      fromExtension({
        type: 'sidebar:lastCheckpoint',
        payload: {
          orgId: 'org-1',
          checkpoint: {
            checkpointId: `ck-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}-a1b2`,
            name: 'After',
            takenAt: new Date().toISOString(),
          },
        },
      });
      expect(screen.getByTestId('sidepanel-rewind-hero-compact')).toBeInTheDocument();
      expect(screen.queryByTestId('sidepanel-rewind-hero')).not.toBeInTheDocument();
    });

    it('says a copy of production connected alone on one line on a short panel', () => {
      setViewportHeight(600);
      render(<SidePanel />);
      deliverOrgs([{ ...mockOrg, staging: true }]);

      expect(screen.getByTestId('sidepanel-copy-hero-compact')).toHaveTextContent('nav.recovery');
      expect(screen.queryByTestId('sidepanel-copy-hero')).not.toBeInTheDocument();
    });

    it('says the way back into service on one line on a short panel, and opens the page', () => {
      setViewportHeight(600);
      render(<SidePanel />);
      deliverOrgs([mockOrg, qaSandbox], 'org-2');
      fromExtension({
        type: 'sidebar:afterRefresh',
        payload: [
          {
            orgId: 'org-2',
            alias: 'QASandbox',
            detectedAt: new Date().toISOString(),
            done: 3,
            total: 9,
          },
        ],
      });

      const compact = screen.getByTestId('sidepanel-after-refresh-hero-compact');
      expect(compact).toHaveTextContent('sidePanel.afterRefresh.compact');
      expect(screen.queryByTestId('sidepanel-after-refresh-hero')).not.toBeInTheDocument();
      fireEvent.click(compact);
      expect(mockPostMessage).toHaveBeenCalledWith({
        type: 'sidebar:navigate',
        payload: { route: 'recovery' },
      });
    });
  });

  // No version badge in header
  it('does not render version badge in branding header', () => {
    render(<SidePanel />);
    const root = screen.getByTestId('sidepanel-root');
    // v1.0 text should not appear in the branding area
    const brandingArea = root.querySelector('.border-b');
    expect(brandingArea?.textContent).not.toContain('v1.0');
  });
});
