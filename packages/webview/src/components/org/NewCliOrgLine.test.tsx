import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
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

import { NewCliOrgLine, cliOrgImportedOf, newCliOrgsOf } from './NewCliOrgLine';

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
    const { rerender } = render(<NewCliOrgLine shown />);
    expect(screen.queryByTestId('sidepanel-new-cli-org')).toBeNull();

    rerender(<NewCliOrgLine shown={false} />);
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH] });
    expect(screen.queryByTestId('sidepanel-new-cli-org')).toBeNull();
  });

  it('names the newest org told, with what it is taken for, and imports nothing on its own', () => {
    render(<NewCliOrgLine shown />);
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH, OLDER] });

    const line = screen.getByTestId('sidepanel-new-cli-org');
    expect(line).toHaveTextContent('New in your CLI');
    expect(screen.getByTestId('sidepanel-new-cli-org-name')).toHaveTextContent('feature-x');
    expect(line).toHaveTextContent('SCRATCH');
    expect(screen.getByTestId('sidepanel-new-cli-org-import')).toHaveTextContent('Import and fill');
    expect(webview.posted).toEqual([]);
  });

  it('imports the org on the click, and holds the button while it runs', () => {
    render(<NewCliOrgLine shown />);
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH] });

    fireEvent.click(screen.getByTestId('sidepanel-new-cli-org-import'));

    expect(webview.posted).toEqual([
      { type: 'sidebar:importCliOrg', payload: { username: 'scratch@acme.test' } },
    ]);
    const button = screen.getByTestId('sidepanel-new-cli-org-import');
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('Importing feature-x…');
    expect(screen.queryByTestId('sidepanel-new-cli-org-not-now')).toBeNull();
  });

  it('lets the line go once the org is imported and Seed opens on it, the org selected', () => {
    render(<NewCliOrgLine shown />);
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
    render(<NewCliOrgLine shown />);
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
    render(<NewCliOrgLine shown />);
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

  it('hides an org on Not now for good, and names the next one', () => {
    const { unmount } = render(<NewCliOrgLine shown />);
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH, OLDER] });

    fireEvent.click(screen.getByRole('button', { name: 'Not now: hide feature-x' }));

    expect(screen.getByTestId('sidepanel-new-cli-org-name')).toHaveTextContent(
      '00Dxx0000000002EAA',
    );
    expect(webview.posted).toEqual([]);
    // The view is recreated at every reveal: the choice is kept.
    unmount();
    render(<NewCliOrgLine shown />);
    fromExtension('sidebar:newCliOrgs', { orgs: [FRESH] });
    expect(screen.queryByTestId('sidepanel-new-cli-org')).toBeNull();
  });
});

describe('newCliOrgsOf', () => {
  it('reads the orgs the extension tells', () => {
    expect(newCliOrgsOf({ orgs: [FRESH, OLDER] })).toEqual([FRESH, OLDER]);
  });

  it.each([
    ['no list', {}],
    ['an org taken for production', { orgs: [{ ...FRESH, presumed: 'production' }] }],
    ['a sandbox', { orgs: [{ ...FRESH, presumed: 'sandbox' }] }],
    ['an org with no user', { orgs: [{ ...FRESH, username: '' }] }],
    ['an org with no name', { orgs: [{ ...FRESH, name: 7 }] }],
  ])('reads nothing of %s', (_what, payload) => {
    expect(newCliOrgsOf(payload)).toBeUndefined();
  });
});

describe('cliOrgImportedOf', () => {
  it('reads how an import ended, and nothing of what is no answer', () => {
    expect(cliOrgImportedOf({ username: 'a@b.test', orgId: 'o', filling: true })).toEqual({
      username: 'a@b.test',
      orgId: 'o',
      filling: true,
    });
    expect(cliOrgImportedOf({ username: 'a@b.test', notNew: true })).toEqual({
      username: 'a@b.test',
      notNew: true,
    });
    expect(cliOrgImportedOf({ orgId: 'o' })).toBeUndefined();
    expect(cliOrgImportedOf(null)).toBeUndefined();
  });
});
