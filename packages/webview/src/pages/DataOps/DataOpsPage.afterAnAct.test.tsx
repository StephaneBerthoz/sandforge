import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import i18n from '../../i18n';
import en from '../../i18n/locales/en.json';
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
/** When the masking left stopped on the org did, as the list of templates names it. */
let stoppedAt: string | undefined;
/** Backups listed beside the first. */
let taken: string[];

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
    {
      templates: [TEMPLATE],
      ...(stoppedAt
        ? { stoppedShort: { orgId: 'org-1', templateId: 'tpl-1', at: stoppedAt } }
        : {}),
    },
  ],
  'backup:list': () => [
    'backup:list:result',
    {
      backups: [backup(), ...taken.map((operationId) => ({ ...backup(), operationId }))],
      sets: [set()],
    },
  ],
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
  stoppedAt = undefined;
  taken = [];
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
    expect(await screen.findByTestId('restore-errors-Contact')).toHaveTextContent(
      '2 × FIELD_CUSTOM_VALIDATION_EXCEPTION (Email)',
    );
    expect(screen.getByTestId('restore-errors-Contact')).toHaveTextContent(
      'A contact keeps its email',
    );
  });
});

describe('DataOpsPage once a restore had only part of its backup', () => {
  /** Restore the backup, the org refusing nothing; what the backup lacked is `more`. */
  async function restore(more: Record<string, unknown>): Promise<void> {
    await openPage('backup');
    fireEvent.click(screen.getByTestId('restore-btn-op-1'));
    await answerAll();
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    host.answerLast('dataops:rollback', 'dataops:rollback:response', {
      operationId: 'op-1',
      status: 'partial',
      message: 'Rollback partial: 550 restored',
      totalRestored: 550,
      totalFailed: 0,
      totalUnchanged: 0,
      errors: [],
      ...more,
    });
    await answerAll();
  }

  it('names under the result the records it did not put back, and why', async () => {
    await i18n.changeLanguage('fr');
    await restore({
      partial: true,
      shortfall: [{ objectApiName: 'Contact', held: 550, of: 1000, why: 'not_found' }],
    });

    expect(screen.getByTestId('restore-shortfall').textContent).toMatch(
      /les autres restent tels quels : Contact, 550 sur les 1\s000 qu'elle liste \(les autres ne sont plus sur cette machine\)\.$/u,
    );
  });

  it('says for which fields the masking still counts, though every record is back', async () => {
    await restore({ maskingLifted: false, maskingCounts: { fields: ['Contact.Email'] } });

    expect(screen.getByTestId('restore-masking').textContent).toBe(
      en.dataops.slices.set.stillCounts.replace('{{fields}}', 'Contact.Email'),
    );
    expect(screen.queryByTestId('restore-shortfall')).toBeNull();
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
  /**
   * Mask the five contacts, the org refusing `refused` of them; what a run in
   * slices adds is `more`. Not `resumable`, nothing was kept of where it stopped.
   */
  async function mask(
    refused: number,
    more: Record<string, unknown> = {},
    resumable = true,
  ): Promise<void> {
    fireEvent.change(screen.getByTestId('template-select'), { target: { value: 'tpl-1' } });
    await answerAll();
    fireEvent.click(screen.getByTestId('apply-btn'));
    await answerAll();
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'uat' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    const { id } = host.sent('dataops:anonymize').at(-1) ?? { id: '' };
    if (resumable) {
      checkpoint = {
        id,
        savedAt: LATER,
        objects: [{ objectApiName: 'Contact', done: true, toReadBack: 0, toRetry: refused }],
      };
    }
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
      valuesKeptIn: `${id}-snapshot`,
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
    expect(screen.getByTestId('anonymize-snapshot-taken').textContent).toBe(
      `${count(snapshot.nothingToRestore_other, 5)} ${snapshot.neededByResume}`,
    );
    expect(screen.queryByTestId('anonymize-open-restore')).toBeNull();
    expect(screen.queryByTestId(/^masking-verify/)).toBeNull();
    expect(screen.getByTestId('resume-btn')).toBeEnabled();
  });

  it('says that the backup of a masking refused whole can be deleted once no run is left to resume', async () => {
    await openPage();
    await mask(5, {}, false);

    const { snapshot } = en.dataops;
    expect(screen.queryByTestId('resume-btn')).toBeNull();
    expect(screen.getByTestId('anonymize-snapshot-taken').textContent).toBe(
      `${count(snapshot.nothingToRestore_other, 5)} ${snapshot.notNeeded}`,
    );
  });

  it('says neither while it reads whether a run is left to resume, nor when that cannot be read', async () => {
    await openPage();
    const read = ANSWERS['dataops:anonymize:coverage'];
    let asked = 0;
    ANSWERS['dataops:anonymize:coverage'] = (message) =>
      ++asked === 1
        ? read(message)
        : ['dataops:error', { message: 'INVALID_SESSION_ID', code: 'READ_FAILED' }];
    try {
      await mask(5, {}, false);
    } finally {
      ANSWERS['dataops:anonymize:coverage'] = read;
    }

    expect(asked).toBeGreaterThan(1);
    expect(screen.getByTestId('anonymize-snapshot-taken').textContent).toBe(
      count(en.dataops.snapshot.nothingToRestore_other, 5),
    );
  });

  it('says how many it refused of a masking it wrote part of, which can be restored and verified', async () => {
    await openPage();
    await mask(2);

    expect(screen.getByTestId('anonymize-ended')).toHaveTextContent(
      'The masking of uat ended. 3 records processed. The org refused 2 records, which keep ' +
        'their original values.',
    );
    expect(screen.getByTestId('anonymize-errors-Contact')).toHaveTextContent('2 × ');
    expect(screen.getByTestId('anonymize-open-restore')).toBeEnabled();
    expect(screen.getByTestId(/^masking-verify-.*-snapshot$/)).toBeInTheDocument();
  });

  it.each([
    ['a resume and a restore, of a run that left both', true, undefined, 'UntilResume', true],
    ['a new masking, once no run is left to resume', false, undefined, 'InClear', true],
    ['no restore, of a run that kept no value', true, null, 'UntilResume', false],
  ] as const)(
    'names for a record that may be masked %s',
    async (_says, resumable, keptIn, typed, restored) => {
      await openPage();
      await mask(
        2,
        {
          objects: [{ objectApiName: 'Contact', mayBeMasked: 1, mayBeMaskedIds: ['003A'] }],
          ...(keptIn === null ? { snapshot: undefined, valuesKeptIn: null } : {}),
        },
        resumable,
      );

      const { maskedValues } = en;
      expect(screen.getByTestId('anonymize-object-notes').textContent).toBe(
        [
          maskedValues.mayBeMasked_one
            .replace('{{formatted}}', '1')
            .replace('{{object}}', 'Contact')
            .replace('{{ids}}', '003A'),
          maskedValues[`mayBeMasked${typed}`],
          ...(resumable ? [] : [maskedValues.mayBeMaskedAnew]),
          ...(restored ? [maskedValues.mayBeMaskedRestored_one] : []),
        ].join(' '),
      );
    },
  );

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

describe('DataOpsPage once an act made what it read false', () => {
  /** The Masking tab on the template, its latest backup holding none of the five contacts. */
  async function openCoverage(): Promise<void> {
    backedUp = 0;
    await openPage();
    fireEvent.change(screen.getByTestId('template-select'), { target: { value: 'tpl-1' } });
    await answerAll();
    expect(inBackup()).toBe('0');
  }
  /** What the card "What a restore can give back" says the latest backup holds. */
  const inBackup = () =>
    screen.getByTestId('restore-coverage-Contact').querySelectorAll('td')[1].textContent;
  /** How many times the org was asked for its counts since the last call. */
  let counted = 0;
  const countsAsked = (): number => {
    const all = host.sent('dataops:anonymize:coverage').length;
    const since = all - counted;
    counted = all;
    return since;
  };
  beforeEach(() => {
    counted = 0;
  });
  /** Restore the first backup, and come back to the Masking tab while it goes. */
  async function restoreThenMasking(): Promise<string> {
    fireEvent.click(screen.getByTestId('page-tab-backup'));
    await answerAll();
    fireEvent.click(screen.getByTestId('restore-btn-op-1'));
    await answerAll();
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    fireEvent.click(screen.getByTestId('page-tab-anonymize'));
    await answerAll();
    return host.sent('dataops:rollback').at(-1)?.id ?? '';
  }
  const lists = () => host.sent('backup:list').length;

  it('says what the backup taken from the tab holds, the org counted once more', async () => {
    await openCoverage();
    countsAsked();
    fireEvent.click(screen.getByTestId('create-backup-btn'));
    const { id } = host.sent('backup:execute')[0];
    backedUp = 5;
    taken = [id];
    // Told to every page as the run ends, then answered to the one that asked.
    host.post('operation:completed', { operationId: id, result: {} });
    host.answerLast('backup:execute', 'dataops:backup:response', { operationId: id });
    await answerAll();
    expect(inBackup()).toBe('5');
    expect(countsAsked()).toBe(1);
  });

  it('says that a backup deleted from another part of the page is gone', async () => {
    await openCoverage();
    backedUp = 5;
    host.post('operation:completed', { operationId: 'schedule-1', result: {} });
    await answerAll();
    expect(inBackup()).toBe('5');
    backedUp = 0;
    host.post('backup:delete:result', { orgId: 'org-1', deleted: ['op-1'] }, 'asked-elsewhere');
    await answerAll();
    expect(inBackup()).toBe('0');
  });

  it.each([
    ['ended', 'dataops:rollback:response', { status: 'success', totalRestored: 5, errors: [] }],
    ['refused', 'dataops:error', { message: 'Refused', code: 'OTHER', retryable: false }],
  ])('reads the list and the counts again once a restore %s', async (_how, type, payload) => {
    await openCoverage();
    const id = await restoreThenMasking();
    countsAsked();
    const listed = lists();
    backedUp = 5;
    host.post('operation:completed', { operationId: id, result: {} });
    host.answerLast('dataops:rollback', type, payload);
    await answerAll();
    expect(inBackup()).toBe('5');
    expect(countsAsked()).toBe(1);
    expect(lists()).toBe(listed + 1);
  });

  it('reads them again once an erasure ends', async () => {
    await openCoverage();
    const listed = lists();
    backedUp = 4;
    host.post('dataops:dsr:erase:response', { orgId: 'org-1' }, 'erasure-1');
    await answerAll();
    expect(inBackup()).toBe('4');
    expect(lists()).toBe(listed + 1);
  });

  it('asks the org nothing for a tab that shows no count', async () => {
    await openCoverage();
    fireEvent.click(screen.getByTestId('page-tab-backup'));
    await answerAll();
    countsAsked();
    const listed = lists();
    host.post('operation:failed', { operationId: 'schedule-1', error: 'x', retryable: false });
    await answerAll();
    expect(lists()).toBe(listed + 1);
    expect(countsAsked()).toBe(0);
  });

  it('waits to be shown again to read what ended while it was hidden, once for all of it', async () => {
    await openCoverage();
    countsAsked();
    backedUp = 5;
    host.post('panel:visibility', { visible: false });
    host.post('operation:completed', { operationId: 'schedule-1', result: {} });
    host.post('operation:completed', { operationId: 'schedule-2', result: {} });
    await answerAll();
    expect(countsAsked()).toBe(0);
    host.post('panel:visibility', { visible: true });
    await answerAll();
    expect(inBackup()).toBe('5');
    expect(countsAsked()).toBe(1);
  });

  it.each([
    [
      'the panel',
      () => {
        host.post('panel:visibility', { visible: false });
        host.post('panel:visibility', { visible: true });
      },
    ],
    [
      'the window',
      () =>
        act(() => {
          window.dispatchEvent(new Event('blur'));
          window.dispatchEvent(new Event('focus'));
        }),
    ],
  ])(
    'sees on return to %s what another VS Code window did, and asks the org only then',
    async (_what, comeBack) => {
      await openCoverage();
      countsAsked();
      const listed = lists();
      comeBack();
      await answerAll();
      expect(lists()).toBe(listed + 1);
      expect(countsAsked()).toBe(0);

      backedUp = 5;
      taken = ['op-of-another-window'];
      comeBack();
      await answerAll();
      expect(inBackup()).toBe('5');
      expect(countsAsked()).toBe(1);
    },
  );

  it('sees on return that another window carried on the masking left stopped, which takes no backup', async () => {
    const stoppedOn = (at: string, toRetry: number): void => {
      stoppedAt = at;
      checkpoint = {
        id: 'run-1',
        savedAt: at,
        objects: [{ objectApiName: 'Contact', done: true, toReadBack: 0, toRetry }],
      };
    };
    const comeBack = async (): Promise<void> => {
      host.post('panel:visibility', { visible: false });
      host.post('panel:visibility', { visible: true });
      await answerAll();
    };
    // Opened on the template of that run, which nobody picked.
    stoppedOn(FIRST, 5);
    await openPage();
    expect(screen.getByTestId('resume-hint')).toHaveTextContent('left 5 as they were');
    countsAsked();
    await comeBack();
    expect(countsAsked()).toBe(0);

    stoppedOn(LATER, 2);
    await comeBack();
    expect(screen.getByTestId('resume-hint')).toHaveTextContent('left 2 as they were');
    expect(countsAsked()).toBe(1);

    [stoppedAt, checkpoint] = [undefined, undefined];
    await comeBack();
    expect(screen.queryByTestId('resume-btn')).toBeNull();
    expect(countsAsked()).toBe(1);
    // Its end leaves the tab on the template it is about.
    expect(screen.getByTestId('template-select')).toHaveValue('tpl-1');
  });

  it('closes the question of a run that ended elsewhere meanwhile, says so, and masks nothing', async () => {
    checkpoint = {
      id: 'run-1',
      savedAt: LATER,
      objects: [{ objectApiName: 'Contact', done: false, toReadBack: 0, toRetry: 0 }],
    };
    await openCoverage();
    fireEvent.click(screen.getByTestId('resume-btn'));
    await answerAll();
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'uat' } });
    checkpoint = undefined;
    host.post('operation:completed', { operationId: 'another-run', result: {} });
    await answerAll();
    expect(screen.queryByTestId('danger-confirm-btn')).toBeNull();
    expect(screen.queryByTestId('resume-btn')).toBeNull();
    expect(screen.getByTestId('resume-over')).toHaveTextContent(
      'Resume is not offered for the last run of this template. The run has finished since',
    );
    expect(host.sent('dataops:anonymize')).toHaveLength(0);
    // Said until another run is asked about: that one is not the run it speaks of.
    fireEvent.click(screen.getByTestId('apply-btn'));
    expect(screen.queryByTestId('resume-over')).toBeNull();
  });

  it('says the refusal that just came, not the one of an act before it', async () => {
    await openCoverage();
    await restoreThenMasking();
    host.answerLast('dataops:rollback', 'dataops:error', {
      message: 'The restore was refused',
      code: 'OTHER',
      retryable: false,
    });
    await answerAll();
    expect(screen.getByTestId('dataops-error')).toHaveTextContent('The restore was refused');
    fireEvent.click(screen.getByTestId('apply-btn'));
    await answerAll();
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'uat' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    host.answerLast('dataops:anonymize', 'dataops:error', {
      message: 'The masking was refused',
      code: 'OTHER',
      retryable: false,
    });
    await answerAll();
    expect(screen.getByTestId('dataops-error')).toHaveTextContent('The masking was refused');
  });
});
