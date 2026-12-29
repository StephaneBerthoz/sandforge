import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import '../../i18n';
import type { ListedAnonymizationTemplate, MaskingWaiting } from '@sandforge/shared';
import { MaskingsWaiting, type MaskingsWaitingProps } from './MaskingsWaiting';

interface QueryState {
  data: unknown;
  loading: boolean;
  error: string | null;
  errorCode: string | null;
  refetch: () => void;
}

const state = (data: unknown, more: Partial<QueryState> = {}): QueryState => ({
  data,
  loading: false,
  error: null,
  errorCode: null,
  refetch: vi.fn(),
  ...more,
});

let list: QueryState;
let coverage: QueryState;
const asked = vi.fn();

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (type: string, payload: unknown) => {
    asked(type, payload);
    return type === 'dataops:maskings-waiting' ? list : coverage;
  },
}));

/** What the confirmation says it writes over, and lets through. */
const automation = vi.fn();
vi.mock('./DataOpsAutomation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./DataOpsAutomation')>()),
  DataOpsAutomation: (props: { objects: unknown }) => {
    automation(props.objects);
    return null;
  },
}));

const TEMPLATES: ListedAnonymizationTemplate[] = [
  {
    id: 'tpl-1',
    name: 'GDPR',
    description: '',
    complianceFramework: 'gdpr',
    rules: [
      { fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' },
      { fieldPattern: 'Lead.Email', ruleType: 'fake', description: '' },
    ],
  },
];

const FILTER = "LastName = 'A'";
const CONTACTS: MaskingWaiting & { orgId: string } = {
  id: 'run-1',
  orgId: 'org-1',
  templateId: 'tpl-1',
  templateName: 'GDPR',
  objects: ['Contact'],
  where: FILTER,
  stoppedAt: '2026-12-01T10:00:00.000Z',
  left: 5,
  resume: { objects: ['Contact'], where: FILTER },
};
const LEADS: MaskingWaiting & { orgId: string } = {
  id: 'run-2',
  orgId: 'org-1',
  templateId: 'tpl-1',
  templateName: 'GDPR',
  objects: ['Lead'],
  left: 1,
  resume: { objects: ['Lead'] },
};

const onResume = vi.fn();
const onAbandon = vi.fn();
const panel = (more: Partial<MaskingsWaitingProps> = {}) => (
  <MaskingsWaiting
    orgId="org-1"
    orgName="dev1"
    templates={TEMPLATES}
    busy={false}
    onResume={onResume}
    onAbandon={onAbandon}
    {...more}
  />
);

beforeEach(() => {
  vi.clearAllMocks();
  list = state({ maskings: [CONTACTS, LEADS] });
  coverage = state({
    templateId: 'tpl-1',
    objects: [],
    checkpoint: {
      id: 'run-1',
      savedAt: '2026-12-01T10:00:00.000Z',
      objects: [
        {
          objectApiName: 'Contact',
          done: false,
          toReadBack: 2,
          alreadyMasked: 1,
          toRetry: 1,
          toRead: 3,
        },
      ],
    },
  });
});

describe('the maskings that stopped, on the Masking tab', () => {
  it('lists each with its objects, its filter, what it left and its two ways out', () => {
    render(panel());
    expect(asked).toHaveBeenCalledWith('dataops:maskings-waiting', { orgId: 'org-1', count: true });

    const contacts = within(screen.getByTestId('waiting-run-1'));
    expect(contacts.getByText('Contact')).toBeInTheDocument();
    expect(contacts.getByTestId('waiting-filter')).toHaveTextContent(`Filter: ${FILTER}`);
    expect(contacts.getByTestId('waiting-left')).toHaveTextContent(
      '5 records left with their values',
    );
    const leads = within(screen.getByTestId('waiting-run-2'));
    expect(leads.getByTestId('waiting-filter')).toHaveTextContent('Every record, no filter');
    expect(leads.getByTestId('waiting-left')).toHaveTextContent('1 record left with its values');
    expect(
      screen.getByRole('button', { name: 'Resume the masking of Contact' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Abandon the masking of Lead' })).toBeInTheDocument();
  });

  it('says when each stopped, or the last time one killed is known to have run', () => {
    const { stoppedAt: _at, ...killed } = CONTACTS;
    const stoppedAfter = '2026-12-02T09:00:00.000Z';
    list = state({ maskings: [CONTACTS, { ...killed, id: 'run-3', stoppedAfter }] });
    render(panel());
    const date = (iso: string): string => new Date(iso).toLocaleString('en');
    expect(screen.getByTestId('waiting-run-1')).toHaveTextContent(
      `Stopped ${date(CONTACTS.stoppedAt ?? '')}.`,
    );
    expect(screen.getByTestId('waiting-run-3')).toHaveTextContent(
      `Stopped after ${date(stoppedAfter)}.`,
    );
  });

  it('draws nothing when none waits', () => {
    list = state({ maskings: [] });
    const { container } = render(panel());
    expect(container).toBeEmptyDOMElement();
  });

  it('resumes the one picked with the objects and the filter it was given, once its name is typed', () => {
    render(panel());
    fireEvent.click(screen.getByTestId('waiting-resume-run-1'));

    expect(asked).toHaveBeenCalledWith('dataops:anonymize:coverage', {
      orgId: 'org-1',
      templateId: 'tpl-1',
      objects: ['Contact'],
      where: FILTER,
      resume: true,
    });
    expect(screen.getByText('Resume the masking of Contact on dev1?')).toBeInTheDocument();
    // Its own rules alone, and what it left: 2 sent, 1 of them held, 1 refused and 3 not read.
    expect(screen.getByText(/Contact\.Email/)).not.toHaveTextContent('Lead.Email');
    expect(screen.getByTestId('waiting-resume-left')).toHaveTextContent('Contact: 5 records');
    expect(automation).toHaveBeenCalledWith([{ objectApiName: 'Contact', records: 5 }]);

    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(onResume).toHaveBeenCalledExactlyOnceWith(
      'tpl-1',
      'run-1',
      { acceptEmails: false, muteAutomation: false },
      { objects: ['Contact'], where: FILTER },
    );
  });

  it('resumes one in slices by its set', () => {
    list = state({ maskings: [{ ...LEADS, id: 'set-1', setId: 'set-1' }] });
    render(panel());
    fireEvent.click(screen.getByTestId('waiting-resume-set-1'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(onResume.mock.calls[0]?.[3]).toEqual({ objects: ['Lead'], slices: true });
  });

  it('holds the resume while what it left is read, and when the org refuses it, saying why', () => {
    coverage = state(null, { loading: true });
    const { rerender } = render(panel());
    fireEvent.click(screen.getByTestId('waiting-resume-run-1'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: 'dev1' } });
    expect(screen.getByTestId('danger-confirm-btn')).toBeDisabled();
    expect(screen.getByText('Reading what it left in dev1…')).toBeInTheDocument();

    coverage = state({
      templateId: 'tpl-1',
      objects: [],
      resumeRefused: 'Its snapshot is damaged.',
    });
    rerender(panel());
    expect(screen.getByTestId('danger-confirm-btn')).toBeDisabled();
    expect(
      screen.getByText('This masking cannot be resumed. Its snapshot is damaged.'),
    ).toBeInTheDocument();

    // Resumed or given up in another window since the list was read.
    coverage = state({ templateId: 'tpl-1', objects: [] });
    rerender(panel());
    expect(screen.getByText(/another window resumed it, or gave it up/)).toBeInTheDocument();
    expect(onResume).not.toHaveBeenCalled();
  });

  it('gives up the one picked by its id, and says it once the list no longer holds it', () => {
    const { rerender } = render(panel());
    fireEvent.click(screen.getByTestId('waiting-abandon-run-1'));
    expect(screen.getByText('Abandon the masking of Contact on dev1?')).toBeInTheDocument();
    expect(screen.getByText(/The 5 records it left keep their values/)).toBeInTheDocument();
    expect(onAbandon).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    expect(onAbandon).toHaveBeenCalledExactlyOnceWith('tpl-1', 'run-1');
    expect(screen.queryByTestId('waiting-given-up')).toBeNull();

    // The list is read again once the giving up ended.
    const { refetch } = list;
    rerender(panel({ busy: true }));
    expect(refetch).not.toHaveBeenCalled();
    rerender(panel());
    expect(refetch).toHaveBeenCalledTimes(1);

    list = state({ maskings: [] });
    rerender(panel());
    expect(screen.getByRole('status')).toHaveTextContent('The masking is given up');
  });

  it('says why one is not resumed, and offers only to give it up', () => {
    const ofRun = { ...CONTACTS, resume: undefined };
    const unknown = { ...ofRun, where: undefined };
    list = state({
      maskings: [
        { ...ofRun, notResumed: 'rulesChanged' },
        { ...ofRun, id: 'run-3', templateName: undefined, notResumed: 'templateGone' },
        { ...unknown, id: 'run-4', objects: [], left: undefined, notResumed: 'noPlace' },
        { ...unknown, id: 'run-5', filterUnknown: true },
      ],
    });
    render(panel());
    const why = screen.getAllByTestId('waiting-why').map((one) => one.textContent);
    expect(why[0]).toContain('the rules of its template changed since');
    expect(why[1]).toContain('its template was deleted');
    expect(why[2]).toContain('nothing kept of it says where it stopped');
    expect(why[3]).toContain('its filter not being known');
    expect(within(screen.getByTestId('waiting-run-4')).getByText('Objects not kept')).toBeVisible();
    expect(screen.getAllByTestId(/^waiting-abandon-/)).toHaveLength(4);
    expect(screen.queryAllByTestId(/^waiting-resume-/)).toHaveLength(0);
  });

  it('offers neither on one that still writes', () => {
    list = state({ maskings: [{ ...CONTACTS, resume: undefined, goesOn: true }] });
    render(panel());
    expect(screen.getByTestId('waiting-why')).toHaveTextContent('It still writes');
    expect(screen.queryByTestId('waiting-abandon-run-1')).toBeNull();
  });
});
