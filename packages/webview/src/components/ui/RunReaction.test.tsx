import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { RUN_REACTION_MOST } from '@sandforge/shared';
import type { BaseMessage, RunOrgReaction, RunReactionAnswer } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';

const mockPostMessage = vi.fn();
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import { RunReaction } from './RunReaction';

type Sent = BaseMessage & { payload: Record<string, unknown> };

const sent = (): Sent[] =>
  mockPostMessage.mock.calls
    .map((call) => (call[0] as { payload: Sent }).payload)
    .filter((message) => message.type === 'run:reaction');

function answer(type: string, payload: unknown): void {
  const request = sent().pop();
  if (!request) throw new Error('nothing was asked');
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: 'resp-1', type, timestamp: 1, correlationId: request.id, payload },
      }),
    );
  });
}

const reaction = (over: Partial<RunOrgReaction> = {}): RunOrgReaction => ({
  readAfterMs: 4_000,
  made: [],
  late: [],
  untied: [],
  handWork: [],
  jobs: [],
  looked: 12,
  notLooked: 0,
  unread: [],
  requests: 9,
  ...over,
});

const found = (over: Partial<RunOrgReaction> = {}, beside: Partial<RunReactionAnswer> = {}) => {
  render(<RunReaction module="sync" runId="run-1" />);
  fireEvent.click(screen.getByTestId('run-reaction-read'));
  answer('run:reaction:response', { reaction: reaction(over), requests: 14, ...beside });
};

const status = () => screen.getByTestId('run-reaction-status');
const lines = () => screen.getByTestId('run-reaction-lines').textContent;

describe('RunReaction', () => {
  beforeEach(() => mockPostMessage.mockClear());
  afterEach(async () => {
    await act(() => i18n.changeLanguage('en').then(() => undefined));
  });

  it('says how many requests it costs, and asks the org for none until it is pressed', () => {
    render(<RunReaction module="seed" runId="run-1" />);
    const action = screen.getByTestId('run-reaction-read');
    const hint = document.getElementById(action.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toContain(`${String(RUN_REACTION_MOST)} API requests at most`);
    expect(hint?.textContent).toContain('none before you press');
    expect(mockPostMessage).not.toHaveBeenCalled();

    fireEvent.click(action);
    expect(sent().map(({ payload }) => payload)).toEqual([{ module: 'seed', runId: 'run-1' }]);
  });

  it('keeps the keyboard on the button while it reads, and sends no second request', () => {
    render(<RunReaction module="sync" runId="run-1" />);
    const action = screen.getByTestId('run-reaction-read');
    action.focus();
    fireEvent.click(action);
    expect(document.activeElement).toBe(action);
    expect(action.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(action);
    expect(sent()).toHaveLength(1);
  });

  it('says to a screen reader that it reads, then what it found, in one region there from the start', () => {
    render(<RunReaction module="sync" runId="run-1" />);
    const region = status();
    expect(region.getAttribute('role')).toBe('status');
    expect(region.textContent).toBe('');
    fireEvent.click(screen.getByTestId('run-reaction-read'));
    expect(region.textContent).toBe('Counting what the org did in answer to this run…');
    answer('run:reaction:response', {
      reaction: reaction({ made: [{ objectApiName: 'Task', count: 20 }] }),
      requests: 14,
    });
    expect(status()).toBe(region);
    expect(region.textContent).toBe(
      "The org's automation made 20 records tied to this run's records.",
    );
    expect(screen.getByTestId('run-reaction-read').textContent).toBe('Count again');
  });

  it('counts per object and per job, with the org’s own words for a job', () => {
    found({
      made: [
        { objectApiName: 'Task', count: 20 },
        { objectApiName: 'FeedItem', count: 3 },
      ],
      late: [{ objectApiName: 'Case', count: 1 }],
      jobs: [
        { jobType: 'Queueable', status: 'Failed', count: 2, errors: 2 },
        { jobType: 'Future', status: 'Queued', count: 1, errors: 0 },
      ],
    });
    expect(status().textContent).toContain('made 23 records');
    expect(lines()).toContain('Task: 20, FeedItem: 3');
    expect(lines()).toContain('Case: 1');
    expect(lines()).toContain('Queueable (Failed): 2, 2 errors; Future (Queued): 1');
    expect(lines()).toContain('1 job is still queued or running');
    expect(lines()).toContain('12 objects looked at, with 14 API requests.');
  });

  it('says nothing was made when all was looked at, and otherwise that not all was', () => {
    found();
    expect(status().textContent).toBe(
      "Nothing the org's automation made is tied to this run's records.",
    );
    expect(lines()).toContain('No Apex job queued');
  });

  it.each([
    ['a limit reached', { cutAt: 30 }, {}, 'stopped at its limit of requests'],
    ['children left', { notLooked: 4 }, {}, '4 child objects were not looked at'],
    ['an object refused', { unread: [{ objectApiName: 'Case', reason: 'x' }] }, {}, 'Case.'],
    [
      'flows not read',
      {},
      { automationGaps: { flowsNotRead: 3, triggers: 0 } },
      '3 Flows on the run',
    ],
    [
      'the automation refused',
      {},
      { automationGaps: { flowsNotRead: 0, triggers: 0, error: 'no access' } },
      'no access',
    ],
  ] as Array<[string, Partial<RunOrgReaction>, Partial<RunReactionAnswer>, string]>)(
    'does not say that nothing was made after %s',
    (_what, over, beside, said) => {
      found(over, beside);
      expect(status().textContent).toContain('not everything was looked at');
      expect(lines()).toContain(said);
    },
  );

  it('counts apart what the run may have written itself, in a call that got no answer', () => {
    // Five events of a lost call were said made by the org's automation.
    const ofCalls = [{ objectApiName: 'Event', count: 5 }];
    found({ ofCalls }, { callsOpen: true });
    expect(status().textContent).toBe(
      "5 records found beside this run's may be its own, written in a call whose answer never " +
        "came: nothing tells them from those the org's automation made.",
    );
    expect(lines()).toContain('in a call whose answer never came: Event: 5');
    expect(lines()).toContain('counted apart');
  });

  it('still says what the automation made past those, with them on a line of their own', () => {
    found({
      made: [{ objectApiName: 'Event', count: 3 }],
      ofCalls: [{ objectApiName: 'Event', count: 1200 }],
    });
    expect(status().textContent).toBe(
      "The org's automation made 3 records tied to this run's records.",
    );
    expect(lines()).toContain("Tied to the run's records: Event: 3");
    expect(lines()).toContain('never came: Event: 1,200');
  });

  it('says a run removed since, a call with no answer, and jobs Salesforce may have cleared', () => {
    found({ readAfterMs: 9 * 24 * 60 * 60 * 1000 }, { takenBack: true, callsOpen: true });
    expect(lines()).toContain('deleted since');
    expect(lines()).toContain('never came');
    expect(lines()).toContain('Salesforce clears its old jobs');
    expect(lines()).not.toContain('No Apex job queued');
  });

  it('says why nothing was counted, with a way to it', () => {
    found({ notObserved: 'noUser', reason: 'not known' });
    expect(status().textContent).toContain('with Sweep first ticked');
    expect(screen.queryByTestId('run-reaction-lines')).toBeNull();
  });

  it.each([
    ['NOT_KEPT', "n'est gardé sur cette machine"],
    ['RUNNING', "L'exécution écrit encore"],
    ['NOTHING_WRITTEN', "n'a créé ni modifié aucun enregistrement"],
    ['ORG_GONE', "n'est plus connectée"],
    ['TIMEOUT', 'trop de temps à répondre'],
  ])('says a refusal with %s in the reader’s language', async (code, words) => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(() => i18n.changeLanguage('fr').then(() => undefined));
    render(<RunReaction module="sync" runId="run-1" />);
    fireEvent.click(screen.getByTestId('run-reaction-read'));
    answer('run:reaction:error', { message: 'Said in English.', code });

    const refused = (await screen.findByTestId('run-reaction-error')).textContent;
    expect(refused).toContain(words);
    expect(refused).not.toContain('Said in English.');
  });

  it('gives why a part was not counted in the reader’s language, the org’s words as they came', async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(() => i18n.changeLanguage('fr').then(() => undefined));
    found(
      { jobsUnread: 'cut at its budget of 200 requests' },
      {
        automationGaps: {
          flowsNotRead: 0,
          triggers: 0,
          error: 'INSUFFICIENT_ACCESS: no View Setup',
        },
      },
    );

    expect(lines()).toContain('le comptage a atteint sa limite de 200 requêtes');
    expect(lines()).toContain('INSUFFICIENT_ACCESS: no View Setup');
  });

  it('says in the reader’s language why nothing was counted', async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(() => i18n.changeLanguage('fr').then(() => undefined));
    found({
      notObserved: 'failed',
      reason:
        "the run's window could not be read (the file of this machine that kept the ids of its " +
        'records is gone)',
    });

    expect(status().textContent).toBe(
      'Non compté : le fichier de cette machine qui gardait les Id des enregistrements de cette ' +
        "exécution n'existe plus.",
    );
  });

  it('says what the count would have cost, against what the org has left today', async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(() => i18n.changeLanguage('fr').then(() => undefined));
    found({
      notObserved: 'apiBudget',
      reason:
        'its 200 requests would have taken the run past what the org has left today: the org has ' +
        '150 requests left today',
    });

    expect(status().textContent).toBe(
      "Non compté : les 200 requêtes du comptage auraient dépassé les 150 qu'il reste à l'org " +
        "aujourd'hui.",
    );
  });

  it('says a refusal, and can be asked again', () => {
    render(<RunReaction module="forge" runId="forge-1" />);
    fireEvent.click(screen.getByTestId('run-reaction-read'));
    answer('run:reaction:error', {
      message: 'The run is still writing: read what the org did once it has ended.',
      code: 'RUNNING',
      retryable: false,
    });
    expect(screen.getByTestId('run-reaction-error').textContent).toContain('still writing');
    fireEvent.click(screen.getByTestId('run-reaction-read'));
    expect(sent()).toHaveLength(2);
  });

  it('speaks the reader’s language', async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await act(() => i18n.changeLanguage('fr').then(() => undefined));
    found({ made: [{ objectApiName: 'Task', count: 1 }] });
    expect(status().textContent).toBe(
      "L'automatisation de l'org a créé 1 enregistrement lié à ceux de cette exécution.",
    );
  });
});
