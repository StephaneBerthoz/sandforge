import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { neverLeft } from '../src/core/common/orgNotReached.js';
import { tlsNotOpened } from '../src/core/common/tlsNotOpened.js';
import {
  answerFailuresInJson,
  failureAnswer,
  KeptTail,
  noteRefusal,
  ORG_UNKNOWN,
  PRODUCTION_TARGET,
  SF_SILENT,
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

  it('names the org the run ended on, where two were refused for one reason', () => {
    const reason = '"sf org display" ended without an error and printed nothing in 0.3 s.';
    const noted: Parameters<typeof failureAnswer>[1] = ['SRC', 'DEV'].map((alias) => ({
      code: SF_SILENT,
      words: [`${reason} Nothing was read from ${alias}.`, reason],
    }));

    expect(answer(1, `${reason} Nothing was read from SRC.\n`, noted)).toEqual({
      code: 'SF_SILENT',
      message: `${reason} Nothing was read from SRC.`,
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

  it('gives the reason under a stack, never a frame of it, its first line when it holds several', () => {
    const stack =
      'sandforge cleanup  -> DEV\n' +
      'FATAL: FetchError: request to https://127.0.0.1:9/services/data failed, reason: connect ' +
      'ECONNREFUSED 127.0.0.1:9\n' +
      '    at ClientRequest.<anonymous> (file:///home/jane/.npm/_npx/0a1b/node_modules/sandforge/lib/chunk.mjs:12:7)\n' +
      '    at process.processTicksAndRejections (node:internal/process/task_queues:90:21)\n';
    expect(answer(1, stack)).toEqual({
      code: 'ORG_TEMPORARILY_UNREACHABLE',
      message:
        'FATAL: FetchError: request to https://127.0.0.1:9/services/data failed, reason: ' +
        'connect ECONNREFUSED 127.0.0.1:9',
    });
    expect(
      answer(1, 'reading\nError: the run stopped:\n  3 records left\n    at main (/x/a.mjs:1:2)\n'),
    ).toEqual({ code: 'FAILED', message: 'Error: the run stopped:' });
  });

  it('names a call a proxy refused, what the run said before it kept, and one that nothing answered', () => {
    const said =
      'The proxy HTTPS_PROXY names, http://proxy.example.test:8080, refused the call to ' +
      'acme.my.salesforce.com (HTTP 403 Forbidden). Ask whoever runs that proxy to allow ' +
      '*.salesforce.com on port 443. Then try again.';
    // What it had written when it was stopped is said there, and nowhere else in the answer.
    for (const before of [
      '',
      'FATAL: the read failed: ',
      'FATAL: Contact: stopped after 200 of 500 records were created: ',
    ]) {
      expect(answer(1, `reading\n${before}PROXY_REFUSED: ${said}\n`)).toEqual({
        code: 'PROXY_REFUSED',
        message: `${before}${said}`,
      });
    }
    // What refused its certificate has a code for each reason, and its own words.
    for (const [code, system] of [
      ['CERTIFICATE_NOT_TRUSTED', 'SELF_SIGNED_CERT_IN_CHAIN'],
      ['CERTIFICATE_EXPIRED', 'CERT_HAS_EXPIRED'],
      ['CERTIFICATE_WRONG_NAME', 'ERR_TLS_CERT_ALTNAME_INVALID'],
      ['TLS_FAILED', 'EPROTO'],
    ] as const) {
      const refused = tlsNotOpened({ code, system }, 'DEV');
      expect(answer(1, `FATAL: ${refused.message}\n`)).toEqual({
        code,
        message: `FATAL: ${refused.said} ${refused.fix}`,
      });
    }
    const down =
      'acme.my.salesforce.com could not be reached (getaddrinfo ENOTFOUND acme.my.salesforce.com). Check the network.';
    for (const line of [
      down,
      'The proxy HTTPS_PROXY names did not answer (ENOTFOUND). Check that address.',
      'The proxy HTTPS_PROXY names, http://proxy.example.test:8080, was not called: the user or ' +
        'the password in its address holds a special character written as it is.',
    ]) {
      expect(answer(1, `${line}\n`)).toEqual({
        code: 'ORG_TEMPORARILY_UNREACHABLE',
        message: line,
      });
    }
    // In the words of the call itself, lost as its connection was being made.
    const cut = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const url = 'https://acme.my.salesforce.com/services/data';
    const lost = (neverLeft(cut, url, undefined) as Error).message;
    expect(answer(1, `FATAL: ${lost}\n`)).toEqual({
      code: 'ORG_TEMPORARILY_UNREACHABLE',
      message: `FATAL: ${lost}`,
    });
    // A refusal under a code of its own keeps it, and a stopped run is stopped.
    expect(answer(1, `refused (ORG_UNTYPED): DEV was not reached. ${down}\n`)).toMatchObject({
      code: 'ORG_UNTYPED',
    });
    expect(answer(130, `${down}\n`)).toMatchObject({ code: 'STOPPED' });
  });

  it('says no line of a web page, nor takes its tags for paths of this machine', () => {
    const page =
      '<!DOCTYPE html>\n<html><head><title>Access Denied</title></head>\n<body><h1>Denied by the ' +
      'company proxy</h1></body>\n</html>';
    expect(answer(1, `reading\nsf could not show DEV: ${page}\n`)).toEqual({
      code: 'FAILED',
      message: 'sf could not show DEV: [a web page]',
    });
    expect(
      answer(
        1,
        'HTTP response contains html content.\nCheck that the org exists and can be reached.\n\n' +
          'HTTP status code: 502.\nREST API Status Codes and Error Responses:\nhttps://x.test/a\n\n' +
          'See `error.data` for the full html response.\n',
      ),
    ).toEqual({
      code: 'FAILED',
      message: 'HTTP 502 Bad Gateway, with a web page in place of an answer',
    });
  });

  it('reads past what Node prints around an error nobody caught', () => {
    expect(
      answer(
        1,
        'file:///home/jane/lib/sandforge-clone.mjs:88\n    throw err;\n    ^\n\n' +
          'TypeError: x is not a function\n    at main (file:///home/jane/lib/a.mjs:88:3)\n\n' +
          'Node.js v24.22.3\n',
      ),
    ).toEqual({ code: 'FAILED', message: 'TypeError: x is not a function' });
  });

  it('says no path of this machine, and a reason of its own when only frames were said', () => {
    expect(
      answer(
        2,
        '--remove /home/jane/runs/s.json is not JSON; C:\\Users\\jane\\s.json neither; ' +
          'see file:///home/jane/x.mjs and https://example.invalid/a/b, ./s.json\n',
      ).message,
    ).toBe(
      '--remove [a local path] is not JSON; [a local path] neither; see [a local path] and ' +
        'https://example.invalid/a/b, ./s.json',
    );
    expect(
      answer(1, '    at async main (file:///home/jane/.npm/_npx/0a1b/sandforge-clone.mjs:88:3)\n'),
    ).toEqual({
      code: 'FAILED',
      message: 'It ended on exit 1, and what it said on stderr gives no reason.',
    });
  });

  it('says each record Id in its words as a count, as the environment says a script’s line', () => {
    expect(answer(1, 'Account 001000000000001AAA could not be read.\n').message).toBe(
      'Account [1 record Id] could not be read.',
    );
  });
});

describe('what the hook keeps of stderr', () => {
  it('is its end, its pieces joined once per twice what it keeps, not once per piece', () => {
    const tail = new KeptTail(64 * 1024);
    const line = `${'x'.repeat(58)}\n`;
    for (let at = 0; at < 100_000; at++) tail.push(at === 99_999 ? 'the last line\n' : line);

    expect(tail.text().endsWith(`${line}the last line\n`)).toBe(true);
    expect(tail.text().length).toBeGreaterThanOrEqual(64 * 1024);
    // 5.9 MB said, 64 kB kept: a join each 64 kB at most.
    expect(tail.joined).toBeLessThanOrEqual(Math.ceil((100_000 * line.length) / (64 * 1024)));
  });

  it('answers on the last line of a long stderr all the same', () => {
    const run = aProcess(['--json']);
    answerFailuresInJson(run.host);
    for (let at = 0; at < 5_000; at++) run.host.stderr.write(`reading object ${at}\n`);
    run.host.stderr.write('The run stopped: the org refused every record.\n');
    run.host.exit(1);
    expect(JSON.parse(run.stdout())).toMatchObject({
      refused: { code: 'FAILED', message: 'The run stopped: the org refused every record.' },
    });
  });
});

/**
 * The modules a file loads as it is loaded, and those they load: its static
 * imports, followed through the files of this folder; a type is loaded by none.
 */
function loadedBy(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  const source = readFileSync(file, 'utf8');
  for (const [, specifier] of source.matchAll(
    /^(?:import|export)\s+(?!type\b)(?:[^;'"]*?\sfrom\s+)?['"]([^'"]+)['"]/gm,
  )) {
    if (specifier === undefined) continue;
    if (specifier.startsWith('.')) {
      loadedBy(join(dirname(file), specifier.replace(/\.js$/, '.ts')), seen);
    } else {
      seen.add(specifier);
    }
  }
  return seen;
}

describe('what the hook loads as every command line starts', () => {
  it('is Node’s own modules and files that load no package: no zod, nothing of an environment', () => {
    for (const entry of ['jsonFailure.ts', 'wholeOutput.ts', 'sandforge.ts']) {
      const loaded = [...loadedBy(join(__dirname, entry))];
      const files = loaded.filter((each) => each.startsWith(__dirname));
      expect(
        loaded.filter((each) => !each.endsWith('.ts') && !each.startsWith('node:')),
        entry,
      ).toEqual([]);
      expect(
        files.filter((each) => each.startsWith(join(__dirname, 'env'))),
        entry,
      ).toEqual([]);
    }
  });
});
