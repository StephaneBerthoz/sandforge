import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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
  /** The run as its page knows it, for the report a No opens. */
  const REPORT = {
    module: 'Seed' as const,
    orgType: 'Sandbox',
    objects: [{ objectApiName: 'Account', written: 25, failed: 0 }],
  };

  /** Draw the line under `runId`, the extension answering `offer` to the claim. */
  async function asked(runId: string, offer: boolean): Promise<void> {
    render(<ReviewOnceLine runId={runId} report={REPORT} testId="review" />);
    await vi.waitFor(() => expect(posted('report:review:claim')).toHaveLength(1));
    expect(screen.queryByTestId('review')).toBeNull();
    answer('report:review:claim:response', posted('report:review:claim')[0].id, { offer });
  }

  it('asks whether the run did what was expected, with Yes and No, when the extension answers yes', async () => {
    await asked('run-asked', true);
    const line = await screen.findByTestId('review');
    expect(line.textContent).toContain('Did it do what you expected?');
    expect(screen.getByTestId('review-yes').textContent).toBe('Yes');
    expect(screen.getByTestId('review-no').textContent).toBe('No, report it');
    // Nothing is said of where to review it before the answer.
    expect(screen.queryByTestId('review-discussions')).toBeNull();
  });

  it('says on Yes where to say so: Discussions and the Marketplace', async () => {
    await asked('run-yes', true);
    fireEvent.click(await screen.findByTestId('review-yes'));
    expect(screen.getByTestId('review').textContent).toContain('Good to hear.');
    expect(screen.getByTestId('review-discussions').getAttribute('href')).toBe(
      'https://github.com/StephaneBerthoz/sandforge/discussions',
    );
    expect(screen.getByTestId('review-marketplace').getAttribute('href')).toContain(
      'itemName=StephaneBerthoz.sandforge',
    );
  });

  it('opens on No the bug form, filled as Report this run fills it, the outcome the person’s', async () => {
    await asked('run-no-answer', true);
    const no = await screen.findByTestId('review-no');
    expect(no.getAttribute('target')).toBe('_blank');
    const query = new URL(no.getAttribute('href') ?? '').searchParams;
    expect(query.get('title')).toBe('[Bug]: Seed run did not do what was expected');
    expect(query.get('orgtype')).toBe('Sandbox');
    expect(query.get('actual')).toContain('- Account: written 25, failed 0');
    fireEvent.click(no);
    expect(screen.getByTestId('review').textContent).toBe(
      'GitHub opens its bug form in your browser: say there what you expected. Nothing is published until you submit it.',
    );
  });

  it('says nothing when the extension answers no', async () => {
    await asked('run-no', false);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('review')).toBeNull();
  });

  it('keeps the line and its answer under the run when its results are drawn again, without asking again', async () => {
    await asked('run-again', true);
    fireEvent.click(await screen.findByTestId('review-yes'));
    cleanup();

    render(<ReviewOnceLine runId="run-again" report={REPORT} testId="review" />);
    expect(await screen.findByTestId('review-discussions')).toBeDefined();
    expect(screen.queryByTestId('review-yes')).toBeNull();
    expect(posted('report:review:claim')).toHaveLength(1);
  });
});
