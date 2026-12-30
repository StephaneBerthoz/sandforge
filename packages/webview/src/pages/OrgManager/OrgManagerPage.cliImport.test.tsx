/**
 * An import from the Salesforce CLI, on the real bridge: the page asks, and
 * the host's answers come back when the test sends them, as the extension
 * sends them. An import brought in every org of the CLI at one click,
 * production orgs included; a CLI that holds more than one org is answered
 * with the list to tick, and only the orgs ticked are imported.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import type { BaseMessage, CliOrgChoice, SalesforceOrg } from '@sandforge/shared';
import { OrgSafetyTier } from '@sandforge/shared';
import { useAppStore } from '../../stores/useAppStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { fakeHost } from '../Checkpoint/testing/checkpointFixtures';
import type { FakeHost } from '../Checkpoint/testing/checkpointFixtures';

const host = vi.hoisted(() => ({ current: null as null | FakeHost }));

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.current?.api,
  getVscodeApi: () => host.current?.api,
}));

import { OrgManagerPage } from './OrgManagerPage';

const SCRATCH: CliOrgChoice = {
  username: 'scratch@acme.test',
  alias: 'feature-x',
  host: 'fresh-dev-ed.scratch.my.salesforce.com',
  presumed: 'scratch',
  registered: false,
};
const PRODUCTION: CliOrgChoice = {
  username: 'admin@client.test',
  alias: 'client-prod',
  host: 'client.my.salesforce.com',
  presumed: 'production',
  registered: false,
};
const DEVELOPER: CliOrgChoice = {
  username: 'dev@acme.test',
  host: 'acme-dev-ed.develop.my.salesforce.com',
  presumed: 'developer',
  registered: false,
};

/** The payloads of the imports the page asked for, in order. */
function imports(): Array<Record<string, unknown>> {
  return (host.current?.sent('org:connect') ?? []).map(
    (message) => (message as BaseMessage & { payload: Record<string, unknown> }).payload,
  );
}

/** The host's answer to the last import: the CLI's orgs, to choose from. */
function hostListsTheCli(orgs: CliOrgChoice[], correlationId?: string): void {
  act(() => {
    if (correlationId === undefined) host.current?.answer('org:connect', 'org:cli-orgs', { orgs });
    else {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'host-list',
            type: 'org:cli-orgs',
            timestamp: 0,
            payload: { orgs },
            correlationId,
          },
        }),
      );
    }
  });
}

describe('an import from a CLI that holds more than one org', () => {
  beforeEach(() => {
    host.current = fakeHost();
    useAppStore.setState({ currentRoute: 'orgs', navigationIntent: null });
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
  });
  afterEach(() => {
    cleanup();
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
  });

  it('lists the orgs the host names, production unticked, and imports only those ticked', () => {
    render(<OrgManagerPage />);

    fireEvent.click(screen.getByTestId('org-auth-sfdx_import'));
    expect(imports()).toEqual([expect.objectContaining({ authMethod: 'sfdx_import' })]);
    expect(imports()[0]).not.toHaveProperty('usernames');
    // Nothing to tick before the host has listed the CLI.
    expect(screen.queryByTestId('cli-org-picker')).toBeNull();

    hostListsTheCli([SCRATCH, PRODUCTION, DEVELOPER]);

    expect(screen.getByTestId('cli-org-picker')).toBeInTheDocument();
    expect(screen.getByTestId(`cli-org-option-${PRODUCTION.username}`)).not.toBeChecked();
    expect(screen.getByTestId(`cli-org-option-${SCRATCH.username}`)).toBeChecked();
    // The request has ended: the buttons are no longer held.
    expect(screen.getByTestId('org-auth-sfdx_import')).toBeEnabled();
    expect(imports()).toHaveLength(1);

    fireEvent.click(screen.getByTestId(`cli-org-option-${DEVELOPER.username}`));
    fireEvent.click(screen.getByTestId('cli-org-picker-import'));

    expect(imports()).toHaveLength(2);
    expect(imports()[1]).toMatchObject({
      authMethod: 'sfdx_import',
      usernames: [SCRATCH.username],
    });
    expect(screen.queryByTestId('cli-org-picker')).toBeNull();
  });

  it('keeps the keyboard on the page’s title while the CLI answers, then puts it on its list, then on why an import failed', () => {
    // Import took the disabled attribute as it was pressed, and the list went
    // with its own Import: the focus fell to the page both times.
    render(<OrgManagerPage />);
    const title = screen.getByRole('heading', { level: 1 });
    pressFromTheKeyboard(screen.getByTestId('org-auth-sfdx_import'));
    expect(document.activeElement).toBe(title);
    hostListsTheCli([SCRATCH, PRODUCTION]);
    expect(keyboardOn()).toBe('cli-org-picker-title');
    pressFromTheKeyboard(screen.getByTestId('cli-org-picker-import'));
    expect(document.activeElement).toBe(title);
    act(() =>
      host.current?.answer('org:connect', 'org:error', {
        message: 'the org did not answer',
        code: 'CONNECT_FAILED',
        retryable: false,
      }),
    );
    expect(keyboardOn()).toBe('org-connect-error');
  });

  it('opens no list on an answer to another request', () => {
    render(<OrgManagerPage />);
    fireEvent.click(screen.getByTestId('org-auth-sfdx_import'));

    hostListsTheCli([SCRATCH, PRODUCTION], 'someone-else');

    expect(screen.queryByTestId('cli-org-picker')).toBeNull();
  });

  it('imports nothing on Cancel, and gives the focus back to the import button', () => {
    render(<OrgManagerPage />);
    fireEvent.click(screen.getByTestId('org-auth-sfdx_import'));
    hostListsTheCli([SCRATCH, PRODUCTION]);

    fireEvent.click(screen.getByTestId('cli-org-picker-cancel'));

    expect(screen.queryByTestId('cli-org-picker')).toBeNull();
    expect(imports()).toHaveLength(1);
    expect(document.activeElement).toBe(screen.getByTestId('org-auth-sfdx_import'));
  });

  it('starts the list the launcher opened Organizations for', () => {
    useAppStore.setState({
      navigationIntent: { route: 'orgs', orgAction: 'import-cli' },
    });
    render(<OrgManagerPage />);

    expect(imports()).toEqual([expect.objectContaining({ authMethod: 'sfdx_import' })]);
    hostListsTheCli([SCRATCH, PRODUCTION]);
    expect(screen.getByTestId('cli-org-picker')).toBeInTheDocument();
  });
});

describe('Reconnect of an org imported from the CLI', () => {
  const EXPIRED: SalesforceOrg = {
    id: 'org-1',
    alias: 'feature-x',
    username: 'scratch@acme.test',
    instanceUrl: 'https://fresh-dev-ed.scratch.my.salesforce.com',
    orgId: '00Dxx0000001gEQ',
    orgType: 'Scratch',
    authMethod: 'sfdx_import',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#10B981', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '62.0', edition: 'Developer Edition' },
    status: 'expired',
    lastConnected: '2026-12-01T00:00:00Z',
    tags: [],
  };

  beforeEach(() => {
    host.current = fakeHost();
    useAppStore.setState({ currentRoute: 'orgs', navigationIntent: null });
    useOrgStore.setState({ orgs: [EXPIRED], selectedOrgId: null });
  });
  afterEach(() => {
    cleanup();
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
  });

  it('imports that org alone, by its user, and no other org of the CLI', () => {
    render(<OrgManagerPage />);

    fireEvent.click(screen.getByTestId(`org-reconnect-${EXPIRED.id}`));

    expect(imports()).toEqual([
      expect.objectContaining({ authMethod: 'sfdx_import', usernames: ['scratch@acme.test'] }),
    ]);
  });
});
