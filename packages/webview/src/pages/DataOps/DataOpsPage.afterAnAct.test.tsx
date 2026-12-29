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

/** What the coverage answers of the latest backup, and of the run that left records. */
let backedUp: number;
let checkpoint: Record<string, unknown> | undefined;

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
      objects: [{ objectApiName: 'Contact', count: 5, backedUp, truncated: false }],
      ...(checkpoint ? { checkpoint } : {}),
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
  backedUp = 5;
  checkpoint = undefined;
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

describe('DataOpsPage once a restore had records refused', () => {
  it('groups under the result why the org refused them', async () => {
    await openPage('backup');
    fireEvent.click(screen.getByTestId('restore-btn-op-1'));
    await answerAll();
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    const example = 'FIELD_CUSTOM_VALIDATION_EXCEPTION: A contact keeps its email [Email]';
    host.answerLast('dataops:rollback', 'dataops:rollback:response', {
      operationId: 'op-1',
      status: 'partial',
      message: 'Rollback partial: 3 restored, 2 rejected by the org',
      totalRestored: 3,
      totalFailed: 2,
      totalUnchanged: 0,
      errors: [],
      refusals: [
        {
          objectApiName: 'Contact',
          records: 2,
          groups: [
            { code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', fields: ['Email'], count: 2, example },
          ],
        },
      ],
    });
    await answerAll();
    expect(screen.getByTestId('restore-errors-Contact')).toHaveTextContent(
      '2 × FIELD_CUSTOM_VALIDATION_EXCEPTION (Email)',
    );
    expect(screen.getByTestId('restore-errors-Contact')).toHaveTextContent(
      'A contact keeps its email',
    );
  });
});

describe('DataOpsPage once a masking had records refused', () => {
  const RULE = 'Un contact garde son e-mail';
  const reason = (count: number) => ({
    code: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
    fields: ['Email'],
    count,
    example: `FIELD_CUSTOM_VALIDATION_EXCEPTION: ${RULE} [Email]`,
  });
  /** Mask the five contacts, the org refusing `refused` of them; what a run in slices adds is `more`. */
  async function mask(refused: number, more: Record<string, unknown> = {}): Promise<void> {
    fireEvent.change(screen.getByTestId('template-select'), { target: { value: 'tpl-1' } });
    await answerAll();
    fireEvent.click(screen.getByTestId('apply-btn'));
    await answerAll();
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'uat' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    const { id } = host.sent('dataops:anonymize').at(-1) ?? { id: '' };
    checkpoint = {
      id,
      savedAt: LATER,
      objects: [{ objectApiName: 'Contact', done: true, toReadBack: 0, toRetry: refused }],
    };
    host.answerLast('dataops:anonymize', 'dataops:anonymize:response', {
      templateId: 'tpl-1',
      status: refused === 5 ? 'failure' : 'partial',
      recordsProcessed: 5 - refused,
      recordsFailed: refused,
      recordsNotMasked: refused,
      objects: [],
      message: `Anonymization failure: ${5 - refused} masked, ${refused} rejected by the org`,
      errors: [],
      refusals: [{ objectApiName: 'Contact', records: refused, groups: [reason(refused)] }],
      ...(refused === 5 ? { wroteNothing: true } : {}),
      snapshot: { operationId: `${id}-snapshot`, totalRecords: 5 },
      ...more,
    });
    await answerAll();
  }
  const count = (text: string, formatted: number): string =>
    text.replace('{{formatted}}', String(formatted)).replace('{{org}}', 'uat');

  it('says that the org refused every record and why, and offers neither Restore nor a verification', async () => {
    await i18n.changeLanguage('fr');
    await openPage();
    await mask(5);

    const { maskingEnded, snapshot, resumeRefusedRecords_other } = fr.dataops;
    expect(screen.getByTestId('anonymize-ended')).toHaveTextContent(
      count(maskingEnded.nothingWritten_other, 5),
    );
    const reasons = screen.getByTestId('anonymize-errors-Contact');
    expect(reasons).toHaveTextContent('5 × FIELD_CUSTOM_VALIDATION_EXCEPTION (Email)');
    expect(reasons).toHaveTextContent(RULE);
    // It read every record: no "stopped before the end".
    expect(screen.getByTestId('resume-hint')).toHaveTextContent(
      resumeRefusedRecords_other.split('{{formatted}}')[1],
    );
    expect(screen.getByTestId('anonymize-snapshot-taken')).toHaveTextContent(
      count(snapshot.nothingToRestore_other, 5),
    );
    expect(screen.queryByTestId('anonymize-open-restore')).toBeNull();
    expect(screen.queryByTestId(/^masking-verify/)).toBeNull();
    expect(screen.getByTestId('resume-btn')).toBeEnabled();
  });

  it('says how many it refused of a masking it wrote part of, which can be restored and verified', async () => {
    await openPage();
    await mask(2);

    expect(screen.getByTestId('anonymize-ended')).toHaveTextContent(
      'Masking of uat ended: 3 records processed. The org refused 2 records, which keep their ' +
        'original values.',
    );
    expect(screen.getByTestId('anonymize-errors-Contact')).toHaveTextContent('2 × ');
    expect(screen.getByTestId('anonymize-open-restore')).toBeEnabled();
    expect(screen.getByTestId(/^masking-verify-.*-snapshot$/)).toBeInTheDocument();
  });

  it('verifies no set of slices whose every record was refused', async () => {
    await openPage();
    const refusedSlice = { ...slice(1), rows: 5, refused: 5, state: 'masked' };
    await mask(5, {
      snapshot: undefined,
      slices: {
        setId: 'set-9',
        size: 200,
        state: 'open',
        objects: [{ objectApiName: 'Contact', slices: [refusedSlice] }],
        lateRecords: 0,
        requestsSpent: 3,
        slicesLeft: false,
      },
    });

    // The slices say how many: said twice, it read as ten.
    expect(screen.getByTestId('anonymize-slices-summary')).toHaveTextContent(
      'The org refused 5 records of these slices',
    );
    expect(screen.getByTestId('anonymize-ended')).not.toHaveTextContent('refused');
    expect(screen.getByTestId('anonymize-errors-Contact')).toHaveTextContent('5 × ');
    expect(screen.queryByTestId(/^masking-verify/)).toBeNull();
  });
});
