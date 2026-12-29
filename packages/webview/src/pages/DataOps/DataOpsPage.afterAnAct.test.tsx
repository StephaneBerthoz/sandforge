import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { sandboxOrg, settle, type SentMessage } from '../../hooks/testing/hostDouble';
import { useOrgStore } from '../../stores/useOrgStore';
import { DataOpsPage } from './DataOpsPage';

/*
 * What the page says and offers once an act asked for on it ended, drawn with
 * its real hooks: the extension's answers are posted as it posts them.
 */
const host = await vi.hoisted(async () =>
  (await import('../../hooks/testing/hostDouble')).createHostDouble(),
);
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.api,
  getVscodeApi: () => host.api,
}));

const TEMPLATE = {
  id: 'tpl-1',
  name: 'GDPR',
  description: '',
  complianceFramework: 'gdpr',
  rules: [{ fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' }],
};

/** What DataOps erased, as the listing and the refusal of a restore name it. */
const erased = (at: string) => ({ objects: ['Contact'], at });
const FIRST = '2026-12-28T10:00:00.000Z';
const LATER = '2026-12-28T11:30:00.000Z';

/** The backup and the set listed; what was erased since is set by each test. */
let erasedSince: { objects: string[]; at: string } | undefined;
const backup = () => ({
  operationId: 'op-1',
  orgId: 'org-1',
  status: 'completed',
  timestamp: '2026-12-28T09:00:00.000Z',
  objectResults: [{ objectApiName: 'Contact', recordCount: 5, sizeBytes: 100, status: 'success' }],
  totalRecords: 5,
  ...(erasedSince ? { erasedSince } : {}),
});
const slice = (index: number) => ({
  index,
  objectApiName: 'Contact',
  snapshotId: `set-1-s000${index}`,
  rows: 200,
  masked: 0,
  refused: 0,
  deletedSince: 0,
  nothingToMask: 0,
  state: 'snapshotted',
});
const set = () => ({
  setId: 'set-1',
  orgId: 'org-1',
  kind: 'backup',
  state: 'done',
  startedAt: '2026-12-28T09:00:00.000Z',
  lastActivityAt: '2026-12-28T09:10:00.000Z',
  size: 200,
  totalRecords: 400,
  slices: [slice(1), slice(2)],
  ...(erasedSince ? { erasedSince } : {}),
});

const NOTHING_RUNS = {
  act: 'restore',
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

const ANSWERS: Record<string, (asked: SentMessage) => [string, unknown]> = {
  'dataops:anonymization-templates': () => [
    'dataops:anonymization-templates:response',
    { templates: [TEMPLATE] },
  ],
  'backup:list': () => ['backup:list:result', { backups: [backup()], sets: [set()] }],
  'backup:objects': () => ['backup:objects:response', { objects: ['Contact'] }],
  'dataops:automation': () => ['dataops:automation:response', NOTHING_RUNS],
  'dataops:anonymize:coverage': (asked) => [
    'dataops:anonymize:coverage:response',
    {
      orgId: asked.payload?.orgId,
      templateId: asked.payload?.templateId,
      objects: [{ objectApiName: 'Contact', count: 5, backedUp: 5, truncated: false }],
    },
  ],
};

const answered = new Set<string>();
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

async function openPage(tab?: string): Promise<void> {
  render(<DataOpsPage />);
  await answerAll();
  await screen.findByTestId('anonymize-panel');
  if (tab !== undefined) {
    fireEvent.click(screen.getByTestId(`page-tab-${tab}`));
    await answerAll();
  }
}

const box = () => screen.getByTestId('restore-accept-erased') as HTMLInputElement;

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr);
});
beforeEach(() => {
  host.clear();
  answered.clear();
  erasedSince = undefined;
  useOrgStore.setState({
    orgs: [sandboxOrg('org-1', 'uat'), sandboxOrg('org-2', 'dev')],
    selectedOrgId: 'org-1',
  });
});
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
});

describe('DataOpsPage once a restore is refused for a person erased since', () => {
  /** The refusal the extension answers, its sentence in English. */
  const refuse = (at: string, afterList = false): void => {
    erasedSince = erased(at);
    host.answerLast('dataops:rollback', 'dataops:error', {
      message:
        "DataOps erased a person's records from uat (Contact) … tick “Bring back the people " +
        "erased since” in the restore's question to restore all the same. Nothing was written.",
      code: 'RESTORE_PREDATES_ERASURE',
      retryable: false,
      orgId: 'org-1',
      erasedSince: erased(at),
      ...(afterList ? { afterList: true } : {}),
    });
  };

  it('keeps the question open on the new list, what was ticked kept but the box of that list', async () => {
    await i18n.changeLanguage('fr');
    await openPage('backup');
    fireEvent.click(screen.getByTestId('restore-btn-op-1'));
    await answerAll();
    // The list read before the erasure: its question had no box for it.
    expect(screen.queryByTestId('restore-accept-erased')).toBeNull();
    fireEvent.click(screen.getByTestId('restore-rewrite-all'));
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    refuse(FIRST);
    await answerAll();

    const { accept, refused } = fr.dataops.restoreConfirm.erasedSince;
    expect(screen.getByLabelText(accept)).toBe(box());
    expect(box()).not.toBeChecked();
    expect(screen.getByTestId('restore-erased-refused')).toHaveTextContent(refused);
    expect(screen.getByTestId('restore-rewrite-all')).toBeChecked();
    // The tab keeps the refusal, by the label the box has there.
    expect(screen.getByTestId('dataops-error')).toHaveTextContent(`« ${accept} »`);
    expect(screen.getByTestId('dataops-error')).not.toHaveTextContent('Bring back');

    fireEvent.click(box());
    expect(screen.queryByTestId('restore-erased-refused')).toBeNull();
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(host.sent('dataops:rollback').at(-1)?.payload).toMatchObject({
      operationId: 'op-1',
      rewriteAll: true,
      acceptErased: true,
      erasedShownAt: FIRST,
    });
  });

  it('asks again of the slice named, once a person is erased after the list accepted was read', async () => {
    erasedSince = erased(FIRST);
    await openPage('backup');
    fireEvent.click(screen.getByTestId('restore-set-set-1-toggle'));
    fireEvent.click(screen.getByTestId('restore-set-set-1-slices-2-restore'));
    await answerAll();
    fireEvent.click(box());
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    refuse(LATER, true);
    await answerAll();

    expect(box()).not.toBeChecked();
    expect(screen.getByTestId('restore-erased-refused')).toBeInTheDocument();
    fireEvent.click(box());
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(host.sent('dataops:rollback').at(-1)?.payload).toMatchObject({
      operationId: 'set-1',
      slices: [2],
      erasedShownAt: LATER,
    });
  });

  it('asks once: closed, the question does not open again with the tab', async () => {
    await openPage('backup');
    fireEvent.click(screen.getByTestId('restore-btn-op-1'));
    await answerAll();
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    refuse(FIRST);
    await answerAll();
    fireEvent.click(screen.getByTestId('danger-dismiss-btn'));
    await answerAll();

    fireEvent.click(screen.getByTestId('page-tab-anonymize'));
    await answerAll();
    fireEvent.click(screen.getByTestId('page-tab-backup'));
    await answerAll();
    expect(screen.queryByTestId('restore-accept-erased')).toBeNull();
    expect(screen.getByTestId('dataops-error')).toBeInTheDocument();
  });

  it('waits for the org of the restore, refused while another one is shown', async () => {
    await openPage('backup');
    fireEvent.click(screen.getByTestId('restore-btn-op-1'));
    await answerAll();
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    act(() => useOrgStore.getState().selectOrg('org-2'));
    await answerAll();
    refuse(FIRST);
    await answerAll();
    expect(screen.queryByTestId('restore-accept-erased')).toBeNull();

    act(() => useOrgStore.getState().selectOrg('org-1'));
    await answerAll();
    expect(screen.getByTestId('restore-erased-refused')).toBeInTheDocument();
  });
});
