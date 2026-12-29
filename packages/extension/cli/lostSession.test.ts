import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  forgetRefusedSessions,
  noteRefusedSession,
  noteTakenSession,
  noteWrite,
} from '../src/core/connection/refusedSession.js';
import { signInLine } from '../src/core/connection/signInLine.js';
import { answerFailuresInJson, noteRefusal, type ExitingProcess } from './jsonFailure.js';
import {
  lostSessionFirst,
  lostSessionRefusal,
  lostSessionWords,
  sayLostSession,
} from './lostSession.js';
import { sessionRenewedWords } from './sfFailure.js';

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

/** A script's process, heard as each script has its own heard as it starts. */
function aScript(args: string[] = []) {
  const stdout = kept();
  const stderr = kept();
  const events = new EventEmitter();
  const host: ExitingProcess = {
    argv: ['node', '/opt/sandforge/lib/sandforge-sync.mjs', ...args],
    stdout: stdout.stream,
    stderr: stderr.stream,
    once: (event, listener) => events.once(event, listener),
  };
  sayLostSession(host);
  answerFailuresInJson(host);
  return {
    host,
    stdout: stdout.text,
    stderr: stderr.text,
    say: (line: string) => host.stderr.write(`${line}\n`),
    exit: (code: number) => events.emit('exit', code),
  };
}

/** The refusal a connection of `alias` notes. */
const refusedBy = (alias: string, kind?: string) => ({
  org: alias,
  alias,
  renewal: sessionRenewedWords(alias, kind),
});

const RAW = 'INVALID_SESSION_ID: Session expired or invalid';

beforeEach(forgetRefusedSessions);
afterEach(forgetRefusedSessions);

describe('a command whose session an org stopped taking', () => {
  it('ends on the code of a refused session, the org whose call was refused and its sign-in line', () => {
    const run = aScript(['--json']);
    noteRefusedSession(refusedBy('DEV'));
    noteRefusedSession(refusedBy('SRC', 'sandbox'));
    run.say(RAW);
    run.exit(1);

    const words = lostSessionWords(refusedBy('SRC', 'sandbox'));
    expect(words).toContain('SRC stopped taking the session');
    expect(words).toContain(`"${signInLine('SRC', 'sandbox')}"`);
    expect(run.stderr()).toBe(`${RAW}\nrefused (SESSION_REFUSED): ${words}\n`);
    expect(JSON.parse(run.stdout())).toEqual({
      tool: 'sandforge-sync',
      exitCode: 1,
      refused: { code: 'SESSION_REFUSED', message: words },
    });
  });

  it.each([
    ['ended on another reason', 1, 'refused (NO_ROOTS): There is nothing to clone.'],
    ['did part of its work', 3, RAW],
    ['ended its dry run, the rest of the org unread', 0, 'Dry run: nothing was written.'],
  ])('that %s says it with no code, and its exit code stays', (_case, code, line) => {
    const run = aScript();
    noteRefusedSession(refusedBy('DEV'));
    run.say(line);
    run.exit(code);
    expect(run.stderr()).toBe(`${line}\n${lostSessionWords(refusedBy('DEV'))}\n`);
  });

  it.each([
    ['in the words of Salesforce', RAW],
    [
      'in those of the panel’s connections, which name the org',
      'ORG_AUTH_EXPIRED: The session with "DEV" expired while it was used. Sign in to it again ' +
        `with "${signInLine('DEV')}".`,
    ],
  ])('keeps the code of a failure to a run that had written, ended %s', (_case, line) => {
    const run = aScript(['--json']);
    noteWrite();
    noteRefusedSession(refusedBy('DEV'));
    run.say(line);
    run.exit(1);

    expect(run.stderr()).not.toContain('refused (');
    const { refused } = JSON.parse(run.stdout()) as { refused: { code: string; message: string } };
    expect(refused.code).toBe('FAILED');
    expect(refused.message).toContain('DEV');
    expect(refused.message).toContain(signInLine('DEV'));
    expect(run.stderr().trimEnd().split('\n').at(-1)).toBe(refused.message);
  });

  it.each(['the run', 'the seed'])('keeps it too to one that names its run file: %s', (which) => {
    const run = aScript(['--json']);
    noteRefusedSession(refusedBy('DEV'));
    run.say(`${which} stopped on an error; what it created is kept in run.ndjson, and --remove`);
    run.say(RAW);
    run.exit(1);

    expect(run.stderr()).not.toContain('refused (');
    expect(JSON.parse(run.stdout())).toMatchObject({ refused: { code: 'FAILED' } });
  });

  it('says of a run that had written that what it wrote stays, before what renews the session', () => {
    const run = aScript();
    noteWrite();
    noteRefusedSession(refusedBy('DEV'));
    run.say(RAW);
    run.exit(1);
    const said = lostSessionWords(refusedBy('DEV'));
    const stays = 'or was ended. What this command had written by then stays written. ';
    expect(run.stderr()).toBe(`${RAW}\n${said.replace('or was ended. ', stays)}\n`);
  });

  it('adds nothing to a run that named the org and the line itself', () => {
    const run = aScript();
    noteRefusedSession(refusedBy('DEV'));
    const line = `DEV refused the session: sign in to it again with "${signInLine('DEV')}".`;
    run.say(line);
    run.exit(1);
    expect(run.stderr()).toBe(`${line}\n`);
  });

  it('leaves its code to the org the run ended on, when another refused its session before', () => {
    const run = aScript(['--json']);
    noteRefusedSession(refusedBy('DEV'));
    const line = `SRC: Session expired or invalid. Sign in to it again with "${signInLine('SRC')}".`;
    noteRefusal('SESSION_REFUSED', line);
    run.say(line);
    run.exit(1);
    expect(run.stderr()).toBe(`${line}\n${lostSessionWords(refusedBy('DEV'))}\n`);
  });

  it('adds nothing to a run that was stopped, or that no org refused', () => {
    const stopped = aScript();
    noteRefusedSession(refusedBy('DEV'));
    stopped.exit(130);
    expect(stopped.stderr()).toBe('');

    forgetRefusedSessions();
    const other = aScript();
    other.say('sync failed: ECONNRESET');
    other.exit(1);
    expect(other.stderr()).toBe('sync failed: ECONNRESET\n');
  });

  it('adds nothing once the session was renewed, unless the run ended on the refusal', () => {
    const wentOn = aScript();
    noteRefusedSession(refusedBy('DEV'));
    noteTakenSession('DEV');
    wentOn.say('2 records failed.');
    wentOn.exit(3);
    expect(wentOn.stderr()).toBe('2 records failed.\n');

    const ended = aScript();
    ended.say(RAW);
    ended.exit(1);
    expect(ended.stderr()).toContain('refused (SESSION_REFUSED): DEV stopped taking');
  });

  it('answers the code of a refused session where the connection of a handler said it all', () => {
    const run = aScript(['--json']);
    const line =
      'ORG_AUTH_EXPIRED: The session with "DEV" expired while it was used. Sign in to it again ' +
      `with "${signInLine('DEV')}".`;
    run.say(line);
    run.exit(1);
    expect(run.stderr()).toBe(`${line}\n`);
    expect(JSON.parse(run.stdout())).toMatchObject({
      refused: { code: 'SESSION_REFUSED', message: line },
    });
  });

  it('is heard once, however many times it is asked', () => {
    const run = aScript();
    sayLostSession(run.host);
    noteRefusedSession(refusedBy('DEV'));
    run.exit(1);
    expect(run.stderr().split('\n')).toHaveLength(2);
  });
});

describe('the refusal of an error, for a command that answers its own', () => {
  it('is the one of the org noted, when the error is of a refused session', () => {
    noteRefusedSession(refusedBy('DEV'));
    const error = Object.assign(new Error('Session expired or invalid'), {
      name: 'INVALID_SESSION_ID',
    });
    expect(lostSessionRefusal(error)).toEqual({
      code: 'SESSION_REFUSED',
      message: lostSessionWords(refusedBy('DEV')),
    });
    expect(lostSessionRefusal(new Error('No such column'))).toBeUndefined();
    forgetRefusedSessions();
    expect(lostSessionRefusal(error)).toBeUndefined();
  });
});

describe('lostSessionFirst', () => {
  const EMAILS = {
    code: 'EMAILS_NOT_ACCEPTED',
    message: 'TGT could not say. Add --accept-emails.',
  };
  const LOST = { code: 'SESSION_REFUSED', message: lostSessionWords(refusedBy('TGT')) };

  it('puts the session an org stopped taking before what its guards refuse, which could not read it', () => {
    expect(lostSessionFirst([EMAILS])).toEqual([EMAILS]);

    noteRefusedSession(refusedBy('TGT'));

    expect(lostSessionFirst([EMAILS])).toEqual([LOST, EMAILS]);
  });

  it('is what refused a run that stopped with no refusal, and nothing of one that did not stop', () => {
    noteRefusedSession(refusedBy('TGT'));

    expect(lostSessionFirst([], true)).toEqual([LOST]);
    expect(lostSessionFirst([])).toEqual([]);
  });

  it('leaves the refusals as they are once the session was renewed, or records were written', () => {
    noteRefusedSession(refusedBy('TGT'));
    noteTakenSession('TGT');
    expect(lostSessionFirst([EMAILS], true)).toEqual([EMAILS]);

    noteRefusedSession(refusedBy('TGT'));
    noteWrite();
    expect(lostSessionFirst([EMAILS], true)).toEqual([EMAILS]);
  });

  it('says it once: a refusal that names the line which signs in again stays the first', () => {
    noteRefusedSession(refusedBy('TGT'));
    const said = { code: 'NOT_CONNECTED', message: LOST.message };

    expect(lostSessionFirst([said, EMAILS])).toEqual([said, EMAILS]);
  });
});
