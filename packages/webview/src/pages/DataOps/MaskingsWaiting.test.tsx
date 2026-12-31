import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import i18n from '../../i18n';
import {
  confirmFromTheKeyboard,
  keyboardOn,
  keyboardWentOnTo,
  pressFromTheKeyboard,
} from '../../test/keyboardFocus';
import fr from '../../i18n/locales/fr.json';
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
/** What the second request, which counts in the org, answers. */
let counts: QueryState;
let coverage: QueryState;
const asked = vi.fn();

vi.mock('../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: (
    type: string,
    payload: { count?: boolean },
    options?: { skip?: boolean; timeoutMs?: number },
  ) => {
    if (!options?.skip) asked(type, payload);
    if (type !== 'dataops:maskings-waiting') return coverage;
    return payload.count ? counts : list;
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
  counts = state(null);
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
    // Nothing to count in the org: both runs kept what they left.
    expect(asked.mock.calls).toEqual([['dataops:maskings-waiting', { orgId: 'org-1' }]]);

    const contacts = within(screen.getByTestId('waiting-run-1'));
    expect(contacts.getByText('Contact')).toBeInTheDocument();
    expect(contacts.getByTestId('waiting-filter')).toHaveTextContent(`Filter: ${FILTER}`);
    expect(contacts.getByTestId('waiting-left')).toHaveTextContent('5 records it did not mask');
    const leads = within(screen.getByTestId('waiting-run-2'));
    expect(leads.getByTestId('waiting-filter')).toHaveTextContent('Every record, no filter');
    expect(leads.getByTestId('waiting-left')).toHaveTextContent('1 record it did not mask');
    expect(
      screen.getByRole('button', { name: 'Resume the masking of Contact' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Abandon the masking of Lead' })).toBeInTheDocument();
  });

  it('says of what one left what stays true once another masking went over it', () => {
    list = state({ maskings: [CONTACTS, { ...LEADS, goesOn: true, left: 8 }] });
    render(panel());

    const waiting = screen.getByTestId('maskings-waiting');
    expect(waiting).toHaveTextContent('unless another masking has gone over them since');
    expect(waiting).not.toHaveTextContent('with their values');
    expect(
      within(screen.getByTestId('waiting-run-2')).getByTestId('waiting-left'),
    ).toHaveTextContent('8 records it has not masked yet');
  });

  it('says when each stopped, or the last time one killed is known to have run', () => {
    const killed = { ...CONTACTS, stoppedAt: undefined };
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

  it('lists them before what a killed one left is counted, whatever the count takes', () => {
    const killed = { ...CONTACTS, left: undefined };
    list = state({
      maskings: [
        killed,
        LEADS,
        { ...killed, id: 'run-3', filterUnknown: true },
        { ...killed, id: 'run-4', notResumed: 'noPlace' },
        { ...killed, id: 'run-5', goesOn: true },
      ],
    });
    counts = state(null, { loading: true });
    const { rerender } = render(panel());
    const left = (id: string): HTMLElement =>
      within(screen.getByTestId(`waiting-${id}`)).getByTestId('waiting-left');
    expect(asked).toHaveBeenCalledWith('dataops:maskings-waiting', { orgId: 'org-1', count: true });
    expect(left('run-1')).toHaveTextContent('Counting the records it left…');
    expect(left('run-2')).toHaveTextContent('1 record it did not mask');
    for (const id of ['run-3', 'run-4', 'run-5']) {
      expect(left(id)).toHaveTextContent('The records it left are not counted');
    }
    expect(screen.getByTestId('waiting-resume-run-1')).toBeEnabled();

    counts = state({ maskings: [{ ...killed, left: 1200 }] });
    rerender(panel());
    expect(left('run-1')).toHaveTextContent('1,200 records it did not mask');

    // The org did not count them in time: the list stands, and says no number.
    counts = state(null, { error: 'No answer in 120 s.' });
    rerender(panel());
    expect(left('run-1')).toHaveTextContent('The records it left are not counted');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reads the list again as the panel is come back to, and counts one stopped meanwhile', () => {
    const killed = { ...CONTACTS, left: undefined };
    list = state({ maskings: [killed] });
    counts = state({ maskings: [{ ...killed, left: 1200 }] });
    const { rerender } = render(panel());
    const { refetch } = list;
    const { refetch: recount } = counts;
    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(refetch).toHaveBeenCalledTimes(1);
    // The same ones: what they left is not counted in the org again.
    rerender(panel());
    expect(recount).not.toHaveBeenCalled();

    list = { ...list, data: { maskings: [killed, { ...killed, id: 'run-9' }] } };
    rerender(panel());
    expect(recount).toHaveBeenCalledTimes(1);
    rerender(panel());
    expect(recount).toHaveBeenCalledTimes(1);
  });

  it('says the list could not be read, and reads it again, keeping what it held and the keyboard', async () => {
    list = state(null, { error: 'No answer in 30 s.' });
    const { refetch } = list;
    const { rerender } = render(panel());
    const said =
      'Whether a masking stopped before its end, and left records with their values, could not be read: No answer in 30 s.';
    expect(screen.getByRole('alert')).toHaveTextContent(said);
    pressFromTheKeyboard(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);

    // Read again: the words and the button stay until it has answered.
    list = state(null, { loading: true });
    rerender(panel());
    expect(screen.getByRole('alert')).toHaveTextContent(said);

    list = state({ maskings: [CONTACTS] });
    rerender(panel());
    expect(screen.queryByRole('alert')).toBeNull();
    await keyboardWentOnTo();
    expect(screen.getByTestId('waiting-run-1').contains(document.activeElement)).toBe(true);

    list = state({ maskings: [CONTACTS] }, { error: 'No answer in 30 s.' });
    rerender(panel());
    expect(screen.getByRole('alert')).toHaveTextContent(said);
    expect(screen.getByTestId('waiting-run-1')).toBeInTheDocument();
  });

  it('says nothing of the org left once another is picked', () => {
    list = state(null, { error: 'No answer in 30 s.' });
    const { container, rerender } = render(panel());
    list = state(null, { loading: true });
    rerender(panel({ orgId: 'org-2', orgName: 'uat' }));
    expect(container).toBeEmptyDOMElement();

    list = state({ maskings: [{ ...CONTACTS, orgId: 'org-2' }] });
    rerender(panel({ orgId: 'org-2', orgName: 'uat' }));
    fireEvent.click(screen.getByTestId('waiting-abandon-run-1'));
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    list = state({ maskings: [] });
    rerender(panel());
    expect(container).toBeEmptyDOMElement();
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
    // What bounds it, which a pipeline asked and whoever resumes may not know.
    expect(screen.getByTestId('waiting-resume-filter')).toHaveTextContent(`Filter: ${FILTER}`);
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

  it('says of one that masked every record the history and the posts left to delete, on each way out', () => {
    list = state({ maskings: [{ ...CONTACTS, left: 0, historyOf: 240 }] });
    coverage = state({
      templateId: 'tpl-1',
      objects: [],
      checkpoint: {
        id: 'run-1',
        savedAt: '2026-12-01T10:00:00.000Z',
        objects: [
          { objectApiName: 'Contact', done: true, toReadBack: 0, toRetry: 0, historyOf: 240 },
        ],
      },
    });
    render(panel());
    expect(screen.getByTestId('waiting-history-left')).toHaveTextContent(
      'The field history and the feed of 240 records it masked are still to delete',
    );

    fireEvent.click(screen.getByTestId('waiting-abandon-run-1'));
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'What the field history and the feed still hold of 240 records it masked stays too.',
    );
    fireEvent.click(screen.getByTestId('waiting-resume-run-1'));
    expect(screen.getByTestId('waiting-resume-history')).toHaveTextContent(
      'It deletes for good what the field history and the feed still hold of 240 records',
    );
  });

  it('resumes one in slices by its set', () => {
    list = state({ maskings: [{ ...LEADS, id: 'set-1', setId: 'set-1' }] });
    render(panel());
    fireEvent.click(screen.getByTestId('waiting-resume-set-1'));
    expect(screen.getByTestId('waiting-resume-filter')).toHaveTextContent(
      'Every record, no filter',
    );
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

  it('says why the resume is refused in the language of the page, never the sentence of the log', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      coverage = state({
        templateId: 'tpl-1',
        objects: [],
        resumeRefused:
          'No resume carries on the last masking run of tpl-1 on org-1: its journal was not read ' +
          '(EACCES), so where it stopped is not known. The resume masked nothing; Apply masks ' +
          'every record of its objects again.',
      });
      render(panel());
      fireEvent.click(screen.getByTestId('waiting-resume-run-1'));
      expect(
        screen.getByText(
          "L’exécution de ce masquage ne peut pas être reprise. Son journal n'a pas été lu " +
            "(EACCES) : on ne sait donc pas où elle s'est arrêtée. « Appliquer » masque de nouveau " +
            'chaque enregistrement de ses objets.',
        ),
      ).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('says which records of one that stopped during a call the org may still mask, in the list, before it is given up and after', () => {
    const until = new Date(Date.now() + 5 * 60_000).toISOString();
    const left = { ...CONTACTS, unanswered: { records: 2, until, inBackup: true as const } };
    list = state({ maskings: [left, LEADS] });
    const { rerender } = render(panel());
    const may =
      /The call it stopped during got no answer: until .+, the org may still mask the 2 records it was sent\./;
    const back = /Restore its backup from then on to get their values back\./;
    expect(screen.getAllByTestId('waiting-unanswered')).toHaveLength(1);
    expect(screen.getByTestId('waiting-unanswered')).toHaveTextContent(may);

    fireEvent.click(screen.getByTestId('waiting-abandon-run-1'));
    const asked = screen.getByText(/The 5 records it did not mask stay as they are/);
    expect(asked).toHaveTextContent(may);
    expect(asked).toHaveTextContent(back);
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    list = state({ maskings: [] });
    rerender(panel());
    const givenUp = screen.getByTestId('waiting-given-up');
    expect(givenUp).toHaveTextContent('The masking is given up');
    expect(givenUp).toHaveTextContent(may);
    expect(givenUp).toHaveTextContent(back);
  });

  it('keeps the keyboard on the Abandon while it gives up, then on the line that says it is given up', async () => {
    const { rerender } = render(panel());
    pressFromTheKeyboard(screen.getByTestId('waiting-abandon-run-1'));
    const confirmed = confirmFromTheKeyboard();
    rerender(panel({ busy: true }));
    await confirmed;
    expect(keyboardOn()).toBe('waiting-abandon-run-1');

    list = state({ maskings: [LEADS] });
    rerender(panel());
    expect(keyboardOn()).toBe('waiting-given-up');
  });

  it('gives up the one picked by its id, and says it once the list no longer holds it', () => {
    const { rerender } = render(panel());
    fireEvent.click(screen.getByTestId('waiting-abandon-run-1'));
    expect(screen.getByText('Abandon the masking of Contact on dev1?')).toBeInTheDocument();
    expect(screen.getByTestId('waiting-abandon-filter')).toHaveTextContent(`Filter: ${FILTER}`);
    expect(screen.getByText(/The 5 records it did not mask stay as they are/)).toBeInTheDocument();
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

    // A list that could not be read does not say it is gone.
    list = state(null, { error: 'No answer in 30 s.' });
    rerender(panel());
    expect(screen.queryByTestId('waiting-given-up')).toBeNull();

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
        { ...ofRun, id: 'run-6', notResumed: 'snapshotGone' },
        { ...ofRun, id: 'run-7', notResumed: 'otherOrg' },
      ],
    });
    render(panel());
    const why = screen.getAllByTestId('waiting-why').map((one) => one.textContent);
    expect(why[0]).toContain('the rules of its template changed since');
    expect(why[1]).toContain('its template was deleted');
    expect(why[2]).toContain('nothing kept of it says where it stopped');
    expect(why[3]).toContain('its filter not being known');
    expect(why[4]).toContain('the backup its resume reads is not kept');
    expect(why[5]).toContain('it masked another org, a sandbox refreshed since');
    expect(within(screen.getByTestId('waiting-run-4')).getByText('Objects not kept')).toBeVisible();
    expect(screen.getAllByTestId(/^waiting-abandon-/)).toHaveLength(6);
    expect(screen.queryAllByTestId(/^waiting-resume-/)).toHaveLength(0);
  });

  it('offers neither on one that still writes, which it never titles as stopped', () => {
    list = state({ maskings: [{ ...CONTACTS, resume: undefined, goesOn: true }] });
    render(panel());
    expect(screen.getByTestId('waiting-why')).toHaveTextContent('It still writes');
    expect(screen.queryByTestId('waiting-abandon-run-1')).toBeNull();
    expect(screen.getByRole('region', { name: 'Maskings still going on' })).toBeVisible();
    expect(screen.queryByText('Maskings that stopped before their end')).toBeNull();
  });

  it('keeps the place in the list of whoever is on a button when the first masking leaves it', () => {
    const { rerender } = render(panel());
    const button = screen.getByTestId('waiting-abandon-run-2');
    button.focus();

    list = state({ maskings: [LEADS] });
    rerender(panel());

    expect(screen.queryByTestId('waiting-run-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('waiting-abandon-run-2')).toBe(button);
    expect(button).toHaveFocus();
  });

  it('titles one that read every record and was refused some for what it is, with its Resume', async () => {
    const ended = { ...CONTACTS, left: 8, wentToEnd: true as const };
    list = state({ maskings: [ended] });
    const { rerender } = render(panel());
    const section = screen.getByTestId('maskings-waiting');
    expect(within(section).getByRole('heading')).toHaveTextContent(
      'Maskings that ended with something left',
    );
    expect(section).not.toHaveTextContent(/stopped/i);
    expect(section).toHaveTextContent('8 records left with their values');
    expect(screen.getByTestId('waiting-run-1')).toHaveTextContent('Ended ');
    expect(screen.getByTestId('waiting-resume-run-1')).toBeEnabled();

    // Refused none, it left the history the org would not read: its title's words say it too.
    list = state({ maskings: [{ ...CONTACTS, left: 0, historyOf: 3, wentToEnd: true as const }] });
    rerender(panel());
    expect(section).toHaveTextContent(
      'or field history and posts of the feed the org would not let it read.',
    );
    expect(section).toHaveTextContent('3 records it masked are still to delete');

    // Beside one that stopped, each under its own title.
    list = state({ maskings: [ended, LEADS] });
    rerender(panel());
    const [stopped, whole] = within(section).getAllByRole('list');
    expect(within(stopped).getByTestId('waiting-run-2')).toBeVisible();
    expect(within(whole).getByTestId('waiting-run-1')).toBeVisible();
    expect(within(section).getByRole('heading', { level: 4 })).toHaveTextContent(
      'Maskings that ended with something left',
    );
  });

  it('lists one that still writes after those that stopped, under a title of its own', () => {
    list = state({
      maskings: [{ ...LEADS, id: 'run-9', resume: undefined, goesOn: true }, CONTACTS],
    });
    render(panel());
    const region = screen.getByRole('region', { name: 'Maskings that stopped before their end' });
    const [stopped, on] = within(region).getAllByRole('list');
    expect(within(stopped).getByTestId('waiting-run-1')).toBeVisible();
    expect(within(stopped).queryByTestId('waiting-run-9')).toBeNull();
    expect(within(on).getByTestId('waiting-run-9')).toBeVisible();
    expect(within(region).getByRole('heading', { name: 'Maskings still going on' })).toBeVisible();
    expect(region).toHaveTextContent('has not masked yet keep their values until it does');
  });
});
