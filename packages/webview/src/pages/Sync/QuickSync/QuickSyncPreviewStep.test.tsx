import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, within, waitFor } from '@testing-library/react';
import '../../../i18n';
import { OrgSafetyTier } from '@sandforge/shared';
import type {
  BaseMessage,
  QuickSyncPreview,
  SalesforceOrg,
  SyncExecutionResult,
} from '@sandforge/shared';
import { useOrgStore } from '../../../stores/useOrgStore';
import { useRunDeletionStore } from '../../../stores/useRunDeletionStore';
import { useAnonymizationModeStore } from '../../../stores/useAnonymizationModeStore';

/** A connected sandbox of that id and alias. */
function org(id: string, alias: string): SalesforceOrg {
  return {
    id,
    alias,
    username: `user@${alias.toLowerCase()}.example`,
    instanceUrl: `https://${alias.toLowerCase()}.example.my.salesforce.com`,
    orgId: '00D000000000000',
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#0070d2', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '62.0', edition: 'Developer Edition' },
    status: 'connected',
    lastConnected: '2026-10-01T00:00:00Z',
    tags: [],
  };
}

const mockPostMessage = vi.fn();

/** Stable identity so useSendMessage's useCallback does not re-fire. */
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};

vi.mock('../../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import { QuickSyncPreviewStep } from './QuickSyncPreviewStep';

/** Every message of `type` the step sent through the bridge. */
function sentAll(type: string): Array<BaseMessage & { payload: Record<string, unknown> }> {
  return mockPostMessage.mock.calls
    .map(
      (call) =>
        (call[0] as { payload: BaseMessage & { payload: Record<string, unknown> } }).payload,
    )
    .filter((message) => message.type === type);
}

/** Answer the last `requestType` the step sent, correlated to it as the extension does. */
function answer(requestType: string, type: string, payload: unknown): void {
  const request = sentAll(requestType).pop();
  if (!request) throw new Error(`no '${requestType}' was sent`);
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          id: `resp-${type}`,
          type,
          timestamp: Date.now(),
          correlationId: request.id,
          payload,
        },
      }),
    );
  });
}

const mockPreview: QuickSyncPreview = {
  objects: [
    { objectApiName: 'Account', recordCount: 500, estimatedApiCalls: 3, isParentDependency: false },
    { objectApiName: 'Contact', recordCount: 1200, estimatedApiCalls: 7, isParentDependency: true },
  ],
  totalRecords: 1700,
  totalApiCalls: 10,
  estimatedDurationSec: 15,
};

const mockResult: SyncExecutionResult = {
  configId: 'cfg-1',
  operationId: 'op-1',
  status: 'success',
  objectResults: [
    {
      objectApiName: 'Account',
      operation: 'upsert',
      processed: 500,
      success: 500,
      failed: 0,
      skipped: 0,
      conflictCount: 0,
      errors: [],
    },
    {
      objectApiName: 'Contact',
      operation: 'upsert',
      processed: 1200,
      success: 1195,
      failed: 5,
      skipped: 0,
      conflictCount: 0,
      errors: ['Some error'],
    },
  ],
  totalProcessed: 1700,
  totalSuccess: 1695,
  totalFailed: 5,
  totalSkipped: 0,
  duration: 14500,
  timestamp: '2024-01-01T00:00:00Z',
};

describe('QuickSyncPreviewStep', () => {
  const defaultProps = {
    preview: mockPreview,
    result: null as SyncExecutionResult | null,
    isExecuting: false,
    onExecute: vi.fn(),
    onReset: vi.fn(),
    onBack: vi.fn(),
  };

  it('names under each object the source fields its copies go without, and what could not be read', () => {
    render(
      <QuickSyncPreviewStep
        {...defaultProps}
        preview={{
          ...mockPreview,
          objects: [
            { ...mockPreview.objects[0], fieldsNotCopied: ['Region__c', 'Score__c'] },
            { ...mockPreview.objects[1], fieldsUnread: 'NOT_FOUND' },
          ],
        }}
      />,
    );

    const left = screen.getByTestId('quick-sync-not-copied-Account');
    expect(within(left).getByText('2 fields are not copied')).toBeDefined();
    expect(within(left).getByText('Region__c, Score__c')).toBeDefined();
    // The way to copy one all the same.
    expect(left.textContent).toContain('map it in the full wizard');
    expect(screen.getByTestId('quick-sync-fields-unread-Contact').textContent).toContain(
      'could not be read (NOT_FOUND)',
    );
    expect(screen.queryByTestId('quick-sync-not-copied-Contact')).toBeNull();
  });

  it('says which contacts the estimate leaves out: those the platform writes with their person account', () => {
    render(
      <QuickSyncPreviewStep
        {...defaultProps}
        preview={{
          ...mockPreview,
          objects: [
            mockPreview.objects[0],
            { ...mockPreview.objects[1], personContactsLinked: 70 },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('quick-sync-person-contacts-Contact').textContent).toBe(
      'Not counted: 70 contacts the platform writes itself with their person account: the run ' +
        'links each and does not send it.',
    );
    expect(screen.queryByTestId('quick-sync-person-contacts-Account')).toBeNull();
  });

  it('says nothing of the fields of an object copied whole', () => {
    render(<QuickSyncPreviewStep {...defaultProps} />);

    expect(screen.queryByTestId('quick-sync-not-copied-Account')).toBeNull();
    expect(screen.queryByTestId('quick-sync-fields-unread-Account')).toBeNull();
  });

  it('asks what the last run between the two orgs left of the objects before it inserts them again', () => {
    mockPostMessage.mockClear();
    render(
      <QuickSyncPreviewStep
        preview={mockPreview}
        result={null}
        isExecuting={false}
        onExecute={vi.fn()}
        onReset={vi.fn()}
        onBack={vi.fn()}
        sourceOrgId="org-src"
        targetOrgId="org-tgt"
      />,
    );

    const asked = mockPostMessage.mock.calls
      .map((call) => (call[0] as { payload: { type: string; payload: unknown } }).payload)
      .filter((message) => message.type === 'sync:earlier-copies');
    expect(asked.map((message) => message.payload)).toEqual([
      { sourceOrgId: 'org-src', targetOrgId: 'org-tgt', objects: ['Account', 'Contact'] },
    ]);
  });

  it('says before the run, in the mode everything, that every personal field is anonymized, and after it which', () => {
    try {
      useAnonymizationModeStore.setState({ setting: 'everything' });
      const before = render(<QuickSyncPreviewStep {...defaultProps} />);
      expect(screen.getByTestId('quick-sync-anonymized-note').textContent).toContain(
        'Every field SandForge recognizes as personal is anonymized before it is written',
      );
      before.unmount();

      render(
        <QuickSyncPreviewStep
          {...defaultProps}
          result={{
            ...mockResult,
            anonymization: {
              fields: { Contact: ['Email', 'LastName'] },
              values: 2390,
              saltFingerprint: 'a1b2c3d4e5f6',
              saltSource: 'secretStorage',
            },
          }}
        />,
      );
      expect(screen.getByTestId('quick-sync-result-anonymized').textContent).toContain(
        '2 personal fields anonymized before the write: Contact 2.',
      );
    } finally {
      useAnonymizationModeStore.setState({ setting: undefined });
    }
  });

  it('says nothing of anonymization in another mode', () => {
    useAnonymizationModeStore.setState({ setting: 'standard' });
    render(<QuickSyncPreviewStep {...defaultProps} />);
    expect(screen.queryByTestId('quick-sync-anonymized-note')).toBeNull();
    useAnonymizationModeStore.setState({ setting: undefined });
  });

  it('renders preview data with object count and record totals', () => {
    render(<QuickSyncPreviewStep {...defaultProps} />);

    const summary = screen.getByTestId('quick-sync-preview-summary');
    expect(summary).toBeDefined();
    expect(summary.textContent).toContain('1,700');
    expect(summary.textContent).toContain('10');
  });

  it('gives each object’s API calls as the estimate they are', () => {
    // A call for each batch of the rows counted, before anything is read:
    // "3 API calls" read as calls counted, under a summary that says its
    // calls are estimated.
    render(<QuickSyncPreviewStep {...defaultProps} />);

    const objects = screen.getByTestId('quick-sync-preview-objects').textContent;
    expect(objects).toContain('3 estimated API calls');
    expect(objects).toContain('7 estimated API calls');
  });

  it('says the bound each object is read to, and what the source holds past it is not copied', () => {
    // The toast and Review said the bound, and the preview counted every
    // record: 120 000 contacts read as 120 000, where the run copied 50 000.
    render(
      <QuickSyncPreviewStep
        {...defaultProps}
        preview={{
          objects: [
            {
              objectApiName: 'Account',
              recordCount: 500,
              estimatedApiCalls: 3,
              isParentDependency: false,
            },
            {
              objectApiName: 'Contact',
              recordCount: 50_000,
              heldInSource: 120_000,
              estimatedApiCalls: 250,
              isParentDependency: false,
            },
          ],
          totalRecords: 50_500,
          totalApiCalls: 253,
          estimatedDurationSec: 506,
          readCap: 50_000,
        }}
      />,
    );

    expect(screen.getByTestId('quick-sync-preview-read-cap').textContent).toBe(
      'Each object is read from the source up to 50,000 records, as ' +
        'sandforge.sync.maxRecordsPerObject sets it (50,000 at most): one holding more is copied ' +
        'in part, and the run says so. To copy part of a larger org that fits the target, use ' +
        'Forge with Depth ALL and Records per object set to A sample that fits the target.',
    );
    expect(screen.getByTestId('quick-sync-preview-read-cut-Contact').textContent).toBe(
      '50,000 of the 120,000 records the source org holds: the rest is not copied.',
    );
    expect(screen.queryByTestId('quick-sync-preview-read-cut-Account')).toBeNull();
  });

  it('says no bound for a preview that does not carry one', () => {
    render(<QuickSyncPreviewStep {...defaultProps} />);

    expect(screen.queryByTestId('quick-sync-preview-read-cap')).toBeNull();
  });

  it('leaves the two orgs to the ribbon over the page, and names the target on its button', () => {
    // The ribbon names Quick Sync's pair while it is open: two badges here
    // named both orgs a second time on the screen.
    useOrgStore.setState({ orgs: [org('org-src', 'DevSandbox'), org('org-tgt', 'QASandbox')] });
    render(<QuickSyncPreviewStep {...defaultProps} sourceOrgId="org-src" targetOrgId="org-tgt" />);

    const step = screen.getByTestId('quick-sync-preview-step');
    expect(screen.queryByTestId('quick-sync-preview-orgs')).toBeNull();
    expect(within(step).queryAllByTestId('org-badge-alias')).toHaveLength(0);
    expect(step.textContent).not.toContain('DevSandbox');
    expect(screen.getByTestId('quick-sync-go-btn').textContent).toBe('Sync into QASandbox');
    useOrgStore.setState({ orgs: [] });
  });

  it('says before the run that it inserts every record and neutralizes emails and phones', () => {
    // The results said both, once the records were written.
    render(<QuickSyncPreviewStep {...defaultProps} />);

    expect(screen.getByTestId('quick-sync-inserts-note').textContent).toBe(
      'Inserts every record; emails and phone numbers are neutralized.',
    );
  });

  it('offers beside Go the box that mutes the target’s automation, read as the run starts', () => {
    const onChange = vi.fn();
    const { rerender } = render(<QuickSyncPreviewStep {...defaultProps} />);
    expect(screen.queryByTestId('quick-sync-mute')).toBeNull();

    rerender(
      <QuickSyncPreviewStep
        {...defaultProps}
        mute={{ checked: false, onChange, org: 'DEV-SANDBOX' }}
      />,
    );
    expect(screen.getByTestId('quick-sync-mute-at-start').textContent).toMatch(
      /^What it silences is read from DEV-SANDBOX as the run starts/,
    );
    fireEvent.click(screen.getByTestId('quick-sync-mute-toggle'));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('offers beside Go no mute to a user the target says cannot assign permission sets, says why, and unticks it', () => {
    mockPostMessage.mockClear();
    const onChange = vi.fn();
    render(
      <QuickSyncPreviewStep
        {...defaultProps}
        targetOrgId="org-tgt"
        mute={{ checked: true, onChange, org: 'DEV-SANDBOX' }}
      />,
    );
    expect(sentAll('org:assign-right').pop()?.payload).toEqual({ orgId: 'org-tgt' });

    answer('org:assign-right', 'org:assign-right:response', {
      orgId: 'org-tgt',
      cannotAssign: true,
    });

    expect(screen.queryByTestId('quick-sync-mute-toggle')).toBeNull();
    expect(screen.getByTestId('quick-sync-mute-no-right').textContent).toMatch(
      /^Muting isn't offered: it assigns permission sets to the user the run writes as in DEV-SANDBOX/,
    );
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('offers beside Go the checkpoint first, its cost said in the question', () => {
    useOrgStore.setState({ orgs: [org('org-tgt', 'DEV-SANDBOX')] });
    const onChange = vi.fn();
    const { rerender } = render(<QuickSyncPreviewStep {...defaultProps} targetOrgId="org-tgt" />);
    expect(screen.queryByTestId('quick-sync-checkpoint-first')).toBeNull();

    rerender(
      <QuickSyncPreviewStep
        {...defaultProps}
        targetOrgId="org-tgt"
        checkpoint={{ checked: false, onChange }}
      />,
    );
    expect(screen.getByTestId('quick-sync-checkpoint-first-cost-said').textContent).toContain(
      'the question before the first write',
    );
    fireEvent.click(screen.getByTestId('quick-sync-checkpoint-first-toggle'));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('names in the results the checkpoint the run took, and one it deleted', () => {
    useOrgStore.setState({ orgs: [org('org-tgt', 'DEV-SANDBOX')] });
    const { rerender } = render(
      <QuickSyncPreviewStep
        {...defaultProps}
        targetOrgId="org-tgt"
        result={{
          ...mockResult,
          checkpoint: {
            state: 'taken',
            checkpointId: 'ck-20240101-000000-a1b2',
            name: 'Before Sync run 2024-01-01 00:00 UTC',
            takenAt: '2024-01-01T00:00:00.000Z',
            expiresAt: '2024-01-08T00:00:00.000Z',
            objects: ['Account'],
            records: 38,
            bytes: 2_200_000,
            requests: 68,
            added: [],
            notHeld: [],
          },
        }}
      />,
    );
    expect(screen.getByTestId('quick-sync-result-checkpoint-action').textContent).toBe(
      'Rewind to before this run…',
    );

    rerender(
      <QuickSyncPreviewStep
        {...defaultProps}
        targetOrgId="org-tgt"
        result={{ ...mockResult, checkpoint: { state: 'deleted', deleted: 'nothingWritten' } }}
      />,
    );
    expect(screen.getByTestId('quick-sync-result-checkpoint-deleted')).toBeDefined();
  });

  it('says in the results what the run muted', () => {
    render(
      <QuickSyncPreviewStep
        {...defaultProps}
        result={{
          ...mockResult,
          mutedAutomation: {
            state: 'nothing',
            assigned: [],
            held: [],
            permissions: [],
            silenced: [],
            stillRan: [],
          },
        }}
        mute={{ checked: true, onChange: vi.fn(), org: 'DEV-SANDBOX' }}
      />,
    );
    expect(screen.getByTestId('quick-sync-result-muted-said').textContent).toBe(
      'Nothing could be muted in DEV-SANDBOX: the run went ahead as without the option.',
    );
  });

  it('shows progress bar during execution', () => {
    render(<QuickSyncPreviewStep {...defaultProps} isExecuting={true} />);

    expect(screen.getByTestId('quick-sync-executing')).toBeDefined();
    expect(screen.getByRole('progressbar')).toBeDefined();
  });

  it('says the object under way, its place, and how many of its records went', () => {
    // A bar that only moved, from Go to the results: nothing told a run of
    // thousands of records from one that hangs.
    const { rerender } = render(<QuickSyncPreviewStep {...defaultProps} isExecuting={true} />);
    expect(screen.queryByTestId('quick-sync-under-way')).toBeNull();

    const contact = { apiName: 'Contact', at: 2, of: 3, sent: 1200, rows: 4000 };
    rerender(<QuickSyncPreviewStep {...defaultProps} isExecuting={true} underWay={contact} />);
    const line = screen.getByTestId('quick-sync-under-way');
    expect(line.textContent).toContain('Contact, object 2 of 3');
    expect(line.textContent).toContain('Records sent: 1,200 of 4,000');

    // Of an object whose records were not counted, those that went alone.
    rerender(
      <QuickSyncPreviewStep
        {...defaultProps}
        isExecuting={true}
        underWay={{ ...contact, rows: undefined }}
      />,
    );
    expect(line.textContent).toContain('Records sent: 1,200');
    expect(line.textContent).not.toContain('4,000');
  });

  it('offers pause and cancel once the run is sent, on the page that started it', () => {
    const { rerender } = render(<QuickSyncPreviewStep {...defaultProps} isExecuting={true} />);
    // While the run is prepared it has no id yet, so nothing can name it.
    expect(screen.queryByTestId('sync-run-controls')).toBeNull();

    rerender(
      <QuickSyncPreviewStep {...defaultProps} isExecuting={true} runOperationId="wv-quick-1" />,
    );

    expect(screen.getByTestId('sync-pause')).toBeDefined();
    expect(screen.getByTestId('sync-cancel').textContent).toBe('Stop the run');
  });

  it('shows results after execution completes', () => {
    render(<QuickSyncPreviewStep {...defaultProps} result={mockResult} />);

    expect(screen.getByTestId('quick-sync-results')).toBeDefined();
    expect(screen.getByTestId('quick-sync-result-summary')).toBeDefined();
    expect(screen.getByTestId('quick-sync-new-btn')).toBeDefined();
  });

  it('says the standard price book matched beside the price books, with no refusal listed', () => {
    const pricebooks = {
      objectApiName: 'Pricebook2',
      operation: 'insert' as const,
      processed: 1,
      success: 1,
      failed: 0,
      skipped: 0,
      conflictCount: 0,
      errors: [],
      standardPricebookMatched: true as const,
    };
    render(
      <QuickSyncPreviewStep
        {...defaultProps}
        result={{ ...mockResult, objectResults: [pricebooks] }}
      />,
    );

    const line = screen.getByTestId('quick-sync-result-pricebook-Pricebook2');
    expect(line.textContent).toBe(
      "Standard price book: matched to the target org's, never written.",
    );
    expect(screen.queryByTestId('quick-sync-result-errors-Pricebook2')).toBeNull();
  });

  it('says on the object whose read the bound cut that the run copied part of it, as the Sync tab does', () => {
    // Quick Sync runs the same sync: its run came back partial for the cut,
    // under a badge with no word of why.
    const contacts = {
      objectApiName: 'Contact',
      operation: 'insert' as const,
      processed: 100,
      success: 100,
      failed: 0,
      skipped: 0,
      conflictCount: 0,
      errors: [],
    };
    render(
      <QuickSyncPreviewStep
        {...defaultProps}
        result={{
          ...mockResult,
          status: 'partial',
          objectResults: [contacts],
          readCap: 100,
          cutAtReadCap: ['Contact'],
        }}
      />,
    );

    expect(screen.getByTestId('quick-sync-result-read-cut-Contact').textContent).toMatch(
      /^The read of the source org stopped at 100 records, the bound: this run copied part of this object\./,
    );
  });

  it('says the rows written in another currency and the prices it settled, as the Sync tab does, with no refusal listed', () => {
    // Quick Sync runs the same sync as the Sync tab, whose results and history
    // say both; its own results said neither.
    const entries = {
      objectApiName: 'PricebookEntry',
      operation: 'insert' as const,
      processed: 2,
      success: 2,
      failed: 0,
      skipped: 0,
      conflictCount: 0,
      errors: [],
      currenciesReplaced: [
        {
          objectApiName: 'PricebookEntry',
          from: 'GBP',
          to: 'USD',
          chosenBy: 'corporate' as const,
          rows: 1,
          fields: ['UnitPrice'],
        },
      ],
      pricesSettled: [
        { from: 'GBP', to: 'USD', how: 'replaced' as const, forLines: false, prices: 2 },
        { from: 'GBP', to: 'EUR', how: 'converted' as const, forLines: true, prices: 1 },
      ],
    };
    render(
      <QuickSyncPreviewStep
        {...defaultProps}
        result={{ ...mockResult, objectResults: [entries] }}
      />,
    );

    const currencies = screen.getByRole('region', { name: 'Written in another currency' });
    expect(currencies.textContent).toContain('GBP');
    expect(currencies.textContent).toContain('UnitPrice');
    const prices = screen.getByRole('region', { name: 'Prices in another currency' });
    expect(screen.getAllByTestId('results-price-currencies-row')).toHaveLength(2);
    expect(prices.textContent).toContain('EUR');
    expect(screen.queryByTestId('quick-sync-result-errors-PricebookEntry')).toBeNull();
  });

  it('says on an object what the run notes of it, the target having refused none of its records', async () => {
    render(
      <QuickSyncPreviewStep
        {...defaultProps}
        result={{
          ...mockResult,
          objectResults: [
            {
              objectApiName: 'FeedItem',
              operation: 'insert',
              processed: 2,
              success: 2,
              failed: 0,
              skipped: 3,
              conflictCount: 0,
              errors: ['3 tracked changes left out: the platform writes them itself.'],
            },
          ],
        }}
      />,
    );

    expect((await screen.findByTestId('quick-sync-result-notes-FeedItem')).textContent).toBe(
      '3 tracked changes left out: the platform writes them itself.',
    );
    expect(screen.queryByTestId('quick-sync-result-refusals')).toBeNull();
  });

  it('calls a run a cancel stopped cancelled, not partial', () => {
    render(
      <QuickSyncPreviewStep
        {...defaultProps}
        result={{ ...mockResult, status: 'partial', cancelled: true }}
      />,
    );

    expect(screen.getByTestId('quick-sync-result-sentence').textContent).toMatch(
      /^Stopped after syncing /,
    );
  });

  it('calls onExecute when its Sync into button is clicked', () => {
    const onExecute = vi.fn();
    render(<QuickSyncPreviewStep {...defaultProps} onExecute={onExecute} />);

    fireEvent.click(screen.getByTestId('quick-sync-go-btn'));
    expect(onExecute).toHaveBeenCalledTimes(1);
  });

  it('offers to remove what the run created, as the Sync tab does, and says a second run inserts again', async () => {
    // Quick Sync inserts every record: a wrong pick, or a run started twice,
    // was taken back from the History tab alone, which nothing here named.
    mockPostMessage.mockClear();
    const created = {
      ...mockResult,
      created: {
        runId: 'run-quick',
        objects: [{ objectApiName: 'Account', count: 500 }],
        files: 0,
      },
    };
    render(<QuickSyncPreviewStep {...defaultProps} result={created} />);

    // The removal card is a chunk of its own: it asks once it is drawn.
    await waitFor(() =>
      expect(sentAll('sync:removal:info').map((message) => message.payload)).toEqual([
        { runId: 'run-quick' },
      ]),
    );
    answer('sync:removal:info', 'sync:removal:info:response', {
      info: {
        runId: 'run-quick',
        configId: 'cfg-1',
        configName: 'Quick Sync',
        sourceOrgId: 'org-src',
        targetOrgId: 'org-tgt',
        startedAt: '2026-10-21T08:00:00.000Z',
        endedAt: '2026-10-21T08:01:00.000Z',
        created: 500,
        left: [{ objectApiName: 'Account', count: 500 }],
      },
    });
    expect(
      within(screen.getByTestId('quick-sync-result-removal')).getByTestId('sync-removal-remove')
        .textContent,
    ).toBe('Delete what this run created');
    expect(screen.getByTestId('quick-sync-again-inserts').textContent).toContain(
      'a Quick Sync inserts these records a second time',
    );

    // Deleted from this very page, there is no first copy left to double.
    act(() =>
      useRunDeletionStore
        .getState()
        .note('run-quick', { at: '2026-12-30T10:00:00.000Z', whole: true }),
    );
    expect(screen.queryByTestId('quick-sync-again-inserts')).toBeNull();
    expect(screen.getByTestId('quick-sync-result-deleted').textContent).toContain(
      'The records this run created were deleted on',
    );
    act(() => useRunDeletionStore.setState({ byRun: {} }));
  });

  it('offers no removal for a run that created nothing', () => {
    mockPostMessage.mockClear();
    render(<QuickSyncPreviewStep {...defaultProps} result={mockResult} />);

    expect(sentAll('sync:removal:info')).toEqual([]);
    expect(screen.queryByTestId('quick-sync-again-inserts')).toBeNull();
  });

  it('opens the run in the history, by its operation id', () => {
    const onOpenHistory = vi.fn();
    render(
      <QuickSyncPreviewStep {...defaultProps} result={mockResult} onOpenHistory={onOpenHistory} />,
    );

    fireEvent.click(screen.getByTestId('quick-sync-open-history'));
    expect(onOpenHistory).toHaveBeenCalledWith('op-1');
  });

  it('names what still ran of its mute where the records hold another record type', () => {
    render(
      <QuickSyncPreviewStep
        {...defaultProps}
        result={{
          ...mockResult,
          mutedAutomation: {
            state: 'muted',
            assigned: ['Bypass_Automation'],
            held: [],
            permissions: ['Bypass_Flows'],
            silenced: [],
            stillRan: [
              { objectApiName: 'Contact', kind: 'flow', name: 'Contact Welcome', why: 'noBypass' },
            ],
            released: true,
          },
          objectResults: [
            {
              objectApiName: 'Contact',
              operation: 'insert' as const,
              processed: 2,
              success: 2,
              failed: 0,
              skipped: 0,
              conflictCount: 0,
              errors: [],
              recordTypeGiven: {
                objectApiName: 'Contact',
                rows: 2,
                why: { masterInSource: 2 },
                predicted: { developerName: 'Retail', label: 'Retail', basis: 'userDefault' },
                readBack: {
                  read: 2,
                  types: [{ developerName: 'Partner', label: 'Partner', rows: 2 }],
                },
              },
            },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('quick-sync-result-written-Contact').textContent).toContain(
      'Contact Welcome',
    );
  });

  it('says what the run did with emails and phone numbers, and the rows linked or written without a lookup, with no refusal listed', () => {
    const contacts = {
      objectApiName: 'Contact',
      operation: 'insert' as const,
      processed: 3,
      success: 2,
      failed: 0,
      skipped: 1,
      conflictCount: 0,
      errors: [],
      linkedToExisting: { records: 1, refusal: 'DUPLICATES_DETECTED: Use one of these records?' },
      lookupsLeftOut: [{ records: 2, fields: ['OwnerId'], reason: 'notInTarget' as const }],
    };
    render(
      <QuickSyncPreviewStep
        {...defaultProps}
        result={{
          ...mockResult,
          objectResults: [contacts],
          contactPoints: {
            neutralized: true,
            fields: [{ objectApiName: 'Contact', field: 'Email', kind: 'email', values: 2 }],
            values: 2,
          },
        }}
      />,
    );

    expect(screen.getByTestId('forge-results-contact-points-summary').textContent).toContain(
      'Neutralized before writing: 2 values in 1 field.',
    );
    const written = screen.getByTestId('quick-sync-result-written-Contact');
    expect(written.textContent).toContain(
      '1 record linked to a record the target org already holds, not written',
    );
    expect(written.textContent).toContain(
      '2 records written without OwnerId: they named records the target org does not have.',
    );
    // Listed among the refusals, each read "1 × …" in red.
    expect(screen.queryByTestId('quick-sync-result-errors-Contact')).toBeNull();
  });

  it('calls onReset when New Quick Sync button is clicked', () => {
    const onReset = vi.fn();
    render(<QuickSyncPreviewStep {...defaultProps} result={mockResult} onReset={onReset} />);

    fireEvent.click(screen.getByTestId('quick-sync-new-btn'));
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
