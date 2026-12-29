import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import '../../i18n';
import { sandboxOrg, settle } from '../../hooks/testing/hostDouble';
import { useOrgStore } from '../../stores/useOrgStore';
import { previewAnswer, runResultOf, scopeAnswer } from './empty/testing/emptyAnswers';
import { DataOpsPage } from './DataOpsPage';

/*
 * The Emptying and Cleanup tabs left while an act of theirs runs, with the
 * hooks that ask the extension: the run is found again, its Stop and its
 * result with it.
 */
const host = await vi.hoisted(async () =>
  (await import('../../hooks/testing/hostDouble')).createHostDouble(),
);
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.api,
  getVscodeApi: () => host.api,
}));

/** What a scan of Account answers: two records not modified for a year. */
const SCANNED = {
  orgId: 'org-1',
  staleDays: 365,
  scannedAt: '2026-09-23T10:00:00.000Z',
  orphanThreshold: 0.9,
  bounds: { duplicateGroupLimit: 2000, duplicateSample: 20, singleFieldQueries: 20 },
  objects: [
    {
      status: 'scanned',
      objectApiName: 'Account',
      label: 'Account',
      totalRecords: 10,
      stale: { days: 365, records: 2 },
      orphans: [],
      duplicates: null,
      keyFields: [],
      errors: [],
    },
  ],
};

/** The review of their delete, and the delete once it ran. */
const PLANNED = {
  objectApiName: 'Account',
  dryRun: true,
  plan: { objectApiName: 'Account', label: 'Account', records: 2, related: [], uncounted: [] },
  truncated: false,
};
const DELETED = {
  ...PLANNED,
  dryRun: false,
  outcome: {
    status: 'success',
    done: 2,
    failed: 0,
    objects: [{ objectApiName: 'Account', done: 2, failed: 0 }],
    errors: [],
  },
};

/** What the org runs as they go: nothing. */
const NOTHING_FIRES = {
  act: 'cleanup',
  objects: [{ objectApiName: 'Account', records: 2 }],
  steps: { delete: ['Account'] },
  automation: {
    objectsRead: ['Account'],
    objects: [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 1,
  },
  lines: [],
  emails: [],
  emailsAsk: false,
  refusals: [],
};

/** The page, on the tab asked. */
async function openOn(tab: 'emptying' | 'cleanup'): Promise<void> {
  render(<DataOpsPage />);
  await settle();
  host.answerLast('backup:list', 'backup:list:result', { backups: [] });
  host.answerLast('dataops:anonymization-templates', 'dataops:anonymization-templates:response', {
    templates: [],
  });
  await go(tab);
}

/**
 * Whether an element is on screen: inside no panel kept out of sight. The
 * page fades in, which jsdom never plays, so visibility says nothing here.
 */
const onScreen = (element: HTMLElement): boolean => element.closest('[hidden]') === null;

async function go(tab: string): Promise<void> {
  fireEvent.click(screen.getByTestId(`page-tab-${tab}`));
  await settle();
}

async function pick(orgId: string): Promise<void> {
  act(() => useOrgStore.getState().selectOrg(orgId));
  await settle();
}

/** Type the org's name in the confirmation open, and confirm. */
async function confirm(name: string): Promise<void> {
  fireEvent.change(screen.getByTestId('danger-input'), { target: { value: name } });
  fireEvent.click(screen.getByTestId('danger-confirm-btn'));
  await settle();
}

/** Simulate, then empty Contact in `uat`: the run is sent and left unanswered. */
async function emptyUat(): Promise<void> {
  await openOn('emptying');
  await screen.findByTestId('empty-panel');
  // Asked by an effect of the panel, which a loaded machine runs after it is found.
  await waitFor(() => expect(host.sent('dataops:empty:scope')).not.toHaveLength(0));
  host.answerLast('dataops:empty:scope', 'dataops:empty:scope:response', scopeAnswer());
  await settle();
  fireEvent.click(screen.getByTestId('empty-pick-option-Contact'));
  fireEvent.click(screen.getByTestId('empty-objects-preview'));
  host.answerLast('dataops:empty:preview', 'dataops:empty:preview:response', previewAnswer());
  await settle();
  fireEvent.click(screen.getByTestId('empty-preview-empty'));
  await settle();
  await confirm('uat');
  expect(host.sent('dataops:empty:run')).toHaveLength(1);
  expect(onScreen(screen.getByTestId('empty-outcome-stop'))).toBe(true);
}

describe('DataOpsPage once the tab of a run is left', () => {
  beforeEach(() => {
    host.clear();
    useOrgStore.setState({
      orgs: [sandboxOrg('org-1', 'uat'), sandboxOrg('org-2', 'dev')],
      selectedOrgId: 'org-1',
    });
  });
  afterEach(cleanup);

  it('finds an emptying under way again, its Stop with it, and its result once it ends', async () => {
    await emptyUat();

    await go('backup');
    expect(onScreen(screen.getByTestId('empty-panel'))).toBe(false);
    await go('emptying');
    expect(onScreen(screen.getByTestId('empty-outcome-stop'))).toBe(true);

    host.answerLast('dataops:empty:run', 'dataops:empty:run:response', {
      result: runResultOf(),
      notices: [
        { code: 'EMPTY_REFUSED_AGAIN', params: { count: 2, formatted: 2 }, message: 'Host.' },
      ],
    });
    await settle();
    expect(onScreen(screen.getByTestId('empty-result'))).toBe(true);
    expect(screen.getByTestId('empty-result-notes')).toHaveTextContent(
      'The org refused again the 2 records this emptying had left',
    );
  });

  it('draws the backups once their tab is opened, its code fetched then', async () => {
    await openOn('emptying');
    expect(screen.queryByTestId('backup-panel')).not.toBeInTheDocument();

    await go('backup');
    expect(await screen.findByTestId('backup-panel')).toBeInTheDocument();
  });

  it('keeps the result of an emptying that ended under another tab until it was seen', async () => {
    await emptyUat();
    await go('backup');
    host.answerLast('dataops:empty:run', 'dataops:empty:run:response', { result: runResultOf() });
    await settle();
    expect(onScreen(screen.getByTestId('empty-result'))).toBe(false);

    await go('emptying');
    expect(onScreen(screen.getByTestId('empty-result'))).toBe(true);
    await go('backup');
    expect(screen.queryByTestId('empty-panel')).not.toBeInTheDocument();
  });

  it('shows another org its own emptying, and stops the run on the org it empties', async () => {
    await emptyUat();

    await pick('org-2');
    const shown = screen.getAllByTestId('empty-panel').filter(onScreen);
    expect(shown).toHaveLength(1);
    expect(within(shown[0]).queryByTestId('empty-outcome-stop')).not.toBeInTheDocument();
    expect(host.sent('dataops:empty:scope').at(-1)?.payload?.orgId).toBe('org-2');

    await pick('org-1');
    fireEvent.click(screen.getByTestId('empty-outcome-stop'));
    expect(host.sent('dataops:empty:cancel').at(-1)?.payload).toEqual({
      operationId: host.sent('dataops:empty:run')[0].id,
    });
  });

  it('finds a cleanup’s delete again, and what it deleted once it ends', async () => {
    await openOn('cleanup');
    await screen.findByTestId('cleanup-panel');
    await waitFor(() => expect(host.sent('seed:describe-global')).not.toHaveLength(0));
    host.answerLast('seed:describe-global', 'seed:describe-global:response', {
      objects: [{ apiName: 'Account', label: 'Account' }],
    });
    await settle();
    fireEvent.click(screen.getByTestId('cleanup-object-option-Account'));
    fireEvent.click(screen.getByTestId('cleanup-scan-btn'));
    host.answerLast('dataops:cleanup:scan', 'dataops:cleanup:scan:response', SCANNED);
    await settle();
    fireEvent.click(screen.getByTestId('cleanup-stale-delete'));
    host.answerLast('dataops:cleanup:delete', 'dataops:cleanup:delete:response', PLANNED);
    await settle();
    fireEvent.click(screen.getByTestId('cleanup-delete-btn'));
    await settle();
    host.answerLast('dataops:automation', 'dataops:automation:response', NOTHING_FIRES);
    await settle();
    await confirm('uat');
    expect(host.sent('dataops:cleanup:delete').at(-1)?.payload?.dryRun).toBe(false);

    await go('backup');
    host.answerLast('dataops:cleanup:delete', 'dataops:cleanup:delete:response', DELETED);
    await settle();
    expect(onScreen(screen.getByTestId('cleanup-panel'))).toBe(false);

    await go('cleanup');
    expect(onScreen(screen.getByTestId('cleanup-review'))).toBe(true);
    expect(onScreen(screen.getByTestId('removal-outcome'))).toBe(true);
  });
});
