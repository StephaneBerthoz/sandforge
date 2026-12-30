import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { sandboxOrg, settle, type SentMessage } from '../../hooks/testing/hostDouble';
import { useReconnectOffers } from '../../hooks/useReconnectOffers';
import { useNotificationStore } from '../../stores/useNotificationStore';
import { useOrgStore } from '../../stores/useOrgStore';
import { DataOpsPage } from './DataOpsPage';

/*
 * The Masking and Backups tabs once another org is picked, with the hooks
 * that ask the extension: what a run left on an org is said, and acted on,
 * under that org's name alone.
 */
const host = await vi.hoisted(async () =>
  (await import('../../hooks/testing/hostDouble')).createHostDouble(),
);
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.api,
  getVscodeApi: () => host.api,
}));

// Backups comes in a chunk of its own, a moment after its tab is opened: what
// is asked here is what the tab says, so it is drawn with the page.
vi.mock('./dataOpsParts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./dataOpsParts')>()),
  BackupPanel: (await import('./BackupPanel')).BackupPanel,
}));

const TEMPLATE = {
  id: 'tpl-1',
  name: 'GDPR',
  description: '',
  complianceFramework: 'gdpr',
  rules: [{ fieldPattern: 'Contact.Email', ruleType: 'hash', description: '' }],
};

const NOTHING_RUNS = {
  act: 'masking',
  objects: [],
  steps: {},
  automation: {
    objectsRead: [],
    objects: [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 0,
  },
  lines: [],
  emails: [],
  emailsAsk: false,
  refusals: [],
};

const VERIFIED = {
  verificationId: 'v-1',
  backupId: 'snap-1',
  from: 'snapshot',
  org: { name: 'uat', type: 'Sandbox' },
  template: { id: 'tpl-1', name: 'GDPR' },
  rules: [],
  runId: 'run-1',
  objects: [
    {
      objectApiName: 'Contact',
      kept: 3,
      verified: 3,
      gone: 0,
      notRead: 0,
      fields: [],
      elsewhere: [],
      textFields: 0,
    },
  ],
  totals: {
    kept: 3,
    verified: 3,
    valuesLeft: 0,
    foundElsewhere: 0,
    gone: 0,
    notRead: 0,
    notKept: 0,
    historyLeft: 0,
  },
  reads: { requests: 2, maxRequests: 1000, stoppedAtBound: false, durationMs: 1500 },
  verdict: 'clean',
  verifiedAt: '2026-12-02T08:00:00.000Z',
  keptAt: '2026-12-02T07:00:00.000Z',
  history: null,
};

/** A backup of `org-1`, as the list of the Backups tab carries one. */
const backupOf = (operationId: string) => ({
  operationId,
  orgId: 'org-1',
  timestamp: '2026-12-02T07:00:00.000Z',
  status: 'completed',
  objectResults: [{ objectApiName: 'Contact', recordCount: 3 }],
  totalRecords: 3,
  totalSize: 0,
});

/** What the extension answers of each org, whatever the page asks first. */
const ANSWERS: Record<string, (asked: SentMessage) => [string, unknown]> = {
  'dataops:anonymization-templates': () => [
    'dataops:anonymization-templates:response',
    { templates: [TEMPLATE] },
  ],
  'backup:list': (asked) => [
    'backup:list:result',
    { backups: asked.payload?.orgId === 'org-1' ? [backupOf('bk-of-uat')] : [] },
  ],
  'backup:objects': () => ['backup:objects:response', { objects: ['Contact'] }],
  'dataops:automation': () => ['dataops:automation:response', NOTHING_RUNS],
  'dataops:copies': (asked) => [
    'dataops:copies:response',
    {
      organizationIds: [],
      copies: [
        { kind: 'backup', id: `bk-of-${String(asked.payload?.orgId)}`, objects: ['Account'] },
        { kind: 'checkpoint', id: `ck-of-${String(asked.payload?.orgId)}`, objects: ['Account'] },
      ],
      unread: [],
    },
  ],
};

const answered = new Set<string>();

/** Answer what the page asked so far, and what each answer makes it ask. */
async function answerAll(): Promise<void> {
  for (;;) {
    await settle(20);
    const waiting = Object.keys(ANSWERS)
      .flatMap((type) => host.sent(type))
      .filter((asked) => !answered.has(asked.id));
    if (waiting.length === 0) return;
    for (const asked of waiting) {
      answered.add(asked.id);
      const [type, payload] = ANSWERS[asked.type](asked);
      host.post(type, payload, asked.id);
    }
  }
}

/** Pick an org, as the page's own selector and the status bar do. */
async function pick(orgId: string): Promise<void> {
  act(() => useOrgStore.getState().selectOrg(orgId));
  await answerAll();
}

/** Apply the template to `uat`, as far as the run's request. */
async function maskUat(): Promise<void> {
  render(<DataOpsPage />);
  await answerAll();
  await screen.findByTestId('anonymize-panel');
  fireEvent.change(screen.getByTestId('template-select'), { target: { value: 'tpl-1' } });
  await answerAll();
  fireEvent.click(screen.getByTestId('apply-btn'));
  await answerAll();
  fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'uat' } });
  fireEvent.click(screen.getByTestId('danger-confirm-btn'));
  await answerAll();
  expect(host.sent('dataops:anonymize')).toHaveLength(1);
}

describe('DataOpsPage once another org is picked', () => {
  beforeEach(() => {
    host.clear();
    answered.clear();
    useOrgStore.setState({
      orgs: [sandboxOrg('org-1', 'uat'), sandboxOrg('org-2', 'dev')],
      selectedOrgId: 'org-1',
    });
  });
  afterEach(cleanup);

  it('says the check of a masking, and offers to delete its copies, on the org masked alone', async () => {
    await maskUat();
    host.answerLast('dataops:anonymize', 'dataops:anonymize:response', {
      snapshot: { operationId: 'snap-1', totalRecords: 3 },
      valuesKeptIn: 'snap-1',
    });
    await answerAll();
    fireEvent.click(screen.getByTestId('masking-verify-btn'));
    host.answerLast('dataops:anonymize:verify', 'dataops:anonymize:verify:response', VERIFIED);
    await answerAll();
    expect(screen.getByTestId('masking-verify-result')).toBeInTheDocument();

    await pick('org-2');
    // The box asked for the copies of the org on screen: those of an org
    // nothing had masked were deleted under the check of another.
    expect(screen.queryByTestId('masking-verify-result')).not.toBeInTheDocument();
    expect(screen.queryByTestId('masking-verify-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('masking-copies-delete')).not.toBeInTheDocument();
    expect(host.sent('dataops:copies').filter((asked) => asked.payload?.orgId === 'org-2')).toEqual(
      [],
    );

    await pick('org-1');
    fireEvent.click(screen.getByTestId('masking-verify-btn'));
    host.answerLast('dataops:anonymize:verify', 'dataops:anonymize:verify:response', VERIFIED);
    await answerAll();
    fireEvent.click(screen.getByTestId('masking-copies-delete'));
    expect(screen.getByTestId('masking-copies-delete-question')).toHaveTextContent('uat');
    fireEvent.click(screen.getByTestId('masking-copies-delete-confirm'));
    expect(host.sent('backup:delete').map((asked) => asked.payload)).toEqual([
      { orgId: 'org-1', operationIds: ['bk-of-org-1'] },
    ]);
  });

  it('counts the records a masking left for want of a copy, on the org masked alone', async () => {
    await maskUat();
    expect(screen.queryByTestId('anonymize-left-without-copy')).not.toBeInTheDocument();
    host.answerLast('dataops:anonymize', 'dataops:anonymize:response', {
      status: 'partial',
      snapshot: { operationId: 'snap-1', totalRecords: 3 },
      valuesKeptIn: 'snap-1',
      objects: [{ objectApiName: 'Contact', notMasked: 2, notInSnapshot: 2, notInSnapshotIds: [] }],
    });
    await answerAll();
    expect(screen.getByTestId('anonymize-left-without-copy')).toHaveTextContent('Contact 2');

    await pick('org-2');
    expect(screen.queryByTestId('anonymize-left-without-copy')).not.toBeInTheDocument();
  });

  it('says the records created behind a masking, and what it could not tell of them, on the org masked alone', async () => {
    await maskUat();
    host.answerLast('dataops:anonymize', 'dataops:anonymize:response', {
      status: 'partial',
      objects: [
        {
          objectApiName: 'Contact',
          notMasked: 2,
          createdDuring: 2,
          createdDuringIds: [],
          createdByRunUser: 1,
          contactPoints: [{ field: 'Phone', kind: 'phone', otherForm: 2, emptied: 0 }],
        },
        { objectApiName: 'Lead', notMasked: 0 },
      ],
      lateNotCounted: ['Lead'],
    });
    await answerAll();
    expect(screen.getByTestId('anonymize-created-during')).toHaveTextContent('Contact 2');
    expect(screen.getByTestId('anonymize-created-untold')).toHaveTextContent(
      'created in Lead while',
    );
    expect(screen.getByTestId('anonymize-created-by-run-user')).toHaveTextContent('Contact 1');
    expect(screen.getByTestId('anonymize-object-notes')).toHaveTextContent('Contact.Phone');

    await pick('org-2');
    expect(screen.queryByTestId('anonymize-created-during')).not.toBeInTheDocument();
    expect(screen.queryByTestId('anonymize-created-untold')).not.toBeInTheDocument();
    expect(screen.queryByTestId('anonymize-created-by-run-user')).not.toBeInTheDocument();
    expect(screen.queryByTestId('anonymize-object-notes')).not.toBeInTheDocument();
  });

  it('names the org a masking under way writes to, its stop kept, while another is shown', async () => {
    await maskUat();
    expect(screen.queryByTestId('anonymize-elsewhere')).not.toBeInTheDocument();

    await pick('org-2');
    expect(screen.getByTestId('anonymize-elsewhere')).toHaveTextContent('uat');
    expect(screen.getByTestId('apply-btn')).toHaveAttribute('aria-disabled', 'true');

    // Ended while the other org is shown, its result waits for its own org.
    host.answerLast('dataops:anonymize', 'dataops:anonymize:response', {
      snapshot: { operationId: 'snap-1', totalRecords: 3 },
      valuesKeptIn: 'snap-1',
    });
    await answerAll();
    expect(screen.queryByTestId('anonymize-elsewhere')).not.toBeInTheDocument();
    expect(screen.queryByTestId('masking-verify-btn')).not.toBeInTheDocument();

    await pick('org-1');
    expect(screen.getByTestId('masking-verify-btn')).toBeInTheDocument();
  });

  it('lists no backup of the last org while those of the next are read', async () => {
    render(<DataOpsPage />);
    await answerAll();
    fireEvent.click(screen.getByTestId('page-tab-backup'));
    await answerAll();
    expect(screen.getByTestId('backup-bk-of-uat')).toBeInTheDocument();

    act(() => useOrgStore.getState().selectOrg('org-2'));
    expect(screen.queryByTestId('backup-bk-of-uat')).not.toBeInTheDocument();
    await answerAll();
    expect(screen.queryByTestId('backup-bk-of-uat')).not.toBeInTheDocument();
  });
});

describe('DataOpsPage as the org ends the session of a masking part way', () => {
  beforeEach(() => {
    host.clear();
    answered.clear();
    useNotificationStore.setState({ notifications: [] });
    useOrgStore.setState({ orgs: [sandboxOrg('org-1', 'uat')], selectedOrgId: 'org-1' });
  });
  afterEach(cleanup);

  it('says how many records still hold their original values, and offers Reconnect', async () => {
    renderHook(() => useReconnectOffers());
    await maskUat();
    host.answerLast('dataops:anonymize', 'dataops:error', {
      message:
        'INVALID_SESSION_ID: Session expired or invalid — 200 masked before it stopped; 400 ' +
        'still hold their original values (Contact 400). The session with "uat" expired while ' +
        'it was used.',
      code: 'UNKNOWN',
      retryable: false,
      orgId: 'org-1',
      sessionEnded: true,
      recordsNotMasked: 400,
    });
    await answerAll();

    expect(screen.getByTestId('dataops-error')).toHaveTextContent(
      '200 masked before it stopped; 400 still hold their original values (Contact 400).',
    );
    const offered = useNotificationStore
      .getState()
      .notifications.flatMap((toast) => toast.actions ?? [])
      .map((action) => action.command);
    expect(offered).toEqual(['org-reconnect']);
  });
});
