import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sendUntilAnswered } from '../../core/engine/sameSentTwice.js';
import { noteOrgsUnder } from '../forge/storageWritten.js';
import {
  callerWords,
  CALLS_OUT_FOLDER,
  CallsOut,
  callsOutIn,
  unansweredCallOf,
  type CallingRun,
} from './callsOut.js';

const ORG_15 = '00D000000000001';
const ORG = `${ORG_15}AAA`;
const RUN: CallingRun = { orgId: ORG, runId: 'run-1', by: 'sync' };
const CONTACTS = { doing: 'update', objectApiName: 'Contact', rows: 200 } as const;
const JOB = '750000000000001AAA';
const HOUR = 60 * 60_000;

describe('the calls that are out', () => {
  let folder: string;
  let dir: string;
  let logged: string[];

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'sandforge-calls-out-'));
    dir = join(folder, CALLS_OUT_FOLDER);
    logged = [];
  });

  afterEach(() => {
    noteOrgsUnder(() => undefined);
    rmSync(folder, { recursive: true, force: true });
  });

  const calls = (run: Partial<CallingRun> = {}): CallsOut =>
    new CallsOut({ ...RUN, ...run }, { dir, log: (line) => logged.push(line) });
  const left = (orgId = ORG) => callsOutIn(orgId, { dir });
  const files = (): string[] => readdirSync(dir);
  /** Date every note `ms` ago. */
  const aged = (ms: number): void => {
    const at = new Date(Date.now() - ms);
    for (const name of files()) utimesSync(join(dir, name), at, at);
  };

  it('are named from when they go until they are answered, those of a job by its id', () => {
    const run = calls();
    expect(left()).toEqual([]);

    run.goes(CONTACTS);
    expect(left()).toEqual([{ ...CONTACTS, by: 'sync', at: expect.any(String) }]);
    run.opened('Contact', JOB);
    expect(left()).toEqual([{ ...CONTACTS, by: 'sync', at: expect.any(String), job: JOB }]);
    expect(unansweredCallOf(left()[0])).toEqual({
      objectApiName: 'Contact',
      ids: [],
      rows: CONTACTS.rows,
      at: left()[0].at,
      job: JOB,
    });

    run.answered('Contact');
    expect(left()).toEqual([]);
    expect(files()).toEqual([]);
  });

  it('stay named once they broke, whatever goes and is answered after them', () => {
    const run = calls();
    run.goes(CONTACTS);
    run.broke('Contact');
    run.answered('Contact');
    run.goes({ ...CONTACTS, rows: 3 });
    run.answered('Contact');

    expect(left()).toEqual([expect.objectContaining({ rows: 200 })]);
  });

  it('are one while a call goes again, and none of a call of no record', () => {
    const run = calls();
    run.goes(CONTACTS);
    run.goes(CONTACTS);
    expect(left()).toHaveLength(1);
    run.goes({ ...CONTACTS, objectApiName: 'Lead', rows: 0 });
    expect(left()).toHaveLength(1);
  });

  it('are left when the process that sent them ends, or no answer says what the org did', async () => {
    const run = calls({ by: 'masking' });
    const answered = await run.through(CONTACTS, async () => {
      expect(left()).toHaveLength(1);
      return 'answered';
    });
    expect(answered).toBe('answered');
    expect(left()).toEqual([]);

    const refused = Object.assign(new Error('no such column'), { errorCode: 'INVALID_FIELD' });
    await expect(run.through(CONTACTS, () => Promise.reject(refused))).rejects.toBe(refused);
    expect(left()).toEqual([]);

    const broken = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    await expect(run.through(CONTACTS, () => Promise.reject(broken))).rejects.toBe(broken);
    void run.through(CONTACTS, () => new Promise<never>(() => undefined));
    expect(left()).toHaveLength(2);
  });

  it('are dated by their last send, the network having broken those before', async () => {
    let clock = Date.parse('2026-10-22T15:00:00.000Z');
    const run = new CallsOut(RUN, { dir, now: () => new Date(clock) });
    const lost = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const wait = async (): Promise<void> => void (clock += 5_000);
    const send = () => sendUntilAnswered(() => Promise.reject(lost), { sameTwice: true, wait });

    await expect(run.through(CONTACTS, send)).rejects.toBe(lost);
    await expect(run.through({ ...CONTACTS, rows: 1 }, () => Promise.reject(lost))).rejects.toBe(
      lost,
    );

    // Three times again, five seconds apart; and one that never went again.
    const at = '2026-10-22T15:00:15.000Z';
    expect(left().map((call) => call.at)).toEqual([at, at]);
    clock += 60_000;
    await expect(run.through(CONTACTS, () => Promise.reject(lost))).rejects.toBe(lost);
    expect(left().map((call) => call.at)).toEqual(
      expect.arrayContaining([at, at, '2026-10-22T15:01:15.000Z']),
    );
  });

  it('are those of one org, by its Organization Id in either form, now that it was refreshed too', () => {
    calls().goes(CONTACTS);
    expect(left(ORG_15)).toHaveLength(1);
    expect(left('00D000000000002AAA')).toEqual([]);

    // The panel knows the sandbox by the id it had before its refresh.
    noteOrgsUnder((orgId) => (orgId === '00D000000000009AAA' ? ORG : undefined));
    expect(left('00D000000000009AAA')).toHaveLength(1);
    calls({ orgId: '00D000000000009AAA', runId: 'run-2' }).goes(CONTACTS);
    expect(left()).toHaveLength(2);
  });

  it('are read of some runs alone, or of all but one', () => {
    for (const runId of ['run-1', 'run-2', 'run-3']) {
      calls({ runId }).goes({ ...CONTACTS, objectApiName: `${runId}__c` });
    }
    const of = (options: { ofRuns?: string[]; notOf?: string }): string[] =>
      callsOutIn(ORG, { dir, ...options })
        .map(({ objectApiName }) => objectApiName)
        .sort();
    expect(of({ ofRuns: ['run-1', 'run-3', 'run-9'] })).toEqual(['run-1__c', 'run-3__c']);
    expect(of({ ofRuns: [] })).toEqual([]);
    expect(of({ notOf: 'run-1' })).toEqual(['run-2__c', 'run-3__c']);
  });

  it('name no org, no run and no value in their files, which their owner alone reads', () => {
    calls().goes({
      ...CONTACTS,
      rows: 1,
      sent: [{ id: '003000000000001AAA', fields: ['Email'], digest: 'a'.repeat(64) }],
    });
    const [name] = files();
    const text = readFileSync(join(dir, name), 'utf8');
    expect(`${name}${text}`).not.toContain(ORG_15);
    expect(`${name}${text}`).not.toContain('run-1');
    expect(JSON.parse(text)).toEqual({
      by: 'sync',
      doing: 'update',
      objectApiName: 'Contact',
      rows: 1,
      at: expect.any(String),
      sent: [{ id: '003000000000001AAA', fields: ['Email'], digest: 'a'.repeat(64) }],
    });
    if (process.platform !== 'win32') expect(statSync(join(dir, name)).mode & 0o077).toBe(0);
  });

  it('are forgotten a day after, a job once the org would keep it no longer', () => {
    calls().goes(CONTACTS);
    aged(25 * HOUR);
    expect(left()).toEqual([]);
    expect(files()).toEqual([]);

    const run = calls();
    run.goes(CONTACTS);
    run.opened('Contact', JOB);
    aged(7 * 24 * HOUR);
    expect(left()).toHaveLength(1);
    aged(9 * 24 * HOUR);
    // As another call is noted, too.
    calls({ runId: 'run-2' }).goes({ ...CONTACTS, objectApiName: 'Lead' });
    expect(files()).toHaveLength(1);
    expect(left()).toEqual([expect.objectContaining({ objectApiName: 'Lead' })]);
  });

  it('say which note does not read, one of any object', () => {
    calls().goes(CONTACTS);
    const [name] = files();
    writeFileSync(join(dir, name), '{"by":');

    expect(left()).toEqual([
      expect.objectContaining({ objectApiName: '', unread: expect.stringContaining(name) }),
    ]);
    expect(callerWords(left()[0])).toBe('a run');
    expect(callerWords({ by: 'empty' })).toBe('an emptying');
  });

  it('stop no run where they cannot be noted, which the log says once', () => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(dir, 'a file in the place of the folder');
    const run = calls();
    run.goes(CONTACTS);
    run.opened('Contact', JOB);
    run.answered('Contact');
    run.goes(CONTACTS);

    expect(logged).toEqual([
      expect.stringMatching(/^\[WARN\] sync run-1: its calls are not noted as they go \(/),
    ]);
  });
});
