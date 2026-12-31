import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { EarlierCopies } from '@sandforge/shared';
import {
  ACCEPT_SECOND_COPY,
  secondCopyArgsOf,
  secondCopyHelp,
  secondCopyLines,
  secondCopyNote,
  secondCopyStop,
  takeBackLine,
} from './secondCopyAsk.js';

const COPIES: EarlierCopies = {
  startedAt: '2026-12-29T18:22:31.000Z',
  objects: [
    { objectApiName: 'Account', count: 1 },
    { objectApiName: 'Contact', count: 2 },
  ],
  asked: true,
  takeBack: 'sandforge clone --remove run.json --target DEV --preview',
};
const CLONE = { name: 'clone' as const, source: 'UAT', target: 'DEV' };

/** A terminal that answers `answer`, and what was written to it. */
function terminal(answer?: string) {
  const input = Object.assign(new PassThrough(), { isTTY: true });
  const output = new PassThrough();
  const said: string[] = [];
  output.on('data', (chunk: Buffer) => {
    said.push(String(chunk));
    if (answer !== undefined) input.write(`${answer}\n`);
  });
  return { streams: { input, output }, said };
}

describe('secondCopyStop', () => {
  it('refuses where nobody answers, with when, how many, and both ways out', async () => {
    const stop = await secondCopyStop(COPIES, CLONE, { json: true });

    expect(stop).toEqual({
      code: 'SECOND_COPY_UNCONFIRMED',
      message:
        'The last clone from UAT to DEV that wrote these records, started 2026-12-29 18:22 UTC, ' +
        'created some still in DEV: Account (1), Contact (2). This one inserts them again. ' +
        "Delete that run's records first to leave no second copy: " +
        'sandforge clone --remove run.json --target DEV --preview; or give ' +
        '--accept-second-copy to write a second copy of them.',
    });
  });

  it('asks at a terminal: a yes goes on, a no writes nothing', async () => {
    const yes = terminal('y');
    expect(
      await secondCopyStop(COPIES, CLONE, { json: false, streams: yes.streams }),
    ).toBeUndefined();
    expect(yes.said.join('')).toContain('Write a second copy of them now? [y/N]');

    const no = terminal('');
    expect(await secondCopyStop(COPIES, CLONE, { json: false, streams: no.streams })).toEqual({
      code: 'DECLINED',
      message: 'Nothing was written.',
    });
  });

  it('asks nothing of a run refused already, nor after a stop that came while it waited', async () => {
    const { streams, said } = terminal();
    expect(
      await secondCopyStop(COPIES, CLONE, { json: false, refused: true, streams }),
    ).toBeUndefined();
    expect(said).toEqual([]);

    const stop = new AbortController();
    const waiting = secondCopyStop(COPIES, CLONE, { json: false, streams, stopped: stop.signal });
    stop.abort();
    expect(await waiting).toMatchObject({ code: 'RUN_CANCELLED' });
  });

  it('lets through what the line accepts, what comes with the records asked for, and nothing found', async () => {
    const at = { json: true };
    expect(
      await secondCopyStop(COPIES, { ...CLONE, ...secondCopyArgsOf([ACCEPT_SECOND_COPY]) }, at),
    ).toBeUndefined();
    expect(await secondCopyStop({ ...COPIES, asked: false }, CLONE, at)).toBeUndefined();
    expect(await secondCopyStop(undefined, CLONE, at)).toBeUndefined();
  });
});

describe('secondCopyLines', () => {
  it('says what no refusal says: copies accepted, and those that only come with the records', () => {
    expect(secondCopyLines(COPIES, CLONE)).toEqual([]);
    expect(secondCopyLines(undefined, CLONE)).toEqual([]);
    expect(secondCopyLines(COPIES, { ...CLONE, acceptSecondCopy: true })[0]).toContain(
      '--accept-second-copy accepts it.',
    );
    expect(secondCopyLines({ ...COPIES, asked: false }, CLONE)[0]).toContain(
      "Delete that run's records first",
    );
  });

  it('says the counts are what the run kept when the target could not be asked', () => {
    expect(
      secondCopyLines({ ...COPIES, asked: false, unread: 'INVALID_SESSION_ID' }, CLONE)[0],
    ).toContain('Counted from what that run kept: DEV could not be asked (INVALID_SESSION_ID).');
  });
});

describe('an earlier run that sent records no answer came for', () => {
  const lost = { ...COPIES, mayHold: [{ objectApiName: 'Case', count: 2100 }] };

  it('is said with what it created, or alone', async () => {
    const said = async (copies: EarlierCopies) =>
      (await secondCopyStop(copies, CLONE, { json: true }))?.message;

    expect(await said(lost)).toContain(
      'created some still in DEV: Account (1), Contact (2), and got no answer for Case (2100) it ' +
        'sent, which DEV may hold. This one inserts them again. ',
    );
    expect(await said({ ...lost, objects: [] })).toContain(
      'started 2026-12-29 18:22 UTC, got no answer for Case (2100) it sent, which DEV may hold.',
    );
  });

  it('is noted so in the plan of an environment', () => {
    expect(secondCopyNote(COPIES)).toBe(
      'the last clone of these records between the two orgs, started 2026-12-29 18:22 UTC, left ' +
        'copies still in the org, which are there twice then: Account (1), Contact (2)',
    );
    expect(secondCopyNote({ ...lost, objects: [] })).toContain(
      'got no answer for Case (2100) it sent: the org may hold them, and has them twice then',
    );
  });
});

describe('several earlier runs', () => {
  const [last, older] = ['last', 'older'].map((run) => `sandforge clone --remove ${run}.json`);
  const several: EarlierCopies = {
    startedAt: '2026-12-30T09:00:00.000Z',
    objects: [],
    mayHold: [{ objectApiName: 'Account', count: 1 }],
    asked: true,
    takeBack: `${last} --target DEV --sweep-list`,
    olderRuns: [{ ...COPIES, takeBack: `${older} --target DEV --preview`, unread: 'no session' }],
  };

  it('are each said with their date and the line that deletes their records', async () => {
    const stop = await secondCopyStop(several, CLONE, { json: true });

    expect(stop?.message).toBe(
      'The last clone from UAT to DEV that wrote these records, started 2026-12-30 09:00 UTC, ' +
        'got no answer for Account (1) it sent, which DEV may hold. An earlier one, started ' +
        '2026-12-29 18:22 UTC, created some still in DEV: Account (1), Contact (2). This one ' +
        'inserts them again. Counted from what the one started 2026-12-29 18:22 UTC kept: DEV ' +
        'could not be asked (no session). Delete the records of those runs first to leave no ' +
        `second copy: for the one started 2026-12-30 09:00 UTC, ${last} --target DEV ` +
        '--sweep-list lists them, and --sweep in place of --sweep-list deletes them; for the ' +
        `one started 2026-12-29 18:22 UTC, ${older} --target DEV --preview; or give ` +
        '--accept-second-copy to write a second copy of them.',
    );
  });

  it('are each noted in the plan of an environment', () => {
    expect(secondCopyNote(several)).toMatch(
      /^the last clone .*, started 2026-12-30 09:00 UTC, got no answer for Account \(1\) it sent: .*; an earlier one, started 2026-12-29 18:22 UTC, left copies still in the org, .*: Account \(1\), Contact \(2\)$/,
    );
  });
});

describe('takeBackLine', () => {
  it('previews the removal of a run from its file', () => {
    expect(takeBackLine('sync', '/runs/a.ndjson', 'DEV')).toContain(
      '--remove /runs/a.ndjson --target DEV --preview',
    );
    // Its file names no record of a call no answer came for: its sweep lists them.
    expect(takeBackLine('sync', '/runs/a.ndjson', 'DEV', true)).toMatch(/ --sweep-list$/);
  });
});

describe('secondCopyHelp', () => {
  /** The help on one line, as it reads. */
  const words = (run: 'run' | 'clone'): string => secondCopyHelp(run).replace(/\s+/g, ' ');

  it('says a clone is refused with --yes too, which an Autopilot run does not take', () => {
    expect(words('clone')).toContain('refused with --json, --yes or elsewhere, exit 1');
    expect(words('run')).toContain('refused with --json or elsewhere, exit 1');
  });

  it('holds in the width of a terminal', () => {
    const lines = [...secondCopyHelp('clone').split('\n'), ...secondCopyHelp('run').split('\n')];
    expect(lines.filter((line) => line.length > 80)).toEqual([]);
  });
});
