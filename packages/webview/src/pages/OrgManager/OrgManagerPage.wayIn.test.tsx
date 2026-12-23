import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { SalesforceOrg } from '@sandforge/shared';
import '../../i18n';
import { useAppStore } from '../../stores/useAppStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { OrgManagerPage } from './OrgManagerPage';

/**
 * The ways in, over the page's own bridge: only VS Code's messaging is stood
 * in for, so each answer is the one the host would send to the request asked.
 */

const postMessage = vi.fn();
const vscodeApi = { postMessage, getState: () => undefined, setState: () => undefined };
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => vscodeApi,
  getVscodeApi: () => vscodeApi,
}));

interface Posted {
  id: string;
  type: string;
  payload: Record<string, unknown>;
}

/** What the page asked the host of `type`, in order. */
function posted(type: string): Posted[] {
  return postMessage.mock.calls
    .map(([envelope]) => (envelope as { payload: Posted }).payload)
    .filter((message) => message.type === type);
}

/** Answer the last request of `type` the page sent. */
function answer(type: string, response: string, payload: Record<string, unknown>): void {
  const request = posted(type).at(-1);
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: 'host', type: response, timestamp: 0, correlationId: request?.id, payload },
      }),
    );
  });
}

const cliIs = (cli: 'found' | 'missing' | 'timedOut', orgCount = 1): void =>
  answer('org:cli-status', 'org:cli-status:response', {
    available: cli === 'found',
    cli,
    orgCount,
  });
const refuse = (code: string, message = code): void =>
  answer('org:connect', 'org:error', { message, code, retryable: false });
const click = (testId: string): void => {
  fireEvent.click(screen.getByTestId(testId));
};

/** What the address behind a link holds, field by field. */
const fieldsOf = async (testId: string): Promise<Record<string, string>> => {
  const link = await screen.findByTestId(testId);
  return Object.fromEntries(new URL(link.getAttribute('href') ?? '').searchParams.entries());
};

beforeAll(async () => {
  // The help and report links are fetched the first time a connection fails.
  await import('../../components/ui/RunReport');
});

beforeEach(() => {
  postMessage.mockClear();
  useOrgStore.setState({ orgs: [], selectedOrgId: null });
  useAppStore.setState({ navigationIntent: null, currentRoute: 'orgs' });
});

describe('a Salesforce CLI installed after the page opened', () => {
  it('is found by Check again, and the notice goes', () => {
    render(<OrgManagerPage />);
    cliIs('missing');

    click('org-cli-check-again');
    expect(posted('org:cli-status')).toHaveLength(2);
    cliIs('missing');
    expect(screen.getByTestId('org-cli-restart').textContent).toContain('Quit VS Code completely');

    click('org-cli-check-again');
    cliIs('found');
    expect(screen.queryByTestId('org-cli-missing')).toBeNull();
  });

  it('clears the connection it had stopped once a check finds it', () => {
    render(<OrgManagerPage />);
    cliIs('missing');
    click('org-auth-sfdx_import');
    refuse('SF_CLI_NOT_FOUND', 'Salesforce CLI (sf) not found on PATH.');

    // One notice, not a red error saying the same under it.
    expect(screen.getByTestId('org-cli-restart')).toBeDefined();
    expect(screen.queryByTestId('org-connect-error')).toBeNull();

    click('org-cli-check-again');
    cliIs('found');
    expect(screen.queryByTestId('org-cli-missing')).toBeNull();
  });

  it('says a slow CLI is slow when it stops a connection', () => {
    render(<OrgManagerPage />);
    cliIs('found');
    click('org-auth-sfdx_import');
    refuse('SF_CLI_TIMED_OUT');

    expect(screen.getByTestId('org-cli-missing').textContent).toContain('more than 30 seconds');
  });
});

describe('the report of a connection that failed', () => {
  // What the bridge says of an sf that ends well and prints nothing, on Windows.
  const PRINTED_NOTHING =
    'sf org list --json ended without an error and printed nothing, so there are no orgs to read. ' +
    'It ran 2.1 s and exited with code 0. This window runs ~\\AppData\\Roaming\\npm\\sf.cmd. ' +
    'It said: jane.doe@example.com';

  it('points at what to check, and opens the form with the facts and nothing of the message', async () => {
    render(<OrgManagerPage />);
    cliIs('found');
    click('org-auth-sfdx_import');
    refuse('SFDX_IMPORT_FAILED', PRINTED_NOTHING);

    const check = await screen.findByTestId('org-connect-help-check');
    expect(check.getAttribute('href')).toMatch(/docs\/faq\.md#cannot-connect-to-org$/);

    answer('report:context', 'report:context:response', {
      vscode: '1.106.0',
      os: 'Windows',
      sfcli: '@salesforce/cli/2.159.7 win32-x64 node-v24.22.3',
      sfInstalls: 2,
      proxy: false,
    });
    const fields = await fieldsOf('org-connect-help-link');
    expect(fields.title).toContain('SFDX_IMPORT_FAILED');
    expect(fields.sfcli).toBe('@salesforce/cli/2.159.7 win32-x64 node-v24.22.3');
    expect(fields.module).toBe('Orgs / connection');
    expect(fields.steps).toContain('Which button did you click? Import from Salesforce CLI');
    expect(fields.actual).toContain('Folders of the PATH that hold sf: 2');
    expect(fields.actual).toContain('The CLI printed nothing: yes');
    const said = Object.values(fields).join('\n');
    for (const word of ['AppData', 'jane', 'sf.cmd', 'It ran']) expect(said).not.toContain(word);
  });

  it('is not offered for a login URL the page refuses', async () => {
    render(<OrgManagerPage />);
    cliIs('found');
    click('org-auth-sfdx_import');
    refuse('INVALID_LOGIN_URL', 'Not a Salesforce login host.');
    await act(async () => undefined);
    expect(screen.getByTestId('org-connect-error')).toBeDefined();
    expect(screen.queryByTestId('org-connect-help')).toBeNull();
  });

  it('comes with a CLI that stays missing once it was asked again', async () => {
    render(<OrgManagerPage />);
    cliIs('missing');
    await act(async () => undefined);
    expect(screen.queryByTestId('org-cli-help')).toBeNull();

    click('org-cli-check-again');
    cliIs('missing');
    const fields = await fieldsOf('org-cli-help-link');
    expect(fields.title).toContain('SF_CLI_NOT_FOUND');
    expect(fields.steps).toMatch(/^1\. Which button did you click\?$/m);
  });

  it('is not offered to someone who has yet to install the CLI, at a click that needs it nor back from the install page', async () => {
    render(<OrgManagerPage />);
    cliIs('missing');
    click('org-auth-sfdx_import');
    refuse('SF_CLI_NOT_FOUND', 'Salesforce CLI (sf) not found on PATH.');
    await act(async () => undefined);
    expect(screen.getByTestId('org-cli-missing').textContent).toContain('install it');
    expect(screen.getByTestId('org-cli-install')).toBeDefined();
    expect(screen.queryByTestId('org-cli-help')).toBeNull();

    fireEvent.focus(window);
    cliIs('missing');
    await act(async () => undefined);
    expect(screen.getByTestId('org-cli-restart')).toBeDefined();
    expect(screen.queryByTestId('org-cli-help')).toBeNull();
  });

  it('comes at once with a CLI too slow for the connection it stopped', async () => {
    render(<OrgManagerPage />);
    cliIs('found');
    click('org-auth-sfdx_import');
    refuse('SF_CLI_TIMED_OUT');

    const fields = await fieldsOf('org-cli-help-link');
    expect(fields.title).toContain('SF_CLI_TIMED_OUT');
  });
});

describe('a browser sign-in that waits', () => {
  const start = (): void => {
    render(<OrgManagerPage />);
    cliIs('found');
    click('org-auth-oauth_web');
    fireEvent.change(screen.getByTestId('inline-alias-input'), { target: { value: 'dev' } });
    click('org-web-developer');
  };

  it('is stopped by Cancel: the host is told which one, and the form is back as it was', () => {
    start();
    expect(screen.getByTestId('org-web-wait')).toBeDefined();
    expect((screen.getByTestId('org-auth-sfdx_import') as HTMLButtonElement).disabled).toBe(true);

    click('org-web-cancel');

    expect(posted('org:connect:cancel').map((message) => message.payload)).toEqual([
      { requestId: posted('org:connect')[0].id },
    ]);
    expect(screen.queryByTestId('org-web-wait')).toBeNull();
    expect((screen.getByTestId('org-auth-sfdx_import') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('inline-alias-input') as HTMLInputElement).value).toBe('dev');
    expect(document.activeElement).toBe(screen.getByTestId('org-web-developer'));

    // The host's own answer comes after, and is no failure to show.
    refuse('CANCELLED', 'Sign-in cancelled.');
    expect(screen.queryByTestId('org-connect-error')).toBeNull();
  });

  it('is stopped by closing its panel too', () => {
    start();
    click('org-inline-close');
    expect(posted('org:connect:cancel')).toHaveLength(1);
    expect(screen.queryByTestId('org-inline-form')).toBeNull();
  });

  it('gives the form back with its failure', () => {
    start();
    refuse('OAUTH_WEB_FAILED', 'Error authenticating with auth code due to: invalid_grant');
    expect(screen.queryByTestId('org-web-wait')).toBeNull();
    expect(screen.getByTestId('org-connect-error')).toBeDefined();
    expect(screen.getByTestId('org-web-choice')).toBeDefined();
    expect(posted('org:connect:cancel')).toHaveLength(0);
  });
});

describe('the Reconnect of an org, asked from the launcher or Home', () => {
  const uat = {
    id: 'org-uat',
    orgId: 'org-uat',
    alias: 'uat',
    username: 'admin@acme.example',
    instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com',
    orgType: 'Sandbox',
    authMethod: 'sfdx_import',
    status: 'expired',
    tags: [],
    appearance: { color: 'blue', icon: 'cloud', position: 0 },
  } as unknown as SalesforceOrg;

  /** The page as the launcher's hero opens it: the org asked for, the list not in yet. */
  const openOn = (reconnectOrgId: string, orgs: SalesforceOrg[] = [uat]): void => {
    useAppStore.getState().navigate('orgs', { reconnectOrgId });
    render(<OrgManagerPage />);
    expect(posted('org:connect')).toHaveLength(0);
    answer('org:list', 'org:list:response', { orgs });
  };

  it('starts at once, on that org alone, and a login still good is enough', () => {
    openOn('org-uat');

    expect(posted('org:connect').map((message) => message.payload)).toEqual([
      expect.objectContaining({ authMethod: 'sfdx_import', usernames: ['admin@acme.example'] }),
    ]);
    expect(useAppStore.getState().navigationIntent).toBeNull();

    answer('org:connect', 'org:statusChanged', { orgId: 'org-uat', status: 'connected' });
    expect(screen.queryByTestId('org-inline-form')).toBeNull();
    expect(posted('org:connect')).toHaveLength(1);
  });

  it('opens the browser sign-in filled for the org when its login has ended', () => {
    openOn('org-uat');
    refuse('CLI_LOGIN_ENDED', 'said by the host in English');

    const said = screen.getByTestId('org-cli-login-ended');
    expect(said.textContent).toBe(
      "uat: The Salesforce CLI's login for this org has ended. Log in again with your browser.",
    );
    expect(screen.queryByTestId('org-connect-error')).toBeNull();
    expect((screen.getByTestId('inline-alias-input') as HTMLInputElement).value).toBe('uat');
    expect((screen.getByTestId('inline-my-domain-input') as HTMLInputElement).value).toBe(
      'https://acme--uat.sandbox.my.salesforce.com',
    );
    expect(document.activeElement).toBe(screen.getByTestId('org-inline-connect'));

    click('org-inline-connect');
    expect(posted('org:connect')[1].payload).toMatchObject({
      authMethod: 'oauth_web',
      alias: 'uat',
      loginUrl: 'https://acme--uat.sandbox.my.salesforce.com',
    });
  });

  it('never gives the username of an org without an alias as one', () => {
    openOn('org-uat', [{ ...uat, alias: 'admin@acme.example' }]);
    refuse('CLI_LOGIN_ENDED');

    expect((screen.getByTestId('inline-alias-input') as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('org-cli-login-ended').textContent).not.toContain('admin@');
  });

  it('opens the page as it always does for an org it does not hold, now or later', () => {
    openOn('org-gone');
    expect(useAppStore.getState().navigationIntent).toBeNull();

    act(() => useOrgStore.setState({ orgs: [uat, { ...uat, id: 'org-gone' }] }));
    expect(posted('org:connect')).toHaveLength(0);
  });

  it('starts nothing for a scratch org past its date, whose card says why', () => {
    const metadata = { apiVersion: '67.0', edition: '', expirationDate: '2026-01-31' };
    openOn('org-uat', [{ ...uat, orgType: 'Scratch', metadata }]);
    expect(posted('org:connect')).toHaveLength(0);
    expect(screen.getByTestId('org-scratch-expired-org-uat')).toBeDefined();
  });

  describe('while a browser sign-in waits', () => {
    /** The page with the org listed, its browser sign-in waiting for a login page. */
    const waitInBrowser = (orgs: SalesforceOrg[] = [uat]): string => {
      render(<OrgManagerPage />);
      answer('org:list', 'org:list:response', { orgs });
      cliIs('found');
      click('org-auth-oauth_web');
      click('org-web-developer');
      expect(screen.getByTestId('org-web-wait')).toBeDefined();
      return posted('org:connect')[0].id;
    };

    it.each([
      ['its card', () => click('org-reconnect-org-uat')],
      [
        'the launcher',
        () => act(() => useAppStore.getState().navigate('orgs', { reconnectOrgId: 'org-uat' })),
      ],
    ])('stops it first when asked from %s, so no sf is left holding the port', (_, reconnect) => {
      const waiting = waitInBrowser();

      reconnect();

      expect(posted('org:connect:cancel').map((message) => message.payload)).toEqual([
        { requestId: waiting },
      ]);
      expect(posted('org:connect')[1].payload).toMatchObject({ authMethod: 'sfdx_import' });

      // Its login has ended: the browser sign-in it opens can start, and be stopped.
      refuse('CLI_LOGIN_ENDED');
      click('org-inline-connect');
      expect(screen.getByTestId('org-web-wait')).toBeDefined();
      click('org-web-cancel');
      expect(posted('org:connect:cancel').at(-1)?.payload).toEqual({
        requestId: posted('org:connect')[2].id,
      });
    });

    it('stops it when the form it reopens takes its place', () => {
      const viaPassword = { ...uat, id: 'org-pw', authMethod: 'usernamePassword' } as SalesforceOrg;
      const waiting = waitInBrowser([viaPassword]);

      click('org-reconnect-org-pw');

      expect(posted('org:connect:cancel').map((message) => message.payload)).toEqual([
        { requestId: waiting },
      ]);
      expect(screen.queryByTestId('org-web-wait')).toBeNull();
      expect((screen.getByTestId('inline-username-input') as HTMLInputElement).value).toBe(
        'admin@acme.example',
      );
    });
  });
});

describe('Username / Password, which new orgs refuse', () => {
  const type = (testId: string, value: string): void => {
    fireEvent.change(screen.getByTestId(testId), { target: { value } });
  };
  const openForm = (): void => {
    render(<OrgManagerPage />);
    cliIs('found');
    click('org-auth-more');
    click('org-auth-usernamePassword');
  };

  it('says so above the form, and its button opens the browser sign-in on the same login page', () => {
    openForm();
    expect(screen.getByTestId('org-inline-form').textContent).toContain(
      'New sandboxes, scratch orgs and Developer Editions refuse this login by default.',
    );
    type('inline-login-url-select', 'custom');
    type('inline-my-domain-input', 'https://acme.my.salesforce.com');
    type('inline-alias-input', 'acme');

    click('org-browser-instead-button');

    expect(screen.queryByTestId('inline-password-input')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('org-inline-connect'));
    click('org-inline-connect');
    const sent = posted('org:connect').at(-1)?.payload;
    expect(sent).toMatchObject({
      authMethod: 'oauth_web',
      alias: 'acme',
      loginUrl: 'https://acme.my.salesforce.com',
    });
    expect(sent).not.toHaveProperty('password', expect.anything());
  });

  it('ends any failure with the same line, once, and does not claim it is the cause', async () => {
    openForm();
    type('inline-alias-input', 'dev');
    type('inline-username-input', 'admin@acme.example');
    type('inline-password-input', 'typed');
    click('org-inline-connect');
    refuse('AUTH_FAILED', 'INVALID_OPERATION: login is not available');

    const banner = await screen.findByTestId('org-connect-error');
    const lines = screen.getAllByTestId('org-browser-instead');
    expect(lines).toHaveLength(1);
    expect(banner.contains(lines[0])).toBe(true);
    // The catalogue's words for this code are about an operation on an object.
    expect(screen.queryByTestId('error-hint')).toBeNull();

    click('org-browser-instead-button');
    expect(screen.queryByTestId('org-connect-error')).toBeNull();
    // No login page was picked: the browser sign-in asks which.
    expect(screen.getByTestId('org-web-choice')).toBeDefined();
    expect(document.activeElement).toBe(screen.getByTestId('org-web-sandbox'));
  });
});
