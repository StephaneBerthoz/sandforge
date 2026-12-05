import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import { ReportRunLink, ReviewOnceLine } from './runReportParts';

const mockPostMessage = vi.fn();
const vscodeApi = {
  postMessage: mockPostMessage,
  getState: () => undefined,
  setState: () => undefined,
};

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => vscodeApi,
  getVscodeApi: () => vscodeApi,
}));

/** A request the panel posted, unwrapped from its envelope. */
interface Posted {
  id: string;
  type: string;
  payload?: Record<string, unknown>;
}

/** The requests posted of `type`, unwrapped from their envelope. */
function posted(type: string): Posted[] {
  return mockPostMessage.mock.calls
    .map(([envelope]) => (envelope as { payload: Posted }).payload)
    .filter((message) => message.type === type);
}

/** The host's answer to the request `id`. */
function answer(type: string, id: string, payload: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: `resp-${id}`, type, timestamp: Date.now(), correlationId: id, payload },
      }),
    );
  });
}

beforeAll(async () => {
  await import('./RunReport');
});

beforeEach(() => {
  mockPostMessage.mockClear();
});

describe('ReportRunLink', () => {
  it('fills the editor version and the system from the answer that does not wait for the CLI', async () => {
    render(<ReportRunLink facts={{ module: 'Seed', outcome: 'failed' }} testId="run-report" />);
    await screen.findByTestId('run-report-link');
    const asked = posted('report:context');
    // One answer at once, one once the CLI has said its version.
    expect(asked.map((request) => request.payload?.cli === true).sort()).toEqual([false, true]);
    const atOnce = asked.find((request) => request.payload?.cli !== true);
    answer('report:context:response', atOnce?.id ?? '', { vscode: '1.106.0', os: 'Linux' });
    const query = new URL(screen.getByTestId('run-report-link').getAttribute('href') ?? '')
      .searchParams;
    expect(query.get('vscode')).toBe('1.106.0');
    expect(query.get('os')).toBe('Linux');
    expect(query.get('sfcli')).toBeNull();

    const withCli = asked.find((request) => request.payload?.cli === true);
    answer('report:context:response', withCli?.id ?? '', {
      vscode: '1.106.0',
      os: 'Linux',
      sfcli: '@salesforce/cli/2.159.7 wsl-x64 node-v24.23.0',
    });
    expect(
      new URL(screen.getByTestId('run-report-link').getAttribute('href') ?? '').searchParams.get(
        'sfcli',
      ),
    ).toBe('@salesforce/cli/2.159.7 wsl-x64 node-v24.23.0');
  });

  it('fills the form with what the host says of itself once it answers', async () => {
    render(
      <ReportRunLink
        facts={{ module: 'Seed', outcome: 'partial', orgType: 'Scratch' }}
        testId="run-report"
      />,
    );
    const link = await screen.findByTestId('run-report-link');
    expect(link.textContent).toContain(i18n.t('report.thisRun'));
    expect(screen.getByTestId('run-report').textContent).toContain(i18n.t('report.thisRunNote'));
    // Drawn at once, before the host says anything.
    expect(new URL(link.getAttribute('href') ?? '').searchParams.get('vscode')).toBeNull();

    const [asked] = posted('report:context');
    answer('report:context:response', asked.id, {
      vscode: '1.106.0',
      os: 'Windows',
      sfcli: '@salesforce/cli/2.159.7 win32-x64 node-v24.22.3',
    });
    const query = new URL(screen.getByTestId('run-report-link').getAttribute('href') ?? '')
      .searchParams;
    expect(query.get('vscode')).toBe('1.106.0');
    expect(query.get('os')).toBe('Windows');
    expect(query.get('sfcli')).toBe('@salesforce/cli/2.159.7 win32-x64 node-v24.22.3');
    expect(query.get('orgtype')).toBe('Scratch');
  });

  it('keeps out what the host says when it is not of the form’s shape', async () => {
    render(<ReportRunLink facts={{ module: 'Seed', outcome: 'failed' }} testId="run-report" />);
    await screen.findByTestId('run-report-link');
    const [asked] = posted('report:context');
    answer('report:context:response', asked.id, {
      vscode: '1.106.0 jane.doe@example.com',
      os: 'acme-uat',
      sfcli: '@salesforce/cli/2.159.7 /home/jane',
    });
    const href = screen.getByTestId('run-report-link').getAttribute('href') ?? '';
    const readable = decodeURIComponent(href.replace(/\+/g, ' '));
    for (const word of ['jane', 'acme', '/home']) expect(readable).not.toContain(word);
  });
});

describe('ReviewOnceLine', () => {
  it('says the line with Discussions and the Marketplace when the extension answers yes', async () => {
    render(<ReviewOnceLine runId="run-yes" testId="review" />);
    await vi.waitFor(() => expect(posted('report:review:claim')).toHaveLength(1));
    expect(screen.queryByTestId('review')).toBeNull();

    answer('report:review:claim:response', posted('report:review:claim')[0].id, { offer: true });
    const line = await screen.findByTestId('review');
    expect(line.textContent).toContain(i18n.t('report.worked'));
    expect(screen.getByTestId('review-discussions').getAttribute('href')).toBe(
      'https://github.com/StephaneBerthoz/sandforge/discussions',
    );
    expect(screen.getByTestId('review-marketplace').getAttribute('href')).toContain(
      'itemName=StephaneBerthoz.sandforge',
    );
  });

  it('says nothing when the extension answers no', async () => {
    render(<ReviewOnceLine runId="run-no" testId="review" />);
    await vi.waitFor(() => expect(posted('report:review:claim')).toHaveLength(1));
    answer('report:review:claim:response', posted('report:review:claim')[0].id, { offer: false });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('review')).toBeNull();
  });

  it('keeps the line under the run it was said under when its results are drawn again, without asking again', async () => {
    const first = render(<ReviewOnceLine runId="run-again" testId="review" />);
    await vi.waitFor(() => expect(posted('report:review:claim')).toHaveLength(1));
    answer('report:review:claim:response', posted('report:review:claim')[0].id, { offer: true });
    await screen.findByTestId('review');
    first.unmount();

    render(<ReviewOnceLine runId="run-again" testId="review" />);
    expect(await screen.findByTestId('review')).toBeDefined();
    expect(posted('report:review:claim')).toHaveLength(1);
  });
});
