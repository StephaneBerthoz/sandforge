import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { MaskingStopped } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { sandboxOrg, settle, type SentMessage } from '../../hooks/testing/hostDouble';
import { useOrgStore } from '../../stores/useOrgStore';
import { DataOpsPage } from './DataOpsPage';

/*
 * A masking the end of a session stopped part way, then the page opened again:
 * what it did in the language of the interface, and Resume with no template to
 * pick a second time.
 */
const host = await vi.hoisted(async () =>
  (await import('../../hooks/testing/hostDouble')).createHostDouble(),
);
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => host.api,
  getVscodeApi: () => host.api,
}));

const templateOf = (id: string, name: string) => ({
  id,
  name,
  description: '',
  complianceFramework: 'gdpr',
  rules: [{ fieldPattern: 'Lead.Email', ruleType: 'fake', description: '' }],
});
const TEMPLATES = [templateOf('tpl-1', 'GDPR'), templateOf('tpl-2', 'Leads')];

const RESUME = { id: 'run-1', savedAt: '2026-12-28T10:00:00.000Z' };
const STOPPED: MaskingStopped = {
  org: 'uat',
  cause: 'session',
  masked: 200,
  nothingToMask: 1,
  left: [{ objectApiName: 'Lead', records: 630 }],
  resume: RESUME,
};

/** The template whose masking stopped short on `org-1`, as the extension says it; none yet. */
let stoppedShort: string | undefined;
/** Whether the org lets the coverage be read. */
let coverageAnswers: boolean;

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

const ANSWERS: Record<string, (asked: SentMessage) => [string, unknown]> = {
  'dataops:anonymization-templates': (asked) => [
    'dataops:anonymization-templates:response',
    {
      templates: TEMPLATES,
      ...(stoppedShort !== undefined && asked.payload?.orgId === 'org-1'
        ? { stoppedShort: { orgId: 'org-1', templateId: stoppedShort } }
        : {}),
    },
  ],
  'backup:list': () => ['backup:list:result', { backups: [] }],
  'backup:objects': () => ['backup:objects:response', { objects: ['Lead'] }],
  'dataops:automation': () => ['dataops:automation:response', NOTHING_RUNS],
  'dataops:anonymize:coverage': (asked) =>
    coverageAnswers
      ? [
          'dataops:anonymize:coverage:response',
          {
            orgId: asked.payload?.orgId,
            templateId: asked.payload?.templateId,
            objects: [{ objectApiName: 'Lead', count: 831, backedUp: 831, truncated: false }],
            ...(stoppedShort === asked.payload?.templateId ? { checkpoint: RESUME } : {}),
          },
        ]
      : [
          'dataops:error',
          { message: 'INVALID_SESSION_ID: Session expired or invalid', code: 'UNKNOWN' },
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

async function openPage(): Promise<void> {
  render(<DataOpsPage />);
  await answerAll();
  await screen.findByTestId('anonymize-panel');
}

/** Answer yes to the question on screen, which asks for the name of the org. */
async function confirm(): Promise<void> {
  await answerAll();
  fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'uat' } });
  fireEvent.click(screen.getByTestId('danger-confirm-btn'));
  await answerAll();
}

const pickedTemplate = (): string =>
  (screen.getByTestId('template-select') as HTMLSelectElement).value;

beforeAll(() => {
  i18n.addResourceBundle('fr', 'translation', fr);
});
beforeEach(() => {
  host.clear();
  answered.clear();
  stoppedShort = undefined;
  coverageAnswers = true;
  useOrgStore.setState({
    orgs: [sandboxOrg('org-1', 'uat'), sandboxOrg('org-2', 'dev')],
    selectedOrgId: 'org-1',
  });
});
afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
});

describe('DataOpsPage once a masking stopped part way', () => {
  it('says what it did in the interface language, and offers Resume though the org can no longer be read', async () => {
    await i18n.changeLanguage('fr');
    await openPage();
    fireEvent.change(screen.getByTestId('template-select'), { target: { value: 'tpl-2' } });
    await answerAll();
    fireEvent.click(screen.getByTestId('apply-btn'));
    await confirm();

    coverageAnswers = false;
    host.answerLast('dataops:anonymize', 'dataops:error', {
      message:
        'INVALID_SESSION_ID: Session expired or invalid — 200 masked (1 more held nothing to ' +
        'mask) before it stopped; 630 still hold their original values (Lead 630).',
      code: 'UNKNOWN',
      retryable: false,
      orgId: 'org-1',
      sessionEnded: true,
      maskingStopped: STOPPED,
    });
    await answerAll();

    const said = screen.getByTestId('dataops-error');
    expect(said).toHaveTextContent(
      "Le masquage de uat s'est arrêté : la session avec l'org a expiré. 200 enregistrements " +
        "masqués. 1 n'avait rien à masquer. 630 gardent leurs valeurs d'origine (Lead 630).",
    );
    expect(said).not.toHaveTextContent('INVALID_SESSION_ID');
    fireEvent.click(screen.getByTestId('resume-btn'));
    await confirm();
    expect(host.sent('dataops:anonymize').at(-1)?.payload).toMatchObject({
      templateId: 'tpl-2',
      resumeFrom: 'run-1',
    });
  });

  it('says in the interface language why a resume is refused once it is asked for', async () => {
    await i18n.changeLanguage('fr');
    stoppedShort = 'tpl-2';
    await openPage();
    fireEvent.click(screen.getByTestId('resume-btn'));
    await confirm();
    host.answerLast('dataops:anonymize', 'dataops:error', {
      message:
        'No resume carries on the last masking run of tpl-2 on org-1 while it goes on: run ' +
        'run-1 is still written by process 4242, alive. Its end says where it stopped, or its ' +
        'journal once that process is gone. The resume masked nothing.',
      code: 'NOTHING_TO_RESUME',
      retryable: false,
      orgId: 'org-1',
    });
    await answerAll();

    const said = screen.getByTestId('dataops-error');
    expect(said).toHaveTextContent(
      "« Reprendre » n’est pas proposé pour la dernière exécution de ce modèle. L'exécution run-1 " +
        'est encore écrite par le processus 4242',
    );
    expect(said).not.toHaveTextContent('No resume carries on');
  });

  it('says at once that the place Resume goes on from was made again', async () => {
    await openPage();
    fireEvent.change(screen.getByTestId('template-select'), { target: { value: 'tpl-2' } });
    await answerAll();
    fireEvent.click(screen.getByTestId('apply-btn'));
    await confirm();

    coverageAnswers = false;
    host.answerLast('dataops:anonymize', 'dataops:error', {
      message: 'INVALID_SESSION_ID: Session expired or invalid',
      code: 'UNKNOWN',
      retryable: false,
      orgId: 'org-1',
      sessionEnded: true,
      maskingStopped: { ...STOPPED, resume: { ...RESUME, rebuilt: true } },
    });
    await answerAll();
    expect(screen.getByTestId('resume-hint')).toHaveTextContent(
      'what it kept does not say whole where',
    );
  });

  it('opens again on the template of the run that stopped, and offers Resume at once', async () => {
    stoppedShort = 'tpl-2';
    await openPage();

    expect(host.sent('dataops:anonymization-templates')[0].payload).toEqual({ orgId: 'org-1' });
    expect(pickedTemplate()).toBe('tpl-2');
    expect(screen.getByTestId('resume-btn')).toBeEnabled();

    // Another org has no such run, and a template picked there is its own.
    act(() => useOrgStore.getState().selectOrg('org-2'));
    await answerAll();
    expect(pickedTemplate()).toBe('');
  });

  it('keeps the template picked over that of the run that stopped', async () => {
    stoppedShort = 'tpl-2';
    await openPage();
    fireEvent.change(screen.getByTestId('template-select'), { target: { value: 'tpl-1' } });
    await answerAll();
    expect(pickedTemplate()).toBe('tpl-1');
    expect(screen.queryByTestId('resume-btn')).not.toBeInTheDocument();
  });

  it('reads the org again once its session is renewed', async () => {
    stoppedShort = 'tpl-2';
    coverageAnswers = false;
    await openPage();
    expect(screen.queryByTestId('resume-btn')).not.toBeInTheDocument();

    const [uat, dev] = useOrgStore.getState().orgs;
    act(() => useOrgStore.setState({ orgs: [{ ...uat, status: 'expired' }, dev] }));
    await answerAll();
    coverageAnswers = true;
    act(() => useOrgStore.setState({ orgs: [uat, dev] }));
    await answerAll();
    expect(screen.getByTestId('resume-btn')).toBeEnabled();
  });
});
