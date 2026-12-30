import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { InFlightReconciliation } from '../../src/modules/forge/ForgeInFlight.js';
import type { ForgeRunJournal } from '../../src/modules/forge/ForgeRunJournal.js';
import { RELAYED_BY_VARIABLE } from '../scriptRunner.js';
import { callsLookedFor, resumeHeld } from './callsBeforeResume.js';

const SENT = '2026-01-05T14:00:00.000Z';
const OVER = '2026-01-05T14:10:00.000Z';

/** Ten contacts of a call the org may still be running, `beside` rows no look can tell with them. */
function underway(beside = 0): InFlightReconciliation {
  return {
    calls: 1,
    found: [],
    notFound: [],
    uncertain: [{ objectApiName: 'Contact', rows: 10 + beside }],
    unread: [],
    callsUnderway: [
      { objectApiName: 'Contact', rows: 10, sentAt: SENT, until: OVER, leftMs: 420_000 },
    ],
  };
}

/** The same call, over: its contacts found. */
const FOUND: InFlightReconciliation = {
  calls: 1,
  found: [{ objectApiName: 'Contact', rows: 10 }],
  notFound: [],
  uncertain: [],
  unread: [],
};

/** What the command says of rows no wait settles, as the test reads it back. */
const REST = {
  words: ({ uncertain }: InFlightReconciliation): string =>
    `${String(uncertain[0]?.rows)} row(s) no look can tell.`,
  retryAt: (): string | undefined => undefined,
};

describe('resumeHeld', () => {
  it('lets a resume go when no call may still be running and every row is told', () => {
    expect(resumeHeld(FOUND, { target: 'DEV', writeUncertain: false }, REST)).toBeUndefined();
  });

  it('refuses while the org may still be running a call, with the time the same line may go', () => {
    expect(resumeHeld(underway(), { target: 'DEV', writeUncertain: false }, REST)).toEqual({
      code: 'RESUME_UNCERTAIN',
      message:
        '10 Contact row(s) went in a call sent at 2026-01-05T14:00:00.000Z, which DEV may still ' +
        'be running: the run stopped before the answer, and DEV shows none of these rows yet. ' +
        'Written again now, they could be there twice. Nothing was written. Run the same ' +
        '--resume again from 2026-01-05T14:10:00.000Z, in about 7 minute(s): what DEV took of ' +
        'them is known then.',
      retryAt: OVER,
    });
  });

  it('refuses it under --write-uncertain too, which is for the rows no wait settles', () => {
    const held = resumeHeld(underway(5), { target: 'DEV', writeUncertain: true }, REST);

    expect(held?.message).toContain('--write-uncertain writes them no sooner');
    expect(held?.message).not.toContain('no look can tell');
    expect(held?.retryAt).toBe(OVER);
  });

  it('says both when some rows would still be untold after the wait, and no time: waiting is not all it takes', () => {
    const held = resumeHeld(underway(5), { target: 'DEV', writeUncertain: false }, REST);

    expect(held?.message).toContain('Run the same --resume again from');
    expect(held?.message).toContain('5 row(s) no look can tell.');
    expect(held).not.toHaveProperty('retryAt');
  });

  it('gives the later of the two times when a job of the run goes on past its calls', () => {
    const later = '2026-01-05T15:00:00.000Z';
    const at = (retryAt: string): string | undefined =>
      resumeHeld(
        underway(5),
        { target: 'DEV', writeUncertain: false },
        { ...REST, retryAt: () => retryAt },
      )?.retryAt;

    expect(at(later)).toBe(later);
    expect(at('2026-01-05T14:05:00.000Z')).toBe(OVER);
  });

  it('leaves to the command what it says of rows no look can tell, and writes them when told to', () => {
    const untold: InFlightReconciliation = {
      ...FOUND,
      found: [],
      uncertain: [{ objectApiName: 'Contact', rows: 3 }],
    };

    expect(resumeHeld(untold, { target: 'DEV', writeUncertain: false }, REST)).toEqual({
      code: 'RESUME_UNCERTAIN',
      message: '3 row(s) no look can tell.',
    });
    expect(resumeHeld(untold, { target: 'DEV', writeUncertain: true }, REST)).toBeUndefined();
  });
});

describe('callsLookedFor', () => {
  const isTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  let said: string[] = [];
  let looks: InFlightReconciliation[] = [];

  /** The look of `asked`, on a terminal or not. */
  function lookFor(
    asked: { json?: boolean; writeUncertain?: boolean } = {},
    onStop: () => void = () => {},
  ): Promise<InFlightReconciliation> {
    const reconcileAt = async (): Promise<InFlightReconciliation> => looks.shift() ?? FOUND;
    return callsLookedFor(
      {
        journals: { reconcileAt } as unknown as ForgeRunJournal,
        journal: '/runs/forge-1.ndjson',
        conn: {} as Connection,
        organizationId: '00D000000000001AAA',
      },
      { target: 'DEV', json: false, writeUncertain: false, ...asked },
      { say: (line) => said.push(line), onStop },
    );
  }

  /** Stands stdin for a terminal, or for none. */
  function onTerminal(tty: boolean): void {
    Object.defineProperty(process.stdin, 'isTTY', { value: tty, configurable: true });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    said = [];
    looks = [underway(), FOUND];
    onTerminal(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    if (isTty) Object.defineProperty(process.stdin, 'isTTY', isTty);
    else Reflect.deleteProperty(process.stdin, 'isTTY');
  });

  it('waits on a terminal, saying what for, until when and how to stop, and goes on once the rows are there', async () => {
    const over = lookFor();
    await vi.advanceTimersByTimeAsync(15_000);

    expect((await over).found).toEqual([{ objectApiName: 'Contact', rows: 10 }]);
    expect(said).toEqual([
      '  waiting: DEV may still be running the call(s) that sent 10 Contact; looked for again in ' +
        '15 s, until 2026-01-05T14:10:00.000Z, in about 7 minute(s), at the latest (Ctrl-C stops ' +
        'here, nothing written)',
    ]);
  });

  it.each<[string, () => { json?: boolean }]>([
    ['--json', () => ({ json: true })],
    [
      'no terminal',
      () => {
        onTerminal(false);
        return {};
      },
    ],
    [
      'an environment relaying its lines',
      () => {
        vi.stubEnv(RELAYED_BY_VARIABLE, 'sandforge env apply');
        return {};
      },
    ],
  ])('looks once with %s: the refusal gives the time instead', async (_, asked) => {
    const reconciled = await lookFor(asked());

    expect(reconciled.callsUnderway).toHaveLength(1);
    expect(said).toEqual([]);
  });

  it('waits for nothing when rows would be left untold after it, unless they are written all the same', async () => {
    looks = [underway(5), FOUND];
    expect((await lookFor()).callsUnderway).toHaveLength(1);
    expect(said).toEqual([]);

    looks = [underway(5), FOUND];
    const over = lookFor({ writeUncertain: true });
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await over).found).toHaveLength(1);
    expect(said).toHaveLength(1);
  });

  it('ends the command on a Ctrl-C, its stop kept first and nothing looked for again', async () => {
    const ended = new Error('process.exit');
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw ended;
    });
    const onStop = vi.fn();

    const over = lookFor({}, onStop).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(5_000);
    process.emit('SIGINT');
    await vi.advanceTimersByTimeAsync(0);

    expect(await over).toBe(ended);
    expect(exit).toHaveBeenCalledWith(130);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(said.at(-1)).toBe('interrupted: the clone stopped before it wrote anything');
    expect(looks).toEqual([FOUND]);
  });
});
