import { beforeEach, describe, expect, it, vi } from 'vitest';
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
