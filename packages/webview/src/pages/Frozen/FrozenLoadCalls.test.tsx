import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type {
  BaseMessage,
  FrozenLoadCallResult,
  FrozenLoadRecordsInfo,
  SalesforceOrg,
} from '@sandforge/shared';
import '../../i18n';

const mockPostMessage = vi.fn();

/** Stable identity so useSendMessage's useCallback does not re-fire. */
const stableApi = {
  postMessage: (...args: unknown[]) => mockPostMessage(...args),
  getState: () => undefined,
  setState: () => undefined,
};

vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => stableApi,
  getVscodeApi: () => stableApi,
}));

import { callKey, callsOf } from './FrozenLoadCalls';
import { FrozenLoadRemoval } from './FrozenLoadRemoval';
import { useOrgStore } from '../../stores/useOrgStore';
import { keyboardOn, pressFromTheKeyboard } from '../../test/keyboardFocus';

const DEV = {
  id: 'org-dev',
  alias: 'DEV-SANDBOX',
  status: 'connected',
} as unknown as SalesforceOrg;
const QA = { id: 'org-qa', alias: 'QA', status: 'connected' } as unknown as SalesforceOrg;
const CALL = { objectApiName: 'Contact', rows: 150, at: '2026-09-24T10:05:00.000Z' };

/** A load killed during its first call: it names no record, and holds its call open. */
const callAlone = (datable: boolean): FrozenLoadRecordsInfo => ({
  orgId: 'org-dev',
  loadedAt: CALL.at,
  created: [],
  linked: 0,
  recorded: true,
  inFlightCall: { ...CALL, datable },
});

type Sent = BaseMessage & { payload: Record<string, unknown> };

/** The last message of `type` the card sent. */
function sent(type: string): Sent | undefined {
  return mockPostMessage.mock.calls
    .map((call) => (call[0] as { payload: Sent }).payload)
    .filter((message) => message.type === type)
    .pop();
}

/** Answer the last `requestType` the card sent, as the extension does. */
function answer(requestType: string, type: string, payload: unknown): void {
  const request = sent(requestType);
  if (!request) throw new Error(`no '${requestType}' was sent`);
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { id: `resp-${type}`, type, timestamp: 1, correlationId: request.id, payload },
      }),
    );
  });
}

const WORD = 'frozen:remove:accept-call';
const given = (call: Partial<FrozenLoadCallResult>): void =>
  answer(WORD, `${WORD}:response`, {
    loadedAt: CALL.at,
    call: { ...CALL, datable: false, settled: false, said: 'the log’s line', ...call },
  });

/** Say the org was looked at, then give the word. */
function giveTheWord(): void {
  fireEvent.click(screen.getByTestId('frozen-removal-call-looked'));
  fireEvent.click(screen.getByTestId('frozen-removal-call-settle'));
}

beforeEach(() => {
  mockPostMessage.mockClear();
  useOrgStore.setState({ orgs: [DEV, QA] });
});

describe('callsOf and callKey', () => {
  it('lists the call left open first, then the others, each told by its object and its date or its job', () => {
    const job = { ...CALL, datable: false, jobId: '750000000000001AAA' };
    const first = { ...CALL, datable: true };
    expect(callsOf({ inFlightCall: first, otherCalls: [job] })).toEqual([first, job]);
    expect(callsOf({})).toEqual([]);
    expect(callKey(first)).toBe(`Contact@${CALL.at}`);
    expect(callKey(job)).toBe(`750000000000001AAA@${CALL.at}`);
  });
});

describe('FrozenLoadRemoval, the call no sweep can check of a load that named no record', () => {
  it('names the call as all the load left, never that the load created nothing', () => {
    render(<FrozenLoadRemoval records={callAlone(false)} onAnswered={vi.fn()} />);

    const card = screen.getByTestId('frozen-removal').textContent;
    expect(card).toContain("Delete what a load's call left");
    expect(card).toContain('before it named a record it created. Its last call went on 2026-09-24');
    expect(card).not.toContain('there is nothing to delete');
    expect(screen.queryByTestId('frozen-removal-sweep-alone')).toBeNull();
  });

  it('takes the word here once the person says they looked, and keeps what it did on the card', () => {
    const onAnswered = vi.fn();
    const { rerender } = render(
      <FrozenLoadRemoval records={callAlone(false)} shownOrgId="org-dev" onAnswered={onAnswered} />,
    );
    const settle = screen.getByTestId<HTMLButtonElement>('frozen-removal-call-settle');
    expect(settle.disabled).toBe(true);
    fireEvent.click(settle);
    expect(sent(WORD)).toBeUndefined();

    giveTheWord();
    expect(sent(WORD)?.payload).toEqual({
      targetOrgId: 'org-dev',
      loadedAt: CALL.at,
      objectApiName: 'Contact',
      at: CALL.at,
    });

    given({ settled: true });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    // The status names the load no more: what was done of it is still said.
    rerender(
      <FrozenLoadRemoval records={undefined} shownOrgId="org-dev" onAnswered={onAnswered} />,
    );
    expect(screen.getByTestId('frozen-removal-call-result').textContent).toBe(
      'The call of 150 Contact rows this load stopped during is settled: nothing was deleted, ' +
        'and no load into DEV-SANDBOX is refused for it any more.',
    );
    expect(screen.queryByTestId('frozen-removal-call-settle')).toBeNull();
    // Of that org alone.
    rerender(<FrozenLoadRemoval records={undefined} shownOrgId="org-qa" onAnswered={onAnswered} />);
    expect(screen.queryByTestId('frozen-removal')).toBeNull();
  });

  it('keeps the keyboard on the button while the word is out, then on what became of the call', () => {
    render(<FrozenLoadRemoval records={callAlone(false)} onAnswered={vi.fn()} />);
    fireEvent.click(screen.getByTestId('frozen-removal-call-looked'));
    pressFromTheKeyboard(screen.getByTestId('frozen-removal-call-settle'));
    expect(keyboardOn()).toBe('frozen-removal-call-settle');

    given({ why: { code: 'stillRunning', retryAt: '2026-09-24T10:15:00Z' } });
    expect(keyboardOn()).toBe('frozen-removal-call-said');
  });

  it('hands the keyboard to why the word was refused', () => {
    render(<FrozenLoadRemoval records={callAlone(false)} onAnswered={vi.fn()} />);
    fireEvent.click(screen.getByTestId('frozen-removal-call-looked'));
    pressFromTheKeyboard(screen.getByTestId('frozen-removal-call-settle'));
    answer(WORD, `${WORD}:error`, { code: 'CALL_SETTLED', message: 'host', retryable: false });
    expect(keyboardOn()).toBe('frozen-removal-call-word-error');
  });

  it('says from when the word is taken while the org may still run the call, and takes it again then', () => {
    render(<FrozenLoadRemoval records={callAlone(false)} onAnswered={vi.fn()} />);
    giveTheWord();
    given({ why: { code: 'stillRunning', retryAt: '2026-09-24T10:15:00Z' } });

    const result = screen.getByTestId('frozen-removal-call-result').textContent;
    expect(result).toContain('stays named');
    expect(result).toContain('DEV-SANDBOX may still be running the call');
    // No second name of the same call beside it.
    expect(screen.queryByTestId('frozen-removal-call')).toBeNull();
  });

  it('says a call settled elsewhere since, in the page’s words, and reads the load again', () => {
    const onAnswered = vi.fn();
    render(<FrozenLoadRemoval records={callAlone(false)} onAnswered={onAnswered} />);
    giveTheWord();
    answer(WORD, `${WORD}:error`, {
      code: 'CALL_SETTLED',
      message: 'host words',
      retryable: false,
    });

    expect(screen.getByTestId('frozen-removal-call-word-error').textContent).toContain(
      'This load holds that call open no more: there is nothing left to settle.',
    );
    expect(onAnswered).toHaveBeenCalled();
  });

  it.each([
    ['load', {}],
    ['replay', { replay: { organizationId: '00D000000000001AAA', checkpointId: 'ck-1' } }],
  ])('says a %s being removed meanwhile as that, never as a run sent twice', (what, of) => {
    render(<FrozenLoadRemoval records={callAlone(false)} onAnswered={vi.fn()} {...of} />);
    giveTheWord();
    answer(WORD, `${WORD}:error`, {
      code: 'REMOVAL_RUNNING',
      message: 'host words',
      retryable: false,
    });

    expect(screen.getByTestId('frozen-removal-call-word-error').textContent).toBe(
      `The records of this ${what} are being deleted now, from this page or another: its call ` +
        'was not settled. Once the removal has ended, settle the call if it is still named.',
    );
  });

  it('names the replay of the call it settles', () => {
    const replay = { organizationId: '00D000000000001AAA', checkpointId: 'ck-1' };
    render(<FrozenLoadRemoval records={callAlone(false)} onAnswered={vi.fn()} replay={replay} />);
    expect(screen.getByTestId('frozen-removal').textContent).toContain("What a replay's call left");

    giveTheWord();

    expect(sent(WORD)?.payload).toMatchObject({ replay });
  });
});

describe('FrozenLoadRemoval, a call its sweep can look for', () => {
  it('offers the sweep alone for a load that named no record, listed before anything is confirmed', () => {
    render(<FrozenLoadRemoval records={callAlone(true)} onAnswered={vi.fn()} />);

    expect(screen.getByTestId('frozen-removal-call-sweep').textContent).toContain(
      'The button below reads what the load’s user created in the call’s window',
    );
    expect(screen.queryByTestId('frozen-removal-call-settle')).toBeNull();
    const button = screen.getByTestId('frozen-removal-sweep-alone');
    expect(button.textContent).toBe('Delete what the call left');
    fireEvent.click(button);

    expect(sent('frozen:remove:sweep')?.payload).toEqual({
      targetOrgId: 'org-dev',
      loadedAt: CALL.at,
    });
    const dialog = screen.getByRole('dialog').textContent;
    expect(dialog).toContain('Delete from DEV-SANDBOX what the call left');
    expect(dialog).toContain('known by the values it sent');

    // Listed: three contacts of the call's, which the sweep deletes.
    answer('frozen:remove:sweep', 'frozen:remove:sweep:response', {
      loadedAt: CALL.at,
      listing: {
        window: { from: '2026-09-24T10:04:00Z', to: '2026-09-24T10:15:00Z' },
        looked: ['Contact'],
        found: [
          {
            objectApiName: 'Contact',
            count: 3,
            names: [],
            classes: { made: 3, madeOver: 0, late: 0, untied: 0 },
          },
        ],
        unread: [],
        handWork: [],
      },
    });
    answer('frozen:remove:automation', 'frozen:remove:automation:response', {
      loadedAt: CALL.at,
      automation: { objectsRead: [], objects: [], unread: [] },
      steps: { setToDraft: [], delete: ['Contact'] },
    });
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));

    expect(sent('frozen:remove')?.payload).toMatchObject({ loadedAt: CALL.at, sweep: true });
  });
});

describe('FrozenLoadRemoval, asked while the org may still run a call of the load', () => {
  const RETRY = '2026-09-24T10:15:00Z';
  const empty = {
    window: { from: '2026-09-24T10:04:00Z', to: '2026-09-24T10:06:00Z' },
    looked: ['Contact'],
    found: [],
    unread: [],
    handWork: [],
  };

  it.each([
    ['load', {}],
    ['replay', { replay: { organizationId: '00D000000000001AAA', checkpointId: 'ck-1' } }],
  ])(
    'says of a %s that what the call writes yet is not listed, and from when it is',
    (what, of) => {
      const load = { ...callAlone(true), created: [{ objectApiName: 'Account', count: 1 }] };
      render(<FrozenLoadRemoval records={load} onAnswered={vi.fn()} {...of} />);
      fireEvent.click(screen.getByTestId('frozen-removal-remove'));
      answer('frozen:remove:sweep', 'frozen:remove:sweep:response', {
        loadedAt: CALL.at,
        listing: empty,
        callsRunning: [{ ...CALL, datable: true, retryAt: RETRY }],
      });

      const said = screen.getByTestId('frozen-sweep-call-running').textContent;
      expect(said).toContain(
        `The call of 150 Contact rows this ${what} stopped during may still be`,
      );
      expect(said).toContain('running in DEV-SANDBOX');
      expect(said).toContain('what it writes after this list was read is not in it');
      expect(said).toMatch(
        /From 2026-09-24 \d\d:15:00 on, this removal deletes what the call wrote/,
      );
    },
  );

  it('says so of another load it sweeps, and nothing of it once the call has ended', () => {
    render(<FrozenLoadRemoval records={callAlone(true)} onAnswered={vi.fn()} />);
    fireEvent.click(screen.getByTestId('frozen-removal-sweep-alone'));
    answer('frozen:remove:sweep', 'frozen:remove:sweep:response', {
      loadedAt: CALL.at,
      listing: empty,
      otherLoads: [
        {
          loadedAt: '2026-09-24T09:00:00.000Z',
          listing: empty,
          callsRunning: [{ ...CALL, objectApiName: 'Case', datable: true, retryAt: RETRY }],
        },
      ],
    });

    const running = screen.getAllByTestId('frozen-sweep-call-running');
    expect(running).toHaveLength(1);
    expect(running[0].textContent).toContain('The call of 150 Case rows');
    expect(screen.getByTestId('frozen-removal-sweep-other-load').contains(running[0])).toBe(true);
  });
});

describe('FrozenLoadRemoval, the word on a Bulk API job', () => {
  const JOB = '750000000000001AAA';
  const withItsJob: FrozenLoadRecordsInfo = {
    ...callAlone(false),
    created: [{ objectApiName: 'Account', count: 1 }],
    inFlightCall: { ...CALL, rows: 900, jobId: JOB, datable: false },
  };
  const said = (call: Partial<FrozenLoadCallResult>): string | null => {
    render(<FrozenLoadRemoval records={withItsJob} onAnswered={vi.fn()} />);
    giveTheWord();
    given({ jobId: JOB, ...call });
    return screen.getByTestId('frozen-removal-call-result').textContent;
  };

  it('says a job read back that ended, its records with the load’s now', () => {
    expect(said({ settled: true, joined: 3 })).toBe(
      `Bulk API job ${JOB} of Contact has ended in DEV-SANDBOX. The Contact records it created ` +
        "(3) are now among this load's: delete them with the rest of it.",
    );
  });

  it('says one the org has not ended, and offers no word on it', () => {
    expect(said({ why: { code: 'jobRunning' } })).toContain('DEV-SANDBOX has not ended the job');
    expect(screen.queryByTestId('frozen-removal-call-settle')).toBeNull();
  });

  it('says from when one the org cannot be asked about is settled, and keeps the word', () => {
    const early = said({
      why: { code: 'jobEarly', retryAt: '2026-09-24T10:20:00Z', said: 'NOT_FOUND' },
    });
    expect(early).toContain('could not be asked about the job: NOT_FOUND');
    expect(early).toContain('settle it from 2026-09-24');
    expect(screen.getByTestId('frozen-removal-call-settle')).toBeTruthy();
  });

  it('gives no time when the org’s clock could not be read either', () => {
    expect(said({ why: { code: 'jobEarly', said: 'NOT_FOUND' } })).toContain('nor for its clock');
  });
});

describe('FrozenLoadRemoval, once another target is picked', () => {
  it('says nothing of the first org’s removal on the second one’s card', () => {
    const load: FrozenLoadRecordsInfo = {
      ...callAlone(true),
      created: [{ objectApiName: 'Contact', count: 2 }],
      inFlightCall: undefined,
    };
    const { rerender } = render(<FrozenLoadRemoval records={load} onAnswered={vi.fn()} />);
    fireEvent.click(screen.getByTestId('frozen-removal-remove'));
    fireEvent.change(screen.getByTestId('danger-input'), { target: { value: DEV.alias } });
    fireEvent.click(screen.getByTestId('danger-confirm-btn'));
    answer('frozen:remove', 'frozen:remove:response', {
      operationId: 'op-1',
      result: {
        status: 'success',
        includeChanged: false,
        finishedAt: '2026-09-24T11:00:00.000Z',
        objects: [],
      },
    });
    expect(screen.getByTestId('forge-removal-result').textContent).toContain('DEV-SANDBOX');

    rerender(<FrozenLoadRemoval records={{ ...load, orgId: 'org-qa' }} onAnswered={vi.fn()} />);

    expect(screen.queryByTestId('forge-removal-result')).toBeNull();
  });
});
