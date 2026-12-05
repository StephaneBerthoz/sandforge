import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  answerFailuresInJson,
  failureAnswer,
  noteRefusal,
  ORG_UNKNOWN,
  PRODUCTION_TARGET,
  refusalOfFailure,
  type ExitingProcess,
} from './jsonFailure.js';

/** A stream that keeps what it is given. */
function kept(): { stream: Writable; text: () => string } {
  let text = '';
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, done) {
      text += String(chunk);
      done();
    },
  });
  return { stream, text: () => text };
}

/** A process a script runs in, its line `args` after the script's file, its streams kept. */
function aProcess(args: string[], file = '/opt/sandforge/lib/sandforge-seed.mjs') {
  const stdout = kept();
  const stderr = kept();
  const events = new EventEmitter();
  const host: ExitingProcess & { exit: (code: number) => void } = {
    argv: ['node', file, ...args],
    stdout: stdout.stream,
    stderr: stderr.stream,
    once: (event, listener) => events.once(event, listener),
    exit: (code) => {
      events.emit('exit', code);
    },
  };
  return { host, stdout: stdout.text, stderr: stderr.text };
}

describe('a failure a command line printed no JSON for, with --json', () => {
  it('is answered on stdout as it exits, under the code the helper that ended it noted', () => {
    const run = aProcess(['--target', 'DEV', '--dry-run', '--json']);
    answerFailuresInJson(run.host);
    const said =
      'sf does not know DEV: "sf org login web --alias DEV" adds it. Nothing was read from DEV.';
    noteRefusal(ORG_UNKNOWN, said);

    run.host.stderr.write('sandforge seed  -> DEV\n');
    run.host.stderr.write(`${said}\n`);
    run.host.exit(1);

    expect(JSON.parse(run.stdout())).toEqual({
      tool: 'sandforge-seed',
      exitCode: 1,
      refused: { code: 'ORG_UNKNOWN', message: said },
    });
    expect(run.stderr()).toBe(`sandforge seed  -> DEV\n${said}\n`);
  });

  it('is given no second answer once the command answered its own JSON', () => {
    const run = aProcess(['validate', '--json'], '/repo/cli/sandforge-env.ts');
    answerFailuresInJson(run.host);
    const own = `${JSON.stringify({ refusal: { code: 'FILE_UNREAD', message: 'cannot be read' } }, null, 2)}\n`;

    run.host.stdout.write(own);
    run.host.stderr.write('cannot be read\n');
    run.host.exit(2);

    expect(run.stdout()).toBe(own);
  });

  it('is not answered for a run that ended 0, whatever it printed', () => {
    const run = aProcess(['--json']);
    answerFailuresInJson(run.host);
    run.host.stderr.write('nothing to do\n');
    run.host.exit(0);
    expect(run.stdout()).toBe('');
  });

  it('touches nothing of the process without --json', () => {
    const run = aProcess(['--target', 'DEV']);
    const write = run.host.stdout.write;
    answerFailuresInJson(run.host);

    expect(run.host.stdout.write).toBe(write);
    run.host.stderr.write('Missing --template.\n');
    run.host.exit(2);
    expect(run.stdout()).toBe('');
  });

  it('is answered once, a process that asks twice heard once', () => {
    const run = aProcess(['--json']);
    answerFailuresInJson(run.host);
    answerFailuresInJson(run.host);
    run.host.stderr.write('Missing --target. Run with --help.\n');
    run.host.exit(2);
    expect(JSON.parse(run.stdout())).toMatchObject({ refused: { code: 'USAGE' } });
  });

  it('names the dispatcher for a file of no script', () => {
    const run = aProcess(['nosuch', '--json'], '/opt/sandforge/lib/sandforge.mjs');
    answerFailuresInJson(run.host);
    run.host.stderr.write('"nosuch" is not a command of sandforge. Nothing was run.\n');
    run.host.exit(2);
    expect(JSON.parse(run.stdout())).toMatchObject({ tool: 'sandforge', exitCode: 2 });
  });
});

describe('the code and the words of a failure', () => {
  const answer = (
    exitCode: number,
    stderr: string,
    noted: Parameters<typeof failureAnswer>[1] = [],
  ) => failureAnswer({ tool: 'sandforge-clone', exitCode, stderr }, noted).refused;

  it('takes the code of the refused line the command ended on, its own', () => {
    expect(
      answer(
        2,
        'reading the line\nrefused (ROOTS_QUERY_REFUSED): a GROUP BY reads other records.\n',
      ),
    ).toEqual({ code: 'ROOTS_QUERY_REFUSED', message: 'a GROUP BY reads other records.' });
  });

  it('takes the first of the refused lines it ended on, as a run refused for several says them', () => {
    expect(
      answer(
        1,
        'refused (FIRST_OLD): long gone past\nreading\n' +
          'refused (MAX_TOTAL_EXCEEDED): 6 records, more than --max-total 5\n' +
          'refused (EMAILS_NOT_ACCEPTED): the target delivers emails\nNothing was written.\n',
      ),
    ).toEqual({ code: 'MAX_TOTAL_EXCEEDED', message: '6 records, more than --max-total 5' });
  });

  it('takes the code a helper noted only when the last line said why is its own', () => {
    const production = 'DEV is a production org: Nothing was written; --dry-run runs against it.';
    const noted = [{ code: PRODUCTION_TARGET, words: [production] }] as const;

    expect(answer(1, `${production}\n`, noted)).toEqual({
      code: 'PRODUCTION_TARGET',
      message: production,
    });
    // Said, then gone past: the run ended on another failure.
    expect(answer(1, `${production}\nFATAL: Error: socket hang up\n`, noted)).toEqual({
      code: 'FAILED',
      message: 'FATAL: Error: socket hang up',
    });
  });

  it('reads a noted refusal in the words a script relays it in, its reason without its closing', () => {
    const noted = [
      {
        code: ORG_UNKNOWN,
        words: ['sf does not know DEV. Nothing was read from DEV.', 'sf does not know DEV.'],
      },
    ] as const;
    expect(answer(1, 'sf does not know DEV. Nothing was read or deleted.\n', noted)).toEqual({
      code: 'ORG_UNKNOWN',
      message: 'sf does not know DEV. Nothing was read from DEV.',
    });
  });

  it('calls exit 2 a bad command line, and a question with no terminal what it is', () => {
    expect(answer(2, 'Missing --target. Run with --help.\n')).toEqual({
      code: 'USAGE',
      message: 'Missing --target. Run with --help.',
    });
    expect(
      answer(
        2,
        'Rewind DEV?\nno terminal to answer: give --yes to go ahead without the question.\n',
      ),
    ).toMatchObject({ code: 'NO_TERMINAL' });
  });

  it('calls a stop signal’s exit a stop, and any other failure FAILED, in its last words', () => {
    expect(answer(130, 'Interrupted: nothing more is sent.\n')).toMatchObject({ code: 'STOPPED' });
    expect(answer(143, '')).toMatchObject({ code: 'STOPPED' });
    expect(answer(1, 'reading\nboom\nNothing was written.\n')).toEqual({
      code: 'FAILED',
      message: 'boom',
    });
    expect(answer(1, '')).toEqual({
      code: 'FAILED',
      message: 'It ended on exit 1 and said nothing on stderr.',
    });
    expect(answer(2, '\n')).toMatchObject({ code: 'USAGE' });
  });

  it('says each record Id in its words as a count, as the environment says a script’s line', () => {
    expect(answer(1, 'Account 001000000000001AAA could not be read.\n').message).toBe(
      'Account [1 record Id] could not be read.',
    );
  });
});

describe('a failure’s answer read back', () => {
  it('gives its refusal, and nothing for a run’s own answer that carries one', () => {
    const answer = failureAnswer({
      tool: 'sandforge-clone',
      exitCode: 2,
      stderr: 'refused (ROOTS_QUERY_REFUSED): a GROUP BY reads other records.\n',
    });

    expect(refusalOfFailure(JSON.parse(JSON.stringify(answer)))).toEqual({
      code: 'ROOTS_QUERY_REFUSED',
      message: 'a GROUP BY reads other records.',
    });
    // A run refused by its gate says more than its refusal: its own answer.
    expect(
      refusalOfFailure({ ...answer, target: 'DEV', dryRun: false, elapsedMs: 3 }),
    ).toBeUndefined();
    expect(refusalOfFailure({ refusal: answer.refused })).toBeUndefined();
    expect(refusalOfFailure(undefined)).toBeUndefined();
  });
});
