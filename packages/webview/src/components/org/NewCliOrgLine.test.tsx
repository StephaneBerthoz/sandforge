import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { useOrgStore } from '../../stores/useOrgStore';

/** The launcher's webview: what it posted, and the state it keeps. */
const webview = vi.hoisted(() => ({
  posted: [] as unknown[],
  state: undefined as unknown,
}));

vi.mock('../../hooks/useVSCodeApi', () => {
  const api = {
    postMessage: (message: unknown) => webview.posted.push(message),
    getState: () => webview.state,
    setState: (state: unknown) => {
      webview.state = state;
    },
  };
  return { useVSCodeApi: () => api, getVscodeApi: () => api };
});

import { NewCliOrgLine } from './NewCliOrgLine';
import { useNewCliOrgImport } from './useNewCliOrgImport';

/** The line as the launcher draws it, with the import state it holds for the card and the line. */
function Line({ shown }: { shown: boolean }) {
  return <NewCliOrgLine shown={shown} cliImport={useNewCliOrgImport()} />;
}

/** A message from the extension, as the launcher receives it. */
function fromExtension(type: string, payload: unknown): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { type, payload } }));
  });
}

const FRESH = { username: 'scratch@acme.test', name: 'feature-x', presumed: 'scratch' };
const OLDER = { username: 'dev@acme.test', name: '00Dxx0000000002EAA', presumed: 'developer' };

describe('NewCliOrgLine', () => {
  beforeEach(() => {
    webview.posted = [];
    webview.state = undefined;
    useOrgStore.setState({ orgs: [], selectedOrgId: 'org-1' });
  });

  it('says nothing until the extension tells an org, and nothing while no org is registered', () => {
    const { rerender } = render(<Line shown />);
    expect(screen.queryByTestId('sidepanel-new-cli-org')).toBeNull();

    rerender(<Line shown={false} />);
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH] });
    expect(screen.queryByTestId('sidepanel-new-cli-org')).toBeNull();
  });

  it('names the newest org told, with what it is taken for, and imports nothing on its own', () => {
    render(<Line shown />);
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH, OLDER] });

    const line = screen.getByTestId('sidepanel-new-cli-org');
    expect(line).toHaveTextContent('New in your CLI');
    expect(screen.getByTestId('sidepanel-new-cli-org-name')).toHaveTextContent('feature-x');
    expect(line).toHaveTextContent('SCRATCH');
    expect(screen.getByTestId('sidepanel-new-cli-org-import')).toHaveTextContent('Import and fill');
    expect(webview.posted).toEqual([]);
  });

  it('imports the org on the click, and holds the button while it runs', () => {
    render(<Line shown />);
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH] });

    pressFromTheKeyboard(screen.getByTestId('sidepanel-new-cli-org-import'));
    const button = screen.getByTestId('sidepanel-new-cli-org-import');
    fireEvent.click(button);

    expect(webview.posted).toEqual([
      { type: 'sidebar:importCliOrg', payload: { username: 'scratch@acme.test' } },
    ]);
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(keyboardOn()).toBe('sidepanel-new-cli-org-import');
    expect(button).toHaveTextContent('Importing feature-x…');
    expect(screen.queryByTestId('sidepanel-new-cli-org-not-now')).toBeNull();
  });

  it('lets the line go once the org is imported and Seed opens on it, the org selected', () => {
    render(<Line shown />);
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH] });
    fireEvent.click(screen.getByTestId('sidepanel-new-cli-org-import'));

    fromExtension('sidebar:cliOrgImported', {
      username: 'scratch@acme.test',
      orgId: 'org-new',
      filling: true,
    });
    fromExtension('sidebar:newCliOrgs', { orgs: [] });

    expect(screen.queryByTestId('sidepanel-new-cli-org')).toBeNull();
    expect(useOrgStore.getState().selectedOrgId).toBe('org-new');
  });

  it('says an org that did not say it is a scratch org or a Developer Edition was imported and not filled', () => {
    render(<Line shown />);
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH] });
    fireEvent.click(screen.getByTestId('sidepanel-new-cli-org-import'));

    fromExtension('sidebar:cliOrgImported', {
      username: 'scratch@acme.test',
      orgId: 'org-new',
      filling: false,
    });
    fromExtension('sidebar:newCliOrgs', { orgs: [] });

    expect(screen.getByRole('status')).toHaveTextContent(
      'feature-x was imported and selected, not filled: only a scratch org or a Developer Edition is filled from here, and it did not say it is one.',
    );
    fireEvent.click(screen.getByTestId('sidepanel-new-cli-org-close'));
    expect(screen.queryByTestId('sidepanel-new-cli-org')).toBeNull();
  });

  it('says why an import failed', () => {
    render(<Line shown />);
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH] });
    fireEvent.click(screen.getByTestId('sidepanel-new-cli-org-import'));

    fromExtension('sidebar:cliOrgImported', {
      username: 'scratch@acme.test',
      error: 'the Salesforce CLI gave no access token',
    });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'feature-x was not imported: the Salesforce CLI gave no access token',
    );
    expect(useOrgStore.getState().selectedOrgId).toBe('org-1');
  });

  it('words why it failed by what came with it, in place of the English of the extension', () => {
    render(<Line shown />);
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH] });
    fireEvent.click(screen.getByTestId('sidepanel-new-cli-org-import'));

    fromExtension('sidebar:cliOrgImported', {
      username: 'scratch@acme.test',
      error: 'words of the extension',
      failure: { code: 'importRunning' },
    });

    expect(screen.getByRole('alert')).toHaveTextContent(
      'feature-x was not imported: another import started here is still running.',
    );
  });

  it('hides an org on Not now for good, and names the next one', () => {
    const { unmount } = render(<Line shown />);
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH, OLDER] });

    fireEvent.click(screen.getByRole('button', { name: 'Not now: hide feature-x' }));

    expect(screen.getByTestId('sidepanel-new-cli-org-name')).toHaveTextContent(
      '00Dxx0000000002EAA',
    );
    expect(webview.posted).toEqual([]);
    // The view is recreated at every reveal: the choice is kept.
    unmount();
    render(<Line shown />);
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH] });
    expect(screen.queryByTestId('sidepanel-new-cli-org')).toBeNull();
  });
});
