import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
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
});

describe('a browser sign-in that waits', () => {
  const start = (): void => {
    render(<OrgManagerPage />);
    cliIs('found');
    click('org-auth-oauth_web');
    fireEvent.change(screen.getByTestId('inline-alias-input'), { target: { value: 'dev' } });
    click('org-inline-connect');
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
    expect(document.activeElement).toBe(screen.getByTestId('org-inline-connect'));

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
    expect(screen.getByTestId('org-inline-connect')).toBeDefined();
    expect(posted('org:connect:cancel')).toHaveLength(0);
  });
});
