import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CheckpointListEntry,
  ForgeTargetAutomation,
  OrgCheckpoint,
  RewindDiff,
  RewindDiffObject,
  RewindResult,
  RewindSelectionPlan,
} from '@sandforge/shared';
import {
  acceptanceRefusal,
  answeredBeforeLines,
  changedSinceLines,
  checkpointsOf,
  defaultName,
  invalidRefusal,
  keptLines,
  listEntryJson,
  listLines,
  orgDiffers,
  parseArgs,
  previewExitCode,
  previewJson,
  previewLines,
  previewTotals,
  replayCommandFor,
  requestsLine,
  resolveCheckpoint,
  resultExitCode,
  resultJson,
  rewindLines,
  rewindQuestion,
  rewindStepsOf,
  scopeJson,
  scopeLines,
  selectionLines,
  takeLines,
  takeRefusalWords,
  UNDO_AUTOMATION_RULE,
  undoLine,
  undoLines,
} from './sandforge-checkpoint.js';
import { commandOf } from './invocation.js';

/*
 * The command line of Checkpoint & Rewind, read without any org: its words,
 * which checkpoint a line means, and how a preview's answer is said and ends
 * the command. The commands themselves, through the extension's host on the
 * memory org, are in `sandforge-checkpoint.host.test.ts`.
 */

const argv = (...args: string[]): string[] => ['node', 'sandforge-checkpoint.ts', ...args];

afterEach(() => {
  vi.restoreAllMocks();
});

/** Run a parse meant to be refused, and report the exit and what it said. */
function refused(...args: string[]): { code: number | undefined; stderr: string; stdout: string } {
  let code: number | undefined;
  let stderr = '';
  let stdout = '';
  vi.spyOn(process, 'exit').mockImplementation(((c?: number) => {
    code = c;
    throw new Error('exit');
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    stderr += chunk;
    return true;
  }) as never);
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    stdout += chunk;
    return true;
  }) as never);
  try {
    parseArgs(argv(...args));
  } catch {
    // `process.exit` is stubbed to throw so the parse stops where it would.
  }
  return { code, stderr, stdout };
}

describe('parseArgs', () => {
  const NOW = new Date('2026-10-22T14:05:31.000Z');

  it('takes everything people work in by default, named by the date and time, kept 30 days', () => {
    const args = parseArgs(argv('take', '--org', 'DEV-SB'), NOW);
    expect(args).toMatchObject({
      command: 'take',
      org: 'DEV-SB',
      estimate: false,
      json: false,
      take: { name: '2026-10-22 14:05 UTC', mode: 'everything', keepDays: 30 },
    });
    expect(defaultName(NOW)).toBe('2026-10-22 14:05 UTC');
  });

  it('takes the objects picked, leaves out those excluded, and carries the fields not compared and the limit', () => {
    const args = parseArgs(
      argv(
        'take',
        '--org',
        'DEV-SB',
        '--object',
        'Account',
        '--object',
        'Case',
        '--exclude-object',
        'Task',
        '--ignore-field',
        'Case.Last_Touched__c',
        '--max-total',
        '1000',
        '--keep-days',
        '0',
        '--name',
        '  Clean baseline ',
        '--estimate',
        '--json',
      ),
      NOW,
    );
    expect(args).toMatchObject({
      command: 'take',
      estimate: true,
      json: true,
      take: {
        name: 'Clean baseline',
        mode: 'picked',
        objects: ['Account', 'Case'],
        excluded: ['Task'],
        ignoredFields: ['Case.Last_Touched__c'],
        maxTotal: 1000,
        keepDays: 0,
      },
    });
  });

  it('lists the whole store without --org, and previews the latest checkpoint unless one is named', () => {
    expect(parseArgs(argv('list'))).toMatchObject({ command: 'list' });
    expect(parseArgs(argv('list')).command === 'list' && 'org' in parseArgs(argv('list'))).toBe(
      false,
    );
    expect(parseArgs(argv('preview', '--org', 'DEV-SB'))).toMatchObject({
      command: 'preview',
      checkpoint: 'latest',
      failOnChange: false,
    });
    expect(
      parseArgs(argv('preview', '--org', 'DEV-SB', '--checkpoint', 'baseline', '--fail-on-change')),
    ).toMatchObject({ checkpoint: 'baseline', failOnChange: true });
    expect(parseArgs(argv('delete', '--org', 'DEV-SB', '--all', '--yes'))).toMatchObject({
      command: 'delete',
      all: true,
      yes: true,
    });
  });

  it('keeps the checkpoints where --store names, made absolute', () => {
    const args = parseArgs(argv('list', '--store', 'relative/store'));
    expect(
      args.storeRoot.endsWith('/relative/store') || args.storeRoot.endsWith('\\relative\\store'),
    ).toBe(true);
    expect(args.storeRoot).not.toBe('relative/store');
  });

  it('refuses, exit 2 and nothing on stdout, a flag no command reads, or one another command reads', () => {
    for (const line of [
      ['take', '--org', 'DEV-SB', '--dry-run'],
      ['list', '--checkpoint', 'baseline'],
      ['preview', '--org', 'DEV-SB', '--estimate'],
      ['delete', '--org', 'DEV-SB', '--fail-on-change'],
      ['take', '--org=DEV-SB'],
      ['preview', '--org', 'DEV-SB', '--fail-on-change=true'],
    ]) {
      const { code, stdout, stderr } = refused(...line);
      expect(code, line.join(' ')).toBe(2);
      expect(stdout).toBe('');
      expect(stderr).toContain('Nothing was run');
    }
  });

  it('refuses a line without its command, and a command it does not have', () => {
    expect(refused('--org', 'DEV-SB').code).toBe(2);
    expect(refused().code).toBe(2);
    const restore = refused('restore', '--org', 'DEV-SB', '--yes');
    expect(restore.code).toBe(2);
    expect(restore.stderr).toContain(
      '"restore" is not a command of sandforge checkpoint: take, list, preview, rewind, undo, ' +
        'delete, export, import, replay or replays',
    );
  });

  it('rewinds to the latest checkpoint unless one is named, asking first, with nothing accepted unless said', () => {
    expect(parseArgs(argv('rewind', '--org', 'DEV-SB'))).toEqual({
      command: 'rewind',
      org: 'DEV-SB',
      checkpoint: 'latest',
      objects: [],
      dryRun: false,
      acceptAutomation: false,
      acceptEmails: false,
      muteAutomation: false,
      acceptNoUndo: false,
      acceptRecreate: false,
      acceptOutside: false,
      acceptUnseen: false,
      acceptUnmask: false,
      acceptErased: false,
      acceptStaging: false,
      refuseWhenActive: false,
      ignoreFields: [],
      yes: false,
      storeRoot: expect.any(String) as unknown,
      json: false,
    });
    expect(
      parseArgs(
        argv(
          'rewind',
          '--org',
          'DEV-SB',
          '--checkpoint',
          'baseline',
          '--yes',
          '--dry-run',
          '--accept-automation',
          '--accept-emails',
          '--accept-no-undo',
          '--accept-recreate',
          '--accept-outside',
          '--accept-unseen',
          '--accept-unmask',
          '--accept-erased',
          '--accept-staging',
          '--ignore-field',
          'Case.Last_Touched__c',
          '--json',
        ),
      ),
    ).toMatchObject({
      command: 'rewind',
      checkpoint: 'baseline',
      yes: true,
      dryRun: true,
      acceptAutomation: true,
      acceptEmails: true,
      acceptNoUndo: true,
      acceptRecreate: true,
      acceptOutside: true,
      acceptUnseen: true,
      acceptUnmask: true,
      acceptErased: true,
      acceptStaging: true,
      ignoreFields: ['Case.Last_Touched__c'],
      json: true,
    });
  });

  it('holds a rewind to --max-records and --refuse-when-active when given, and refuses a bound of no record or one that is no whole number, exit 2', () => {
    expect(
      parseArgs(
        argv(
          'rewind',
          '--org',
          'DEV-SB',
          '--checkpoint',
          'baseline',
          '--yes',
          '--max-records',
          '5000',
          '--refuse-when-active',
        ),
      ),
    ).toMatchObject({ command: 'rewind', maxRecords: 5000, refuseWhenActive: true });
    expect(parseArgs(argv('rewind', '--org', 'DEV-SB'))).not.toHaveProperty('maxRecords');
    for (const [value, said] of [
      ['0', '--max-records takes a whole number of 1 or more, not "0". Nothing was run.'],
      ['many', '--max-records takes a whole number, not "many".'],
    ] as const) {
      const { code, stdout, stderr } = refused('rewind', '--org', 'DEV-SB', '--max-records', value);
      expect(code, value).toBe(2);
      expect(stdout).toBe('');
      expect(stderr).toContain(said);
    }
    expect(refused('undo', '--org', 'DEV-SB', '--max-records', '5').code).toBe(2);
    expect(refused('preview', '--org', 'DEV-SB', '--refuse-when-active').code).toBe(2);
  });

  it('limits a preview and a rewind to the objects --object names, each once whatever its case, and refuses a name that is no API name, exit 2', () => {
    expect(parseArgs(argv('preview', '--org', 'DEV-SB'))).toMatchObject({ objects: [] });
    expect(
      parseArgs(
        argv(
          'rewind',
          '--org',
          'DEV-SB',
          '--object',
          'Contact',
          '--object',
          'Case',
          '--object',
          'contact',
        ),
      ),
    ).toMatchObject({ command: 'rewind', objects: ['Contact', 'Case'] });
    expect(
      parseArgs(argv('preview', '--org', 'DEV-SB', '--object', 'Case', '--fail-on-change')),
    ).toMatchObject({ command: 'preview', objects: ['Case'], failOnChange: true });

    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as never);
    try {
      expect(() =>
        parseArgs(argv('rewind', '--org', 'DEV-SB', '--object', 'Case,Contact')),
      ).toThrow('exit 2');
      expect(() => parseArgs(argv('undo', '--org', 'DEV-SB', '--object', 'Case'))).toThrow(
        'exit 2',
      );
    } finally {
      exit.mockRestore();
      err.mockRestore();
    }
  });

  it.each(['preview', 'rewind', 'undo'])(
    'takes from a %s the jobs said to have ended, each once, and refuses what is no job’s id, exit 2',
    (command) => {
      const job = '750000000000001AAA';
      const flag = '--accept-unread-job';
      expect(parseArgs(argv(command, '--org', 'DEV-SB', flag, job, flag, job))).toMatchObject({
        command,
        acceptUnreadJobs: [job],
      });
      expect(parseArgs(argv(command, '--org', 'DEV-SB'))).not.toHaveProperty('acceptUnreadJobs');
      const none = refused(command, '--org', 'DEV-SB', flag, 'nightly');
      expect(none.code).toBe(2);
      expect(none.stderr).toContain('--accept-unread-job takes the id of a Bulk API job, 750…');
    },
  );

  it('undoes the org’s last rewind unless a checkpoint is named', () => {
    const plain = parseArgs(argv('undo', '--org', 'DEV-SB'));
    expect(plain).toMatchObject({
      command: 'undo',
      acceptAutomation: false,
      acceptEmails: false,
      acceptUnmask: false,
      acceptErased: false,
      yes: false,
    });
    expect('checkpoint' in plain).toBe(false);
    expect(
      parseArgs(
        argv(
          'undo',
          '--org',
          'DEV-SB',
          '--checkpoint',
          'baseline',
          '--yes',
          '--accept-automation',
          '--accept-emails',
          '--accept-unmask',
          '--accept-erased',
        ),
      ),
    ).toMatchObject({
      checkpoint: 'baseline',
      yes: true,
      acceptAutomation: true,
      acceptEmails: true,
      acceptUnmask: true,
      acceptErased: true,
    });
  });

  it('refuses, exit 2, a rewind or an undo told not to ask that does not name its checkpoint', () => {
    for (const command of ['rewind', 'undo']) {
      const none = refused(command, '--org', 'DEV-SB', '--yes');
      expect(none.code, command).toBe(2);
      expect(none.stdout).toBe('');
      expect(none.stderr).toContain(`${command} --yes needs --checkpoint <id|name>`);
      const latest = refused(command, '--org', 'DEV-SB', '--checkpoint', 'latest', '--yes');
      expect(latest.code, command).toBe(2);
      expect(latest.stderr).toContain(
        `${command} --yes needs the checkpoint named by its id or its name, not latest`,
      );
    }
  });

  it('refuses, exit 2, what a rewind or an undo does not read, a flag given its value after =, and a field it cannot name', () => {
    for (const line of [
      ['rewind', '--org', 'DEV-SB', '--dry-run=true'],
      ['rewind', '--org', 'DEV-SB', '--fail-on-change'],
      ['rewind', '--org', 'DEV-SB', '--estimate'],
      ['undo', '--org', 'DEV-SB', '--dry-run'],
      ['undo', '--org', 'DEV-SB', '--accept-no-undo'],
      ['undo', '--org', 'DEV-SB', '--ignore-field', 'Case.Subject'],
      ['preview', '--org', 'DEV-SB', '--yes'],
    ]) {
      const { code, stdout, stderr } = refused(...line);
      expect(code, line.join(' ')).toBe(2);
      expect(stdout).toBe('');
      expect(stderr).toContain('Nothing was run');
    }
    const field = refused('rewind', '--org', 'DEV-SB', '--ignore-field', 'Last_Touched__c');
    expect(field.code).toBe(2);
    expect(field.stderr).toContain('--ignore-field: Expected an Object.Field name');
    const twice = refused(
      'rewind',
      '--org',
      'DEV-SB',
      '--ignore-field',
      'Case.Subject',
      '--ignore-field',
      'Case.Subject',
    );
    expect(twice.stderr).toContain('--ignore-field: A field is listed twice');
    expect(refused('rewind').stderr).toContain('rewind needs --org');
    expect(refused('undo').stderr).toContain('undo needs --org');
  });

  it('refuses a take, a preview or a delete without --org, and an org or a name given twice', () => {
    for (const command of ['take', 'preview', 'delete']) {
      const { code, stderr } = refused(command);
      expect(code).toBe(2);
      expect(stderr).toContain(`${command} needs --org`);
    }
    expect(refused('take', '--org', 'A', '--org', 'B').stderr).toContain('--org is given twice');
    expect(refused('take', '--org', 'A', '--name', 'x', '--name', 'y').code).toBe(2);
    expect(refused('take', '--org').stderr).toContain('--org wants a value');
  });

  it('refuses, before any org is reached, what the take’s handler would refuse, naming the flag', () => {
    const cases: Array<[string[], string]> = [
      [['--keep-days', '1.5'], '--keep-days takes a whole number'],
      [['--keep-days', '3651'], '--keep-days:'],
      [['--max-total', '0'], '--max-total:'],
      [['--max-total', 'all'], '--max-total takes a whole number'],
      // The page, the MCP server and sandforge.yaml hold a take to a million
      // records at most, the most any checkpoint holds of one object: the
      // command line took 1000001.
      [['--max-total', '1000001'], '--max-total: Too big: expected number to be <=1000000'],
      [['--ignore-field', 'Last_Touched__c'], '--ignore-field: Expected an Object.Field name'],
      [['--object', 'Account', '--object', 'Account'], '--object: An object is named twice'],
      [['--exclude-object', 'Case WHERE Id != null'], '--exclude-object:'],
      [['--name', '   '], '--name:'],
    ];
    for (const [flags, said] of cases) {
      const { code, stderr } = refused('take', '--org', 'DEV-SB', ...flags);
      expect(code, flags.join(' ')).toBe(2);
      expect(stderr).toContain(said);
    }
  });

  it('refuses a delete that names one checkpoint and all of them', () => {
    const { code, stderr } = refused('delete', '--org', 'DEV-SB', '--all', '--checkpoint', 'x');
    expect(code).toBe(2);
    expect(stderr).toContain('not both');
  });

  it('prints its help, which documents each command, the JSON it answers with and its exit codes', () => {
    const { code, stdout } = refused('take', '--help');
    expect(code).toBe(0);
    for (const said of [
      'take      read the org',
      'list      name the checkpoints kept',
      'preview   say what a rewind would delete',
      'rewind    return the org to a checkpoint: bring back from the recycle bin the records deleted',
      "undo      reverse the org's last rewind: bring back what it deleted, give back what it wrote",
      'delete    delete a checkpoint from this machine',
      '--checkpoint <id|name|latest>  which one (default: latest, for undo the one the last rewind went',
      '--dry-run                      the preview, then stop',
      '--accept-automation            rewind even when the org runs flows, Apex triggers, processes or',
      '--accept-no-undo               rewind even when undo could not bring back some records it deletes',
      '--accept-recreate              make again, with new Ids, the records deleted since that the',
      '--accept-outside               (a checkpoint of picked objects) also delete the records outside it',
      '--ignore-field <Object.Field>  stop comparing a field from now on; kept in the checkpoint, by a',
      '--dry-run too',
      '--yes                          do not ask before writing; without it and with no terminal — a CI',
      '--object <ApiName>             limit the rewind to an object of the checkpoint; repeat for more',
      'with --object, limitedTo,',
      'an --object the checkpoint does not hold,',
      '--max-total <n>                refuse, before reading, more than <n> records (default: 500000,',
      '                               1000000 at most)',
      '--keep-days <n>                when it expires (default: 30; 0 keeps it until deleted)',
      'A production org is refused before anything is read or written, exit 1. No flag lifts it.',
      'JSON (--json), one value on stdout:',
      '[{id, name, org, organizationId, takenAt, records, bytes, expiresAt,',
      '{checkpoint, requests?, estimate}: the checkpoint as kept',
      'requests, {total, byPhase}, the API requests the take sent',
      'estimate.requestsByPhase splits',
      '{checkpoint: {id, name, takenAt, org}, toDelete, toGiveBack, toBringBack,',
      '{refusal: {code, message}}',
      '  rewind --dry-run   as preview',
      '  rewind             {checkpoint: {id, name, takenAt, org}, rewindId, status, deleted, givenBack,',
      '  undo               as rewind, without recreated, cannotUndo, carriers, draftsLeft and undo,',
      'Exit codes: 0 done',
      'rewind or undo with --yes and no checkpoint named, or a question with no terminal',
      '--fail-on-change, the org differs',
      'undo: records someone changed before it wrote them, kept as they made them; with',
      '4 unstable (rewind: someone else changed records during it: left as they made them, or, in the\nsecond before an update, maybe written over and named; undo: someone else changed records it had\ngiven back, before it read them again)',
      // What is left as someone made it, up to its write, and what a delete does not hold to.
      'before each update, of 200 records at most, the org is asked again who last changed them',
      'the org refuses, alone, a record changed since, which is\nread again and judged the same way',
      'someone changed since stays, named, with what it hangs from: rewind then exits 4, undo 3. A delete\ntakes no such time',
      'before each such call it is asked what others\nchanged, which stays, whoever it names since',
      'unless it is stopped part\nway: it then does not read that history, and says so',
      '130, 143, 129 Ctrl-C, SIGTERM or SIGHUP stopped it — run\nrewind again: it takes up from what still differs',
      // What a checkpoint holds of files, and what it answers of them.
      'A checkpoint holds the files attached to its records, Salesforce Files and classic attachments:',
      'files?, {documents, links, anchored, readByIds?}',
      'files, {held, queryAllFiles, addedToPicked}',
      'diff.files,\n                     for a checkpoint that holds files: {unlink, relink, updateLinks,',
      'files?: {unlinked, relinked, linksUpdated, linksRefused}',
      'files to bring back taking more file storage than it has left',
      'a file given a new version since, which keeps it',
      'the files of a checkpoint taken\nbefore SandForge 1.70, which holds none',
      // What it says of emails it could not count, and of fields gone since.
      'emailsUncounted?, deliverability?, refusal?}',
      'emails not counted, which --accept-automation covers',
      '{removed, added, changed, hidden?, uncertain?: {fields, reason?}}',
      'a field added since, deleted since, or hidden since from\nthe user by field-level security, which the preview tells apart and names in an object something\nchanged in since — in an object nothing changed in, which a rewind writes nothing to, the fields\nare not checked',
      'diff.described, {first, later}',
      'diff.fieldsNotChecked, the objects nothing changed in whose',
      // The bounds of a rewind nobody watches.
      '--max-records <n>              refuse, before it writes, a rewind that would delete, give back,',
      '--refuse-when-active           refuse, before it writes, a rewind of an org where anyone but the',
      'more records to rewind than --max-records, people working in the org\nin the hour before with --refuse-when-active',
      // A checkpoint to another machine, and from one.
      'export    write a checkpoint to a .sfcheckpoint file, encrypted, for a teammate who rewinds the',
      'import    keep a .sfcheckpoint file a teammate exported as a checkpoint of the org on this',
      '--key-env <VAR>                encrypt under the key this environment variable holds, one an',
      'keyShown, whether a new key was drawn and shown on stderr; never\n                     the key itself',
      'outcome imported, or alreadyKept for the same checkpoint kept here',
      'export never writes a checkpoint unencrypted: AES-256-GCM',
      "--yes; import's key: --key-env)",
    ]) {
      expect(stdout).toContain(said);
    }
    // Files were out of a checkpoint's reach until 1.70; they no longer are.
    expect(stdout).not.toContain('metadata; files.');
    expect(stdout).not.toContain('which a checkpoint doesn’t cover');
    // "In clear", a calque of the French "en clair", read as "clearly".
    expect(stdout).toContain(
      "A checkpoint holds the records' values as the org held them, personal data among them,\nunencrypted, in files only you can read",
    );
    expect(stdout).not.toMatch(/\bin clear\b/);
    // Windows keeps no POSIX modes: a store there is as private as its folder,
    // the user profile only for the default one.
    expect(stdout).not.toContain('(on Windows: in your user profile)');
    expect(stdout.replace(/\s+/g, ' ')).toContain(
      'on Windows, which keeps no such modes, as private as their folder: your user profile for ' +
        'the default store, the folder itself for a --store or a SANDFORGE_JOURNAL_DIR outside it.',
    );
  });
});

// ─── Which checkpoints are an org's ──────────────────────────────────────────

const ORG_A = '00D000000000001AAA';
const ORG_B = '00D000000000002AAA';

/** A kept checkpoint, as the store lists it. */
function entry(
  checkpointId: string,
  organizationId: string,
  org: { alias?: string; username: string } | undefined,
  extra: Partial<CheckpointListEntry> & { name?: string } = {},
): CheckpointListEntry {
  const { name, ...rest } = extra;
  return {
    checkpointId,
    organizationId,
    ...(org
      ? {
          checkpoint: {
            checkpointId,
            name: name ?? 'Before UAT',
            org: { organizationId, ...org },
            takenAt: '2026-10-22T14:06:01.000Z',
            objects: [{ records: 3 }],
            bytes: 2048,
            expiresAt: '2026-11-21T14:05:31.000Z',
          } as unknown as OrgCheckpoint,
        }
      : {}),
    valid: org !== undefined,
    ...(org === undefined ? { why: 'damaged' as const } : {}),
    ...rest,
  };
}

describe('checkpointsOf', () => {
  const all = [
    entry('ck-20261022-160000-cccc', ORG_A, { alias: 'DEV-SB', username: 'tester@example.com' }),
    // Taken in the editor, under another alias of the same org.
    entry('ck-20261022-150000-bbbb', ORG_A, {
      alias: 'my-sandbox',
      username: 'tester@example.com',
    }),
    // A damaged one, filed under the org.
    entry('ck-20261022-140000-aaaa', ORG_A, undefined),
    entry('ck-20261021-140000-dddd', ORG_B, { alias: 'OTHER', username: 'other@example.com' }),
  ];

  it('holds the org’s checkpoints by its alias or username, with the others kept of the same org', () => {
    const ids = (entries: CheckpointListEntry[]) => entries.map((e) => e.checkpointId);
    expect(ids(checkpointsOf(all, 'DEV-SB'))).toEqual([
      'ck-20261022-160000-cccc',
      'ck-20261022-150000-bbbb',
      'ck-20261022-140000-aaaa',
    ]);
    expect(ids(checkpointsOf(all, 'Tester@Example.com'))).toHaveLength(3);
    expect(ids(checkpointsOf(all, 'OTHER'))).toEqual(['ck-20261021-140000-dddd']);
    expect(checkpointsOf(all, 'UNKNOWN')).toEqual([]);
    // Once the org has answered, by its Organization Id too, in either form.
    expect(ids(checkpointsOf(all, 'UNKNOWN', ORG_B.slice(0, 15)))).toEqual([
      'ck-20261021-140000-dddd',
    ]);
  });
});

describe('resolveCheckpoint', () => {
  const all = [
    entry(
      'ck-20261022-160000-cccc',
      ORG_A,
      { alias: 'DEV-SB', username: 'u@example.com' },
      { name: 'baseline' },
    ),
    entry(
      'ck-20261022-150000-bbbb',
      ORG_A,
      { alias: 'DEV-SB', username: 'u@example.com' },
      { name: 'Before UAT' },
    ),
    entry(
      'ck-20261022-140000-aaaa',
      ORG_A,
      { alias: 'DEV-SB', username: 'u@example.com' },
      { name: 'baseline' },
    ),
    entry('ck-20261021-140000-dddd', ORG_B, { alias: 'OTHER', username: 'o@example.com' }),
  ];
  const ofOrg = checkpointsOf(all, 'DEV-SB');

  it('takes the newest for latest, the one of a name, and an id wherever it is kept', () => {
    expect(resolveCheckpoint(all, ofOrg, 'latest', 'DEV-SB')).toEqual({ entry: all[0] });
    expect(resolveCheckpoint(all, ofOrg, 'Before UAT', 'DEV-SB')).toEqual({ entry: all[1] });
    expect(resolveCheckpoint(all, ofOrg, 'ck-20261021-140000-dddd', 'DEV-SB')).toEqual({
      entry: all[3],
    });
  });

  it('names a name several checkpoints have, with their ids, rather than pick one', () => {
    expect(resolveCheckpoint(all, ofOrg, 'baseline', 'DEV-SB')).toEqual({
      ambiguous: expect.stringContaining(
        "2 checkpoints of DEV-SB are named 'baseline': give the id of the one you mean with --checkpoint (ck-20261022-160000-cccc, ck-20261022-140000-aaaa)",
      ) as unknown,
    });
  });

  it('says when nothing matches', () => {
    expect(resolveCheckpoint(all, [], 'latest', 'EMPTY')).toEqual({
      none:
        'No checkpoint of EMPTY is kept in the folder read. "pnpm exec tsx ' +
        'packages/extension/cli/sandforge-checkpoint.ts list --org EMPTY" names those it holds. ' +
        'One kept in another folder is read with --store <folder>, or with SANDFORGE_JOURNAL_DIR ' +
        'set as when it was taken — in a CI job, a folder its cache restores; one taken on ' +
        'another machine comes here by export there, then import here.',
    });
    expect(resolveCheckpoint(all, ofOrg, 'nightly', 'DEV-SB')).toMatchObject({
      none: expect.stringContaining("named 'nightly'") as unknown,
    });
    expect(resolveCheckpoint(all, ofOrg, 'ck-20261022-140000-zzzz', 'DEV-SB')).toMatchObject({
      none: expect.stringContaining('ck-20261022-140000-zzzz') as unknown,
    });
  });
});

describe('invalidRefusal', () => {
  it('refuses the preview of a checkpoint the list says cannot be used, with the code the extension gives it', () => {
    const of = { alias: 'DEV-SB', username: 'u@example.com' };
    expect(invalidRefusal(entry('ck-20261022-160000-cccc', ORG_A, of))).toBeUndefined();
    expect(invalidRefusal(entry('ck-20261022-160000-cccc', ORG_A, undefined))?.code).toBe(
      'DAMAGED',
    );
    const scratch = { ...of, tier: 'scratch' as const };
    expect(
      invalidRefusal(
        entry('ck-20261022-160000-cccc', ORG_A, scratch, { valid: false, why: 'scratchExpired' }),
      ),
    ).toEqual({
      code: 'SCRATCH_EXPIRED',
      message:
        "The scratch org of checkpoint 'Before UAT' has expired: its checkpoints no longer " +
        'rewind it. A checkpoint returns the org it was taken of to a moment; replayed in ' +
        'another org, it sets its records up there again, with new Ids, without its own org: ' +
        'pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts replay --checkpoint ' +
        'ck-20261022-160000-cccc --target <alias> --dry-run',
    });
    // A sandbox refreshed since is replayed into by its alias, the org it is now; one that
    // did not say its storage may have held real data, and is replayed masked.
    const sandbox = { ...of, tier: 'sandbox' as const };
    expect(
      invalidRefusal(
        entry('ck-20261022-160000-cccc', ORG_A, sandbox, {
          valid: false,
          why: 'refreshed',
          refreshedAt: '2026-11-12T08:00:00.000Z',
        }),
      ),
    ).toEqual({
      code: 'OTHER_ORG',
      message:
        'This sandbox was refreshed on 2026-11-12 08:00 UTC: it is another org now, and the checkpoint ' +
        "'Before UAT' is of the org before it. It no longer rewinds. A checkpoint returns the org " +
        'it was taken of to a moment; replayed in another org, it sets its records up there ' +
        'again, with new Ids, without its own org: pnpm exec tsx ' +
        'packages/extension/cli/sandforge-checkpoint.ts replay --checkpoint ' +
        'ck-20261022-160000-cccc --target DEV-SB --mask --dry-run',
    });
    expect(
      invalidRefusal(entry('ck-20261022-160000-cccc', ORG_A, of, { valid: false, why: 'taking' }))
        ?.code,
    ).toBe('TAKING');
  });
});

describe('listLines', () => {
  it('warns before a scratch org expires, and gives the command that replays a checkpoint that no longer rewinds', () => {
    const of = {
      alias: 'DEV-SB',
      username: 'u@example.com',
      scratchExpiresAt: '2026-10-24',
      tier: 'scratch' as const,
    };
    const lines = listLines(
      [
        entry('ck-20261022-160000-cccc', ORG_A, of, { scratchExpiresSoon: true }),
        entry('ck-20261021-160000-dddd', ORG_A, of, {
          valid: false,
          why: 'refreshed',
          refreshedAt: '2026-11-12T08:00:00.000Z',
        }),
        entry('ck-20261020-160000-eeee', ORG_B, of, { valid: false, why: 'scratchExpired' }),
      ],
      '/store',
    );

    expect(lines).toContain(
      '  its scratch org expires on 2026-10-24: its checkpoints then no longer rewind it, ' +
        'whatever --keep-days said, and still replay into another org',
    );
    expect(lines).toContain(
      '  refreshed on 2026-11-12 08:00 UTC: of the org before its refresh: it no longer rewinds, and ' +
        'replays into another org',
    );
    expect(lines).toContain(
      '  replay it: pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts replay ' +
        '--checkpoint ck-20261021-160000-dddd --target DEV-SB --dry-run',
    );
    expect(lines).toContain(
      '  replay it: pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts replay ' +
        '--checkpoint ck-20261020-160000-eeee --target <alias> --dry-run',
    );
    // Kept until its date, then deleted as any checkpoint is: where it is kept longer.
    expect(lines).toContain(
      '  deleted from this machine on 2026-11-21 14:05 UTC: to replay it after, Keep it in the ' +
        'editor, or export it and replay the file',
    );
    expect(lines.join('\n')).not.toContain('can only be deleted');
    expect(lines.join('\n')).not.toContain('Frozen Dataset');
    expect(
      listEntryJson(entry('ck-20261022-160000-cccc', ORG_A, of, { scratchExpiresSoon: true })),
    ).toMatchObject({ scratchExpiresSoon: true });
    expect(
      listEntryJson(
        entry('ck-20261021-160000-dddd', ORG_A, of, { valid: false, why: 'refreshed' }),
      ),
    ).toMatchObject({
      replayWith:
        'pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts replay --checkpoint ' +
        'ck-20261021-160000-dddd --target DEV-SB --dry-run',
    });
  });

  it('gives the masked replay of a checkpoint of a sandbox that may have held real data', () => {
    const replayOf = (org: { dataStorageMaxMB?: number }) =>
      replayCommandFor(
        entry(
          'ck-20261021-160000-dddd',
          ORG_A,
          { alias: 'UAT', username: 'u@example.com', ...{ tier: 'sandbox', ...org } },
          { valid: false, why: 'refreshed' },
        ),
      );
    // A Partial Copy, and one that does not say its storage: masked. A Developer sandbox: not.
    expect(replayOf({ dataStorageMaxMB: 5_120 })).toMatch(/ --target UAT --mask --dry-run$/);
    expect(replayOf({})).toMatch(/ --target UAT --mask --dry-run$/);
    expect(replayOf({ dataStorageMaxMB: 200 })).toMatch(/ --target UAT --dry-run$/);
  });
});

describe('listLines of one org', () => {
  it('says no checkpoint of the org asked is kept, how many of others are, and where another may be, rather than none at all', () => {
    // `list --org` over a store that held a checkpoint of another org said
    // "No checkpoint is kept in ~/.sandforge/checkpoints.", and `list` named it.
    const elsewhere =
      'One kept in another folder is read with --store <folder>, or with SANDFORGE_JOURNAL_DIR ' +
      'set as when it was taken — in a CI job, a folder its cache restores; one taken on another ' +
      'machine comes here by export there, then import here.';

    expect(listLines([], '/store', { org: 'GC-ORG', kept: 1 })).toEqual([
      `No checkpoint of GC-ORG is kept in /store, which keeps 1 of another org: ` +
        `"${commandOf('checkpoint')} list" names it. ${elsewhere}`,
    ]);
    expect(listLines([], '/store', { org: 'GC-ORG', kept: 3 })).toEqual([
      `No checkpoint of GC-ORG is kept in /store, which keeps 3 of other orgs: ` +
        `"${commandOf('checkpoint')} list" names them. ${elsewhere}`,
    ]);
    expect(listLines([], '/store', { org: 'GC-ORG', kept: 0 })).toEqual([
      `No checkpoint of GC-ORG is kept in /store. ${elsewhere}`,
    ]);
    // Asked of no org, the store holds none at all.
    expect(listLines([], '/store')).toEqual(['No checkpoint is kept in /store.']);
  });
});

describe('listEntryJson', () => {
  it('lists every key of a checkpoint, and nulls what a damaged one cannot say', () => {
    const kept = listEntryJson(
      entry('ck-20261022-160000-cccc', ORG_A, { alias: 'DEV-SB', username: 'u@example.com' }),
    );
    expect(kept).toEqual({
      id: 'ck-20261022-160000-cccc',
      name: 'Before UAT',
      org: 'DEV-SB',
      organizationId: ORG_A,
      takenAt: '2026-10-22T14:06:01.000Z',
      records: 3,
      bytes: 2048,
      expiresAt: '2026-11-21T14:05:31.000Z',
      expiresSoon: false,
      scratchExpiresSoon: false,
      binReachSince: null,
      valid: true,
    });
    expect(listEntryJson(entry('ck-20261022-140000-aaaa', ORG_A, undefined))).toEqual({
      id: 'ck-20261022-140000-aaaa',
      name: null,
      org: null,
      organizationId: ORG_A,
      takenAt: null,
      records: null,
      bytes: null,
      expiresAt: null,
      expiresSoon: false,
      scratchExpiresSoon: false,
      binReachSince: null,
      valid: false,
      why: 'damaged',
    });
  });
});

// ─── What a preview says, and how it ends the command ────────────────────────

/** One object of a diff, nothing to do unless the patch says so. */
function object(patch: Partial<RewindDiffObject> = {}): RewindDiffObject {
  return {
    objectApiName: 'Account',
    toDelete: { createdSince: 0, broughtBackSince: 0, comesBackWithParent: 0 },
    toGiveBack: { records: 0, fields: 0, clearedLookups: 0 },
    toBringBack: { inBin: 0, withParent: 0, deletedWhileTaken: 0 },
    cannotUndo: [],
    outside: [],
    touched: 0,
    unexplained: 0,
    lastChangedBy: {},
    notCompared: [],
    ...patch,
  };
}

function diffOf(objects: RewindDiffObject[], patch: Partial<RewindDiff> = {}): RewindDiff {
  return {
    checkpointId: 'ck-20261022-160000-cccc',
    previewId: 'pv-20261022-170000-eeee',
    readAt: '2026-10-22T17:00:00.000Z',
    objects,
    undoCannot: [],
    unread: [],
    access: { kind: 'org' },
    userNames: {},
    activeLastHour: [],
    ...patch,
  };
}

describe('requestsLine', () => {
  const byPhase = {
    guard: 4,
    scope: 12,
    start: 3,
    counts: 41,
    bin: 48,
    snapshot: 12,
    stability: 42,
  };

  it('says what the take sent, phase by phase, each beside what its estimate said where they differ', () => {
    expect(
      requestsLine(
        { total: 162, byPhase },
        { apiRequests: 155, requestsByPhase: { ...byPhase, bin: 41, stability: 42 } },
      ),
    ).toBe(
      '  sent 162 API requests to the org, about 155 estimated: guard 4, scope 12, start 3, ' +
        'counts 41, bin 48 (41), snapshot 12, stability 42',
    );
  });

  it('says what it sent alone when no estimate came with it', () => {
    expect(requestsLine({ total: 162, byPhase }, undefined)).toBe(
      '  sent 162 API requests to the org: guard 4, scope 12, start 3, counts 41, bin 48, ' +
        'snapshot 12, stability 42',
    );
  });
});

describe('previewTotals and orgDiffers', () => {
  it('counts the three numbers, every class of each', () => {
    const diff = diffOf([
      object({
        toDelete: { createdSince: 3, broughtBackSince: 1, comesBackWithParent: 2 },
        toGiveBack: { records: 5, fields: 9, clearedLookups: 1 },
        toBringBack: { inBin: 4, withParent: 2, deletedWhileTaken: 1 },
      }),
      object({ objectApiName: 'Case', toGiveBack: { records: 1, fields: 1, clearedLookups: 0 } }),
    ]);
    expect(previewTotals(diff)).toEqual({
      toDelete: 6,
      toGiveBack: 6,
      toBringBack: 7,
      toRecreate: 0,
    });
    expect(orgDiffers(diff)).toBe(true);
  });

  it('counts the records to make again with new Ids apart, and the org differs for them', () => {
    const diff = diffOf([
      object({ toRecreate: 2 }),
      object({ objectApiName: 'Case', toRecreate: 1 }),
    ]);
    expect(previewTotals(diff)).toEqual({
      toDelete: 0,
      toGiveBack: 0,
      toBringBack: 0,
      toRecreate: 3,
    });
    expect(orgDiffers(diff)).toBe(true);
    expect(previewExitCode(diff, true)).toBe(3);
  });

  it('says the org differs for what a rewind cannot take back, records it does not hold dated before it, and an object it could not read', () => {
    for (const diff of [
      diffOf([object({ cannotUndo: [{ reason: 'goneForGood', count: 2 }] })]),
      diffOf([object({ unexplained: 1 })]),
      diffOf([], { unread: [{ objectApiName: 'Case', reason: 'its read ended early' }] }),
    ]) {
      expect(previewTotals(diff)).toEqual({
        toDelete: 0,
        toGiveBack: 0,
        toBringBack: 0,
        toRecreate: 0,
      });
      expect(orgDiffers(diff)).toBe(true);
      expect(previewExitCode(diff, true)).toBe(3);
      expect(previewExitCode(diff, false)).toBe(0);
    }
  });

  it('does not take records touched since that hold their checkpoint values for a difference', () => {
    const diff = diffOf([object({ touched: 52 })]);
    expect(orgDiffers(diff)).toBe(false);
    expect(previewExitCode(diff, true)).toBe(0);
  });

  const checkpoint = { name: 'Before UAT', takenAt: '2026-10-20T14:05:31.000Z' };
  const estimate = { records: 4, apiRequests: 12, apiRequestsLeft: 14_900, seconds: 3, bytes: 0 };

  it.each([
    ['deleted', { removed: ['Old__c'], added: [], changed: [] }],
    ['hidden by field-level security', { removed: [], added: [], changed: [], hidden: ['Rating'] }],
    [
      'gone, the org not saying which of the two',
      { removed: [], added: [], changed: [], uncertain: { fields: ['Tier__c'] } },
    ],
  ])(
    'says the org differs for a field %s since, with no record to write, and not that it is as it was',
    (_label, schemaDrift) => {
      const diff = diffOf([object({ schemaDrift })]);
      expect(previewTotals(diff)).toEqual({
        toDelete: 0,
        toGiveBack: 0,
        toBringBack: 0,
        toRecreate: 0,
      });

      expect(orgDiffers(diff)).toBe(true);
      expect(previewExitCode(diff, true)).toBe(3);
      expect(previewExitCode(diff, false)).toBe(0);
      expect(
        previewJson('DEV-SB', { ...checkpoint, checkpointId: 'cp-1' }, { diff, estimate }).differs,
      ).toBe(true);
      expect(previewLines('DEV-SB', checkpoint, { diff, estimate }).join('\n')).not.toContain(
        'is as it was',
      );
    },
  );

  it('lists, among what --fail-on-change exits 3 on in --help, a field deleted or hidden since', () => {
    const { stdout } = refused('preview', '--help');
    const exit3 = /3 partial \(([\s\S]*?)\); 4 unstable/.exec(stdout)?.[1].replace(/\s+/g, ' ');
    expect(exit3).toContain(
      'a field it compares deleted or hidden since in an object something moved in',
    );
  });

  it('says an org is as it was with a field added since, or one whose type changed, as the panel’s preview does', () => {
    const diff = diffOf([
      object({ schemaDrift: { removed: [], added: ['New__c'], changed: ['Score__c'] } }),
    ]);

    expect(orgDiffers(diff)).toBe(false);
    expect(previewExitCode(diff, true)).toBe(0);
    const lines = previewLines('DEV-SB', checkpoint, { diff, estimate });
    expect(lines).toContain(
      "  DEV-SB is as it was at 'Before UAT' among the objects and fields it holds: nothing to rewind.",
    );
    expect(lines).toContain('  fields added since, their values left alone: Account.New__c');
    expect(lines).toContain('  fields changed since, tried one by one: Account.Score__c');
  });
});

describe('previewLines', () => {
  const checkpoint = { name: 'Before UAT', takenAt: '2026-10-20T14:05:31.000Z' };
  const estimate = { records: 4, apiRequests: 12, apiRequestsLeft: 14_900, seconds: 3, bytes: 0 };

  it('says the fields DataOps masked since are left masked, how to give them back, and what an erasure since brings back, in the lines and the JSON', () => {
    const maskedSince = {
      fields: ['Contact.Email', 'Contact.Phone'],
      at: '2026-11-21T08:00:00.000Z',
    };
    const erasedSince = { objects: ['Contact'], at: '2026-11-22T08:00:00.000Z' };
    const diff = { ...diffOf([]), maskedSince, erasedSince };

    const lines = previewLines('DEV-SB', checkpoint, { diff, estimate });

    const masked = lines.find((line) => line.startsWith('  masked by DataOps')) ?? '';
    expect(masked).toContain('left masked, neither compared nor written back');
    expect(masked).toContain('rewind --accept-unmask gives back the values it holds from before');
    expect(masked).toMatch(/: Contact\.Email, Contact\.Phone$/);
    expect(lines.find((line) => line.includes('erased by DataOps'))).toMatch(
      /Contact; a rewind brings them back, and is refused without --accept-erased$/,
    );
    expect(changedSinceLines({ maskedSince: { ...maskedSince, givenBack: true } })[0]).toContain(
      'given back as --accept-unmask asks, the org unmasked',
    );
    // A masking kept elsewhere takes them for masked, and its resume said it ended a success.
    expect(changedSinceLines({ maskedSince: { ...maskedSince, givenBack: true } })[1]).toMatch(
      /^ {2}a masking of these records .*dataops\S* left stopped is told of it, and masks them again once resumed; one stopped in VS Code, or kept in another --store, is not told, .+: give it up where it was run, and run it again$/,
    );
    // Given back, the values are said again beside the made-up ones: an undo deletes none of it.
    expect(changedSinceLines({ maskedSince: { ...maskedSince, givenBack: true } }).at(-1)).toBe(
      '  the values given back go into field history and the posts of the feed again, and an ' +
        'undo leaves them there: a masking deletes them, with --purge-history',
    );
    expect(changedSinceLines({ maskedSince })).toHaveLength(1);
    expect(changedSinceLines({})).toEqual([]);
    expect(
      previewJson('DEV-SB', { checkpointId: 'ck-1', ...checkpoint }, { diff, estimate }),
    ).toMatchObject({ maskedSince, erasedSince });
  });

  it('says of a masked price its owner stopped comparing what a rewind makes of it: the price of a product made again, never the org unmasked', () => {
    const maskedSince = {
      fields: [],
      madeAgain: ['OpportunityLineItem.TotalPrice'],
      at: '2026-11-21T08:00:00.000Z',
    };

    const left = changedSinceLines({ maskedSince });
    expect(left).toHaveLength(1);
    expect(left[0]).toContain(
      'OpportunityLineItem.TotalPrice, written only on a product made again',
    );
    expect(left[0]).toContain('Salesforce refuses it without a price');
    expect(left[0]).toContain('rewind --accept-unmask makes it with its price from before');

    const given = changedSinceLines({ maskedSince: { ...maskedSince, givenBack: true } });
    // The price from before is back in the org: a masking left open elsewhere is not told of it either.
    expect(given).toEqual([
      expect.any(String),
      expect.stringContaining('one stopped in VS Code, or kept in another --store, is not told'),
    ]);
    expect(given[0]).toContain('a product made again gets its price from before the masking');
    expect(given[0]).toContain('one still in the org keeps the price it has');
    expect(given[0]).not.toContain('unmasked');

    // Beside a field the rewind compares, each on its own line.
    expect(
      changedSinceLines({ maskedSince: { ...maskedSince, fields: ['Contact.Email'] } }),
    ).toEqual([expect.stringMatching(/: Contact\.Email$/), left[0]]);
  });

  it('dates each list of masked fields by its own last masking, not by the last of all', () => {
    const maskedSince = {
      fields: ['Contact.Email'],
      madeAgain: ['OpportunityLineItem.TotalPrice'],
      notCompared: ['Account.Industry'],
      at: '2026-11-21T08:40:00.000Z',
      maskedAt: {
        'Contact.Email': '2026-11-21T08:00:00.000Z',
        'OpportunityLineItem.TotalPrice': '2026-11-21T08:20:00.000Z',
        'Account.Industry': '2026-11-21T08:40:00.000Z',
      },
    };

    for (const givenBack of [undefined, true as const]) {
      const lines = changedSinceLines({
        maskedSince: { ...maskedSince, ...(givenBack ? { givenBack } : {}) },
      });
      expect(lines.slice(0, 3).map((line) => /\((2026[^)]*)\)/.exec(line)?.[1])).toEqual([
        expect.stringContaining('08:00'),
        expect.stringContaining('08:20'),
        expect.stringContaining('08:40'),
      ]);
    }
  });

  it('says a field the user stopped comparing masked since, and what a rewind makes of each record, never the org unmasked', () => {
    const maskedSince = {
      fields: [],
      notCompared: ['Contact.Description'],
      at: '2026-11-21T08:00:00.000Z',
    };

    const left = changedSinceLines({ maskedSince });
    expect(left).toHaveLength(1);
    expect(left[0]).toMatch(/^ {2}masked by DataOps since it was taken \(/);
    expect(left[0]).toContain('Contact.Description, not compared (you chose)');
    expect(left[0]).toContain('one deleted before the masking stays in the recycle bin');
    expect(left[0]).toContain('rewind --accept-unmask brings it back');

    const given = changedSinceLines({ maskedSince: { ...maskedSince, givenBack: true } });
    // A value from before may be back in the org: a masking left open elsewhere is not told of it either.
    expect(given).toEqual([
      expect.any(String),
      expect.stringContaining('one stopped in VS Code, or kept in another --store, is not told'),
    ]);
    expect(given[0]).toContain('has the value it was deleted with');
    expect(given[0]).not.toContain('the org unmasked');

    // The user chose it too: it is still said not compared.
    expect(
      previewLines('DEV-SB', checkpoint, {
        diff: diffOf([object({ objectApiName: 'Contact', notCompared: ['Description'] })], {
          maskedSince,
        }),
        estimate,
      }),
    ).toEqual(expect.arrayContaining([left[0], '  not compared (you chose): Contact.Description']));
  });

  it('names what it does not ask again, taking up a rewind stopped part way, with the flag of each', () => {
    expect(answeredBeforeLines({})).toEqual([]);
    const said = answeredBeforeLines({ acceptedBefore: ['noUndo', 'automation'] });
    expect(said).toEqual([
      expect.stringMatching(
        /^ {2}it takes up a rewind stopped part way, and does not ask again what was accepted when that one began: .*\(--accept-no-undo\); .*\(--accept-automation\)$/,
      ),
    ]);
    expect(
      previewLines('DEV-SB', checkpoint, {
        diff: diffOf([object({ objectApiName: 'Lead' })], {
          acceptedBefore: ['noUndo', 'automation'],
        }),
        estimate,
      }),
    ).toContain(said[0]);
  });

  it('says a field was left out by choice only when it was, not when the org lost it', () => {
    const lines = previewLines('DEV-SB', checkpoint, {
      diff: diffOf([
        object({
          objectApiName: 'Lead',
          notCompared: ['Gone__c', 'Hidden__c', 'Unsure__c', 'Last_Touched__c'],
          schemaDrift: {
            removed: ['Gone__c'],
            added: [],
            changed: [],
            hidden: ['Hidden__c'],
            uncertain: { fields: ['Unsure__c'] },
          },
        }),
      ]),
      estimate,
    });
    expect(lines).toContain('  not compared (you chose): Lead.Last_Touched__c');
    expect(lines.join('\n')).toContain(
      'fields deleted since: Lead.Gone__c — restore them from Deleted Fields, then rewind',
    );
  });

  it('names as chosen only the fields the user left out, not those DataOps masked since, which their own line names', () => {
    const maskedSince = {
      fields: ['Contact.LastName', 'Contact.Email'],
      at: '2026-11-21T08:00:00.000Z',
    };
    const lines = previewLines('DEV-SB', checkpoint, {
      diff: diffOf(
        [object({ objectApiName: 'Contact', notCompared: ['LastName', 'Email', 'Title'] })],
        { maskedSince },
      ),
      estimate,
    });

    expect(lines).toContain('  not compared (you chose): Contact.Title');
    expect(lines.find((line) => line.startsWith('  masked by DataOps'))).toMatch(
      /: Contact\.LastName, Contact\.Email$/,
    );

    // Masked alone, nothing the user chose: no line says they chose.
    const masked = previewLines('DEV-SB', checkpoint, {
      diff: diffOf([object({ objectApiName: 'Contact', notCompared: ['lastname', 'Email'] })], {
        maskedSince,
      }),
      estimate,
    });
    expect(masked.some((line) => line.includes('(you chose)'))).toBe(false);
  });

  it('counts beside the three numbers the records to make again with new Ids, and says what a new Id breaks', () => {
    const lines = previewLines('DEV-SB', checkpoint, {
      diff: diffOf([object({ objectApiName: 'Contact', toRecreate: 2 })]),
      estimate,
    });
    expect(lines[1]).toBe('  0 to delete · 0 to give back · 0 to bring back · 2 to make again');
    expect(lines).toContain(
      '  to make again, with new Ids: Contact 2 — deleted since and no longer in the recycle bin: made again from the checkpoint, the lookups it holds that named them naming the new Ids; anything outside Salesforce that names their old Ids no longer finds them',
    );
  });

  it('counts apart the records Salesforce will refuse for a required field the rewind leaves out: the preview said "1 to make again", and the org refused it', () => {
    const diff = diffOf([
      object({
        objectApiName: 'Contact',
        toRecreate: 3,
        toRecreateRequired: {
          madeUp: { count: 1, fields: ['LastName'] },
          refused: { count: 2, fields: ['Level__c'], masked: ['Level__c'] },
        },
      }),
    ]);
    const lines = previewLines('DEV-SB', checkpoint, { diff, estimate });
    expect(lines[1]).toBe(
      '  0 to delete · 0 to give back · 0 to bring back · 3 to make again, 2 of them Salesforce ' +
        'will refuse',
    );
    const at = lines.findIndex((line) => line.startsWith('  to make again, with new Ids: '));
    expect(lines[at + 1]).toMatch(
      /^ {2}of them, Contact 1 made with a made-up value in LastName: /,
    );
    expect(lines[at + 2]).toMatch(/^ {2}of them, Contact 2 Salesforce will refuse: .*Level__c/);
    // What it asks to confirm names what it makes, not what the org refuses.
    expect(rewindQuestion('DEV-SB', checkpoint, diff)).toContain(
      'makes 1 record(s) the recycle bin no longer holds again',
    );
  });

  it('says an order or a contract it makes again is made as a draft, then given its status back, and what runs on that update: the dry run did not, the rewind did it (GC2)', () => {
    const automation: ForgeTargetAutomation = {
      objectsRead: ['Order'],
      objects: [
        {
          objectApiName: 'Order',
          flows: [
            {
              apiName: 'Order_Update_Email',
              label: 'Order Update Email',
              timing: 'afterSave',
              startsOn: 'update',
              condition: 'read',
              permissions: [],
              messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
            },
          ],
          triggers: [],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 2,
    };
    const remade = previewLines('DEV-SB', checkpoint, {
      diff: diffOf([
        object({ objectApiName: 'OrderItem', toRecreate: 1 }),
        object({ objectApiName: 'Order', toRecreate: 1 }),
      ]),
      estimate,
      automation,
    });
    expect(remade).toContain(
      "  made as drafts first: Order 1 — Salesforce refuses an order or a contract made past Draft, and an order takes its products only as a draft: one past Draft at the checkpoint is made at the org's Draft status, the records under it next, then given its status back, an update, on which runs Order: 'Order Update Email'",
    );

    // Listed in the bin, it may be gone from it: the rewind makes it again then, the same way.
    const inBin = previewLines('DEV-SB', checkpoint, {
      diff: diffOf([
        object({
          objectApiName: 'Order',
          toBringBack: { inBin: 1, withParent: 0, deletedWhileTaken: 0 },
        }),
      ]),
      estimate,
    });
    expect(inBin).toContain(
      '  if Salesforce answers that an order or a contract to bring back is no longer in the recycle bin, --accept-recreate makes it again as a draft, then gives it its status back, an update: Order 1',
    );
    const accounts = previewLines('DEV-SB', checkpoint, {
      diff: diffOf([object({ objectApiName: 'Account', toRecreate: 1 })]),
      estimate,
      automation,
    });
    expect(accounts.join('\n')).not.toContain('Draft');
  });

  it('says in how many objects nothing changed in it checked no field, and that a rewind writes nothing there; nothing when it checked every one', () => {
    const answer = (fieldsNotChecked?: number) =>
      previewLines('DEV-SB', checkpoint, {
        diff: diffOf(
          [
            object({
              toDelete: { createdSince: 1, broughtBackSince: 0, comesBackWithParent: 0 },
            }),
          ],
          fieldsNotChecked !== undefined ? { fieldsNotChecked } : {},
        ),
        estimate,
      });

    expect(answer(201)).toContain(
      '  fields not checked for changes in 201 objects nothing changed in: a rewind writes ' +
        'nothing there',
    );
    for (const none of [answer(0), answer()]) {
      expect(none.some((line) => line.includes('fields not checked'))).toBe(false);
    }
  });

  it('leads with the three numbers, then each object and who last changed it', () => {
    const lines = previewLines('DEV-SB', checkpoint, {
      diff: diffOf(
        [
          object({
            toDelete: { createdSince: 1, broughtBackSince: 0, comesBackWithParent: 0 },
            toGiveBack: { records: 2, fields: 2, clearedLookups: 0 },
            lastChangedBy: { '005000000000003AAA': 3 },
          }),
          object({
            objectApiName: 'Case',
            toBringBack: { inBin: 1, withParent: 0, deletedWhileTaken: 0 },
            lastChangedBy: { '005000000000003AAA': 1 },
          }),
        ],
        {
          userNames: { '005000000000003AAA': 'Ada Tester' },
          undoCannot: [{ objectApiName: 'OpportunityLineItem', count: 3 }],
        },
      ),
      estimate,
      refusal: { code: 'API_BUDGET', message: 'This rewind takes about 500 API requests.' },
    });
    expect(lines[0]).toBe(
      "Rewind DEV-SB to 'Before UAT' (2026-10-20 14:05 UTC), read at 2026-10-22 17:00:00 UTC:",
    );
    expect(lines[1]).toBe('  1 to delete · 2 to give back · 1 to bring back');
    expect(lines).toContain('  last changed by: Ada Tester 4');
    expect(lines.join('\n')).toMatch(/Account +1 +2 +0 +0/);
    expect(lines.join('\n')).toMatch(/Case +0 +0 +1 +0/);
    expect(lines).toContain(
      "  undo couldn't bring back: OpportunityLineItem 3 — Salesforce undeletes them only with their parent, and their parent stays",
    );
    expect(lines).toContain('  about 3 s · about 12 API requests of the 14,900 left today');
    expect(lines.at(-1)).toBe(
      '  a rewind now would be refused (API_BUDGET): This rewind takes about 500 API requests.',
    );
  });

  it('says in a line of its own the records Undo couldn’t bring back as deleted before a record they point at, which the rewind deletes next', () => {
    const lines = previewLines('DEV-SB', checkpoint, {
      diff: diffOf(
        [
          object({
            objectApiName: 'Case',
            toDelete: { createdSince: 2, broughtBackSince: 0, comesBackWithParent: 0 },
          }),
        ],
        {
          undoCannot: [
            { objectApiName: 'OpportunityLineItem', count: 3 },
            { objectApiName: 'Case', count: 2, reason: 'deletedBeforeParent' },
          ],
        },
      ),
      estimate,
    });
    expect(lines.filter((line) => line.startsWith("  undo couldn't bring back:"))).toEqual([
      "  undo couldn't bring back: OpportunityLineItem 3 — Salesforce undeletes them only with their parent, and their parent stays",
      "  undo couldn't bring back: Case 2 — deleted before a record they point at, which the rewind deletes next: Salesforce cannot bring them back after that",
    ]);
  });

  it('says the emails the rewind’s writes make the org send, per daily limit, against what it has left, and prints them in --json', () => {
    const emails = [
      {
        limit: 'SingleEmail' as const,
        emails: 40,
        objects: [
          {
            objectApiName: 'Account',
            write: 'update' as const,
            records: 20,
            perRecord: 2,
            sentBy: ['Account touch', 'Owner alert'],
          },
        ],
        alertsCounted: true as const,
        verdict: 'exceeds' as const,
        remaining: 12,
        max: 15,
      },
      {
        limit: 'DailyWorkflowEmails' as const,
        emails: 20,
        objects: [],
        verdict: 'unread' as const,
        unread: 'INSUFFICIENT_ACCESS',
      },
    ];
    const answer = {
      diff: diffOf([object({ toGiveBack: { records: 20, fields: 20, clearedLookups: 0 } })]),
      estimate,
      emails,
    };

    const lines = previewLines('DEV-SB', checkpoint, answer);

    expect(lines).toContain(
      "  emails: DEV-SB's automation sends about 40 single emails as the rewind writes (Account touch, Owner alert), its email alerts among them: DEV-SB counts them against its single emails, as a Developer Edition does, more than the 12 of 15 left today: a rewind is refused",
    );
    expect(lines).toContain(
      "  emails: DEV-SB's automation sends about 20 workflow emails as the rewind writes (—); what it has left today could not be read (INSUFFICIENT_ACCESS)",
    );
    expect(previewJson('DEV-SB', { checkpointId: 'ck-1', ...checkpoint }, answer).emails).toEqual(
      emails,
    );
  });

  it('says one email of a daily limit in the singular: "about 1 single emails" was read live', () => {
    const one = (limit: 'SingleEmail' | 'DailyWorkflowEmails') => ({
      limit,
      emails: 1,
      objects: [
        {
          objectApiName: 'Order',
          write: 'update' as const,
          records: 1,
          perRecord: 1,
          sentBy: ['Order update email'],
        },
      ],
      verdict: 'fits' as const,
      remaining: 10,
      max: 15,
    });
    const answer = {
      diff: diffOf([object({ toGiveBack: { records: 1, fields: 1, clearedLookups: 0 } })]),
      estimate,
      emails: [one('SingleEmail'), one('DailyWorkflowEmails')],
    };

    const lines = previewLines('DEV-SB', checkpoint, answer);

    expect(lines).toContain(
      "  emails: DEV-SB's automation sends about 1 single email as the rewind writes (Order update email); 10 of 15 left today",
    );
    expect(lines).toContain(
      "  emails: DEV-SB's automation sends about 1 workflow email as the rewind writes (Order update email); 10 of 15 left today",
    );
  });

  it('says the emails of what sends them and could not be read were not counted, though nothing it read sends one, and prints it in --json', () => {
    const uncounted =
      'the definition of Account feedback (hidden by the package survey_kit) on Account';
    const answer = {
      diff: diffOf([object({ toGiveBack: { records: 2, fields: 2, clearedLookups: 0 } })]),
      estimate,
      emailsUncounted: uncounted,
    };

    const lines = previewLines('DEV-SB', checkpoint, answer);

    expect(lines).toContain(
      `  emails: not counted, ${uncounted} could not be read — what they send as the rewind writes is not known; --accept-automation covers it`,
    );
    expect(previewJson('DEV-SB', { checkpointId: 'ck-1', ...checkpoint }, answer)).toMatchObject({
      emailsUncounted: uncounted,
    });
    const counted = { diff: answer.diff, estimate };
    expect(previewLines('DEV-SB', checkpoint, counted).join('\n')).not.toContain('not counted');
    expect(
      previewJson('DEV-SB', { checkpointId: 'ck-1', ...checkpoint }, counted),
    ).not.toHaveProperty('emailsUncounted');
  });

  it('says a field hidden by field-level security apart from one deleted since, and one it could not tell, each with what to do', () => {
    const lines = previewLines(
      'DEV-SB',
      checkpoint,
      {
        diff: diffOf([
          object({
            toGiveBack: { records: 1, fields: 1, clearedLookups: 0 },
            schemaDrift: {
              removed: ['Old__c'],
              added: [],
              changed: [],
              hidden: ['Rating', 'Score__c'],
              uncertain: { fields: ['Tier__c'], reason: 'INSUFFICIENT_ACCESS' },
            },
          }),
        ]),
        estimate,
      },
      'tester@example.com',
    );

    expect(lines).toContain(
      '  fields deleted since: Account.Old__c — restore them from Deleted Fields, then rewind',
    );
    expect(lines).toContain(
      '  fields hidden from tester@example.com by field-level security since: Account.Rating, Account.Score__c — rewind does not put them back; give tester@example.com read and edit access to them, then rewind again',
    );
    expect(lines).toContain(
      '  fields gone from what DEV-SB shows tester@example.com: Account.Tier__c — deleted since (restore them from Deleted Fields within 15 days), or hidden by field-level security (give tester@example.com read and edit access); rewind does not put them back (which, DEV-SB would not say: INSUFFICIENT_ACCESS)',
    );
    expect(lines.filter((line) => line.includes('Account.Rating'))).toHaveLength(1);
  });

  it('offers --accept-recreate whenever the rewind brings records back, for one Salesforce answers is no longer in the recycle bin, and says nothing of it when it brings none back', () => {
    const offer =
      '  if Salesforce answers that a record to bring back is no longer in the recycle bin — it still lists one emptied from it as deleted —, --accept-recreate makes it again with a new Id, with what was to come back with it; without it, the rewind leaves them and names them';
    const bringing = previewLines('DEV-SB', checkpoint, {
      diff: diffOf([object({ toBringBack: { inBin: 2, withParent: 3, deletedWhileTaken: 0 } })]),
      estimate,
    });
    expect(bringing).toContain(offer);
    const giving = previewLines('DEV-SB', checkpoint, {
      diff: diffOf([object({ toGiveBack: { records: 1, fields: 1, clearedLookups: 0 } })]),
      estimate,
    });
    expect(giving).not.toContain(offer);
  });

  it('says which records to bring back --accept-recreate leaves all the same, for what making them again runs that the rewind does not ask about, and that a rewind after it asks (GC2, P11)', () => {
    const onCreate: ForgeTargetAutomation = {
      objectsRead: ['Order', 'OrderItem'],
      objects: [
        {
          objectApiName: 'Order',
          flows: [
            {
              apiName: 'Order_Created',
              label: 'Order created',
              timing: 'afterSave',
              startsOn: 'create',
              condition: 'read',
              permissions: [],
            },
          ],
          triggers: [],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 2,
    };
    const diff = diffOf([
      object({
        objectApiName: 'OrderItem',
        toBringBack: { inBin: 0, withParent: 1, deletedWhileTaken: 0 },
      }),
      object({
        objectApiName: 'Order',
        toBringBack: { inBin: 1, withParent: 0, deletedWhileTaken: 0 },
      }),
    ]);

    const lines = previewLines('DEV-SB', checkpoint, { diff, estimate, automation: onCreate });

    expect(lines).toContain(
      "  if Salesforce answers that a record to bring back is no longer in the recycle bin — it still lists one emptied from it as deleted —, --accept-recreate makes it again with a new Id, with what was to come back with it; without it, the rewind leaves them and names them; Order records it leaves all the same, with what was to come back with them, and names them: making them again runs Order: 'Order created', which this rewind does not ask about — a rewind after it counts them to make again, and asks",
    );
    // Not said made again as a draft: it is left.
    expect(lines.join('\n')).not.toContain('makes it again as a draft');

    const blind = previewLines('DEV-SB', checkpoint, {
      diff,
      estimate,
      automation: { ...onCreate, objects: [], unread: [{ part: 'triggers', reason: 'refused' }] },
    });
    expect(blind.join('\n')).toContain(
      'OrderItem, Order records it leaves all the same, with what was to come back with them, and names them: what runs as they are made again could not all be read, which this rewind does not ask about',
    );
    // Given --accept-automation, whose question said what runs could not all
    // be read, it leaves none of them for that: made again as drafts, as it
    // makes them (checkpoint-tail).
    const accepted = previewLines(
      'DEV-SB',
      checkpoint,
      {
        diff,
        estimate,
        automation: { ...onCreate, objects: [], unread: [{ part: 'triggers', reason: 'refused' }] },
      },
      'tester@example.com',
      true,
    ).join('\n');
    expect(accepted).not.toContain('leaves all the same');
    expect(accepted).toContain(
      '  if Salesforce answers that an order or a contract to bring back is no longer in the recycle bin, --accept-recreate makes it again as a draft',
    );
    // What it names as running unasked still leaves them.
    expect(
      previewLines('DEV-SB', checkpoint, { diff, estimate, automation: onCreate }, 'x', true).join(
        '\n',
      ),
    ).toContain(
      "making them again runs Order: 'Order created', which this rewind does not ask about",
    );
  });

  it('names under what the org runs as a rewind writes only what fires on the writes it makes: not the flow of an order’s creation, for a rewind that brings the order back and makes nothing again (GC4-C2)', () => {
    const flow = (label: string, startsOn: 'create' | 'update') => ({
      apiName: label.replace(/ /g, '_'),
      label,
      timing: 'afterSave' as const,
      startsOn,
      condition: 'read' as const,
      permissions: [],
    });
    const onOrder = (
      flows: ReturnType<typeof flow>[],
      triggers: ForgeTargetAutomation['objects'][number]['triggers'] = [],
    ): ForgeTargetAutomation => ({
      objectsRead: ['OrderItem', 'Order'],
      objects: [{ objectApiName: 'Order', flows, triggers }],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 1500,
      requests: 13,
    });
    // GC4, gate 3, P1: an activated order and its product deleted, the order
    // emptied from the bin, then a flow that emails as an order is created.
    const diff = diffOf([
      object({
        objectApiName: 'OrderItem',
        toBringBack: { inBin: 0, withParent: 1, deletedWhileTaken: 0 },
      }),
      object({
        objectApiName: 'Order',
        toBringBack: { inBin: 1, withParent: 0, deletedWhileTaken: 0 },
      }),
    ]);

    const created = previewLines('SF-C1-TARGET', checkpoint, {
      diff,
      estimate,
      automation: onOrder([flow('GC Gate Order Create Email', 'create')]),
    }).join('\n');

    expect(created).not.toContain('runs as a rewind writes');
    // Said where it belongs: what making the order again would run, unasked.
    expect(created).toContain(
      "making them again runs Order: 'GC Gate Order Create Email', which this rewind does not ask about",
    );

    // What does fire on its writes is named, each once: the order brought
    // back is given back its values, an update; an Apex trigger runs after
    // its undelete.
    const fired = previewLines('SF-C1-TARGET', checkpoint, {
      diff,
      estimate,
      automation: onOrder(
        [flow('GC Gate Order Create Email', 'create'), flow('Order touched', 'update')],
        [
          { name: 'OrderBack', events: ['afterUndelete', 'afterUpdate'] },
          { name: 'OrderNew', events: ['afterInsert'] },
        ],
      ),
    });
    const at = fired.indexOf(
      '  what SF-C1-TARGET runs as a rewind writes (updates, deletes, records brought back):',
    );
    expect(at).toBeGreaterThan(0);
    expect(fired[at + 1]).toBe(
      "    Order: 1 flow(s) or rule(s): 'Order touched'; 1 Apex trigger(s): OrderBack",
    );
  });

  it('says the records it brings back for a moment, in none of the three numbers, and what the org runs on them runs twice; counts them in --json', () => {
    const answer = {
      diff: diffOf([
        object({
          toBringBack: { inBin: 0, withParent: 0, deletedWhileTaken: 0, carriers: 2 },
        }),
        object({
          objectApiName: 'Contact',
          toDelete: { createdSince: 0, broughtBackSince: 0, comesBackWithParent: 1 },
          toGiveBack: { records: 2, fields: 2, clearedLookups: 0 },
          toBringBack: { inBin: 0, withParent: 2, deletedWhileTaken: 0 },
        }),
      ]),
      estimate,
    };

    const lines = previewLines('DEV-SB', checkpoint, answer);

    expect(lines[1]).toBe('  1 to delete · 2 to give back · 2 to bring back');
    expect(lines).toContain(
      '  brought back for a moment: Account 2 — records the checkpoint does not hold whose delete since deleted records of it too: Salesforce gives those back with them only, so they come back, then go back to the recycle bin with what came back with them; what the org runs on them runs twice',
    );
    const json = previewJson('DEV-SB', { checkpointId: 'ck-1', ...checkpoint }, answer);
    expect(json).toMatchObject({ toDelete: 1, toGiveBack: 2, toBringBack: 2, carriers: 2 });
    expect(
      previewJson('DEV-SB', { checkpointId: 'ck-1', ...checkpoint }, { diff: diffOf([]), estimate })
        .carriers,
    ).toBe(0);
  });

  it('says why records deleted with a parent the rewind does not bring back stay in the recycle bin, each reason in its own words', () => {
    const lines = previewLines('DEV-SB', checkpoint, {
      diff: diffOf([
        object({
          objectApiName: 'Contact',
          cannotUndo: [{ reason: 'deletedWithParentOutside', count: 3 }],
        }),
        object({
          objectApiName: 'Note__c',
          cannotUndo: [{ reason: 'deletedWithCreatedParent', count: 1 }],
        }),
      ]),
      estimate,
    });
    expect(lines.filter((line) => line.startsWith("  can't be undone:"))).toEqual([
      "  can't be undone: Contact 3 — deleted with their parent, a record of an object the checkpoint does not hold: they come back with that parent only, which a checkpoint that holds its object brings back",
      "  can't be undone: Note__c 1 — deleted with a parent created since that Salesforce does not undelete on its own: they come back with that parent only",
    ]);
  });

  it('says there is nothing to rewind when the org is as it was', () => {
    const lines = previewLines('DEV-SB', checkpoint, { diff: diffOf([]), estimate });
    expect(lines).toContain(
      "  DEV-SB is as it was at 'Before UAT' among the objects and fields it holds: nothing to rewind.",
    );
  });
});

// ─── What a rewind and an undo say, and how they end the command ─────────────

/** What the org runs, found by a read that sends nothing. */
function automation(patch: Partial<ForgeTargetAutomation> = {}): ForgeTargetAutomation {
  return {
    objectsRead: [],
    objects: [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 0,
    ...patch,
  };
}

/** A trigger on `objectApiName` running on `events`. */
function triggerOn(objectApiName: string, events: Array<'afterInsert' | 'afterUpdate'>) {
  return { objectApiName, flows: [], triggers: [{ name: `${objectApiName}Audit`, events }] };
}

const NOTHING_ACCEPTED = { acceptAutomation: false, acceptNoUndo: false, acceptRecreate: false };

describe('rewindStepsOf and acceptanceRefusal', () => {
  const diff = diffOf([
    object({ toGiveBack: { records: 2, fields: 2, clearedLookups: 0 } }),
    object({
      objectApiName: 'Order',
      toDelete: { createdSince: 1, broughtBackSince: 0, comesBackWithParent: 0 },
    }),
    object({
      objectApiName: 'Case',
      toBringBack: { inBin: 1, withParent: 0, deletedWhileTaken: 0 },
    }),
  ]);

  it('says which objects each step of a rewind writes, an order deleted set back to Draft first', () => {
    expect(rewindStepsOf(diff)).toEqual({
      bringBack: ['Case'],
      recreate: [],
      // What comes back from the bin is given its values back: an update.
      giveBack: ['Account', 'Case'],
      setToDraft: ['Order'],
      delete: ['Order'],
    });
  });

  it('refuses without --accept-recreate a rewind that makes records again with new Ids, saying what a new Id breaks', () => {
    const remade = diffOf([object({ objectApiName: 'Contact', toRecreate: 2 })]);
    expect(rewindStepsOf(remade).recreate).toEqual(['Contact']);
    expect(acceptanceRefusal('DEV-SB', { diff: remade }, NOTHING_ACCEPTED)).toEqual({
      code: 'RECREATE',
      message:
        '2 Contact record(s) deleted since are no longer in the recycle bin, or Salesforce keeps ' +
        'them there for good: this rewind makes them again from the checkpoint, with new Ids. ' +
        'Anything outside Salesforce that names their old Ids — an integration, a link, a report ' +
        'filter — no longer finds them. Rewind refused; give --accept-recreate to rewind all the ' +
        'same. No record was written.',
    });
    expect(
      acceptanceRefusal(
        'DEV-SB',
        { diff: remade },
        { acceptAutomation: false, acceptNoUndo: false, acceptRecreate: true },
      ),
    ).toBeUndefined();
  });

  it('refuses without --accept-unseen a rewind whose deletions take along what its user is not proven to see, naming the objects, and goes with it', () => {
    const unseen = diffOf(
      [object({ toDelete: { createdSince: 3, broughtBackSince: 0, comesBackWithParent: 0 } })],
      {
        access: { kind: 'perObject', requests: 5 },
        unseen: [{ objectApiName: 'Account', children: ['Event', 'Task'], records: 3 }],
      },
    );
    expect(
      acceptanceRefusal('DEV-SB', { diff: unseen }, NOTHING_ACCEPTED, 'tester@example.com'),
    ).toEqual({
      code: 'UNSEEN',
      message:
        "Deleting 3 Account record(s) created since also deletes what tester@example.com can't " +
        "see under them in Event, Task: Rewind can't count those. Rewind refused; give " +
        '--accept-unseen to rewind all the same. No record was written.',
    });
    expect(
      acceptanceRefusal('DEV-SB', { diff: unseen }, { ...NOTHING_ACCEPTED, acceptUnseen: true }),
    ).toBeUndefined();
    // Read with View All Data and Modify All Data, nothing is unseen.
    expect(
      acceptanceRefusal('DEV-SB', { diff: diffOf(unseen.objects) }, NOTHING_ACCEPTED),
    ).toBeUndefined();
    const checkpoint = { name: 'Before UAT', takenAt: '2026-10-20T14:05:31.000Z' };
    const estimate = { records: 3, apiRequests: 12, apiRequestsLeft: 14_900, seconds: 3, bytes: 0 };
    const lines = previewLines(
      'DEV-SB',
      checkpoint,
      {
        diff: {
          ...unseen,
          objects: [
            ...unseen.objects,
            object({
              objectApiName: 'Contact',
              cannotUndo: [{ reason: 'deletedByOther', count: 2 }],
            }),
          ],
        },
        estimate,
      },
      'tester@example.com',
    );
    expect(lines).toContain(
      '  also deleted with them, out of sight: deleting 3 Account also deletes what ' +
        "tester@example.com can't see under them in Event, Task; Rewind can't count those, " +
        'and deletes them only with --accept-unseen',
    );
    expect(lines).toContain(
      "  can't be undone: Contact 2 — deleted since by another user: only View All Data and " +
        'Modify All Data restore those; they stay in the recycle bin, never made again',
    );
  });

  it('refuses deletions Undo couldn’t bring back without --accept-no-undo, before anything else', () => {
    const refusal = acceptanceRefusal(
      'DEV-SB',
      { diff: { ...diff, undoCannot: [{ objectApiName: 'OpportunityLineItem', count: 3 }] } },
      NOTHING_ACCEPTED,
    );
    expect(refusal).toEqual({
      code: 'NO_UNDO',
      message:
        "Undo couldn't bring back 3 OpportunityLineItem record(s) this rewind deletes: " +
        'Salesforce undeletes them only with their parent, which stays. Rewind refused; give ' +
        '--accept-no-undo to rewind all the same. No record was written.',
    });
    expect(
      acceptanceRefusal(
        'DEV-SB',
        { diff: { ...diff, undoCannot: [{ objectApiName: 'OpportunityLineItem', count: 3 }] } },
        { acceptAutomation: false, acceptNoUndo: true, acceptRecreate: false },
      ),
    ).toBeUndefined();
  });

  it('refuses without --accept-no-undo a rewind that deletes records before a record they point at, which it deletes next, each reason in its own words', () => {
    const before = { objectApiName: 'Case', count: 2, reason: 'deletedBeforeParent' as const };
    expect(
      acceptanceRefusal('DEV-SB', { diff: { ...diff, undoCannot: [before] } }, NOTHING_ACCEPTED),
    ).toEqual({
      code: 'NO_UNDO',
      message:
        "Undo couldn't bring back 2 Case record(s) this rewind deletes: deleted before a record " +
        'they point at, which the rewind deletes next, Salesforce cannot bring them back after ' +
        'that. Rewind refused; give --accept-no-undo to rewind all the same. No record was ' +
        'written.',
    });
    expect(
      acceptanceRefusal(
        'DEV-SB',
        {
          diff: {
            ...diff,
            undoCannot: [{ objectApiName: 'OpportunityLineItem', count: 3 }, before],
          },
        },
        NOTHING_ACCEPTED,
      )?.message,
    ).toBe(
      "Undo couldn't bring back 3 OpportunityLineItem record(s) this rewind deletes: " +
        'Salesforce undeletes them only with their parent, which stays. ' +
        "Undo couldn't bring back 2 Case record(s) this rewind deletes: deleted before a record " +
        'they point at, which the rewind deletes next, Salesforce cannot bring them back after ' +
        'that. Rewind refused; give --accept-no-undo to rewind all the same. No record was ' +
        'written.',
    );
    expect(
      acceptanceRefusal(
        'DEV-SB',
        { diff: { ...diff, undoCannot: [before] } },
        { acceptAutomation: false, acceptNoUndo: true, acceptRecreate: false },
      ),
    ).toBeUndefined();
  });

  it('refuses automation the rewind’s own writes fire, or that could not all be read, without --accept-automation', () => {
    const fires = automation({ objects: [triggerOn('Account', ['afterUpdate'])] });
    expect(acceptanceRefusal('DEV-SB', { diff, automation: fires }, NOTHING_ACCEPTED)).toEqual({
      code: 'AUTOMATION',
      message:
        'DEV-SB: 1 flow(s), trigger(s) or rule(s) of Account run as the rewind brings records ' +
        'back, gives them their values back or deletes them. Rewind refused; give ' +
        '--accept-automation to rewind all the same. No record was written.',
    });
    const blind = automation({ unread: [{ part: 'flows', reason: 'Tooling API timed out' }] });
    expect(
      acceptanceRefusal('DEV-SB', { diff, automation: blind }, NOTHING_ACCEPTED)?.message,
    ).toContain('what runs as the rewind writes could not all be read');
    for (const found of [fires, blind]) {
      expect(
        acceptanceRefusal(
          'DEV-SB',
          { diff, automation: found },
          { acceptAutomation: true, acceptNoUndo: false, acceptRecreate: false },
        ),
      ).toBeUndefined();
    }
  });

  it('refuses the emails of what still runs without --accept-emails, naming it and the mute, --accept-automation given', () => {
    const sends = automation({
      objects: [
        {
          objectApiName: 'Account',
          flows: [
            {
              apiName: 'Welcome',
              label: 'Welcome',
              timing: 'afterSave',
              startsOn: 'update',
              condition: 'read',
              permissions: [{ name: 'Skip_Flows', bypass: true, held: false }],
              messages: [{ kind: 'email', name: 'Hello', limit: 'SingleEmail' }],
            },
          ],
          triggers: [],
        },
      ],
      bypassGrants: [
        {
          permission: 'Skip_Flows',
          permissionSets: [{ name: 'Skip', label: 'Skip', grants: 1 }],
        },
      ],
    });
    const sent = {
      diff,
      automation: sends,
      deliverability: {
        reading: { level: 'all' as const },
        senders: [
          {
            objectApiName: 'Account',
            kind: 'flow' as const,
            name: 'Welcome',
            why: 'email' as const,
          },
        ],
      },
    };
    const accepted = { ...NOTHING_ACCEPTED, acceptAutomation: true };

    const refused = acceptanceRefusal('DEV-SB', sent, accepted);

    expect(refused?.code).toBe('EMAILS_DELIVERED');
    expect(refused?.message).toContain('Add --accept-emails to rewind all the same');
    expect(refused?.message).toContain('--mute-automation keeps quiet flow "Welcome" on Account');
    expect(acceptanceRefusal('DEV-SB', sent, { ...accepted, acceptEmails: true })).toBeUndefined();
  });

  it('says, refusing automation without --accept-automation, that the emails of what could not be read were not counted', () => {
    const unread = automation({
      objects: [
        {
          objectApiName: 'Account',
          flows: [
            {
              apiName: 'Account_edited',
              label: 'Account edited',
              timing: 'afterSave',
              startsOn: 'update',
              condition: 'notRead',
              permissions: [],
              messages: [],
            },
          ],
          triggers: [],
        },
      ],
    });
    const emailsUncounted = 'the definition of Account edited on Account';

    expect(
      acceptanceRefusal('DEV-SB', { diff, automation: unread, emailsUncounted }, NOTHING_ACCEPTED),
    ).toEqual({
      code: 'AUTOMATION',
      message:
        'DEV-SB: 1 flow(s), trigger(s) or rule(s) of Account run as the rewind brings records ' +
        'back, gives them their values back or deletes them. The emails it sends as the rewind ' +
        'writes were not counted against its daily limits, as what sends them was not read (the ' +
        'definition of Account edited on Account). Rewind refused; give --accept-automation to ' +
        'rewind all the same. No record was written.',
    });
    expect(
      acceptanceRefusal(
        'DEV-SB',
        { diff, automation: automation(), emailsUncounted },
        NOTHING_ACCEPTED,
      )?.code,
    ).toBe('AUTOMATION');
    expect(
      acceptanceRefusal(
        'DEV-SB',
        { diff, automation: unread, emailsUncounted },
        { acceptAutomation: true, acceptNoUndo: false, acceptRecreate: false },
      ),
    ).toBeUndefined();
  });

  it('lets through automation the rewind’s writes do not fire: on insert, or on an object it does not write', () => {
    const quiet = automation({
      objects: [triggerOn('Account', ['afterInsert']), triggerOn('Contact', ['afterUpdate'])],
    });
    expect(acceptanceRefusal('DEV-SB', { diff, automation: quiet }, NOTHING_ACCEPTED)).toBe(
      undefined,
    );
    expect(acceptanceRefusal('DEV-SB', { diff }, NOTHING_ACCEPTED)).toBeUndefined();
  });

  it('names the object of what it brings back for a moment among those it brings back and deletes, and refuses without --accept-automation what runs on them', () => {
    const carried = diffOf([
      object({ toBringBack: { inBin: 0, withParent: 0, deletedWhileTaken: 0, carriers: 1 } }),
      object({
        objectApiName: 'Contact',
        toGiveBack: { records: 1, fields: 1, clearedLookups: 0 },
        toBringBack: { inBin: 0, withParent: 1, deletedWhileTaken: 0 },
      }),
    ]);
    expect(rewindStepsOf(carried)).toEqual({
      bringBack: ['Account', 'Contact'],
      recreate: [],
      giveBack: ['Contact'],
      setToDraft: [],
      delete: ['Account'],
    });
    const restore = automation({
      objects: [
        {
          objectApiName: 'Account',
          flows: [],
          triggers: [{ name: 'AccountRestore', events: ['afterUndelete'] }],
        },
      ],
    });
    expect(
      acceptanceRefusal('DEV-SB', { diff: carried, automation: restore }, NOTHING_ACCEPTED)?.code,
    ).toBe('AUTOMATION');
    expect(
      rewindQuestion(
        'DEV-SB',
        { name: 'Before UAT', takenAt: '2026-10-20T14:05:31.000Z' },
        carried,
      ),
    ).toBe(
      "Rewind DEV-SB to 'Before UAT': it deletes the 0 record(s) created since 2026-10-20 14:05 " +
        'UTC, gives 1 record(s) their values from then back, and brings back 1 record(s) from ' +
        'the recycle bin, with 1 record(s) brought back for a moment, whose delete had deleted ' +
        'records of the checkpoint too, then deleted again — whoever made these changes. What ' +
        'it changes is kept, so it can be undone. Type DEV-SB to rewind it:',
    );
  });

  it('asks the question the page asks, with what the rewind does and the alias to type', () => {
    expect(
      rewindQuestion('DEV-SB', { name: 'Before UAT', takenAt: '2026-10-20T14:05:31.000Z' }, diff),
    ).toBe(
      "Rewind DEV-SB to 'Before UAT': it deletes the 1 record(s) created since 2026-10-20 14:05 " +
        'UTC, gives 2 record(s) their values from then back, and brings back 1 record(s) from ' +
        'the recycle bin — whoever made these changes. What it changes is kept, so it can be ' +
        'undone. Type DEV-SB to rewind it:',
    );
  });
});

/** A rewind's result, with nothing in it unless the patch says so. */
function resultOf(patch: Partial<RewindResult> = {}): RewindResult {
  return {
    checkpointId: 'ck-20261022-160000-cccc',
    rewindId: 'rw-20261022-170000-ffff',
    status: 'success',
    deleted: [],
    restored: [],
    undeleted: [],
    residual: [],
    passes: 1,
    apiRequests: { used: 40, leftToday: 14_860 },
    finishedAt: '2026-10-22T17:01:00.000Z',
    ...patch,
  };
}

const DID: Partial<RewindResult> = {
  deleted: [
    {
      objectApiName: 'Case',
      planned: 2,
      deleted: 1,
      alreadyGone: 0,
      keptChanged: 0,
      keptDependents: 0,
      refused: 1,
      heldBy: [],
      unchecked: [],
      reasons: ['ENTITY_IS_LOCKED: locked by an approval'],
    },
  ],
  restored: [
    {
      objectApiName: 'Account',
      planned: 3,
      restored: 2,
      keptChanged: 1,
      alreadyGone: 0,
      refused: 0,
      notKept: 0,
      reasons: [],
    },
  ],
  undeleted: [
    {
      objectApiName: 'Account',
      planned: 3,
      undeleted: 2,
      alreadyBack: 1,
      goneForGood: 0,
      refused: 0,
      reasons: [],
    },
  ],
};

describe('rewindLines, undoLines and resultJson', () => {
  const checkpoint = {
    checkpointId: 'ck-20261022-160000-cccc',
    name: 'Before UAT',
    takenAt: '2026-10-20T14:05:31.000Z',
    ignoredFields: ['Case.Last_Touched__c'],
  };

  it('says, before an undo asks, that the orders it sends back to the bin are set back to Draft first: an update, which a flow on an order’s update fires on', () => {
    const counts = { bringBack: 0, giveBack: 0, remove: 2, along: 0, remade: 2, drafted: 1 };

    expect(undoLine('DEV-SB', checkpoint, 'rw-1', '2026-11-06T17:00:00.000Z', counts)).toBe(
      "undo the rewind rw-1 of DEV-SB to 'Before UAT' (open until 2026-11-06 17:00 UTC, sooner " +
        'if the recycle bin fills): it brings back 0 record(s) the rewind deleted, gives 0 ' +
        'record(s) back the values they had before it, and sends 0 record(s) it brought back to ' +
        'the recycle bin, deleting again the 2 record(s) it made again — of them, 1 order(s) set ' +
        'back to Draft first if past it, the one way Salesforce deletes one: an update, which ' +
        "what runs on an order's update fires on; what anyone changed since the rewind, or " +
        'someone else while it was still writing, stays, but for a change made just before its ' +
        'record is deleted, which goes with it',
    );
    expect(
      undoLine('DEV-SB', checkpoint, 'rw-1', '2026-11-06T17:00:00.000Z', {
        ...counts,
        drafted: 0,
      }),
    ).not.toContain('Draft');
  });

  it('says, before an undo asks, the records the rewind deleted that it said Undo couldn’t bring back, apart from those it brings back', () => {
    const counts = { bringBack: 3, giveBack: 0, remove: 0, along: 0, remade: 0, drafted: 0 };

    const line = undoLine('DEV-SB', checkpoint, 'rw-1', '2026-11-06T17:00:00.000Z', {
      ...counts,
      cannot: 1,
    });

    expect(line).toContain(
      'it brings back 2 record(s) the rewind deleted — and tries 1 more, which the rewind said ' +
        "Undo couldn't bring back —, gives 0 record(s)",
    );
    expect(undoLine('DEV-SB', checkpoint, 'rw-1', '2026-11-06T17:00:00.000Z', counts)).toContain(
      'it brings back 3 record(s) the rewind deleted, gives',
    );
  });

  it('says a rewind that went through, what it did, how long it can be undone and what it sent', () => {
    const lines = rewindLines(
      'DEV-SB',
      checkpoint,
      resultOf({
        ...DID,
        undo: {
          until: '2026-11-06T17:00:00.000Z',
          cannot: [{ objectApiName: 'OpportunityLineItem', count: 3 }],
        },
      }),
    );
    expect(lines).toEqual([
      "DEV-SB is back at 'Before UAT': read again, nothing differs among the objects and fields it holds.",
      '  deleted 1 record(s) added since the checkpoint — created, or brought back from the recycle bin they were in when it was taken — (in the recycle bin for up to 15 days)',
      '  gave 2 record(s) back their checkpoint values',
      '  brought back 2 record(s) deleted since the checkpoint, with their original Ids, and 1 that came back with them',
      // The command whole, as a line runs it: "undo --org …" ran nowhere.
      `  undo it until 2026-11-06 17:00 UTC, sooner if the recycle bin fills: ${commandOf('checkpoint')} undo --org DEV-SB --checkpoint ck-20261022-160000-cccc`,
      "  undo couldn't bring back: OpportunityLineItem 3 — Salesforce undeletes them only with their parent",
      '  sent 40 API requests to the org; 14,860 left today',
    ]);
  });

  it('names the store of its undo line quoted as the shell of its system reads it back whole', () => {
    const undo = { until: '2026-11-06T17:00:00.000Z', cannot: [] };
    const undoLineOn = (platform: NodeJS.Platform, store: string): string | undefined => {
      const real = process.platform;
      Object.defineProperty(process, 'platform', { value: platform });
      try {
        return rewindLines('DEV-SB', checkpoint, resultOf({ ...DID, undo }), {}, store).find(
          (line) => line.includes(' undo --org '),
        );
      } finally {
        Object.defineProperty(process, 'platform', { value: real });
      }
    };

    expect(undoLineOn('win32', 'C:\\Users\\dev one\\checkpoints')).toMatch(
      / --store "C:\\Users\\dev one\\checkpoints"$/,
    );
    expect(undoLineOn('linux', '/home/dev one/checkpoints')).toMatch(
      / --store '\/home\/dev one\/checkpoints'$/,
    );
    expect(undoLineOn('linux', '/home/dev/checkpoints')).toMatch(
      / --store \/home\/dev\/checkpoints$/,
    );
  });

  it('counts deleted what went to the recycle bin with the record it hangs from, and says how many went so', () => {
    const removed = (objectApiName: string, deleted: number) => ({
      objectApiName,
      planned: deleted,
      deleted,
      alreadyGone: 0,
      keptChanged: 0,
      keptDependents: 0,
      refused: 0,
      heldBy: [],
      unchecked: [],
      reasons: [],
    });
    const result = resultOf({
      deleted: [removed('Contact', 3), removed('Account', 1)],
      wentAlong: [{ objectApiName: 'Contact', count: 3 }],
    });

    expect(rewindLines('DEV-SB', checkpoint, result)).toContain(
      '  deleted 4 record(s) added since the checkpoint — created, or brought back from the recycle bin they were in when it was taken —, 3 of them with the record they hang from (in the recycle bin for up to 15 days)',
    );
    const json = resultJson('rewind', 'DEV-SB', checkpoint, result);
    expect(json.deleted).toEqual({ planned: 4, done: 4, left: 0 });
    expect(json.objects).toEqual([
      { object: 'Contact', deleted: 3, givenBack: 0, broughtBack: 0, refused: 0 },
      { object: 'Account', deleted: 1, givenBack: 0, broughtBack: 0, refused: 0 },
    ]);
  });

  it('counts the fields left masked among those not compared, and names what DataOps changed since, in the JSON of a rewind', () => {
    const maskedSince = { fields: ['Contact.Email'], at: '2026-11-21T08:00:00.000Z' };
    const diff = { objects: [], maskedSince };

    const json = resultJson('rewind', 'DEV-SB', checkpoint, resultOf(), diff) as {
      verify: { notCompared: string[] };
      maskedSince?: unknown;
    };
    expect(json.verify.notCompared).toEqual(['Case.Last_Touched__c', 'Contact.Email']);
    expect(json.maskedSince).toEqual(maskedSince);

    const givenBack = resultJson('rewind', 'DEV-SB', checkpoint, resultOf(), {
      objects: [],
      maskedSince: { ...maskedSince, givenBack: true },
    }) as { verify: { notCompared: string[] } };
    expect(givenBack.verify.notCompared).toEqual(['Case.Last_Touched__c']);
  });

  it('names a duplicate record set its preview named and the rewind left, which no read again compares', () => {
    const lines = rewindLines(
      'DEV-SB',
      checkpoint,
      resultOf({
        deleted: [
          {
            objectApiName: 'DuplicateRecordSet',
            planned: 2,
            deleted: 1,
            alreadyGone: 0,
            keptChanged: 0,
            keptDependents: 0,
            refused: 1,
            heldBy: [],
            unchecked: [],
            reasons: ['INSUFFICIENT_ACCESS_OR_READONLY: insufficient access rights on object id'],
          },
        ],
      }),
    );
    expect(lines).toContain(
      '  left: 1 DuplicateRecordSet its preview named among what is deleted along — INSUFFICIENT_ACCESS_OR_READONLY: insufficient access rights on object id',
    );
    expect(
      rewindLines(
        'DEV-SB',
        checkpoint,
        resultOf({
          deleted: [
            {
              objectApiName: 'DuplicateRecordSet',
              planned: 1,
              deleted: 1,
              alreadyGone: 0,
              keptChanged: 0,
              keptDependents: 0,
              refused: 0,
              heldBy: [],
              unchecked: [],
              reasons: [],
            },
          ],
        }),
      ).filter((line) => line.includes('left:')),
    ).toEqual([]);
  });

  it('names each journal of an earlier rewind the rewind deleted once it ended, before what it sent, and keeps them in its JSON', () => {
    const removedJournals = [
      {
        checkpointId: 'ck-20261021-090000-bbbb',
        name: 'Baseline',
        rewindId: 'rw-20261021-100000-aaaa',
      },
    ];
    const result = resultOf({ ...DID, removedJournals });
    const lines = rewindLines('DEV-SB', checkpoint, result);

    expect(lines.slice(-2)).toEqual([
      "  deleted the journal of rewind rw-20261021-100000-aaaa of 'Baseline': undo reaches the last rewind of the org alone",
      '  sent 40 API requests to the org; 14,860 left today',
    ]);
    expect(
      (resultJson('rewind', 'DEV-SB', checkpoint, result) as { result: RewindResult }).result
        .removedJournals,
    ).toEqual(removedJournals);
  });

  it('says Undo couldn’t bring back, in a line of its own, what the rewind deleted before a record it points at, and gives the reason in its JSON', () => {
    const cannot = [
      { objectApiName: 'OpportunityLineItem', count: 3 },
      { objectApiName: 'Case', count: 1, reason: 'deletedBeforeParent' as const },
    ];
    const result = resultOf({ ...DID, undo: { until: '2026-11-06T17:00:00.000Z', cannot } });
    const lines = rewindLines('DEV-SB', checkpoint, result);
    expect(lines.filter((line) => line.startsWith("  undo couldn't bring back:"))).toEqual([
      "  undo couldn't bring back: OpportunityLineItem 3 — Salesforce undeletes them only with their parent",
      "  undo couldn't bring back: Case 1 — deleted before a record they point at, which the rewind deleted next: Salesforce cannot bring them back after that",
    ]);
    expect((resultJson('rewind', 'DEV-SB', checkpoint, result) as { undo?: unknown }).undo).toEqual(
      {
        until: '2026-11-06T17:00:00.000Z',
        cannot: [
          { object: 'OpportunityLineItem', count: 3 },
          { object: 'Case', count: 1, reason: 'deletedBeforeParent' },
        ],
      },
    );
  });

  it('names each record that still differs with why, and who changed one during the rewind', () => {
    const names = { '005000000000003AAA': 'Ada Tester' };
    const partial = rewindLines(
      'DEV-SB',
      checkpoint,
      resultOf({
        status: 'partial',
        residual: [
          { objectApiName: 'Case', reason: 'automation', count: 2, ids: [] },
          {
            objectApiName: 'Case',
            reason: 'refused',
            count: 12,
            ids: ['500000000000001AAA', '500000000000002AAA'],
            message: 'Locked',
          },
          {
            objectApiName: 'Contact',
            reason: 'refused',
            count: 1,
            ids: ['003000000000001AAA'],
            message:
              "Contact.Email: the checkpoint's value is no longer taken (NO) — left as it is",
          },
          { objectApiName: 'Account', reason: 'goneForGood', count: 1, ids: [] },
          { objectApiName: 'Account', reason: 'changedSincePreview', count: 1, ids: [] },
        ],
        unread: [{ objectApiName: 'Task', reason: 'its read ended early' }],
      }),
      names,
    );
    expect(partial[0]).toBe(
      "DEV-SB is back at 'Before UAT' but for 17 record(s) that still differ, each said with why:",
    );
    expect(partial).toEqual(
      expect.arrayContaining([
        '  Case 2 — kept by your automation, which sets them again on save: rewind --ignore-field <Object.Field> stops comparing such a field',
        // The records it refused, by their Ids, and how many more there are.
        '  Case 12 [500000000000001AAA, 500000000000002AAA (+10)] — refused: Locked',
        "  Contact 1 [003000000000001AAA] — refused: Contact.Email: the checkpoint's value is no longer taken (NO) — left as it is; rewind --ignore-field <Object.Field> stops comparing such a field",
        "  Account 1 — deleted since and no longer in the recycle bin, and not made again (a file, whose body the checkpoint does not hold, or a record deleted while it was taken): they can't come back",
        '  Account 1 — changed since the preview: rewind again to include them',
        '  could not be read again: Task — its read ended early (never taken for unchanged)',
      ]),
    );
    const unstable = rewindLines(
      'DEV-SB',
      checkpoint,
      resultOf({
        status: 'unstable',
        residual: [
          {
            objectApiName: 'Account',
            reason: 'changedDuringRewind',
            by: '005000000000003AAA',
            count: 2,
            ids: [],
          },
        ],
      }),
      names,
    );
    expect(unstable[0]).toBe(
      'Someone kept writing to DEV-SB during the rewind: Ada Tester changed 2 record(s), left as they made them. Rewind again once they have stopped.',
    );
    expect(unstable).toContain(
      '  Account 2 — changed during the rewind by Ada Tester: left as they made them',
    );
    // Someone the preview had not read, by the name the rewind read.
    const newcomer = {
      objectApiName: 'Account',
      by: '005000000000009AAA',
      byName: 'Grace Tester',
      ids: ['001000000000001AAA'],
      count: 1,
    };
    const named = rewindLines(
      'DEV-SB',
      checkpoint,
      resultOf({
        status: 'unstable',
        residual: [{ ...newcomer, reason: 'changedDuringRewind' }],
      }),
      names,
    );
    expect(named[0]).toContain('Grace Tester changed 1 record(s), left as they made them');
    expect(named).toContain(
      '  Account 1 — changed during the rewind by Grace Tester: left as they made them',
    );
    // Nothing differs, and a change may still have been lost: never said to be back.
    const over = rewindLines(
      'DEV-SB',
      checkpoint,
      resultOf({ status: 'unstable', writtenOver: [newcomer] }),
      names,
    );
    expect(over[0]).toBe(
      'Someone changed records of DEV-SB just as the rewind wrote them, and what they changed may have been written over, as said below.',
    );
    expect(over).toContain(
      '  maybe written over: Account 1 (001000000000001AAA) — changed by Grace Tester in the second before the rewind wrote them: their field history in Salesforce shows what was changed',
    );
    const undo = { until: '2026-11-06T17:00:00.000Z', cannot: [] };
    expect(rewindLines('DEV-SB', checkpoint, resultOf({ status: 'cancelled', undo }))[0]).toBe(
      "Stopped part way: DEV-SB is between 'Before UAT' and now. Rewind again to finish: it takes up from what still differs, and undo still returns DEV-SB to how it was before the rewind.",
    );
    // Stopped before it sent anything, it offers no undo, and is not between.
    expect(rewindLines('DEV-SB', checkpoint, resultOf({ status: 'cancelled' }))[0]).toBe(
      "Stopped before it wrote anything: DEV-SB is as it was before this rewind. Rewind again to rewind it to 'Before UAT'.",
    );
  });

  it('says an undo, what it took back, what it kept changed since the rewind, and what the org refused it', () => {
    const lines = undoLines('DEV-SB', checkpoint, resultOf({ ...DID, status: 'partial' }));
    expect(lines).toEqual([
      "DEV-SB is back as it was before its rewind to 'Before UAT', except 2 record(s), each said with why:",
      '  sent back to the recycle bin 1 record(s) the rewind brought back',
      '  brought back 3 record(s) the rewind deleted',
      '  gave 2 record(s) back the values they had before the rewind',
      '  kept 1 record(s) changed since the rewind: undo leaves them as they are now',
      '  Case 1 — refused: ENTITY_IS_LOCKED: locked by an approval',
      '  sent 40 API requests to the org; 14,860 left today',
    ]);
    expect(undoLines('DEV-SB', checkpoint, resultOf())[0]).toBe(
      "DEV-SB is back as it was before its rewind to 'Before UAT'.",
    );
  });

  it('names the records an undo gave back but for a value the org no longer takes', () => {
    const lines = undoLines(
      'DEV-SB',
      checkpoint,
      resultOf({
        status: 'partial',
        restored: [
          {
            objectApiName: 'Contact',
            planned: 1,
            restored: 0,
            restoredWithout: 1,
            keptChanged: 0,
            alreadyGone: 0,
            refused: 0,
            notKept: 0,
            reasons: [],
            valuesRefused: [
              {
                objectApiName: 'Contact',
                field: 'Email',
                reason: 'INVALID_EMAIL_ADDRESS: Email: invalid email address: <value>',
                count: 1,
                ids: ['003000000000001AAA'],
              },
            ],
          },
        ],
        residual: [
          {
            objectApiName: 'Contact',
            reason: 'refused',
            count: 1,
            ids: ['003000000000001AAA'],
            message: 'Contact.Email: the value from before is no longer taken',
          },
        ],
      }),
    );
    expect(lines).toContain(
      '  Contact 1 — refused: Contact.Email: the value from before is no longer taken',
    );
    expect(lines).toContain('  not taken — Contact.Email: 003000000000001AAA');
  });

  it('says apart what an undo leaves for who changed it as the rewind wrote, and names whose changes it read as the automation’s', () => {
    const INTEGRATION = '005000000000003AAA';
    const kept = (planned: number, restored: number, during: number) => ({
      objectApiName: 'Contact',
      planned,
      restored,
      keptChanged: planned - restored,
      keptChangedDuring: during,
      alreadyGone: 0,
      refused: 0,
      notKept: 0,
      reasons: [],
    });
    const result = resultOf({
      status: 'partial',
      restored: [
        {
          ...kept(4, 1, 2),
          redatedByAutomation: { count: 1, users: [INTEGRATION] },
        },
      ],
      userNames: { [INTEGRATION]: 'Data Integration' },
    });

    const lines = undoLines('DEV-SB', checkpoint, result);
    expect(lines[0]).toBe(
      "DEV-SB is back as it was before its rewind to 'Before UAT', except 3 record(s) changed " +
        'since the rewind, or by someone else while it was still writing, left as they are now.',
    );
    expect(lines).toContain(
      '  kept 1 record(s) changed since the rewind: undo leaves them as they are now',
    );
    expect(lines).toContain(
      '  kept 2 record(s) changed by someone else while the rewind was still writing: undo ' +
        'leaves them as they are now',
    );
    expect(lines).toContainEqual(
      expect.stringMatching(
        /^ {2}1 last changed as the rewind wrote by Data Integration, who .* read as the org's automation/,
      ),
    );
    // None kept but those: nothing is said changed since.
    const alone = undoLines(
      'DEV-SB',
      checkpoint,
      resultOf({ status: 'partial', restored: [kept(3, 1, 2)] }),
    );
    expect(alone.filter((line) => line.startsWith('  kept'))).toHaveLength(1);
    // Before its question, what keeps one it would read so.
    expect(UNDO_AUTOMATION_RULE).toContain(
      "to keep a record read as the org's automation's, change any field of it before the undo",
    );
  });

  it('says how many of what an undo brought back came back with the record they hang from', () => {
    const back = (objectApiName: string, undeleted: number) => ({
      objectApiName,
      planned: undeleted,
      undeleted,
      alreadyBack: 0,
      goneForGood: 0,
      refused: 0,
      reasons: [],
    });
    const result = resultOf({
      undeleted: [back('Account', 1), back('Contact', 3)],
      cameBackAlong: [{ objectApiName: 'Contact', count: 3 }],
    });

    expect(undoLines('DEV-SB', checkpoint, result)).toContain(
      '  brought back 4 record(s) the rewind deleted, 3 of them with the record they hang from',
    );
    expect(resultJson('undo', 'DEV-SB', checkpoint, result).broughtBack).toEqual({
      planned: 4,
      done: 4,
      left: 0,
    });
    expect(
      undoLines('DEV-SB', checkpoint, resultOf({ undeleted: [back('Account', 1)] })),
    ).toContain('  brought back 1 record(s) the rewind deleted');
    // A rewind says so too: an email deleted by hand, and the task that came back with it.
    expect(
      rewindLines(
        'DEV-SB',
        checkpoint,
        resultOf({
          undeleted: [back('EmailMessage', 1), back('Task', 1)],
          cameBackAlong: [{ objectApiName: 'Task', count: 1 }],
        }),
      ),
    ).toContain(
      '  brought back 1 record(s) deleted since the checkpoint, with their original Ids, and 1 ' +
        'that came back with them',
    );
  });

  it('says why an undo that kept all it was to send to the recycle bin did nothing', () => {
    const message =
      'Kept: records changed or added since the rewind hang from them (Task), and Undo deletes ' +
      'none of those.';
    const result = resultOf({
      status: 'failure',
      deleted: [
        {
          objectApiName: 'EmailMessage',
          planned: 1,
          deleted: 0,
          alreadyGone: 0,
          keptChanged: 0,
          keptDependents: 1,
          refused: 0,
          heldBy: ['Task'],
          unchecked: [],
          reasons: [],
        },
      ],
      restored: [],
      undeleted: [],
      residual: [
        {
          objectApiName: 'EmailMessage',
          reason: 'kept',
          count: 1,
          ids: ['02s000000000001AAA'],
          message,
        },
      ],
    });

    expect(undoLines('DEV-SB', checkpoint, result)).toEqual([
      "Nothing of the undo of DEV-SB's rewind went through: its reasons are said below.",
      `  EmailMessage 1 — ${message}`,
      '  sent 40 API requests to the org; 14,860 left today',
    ]);
    expect(resultJson('undo', 'DEV-SB', checkpoint, result).residual).toEqual([
      {
        object: 'EmailMessage',
        reason: 'kept',
        count: 1,
        ids: ['02s000000000001AAA'],
        message,
      },
    ]);
  });

  it('says, before an undo asks, that what went with a record it brings back comes back with it', () => {
    const counts = { bringBack: 1, giveBack: 0, remove: 0, along: 0, remade: 0, drafted: 0 };

    expect(
      undoLine('DEV-SB', checkpoint, 'rw-1', '2026-11-06T17:00:00.000Z', {
        ...counts,
        bringBackAlong: 5,
      }),
    ).toContain(
      'it brings back 1 record(s) the rewind deleted, with the 5 deleted with them, gives 0',
    );
    expect(undoLine('DEV-SB', checkpoint, 'rw-1', '2026-11-06T17:00:00.000Z', counts)).toContain(
      'it brings back 1 record(s) the rewind deleted, gives 0',
    );
  });

  it('says the items of a duplicate record set an undo brought back without them, never the org back as it was', () => {
    const lines = undoLines(
      'DEV-SB',
      checkpoint,
      resultOf({
        status: 'partial',
        residual: [
          {
            objectApiName: 'DuplicateRecordSet',
            reason: 'notBack',
            count: 1,
            ids: ['0GK000000000001AAA'],
            message: '2 of their items',
          },
        ],
      }),
    );
    expect(lines[0]).toBe(
      "DEV-SB is back as it was before its rewind to 'Before UAT', except 1 record(s), each said with why:",
    );
    expect(lines).toContain(
      '  DuplicateRecordSet 1 — brought back without their items, gone for good (2 of their items): Salesforce brings a deleted duplicate record set back without its items',
    );
  });

  it('says the relations an undo did not bring back, gone for good, never the org back as it was', () => {
    const lines = undoLines(
      'DEV-SB',
      checkpoint,
      resultOf({
        status: 'partial',
        residual: [
          {
            objectApiName: 'AccountContactRelation',
            reason: 'relationGone',
            count: 3,
            ids: ['07k000000000001AAA'],
          },
        ],
      }),
    );
    expect(lines[0]).toBe(
      "DEV-SB is back as it was before its rewind to 'Before UAT', except 3 record(s), each said with why:",
    );
    expect(lines).toContain(
      '  AccountContactRelation 3 — not brought back, gone for good: Salesforce brings back no relation between a contact and another account once both were deleted',
    );
  });

  it('says an undo stopped before it wrote anything as nothing written, the rewind still to undo, and one stopped after it wrote as between', () => {
    // Stopped once under way but before its first write, at the question
    // about what it may not delete say, it said "Stopped part way: … is
    // between the rewind and how it was before it" of an org it had written
    // nothing to.
    expect(undoLines('DEV-SB', checkpoint, resultOf({ status: 'cancelled' }))[0]).toBe(
      'Stopped before it wrote anything: DEV-SB is as the rewind left it, and the rewind can ' +
        'still be undone.',
    );
    expect(undoLines('DEV-SB', checkpoint, resultOf({ ...DID, status: 'cancelled' }))[0]).toBe(
      'Stopped part way: DEV-SB is between the rewind and how it was before it. Undo again to ' +
        'finish: it takes up what this one left.',
    );
  });

  it('says an undo deleted again what the rewind made again, with what went with it, never that it sent it back (live: two accounts and a contact made again, two contacts gone with their account)', () => {
    const removed = (objectApiName: string, deleted: number, alreadyGone: number) => ({
      objectApiName,
      planned: deleted + alreadyGone,
      deleted,
      alreadyGone,
      keptChanged: 0,
      keptDependents: 0,
      refused: 0,
      heldBy: [],
      unchecked: [],
      reasons: [],
    });
    const lines = undoLines(
      'DEV-SB',
      checkpoint,
      resultOf({
        deleted: [removed('Account', 2, 0), removed('Contact', 1, 2)],
        remade: [
          { objectApiName: 'Account', count: 2 },
          { objectApiName: 'Contact', count: 3 },
        ],
      }),
    );
    expect(lines).toContain(
      '  deleted again 3 record(s) the rewind made again, with what was deleted with them',
    );
    expect(lines.filter((line) => line.startsWith('  sent back to the recycle bin'))).toEqual([]);
    // Beside a record it brought back: each said in its own words.
    const both = undoLines(
      'DEV-SB',
      checkpoint,
      resultOf({
        deleted: [removed('Account', 3, 0)],
        remade: [{ objectApiName: 'Account', count: 1 }],
      }),
    );
    expect(both).toEqual(
      expect.arrayContaining([
        '  sent back to the recycle bin 2 record(s) the rewind brought back',
        '  deleted again 1 record(s) the rewind made again, with what was deleted with them',
      ]),
    );
  });

  it('says of what the org answered is no longer in the recycle bin, left, what makes it again', () => {
    const lines = rewindLines(
      'DEV-SB',
      checkpoint,
      resultOf({
        status: 'partial',
        residual: [{ objectApiName: 'Account', reason: 'notInBin', count: 2, ids: [] }],
      }),
    );
    expect(lines).toContain(
      '  Account 2 — no longer in the recycle bin — emptied from it, or kept there for good —: Salesforce still lists them as deleted but will not bring them back; --accept-recreate makes them again with new Ids',
    );
  });

  it('answers a rewind’s JSON with each brick’s tally, what Undo can still reach, the verify and the result as the extension gave it', () => {
    const result = resultOf({
      ...DID,
      status: 'partial',
      residual: [
        {
          objectApiName: 'Account',
          reason: 'changedDuringRewind',
          by: '005000000000003AAA',
          count: 1,
          ids: ['001000000000001AAA'],
        },
      ],
      undo: { until: '2026-11-06T17:00:00.000Z', cannot: [] },
    });
    const json = resultJson(
      'rewind',
      'DEV-SB',
      checkpoint,
      result,
      diffOf([object({ cannotUndo: [{ reason: 'goneForGood', count: 2 }] })]),
    );
    expect(json).toEqual({
      checkpoint: {
        id: 'ck-20261022-160000-cccc',
        name: 'Before UAT',
        takenAt: '2026-10-20T14:05:31.000Z',
        org: 'DEV-SB',
      },
      rewindId: 'rw-20261022-170000-ffff',
      status: 'partial',
      deleted: { planned: 2, done: 1, left: 1 },
      givenBack: { planned: 3, done: 2, left: 1 },
      broughtBack: { planned: 3, done: 3, left: 0 },
      recreated: { planned: 0, done: 0, left: 0 },
      cannotUndo: [{ object: 'Account', reason: 'goneForGood', count: 2 }],
      undo: { until: '2026-11-06T17:00:00.000Z', cannot: [] },
      verify: { differences: 1, stable: true, passes: 1, notCompared: ['Case.Last_Touched__c'] },
      residual: [
        {
          object: 'Account',
          reason: 'changedDuringRewind',
          by: '005000000000003AAA',
          count: 1,
          ids: ['001000000000001AAA'],
        },
      ],
      unread: [],
      objects: [
        { object: 'Case', deleted: 1, givenBack: 0, broughtBack: 0, refused: 1 },
        { object: 'Account', deleted: 0, givenBack: 2, broughtBack: 3, refused: 0 },
      ],
      apiRequests: { used: 40, leftToday: 14_860 },
      result,
    });
    expect(
      resultJson(
        'rewind',
        'DEV-SB',
        checkpoint,
        resultOf({
          status: 'unstable',
          residual: [
            {
              objectApiName: 'Account',
              reason: 'changedDuringRewind',
              by: '005000000000009AAA',
              byName: 'Grace Tester',
              count: 1,
              ids: [],
            },
          ],
          writtenOver: [
            {
              objectApiName: 'Case',
              by: '005000000000009AAA',
              byName: 'Grace Tester',
              count: 1,
              ids: ['500000000000001AAA'],
            },
          ],
          historyUnread: ['Contact'],
        }),
      ),
    ).toMatchObject({
      historyUnread: ['Contact'],
      residual: [
        {
          object: 'Account',
          reason: 'changedDuringRewind',
          by: '005000000000009AAA',
          byName: 'Grace Tester',
          count: 1,
        },
      ],
      writtenOver: [
        {
          object: 'Case',
          by: '005000000000009AAA',
          byName: 'Grace Tester',
          count: 1,
          ids: ['500000000000001AAA'],
        },
      ],
    });
    const undone = resultJson('undo', 'DEV-SB', checkpoint, resultOf());
    expect(undone).not.toHaveProperty('cannotUndo');
    expect(undone).not.toHaveProperty('writtenOver');
    expect(undone).not.toHaveProperty('historyUnread');
    expect(undone).not.toHaveProperty('undo');
    expect(undone).not.toHaveProperty('recreated');
  });

  it('says, of what a rewind brought back and deleted, what came back for a moment, and lists it in its JSON (P-B1)', () => {
    const carried = {
      deleted: [
        {
          ...DID.deleted![0],
          objectApiName: 'Account',
          planned: 1,
          deleted: 1,
          refused: 0,
          reasons: [],
        },
      ],
      restored: [
        { ...DID.restored![0], objectApiName: 'Contact', planned: 1, restored: 1, keptChanged: 0 },
      ],
      undeleted: [{ ...DID.undeleted![0], planned: 1, undeleted: 1, alreadyBack: 0 }],
      carriers: [{ objectApiName: 'Account', count: 1 }],
      passes: 2,
    };
    const result = resultOf(carried);

    expect(rewindLines('DEV-SB', checkpoint, result)).toEqual([
      "DEV-SB is back at 'Before UAT': read again, nothing differs among the objects and fields it holds.",
      '  deleted 1 record(s) added since the checkpoint — created, or brought back from the recycle bin they were in when it was taken — (in the recycle bin for up to 15 days)',
      '  gave 1 record(s) back their checkpoint values',
      '  brought back 1 record(s) deleted since the checkpoint, with their original Ids',
      '  of them, brought back for a moment and deleted again: Account 1 — records the checkpoint does not hold whose delete had deleted records of it too, back in the recycle bin with what came back with them',
      '  sent 40 API requests to the org; 14,860 left today',
    ]);
    expect(resultJson('rewind', 'DEV-SB', checkpoint, result).carriers).toEqual([
      { object: 'Account', count: 1 },
    ]);
    expect(resultJson('rewind', 'DEV-SB', checkpoint, resultOf())).not.toHaveProperty('carriers');

    const stopped = rewindLines(
      'DEV-SB',
      checkpoint,
      resultOf({ ...carried, status: 'cancelled', deleted: [] }),
    );
    expect(stopped).toContain(
      '  of them, brought back for a moment: Account 1 — records the checkpoint does not hold whose delete had deleted records of it too; stopped before it was through, those it had not deleted again yet are still in the org: rewind again deletes them, with what came back with them',
    );
    expect(
      rewindLines('DEV-SB', checkpoint, resultOf({ ...carried, status: 'failure' })).join('\n'),
    ).not.toContain('brought back for a moment');
  });

  it('names the order a stopped rewind made again as a draft and left before its status went back, with what a rewind again does, and lists it in its JSON (GC2)', () => {
    const draft = '801000000000007AAA';
    const stopped = resultOf({
      status: 'cancelled',
      deleted: [],
      restored: [],
      undeleted: [],
      recreated: [{ objectApiName: 'Order', planned: 1, created: 1, refused: 0, reasons: [] }],
      draftsLeft: [{ objectApiName: 'Order', count: 1, ids: [draft] }],
    });

    const lines = rewindLines('DEV-SB', checkpoint, stopped);

    expect(lines).toContain(
      `  left as drafts: Order 1 (${draft}) — made again as drafts, the rewind stopped before it gave them back the status the checkpoint holds: rewind again gives it back to them, an update`,
    );
    expect(resultJson('rewind', 'DEV-SB', checkpoint, stopped).draftsLeft).toEqual([
      { object: 'Order', count: 1, ids: [draft] },
    ]);
    expect(resultJson('rewind', 'DEV-SB', checkpoint, resultOf())).not.toHaveProperty('draftsLeft');
    expect(rewindLines('DEV-SB', checkpoint, resultOf()).join('\n')).not.toContain('drafts');
  });

  it('names the records an undo kept as someone changed them since the rewind, by who last changed each, and lists them in its JSON', () => {
    const JANE = '005000000000003AAA';
    const [one, two] = ['001000000000001AAA', '001000000000002AAA'];
    const kept = [
      { objectApiName: 'Account', count: 2, records: [{ id: one, by: JANE }, { id: two }] },
      { objectApiName: 'Contact', count: 60, records: [{ id: '003000000000001AAA', by: JANE }] },
    ];
    const result = resultOf({
      status: 'partial',
      deleted: [],
      undeleted: [],
      restored: [{ ...DID.restored![0], planned: 62, restored: 0, keptChanged: 62 }],
      keptAsChanged: kept,
      userNames: { [JANE]: 'Jane Doe' },
    });

    const lines = undoLines('DEV-SB', checkpoint, result);
    expect(lines.slice(lines.findIndex((line) => line.startsWith('  kept ')))).toEqual([
      '  kept 62 record(s) changed since the rewind: undo leaves them as they are now',
      `    Account, last changed by Jane Doe: ${one}`,
      `    Account: ${two}`,
      '    Contact, last changed by Jane Doe: 003000000000001AAA',
      '    Contact: 59 more, not named here',
      '  sent 40 API requests to the org; 14,860 left today',
    ]);
    expect(resultJson('undo', 'DEV-SB', checkpoint, result).keptAsChanged).toEqual(
      kept.map(({ objectApiName, count, records }) => ({ object: objectApiName, count, records })),
    );
    expect(resultJson('undo', 'DEV-SB', checkpoint, resultOf())).not.toHaveProperty(
      'keptAsChanged',
    );
  });

  it('says what someone typed while a rewind was stopped: kept by the rewind taken up, given back by its undo', () => {
    const typedSinceStop = [
      { objectApiName: 'Account', count: 1 },
      { objectApiName: 'Contact', count: 1200 },
    ];
    const result = resultOf({ typedSinceStop });

    expect(rewindLines('DEV-SB', checkpoint, result)).toContain(
      '  kept what someone typed on 1,201 record(s) (Account 1, Contact 1,200) it had given back, ' +
        'before it was taken up: undo gives that back, not the values from before the rewind',
    );
    expect(undoLines('DEV-SB', checkpoint, result)).toContain(
      '  gave back what someone typed on 1,201 record(s) (Account 1, Contact 1,200) while the ' +
        'rewind was stopped, not the values from before the rewind',
    );
    for (const act of ['rewind', 'undo'] as const) {
      expect(resultJson(act, 'DEV-SB', checkpoint, result).typedSinceStop).toEqual([
        { object: 'Account', count: 1 },
        { object: 'Contact', count: 1200 },
      ]);
      expect(resultJson(act, 'DEV-SB', checkpoint, resultOf())).not.toHaveProperty(
        'typedSinceStop',
      );
    }
  });

  it('says what an undo sent back to the recycle bin on its own that had gone there with a record the rewind brought back for a moment, and lists it in its JSON (P-B1)', () => {
    const result = resultOf({
      deleted: [
        {
          ...DID.deleted![0],
          objectApiName: 'Contact',
          planned: 1,
          deleted: 1,
          refused: 0,
          reasons: [],
        },
      ],
      carriedAlone: [{ objectApiName: 'Contact', count: 1 }],
    });

    expect(undoLines('DEV-SB', checkpoint, result)).toEqual([
      "DEV-SB is back as it was before its rewind to 'Before UAT'.",
      '  sent back to the recycle bin 1 record(s) the rewind brought back',
      '  of them, back in the recycle bin on their own: Contact 1 — they had gone there with a record the rewind brought back for a moment, which stays there; they come back alone, under the parent the checkpoint gave them',
      '  sent 40 API requests to the org; 14,860 left today',
    ]);
    expect(resultJson('undo', 'DEV-SB', checkpoint, result).carriedAlone).toEqual([
      { object: 'Contact', count: 1 },
    ]);
    expect(resultJson('undo', 'DEV-SB', checkpoint, result)).not.toHaveProperty('carriers');
  });

  it('counts among what an undo sent back to the recycle bin only what it sent, never what went there with a record it sent — a contact’s feed, an opportunity’s history — as the rewind counts what it brought back (G-B1)', () => {
    const removed = (objectApiName: string, deleted: number) => ({
      ...DID.deleted![0],
      objectApiName,
      planned: deleted,
      deleted,
      alreadyGone: 0,
      refused: 0,
      reasons: [],
    });
    // As a live undo answered: four records sent back, one made again
    // deleted again, three that had come back with them gone along.
    const result = resultOf({
      deleted: [
        removed('ContactFeed', 2),
        removed('OpportunityHistory', 1),
        removed('Task', 1),
        removed('Opportunity', 1),
        removed('Contact', 3),
      ],
      remade: [{ objectApiName: 'Contact', count: 1 }],
      wentAlong: [
        { objectApiName: 'ContactFeed', count: 2 },
        { objectApiName: 'OpportunityHistory', count: 1 },
      ],
    });

    const lines = undoLines('DEV-SB', checkpoint, result);

    expect(lines).toEqual(
      expect.arrayContaining([
        '  sent back to the recycle bin 4 record(s) the rewind brought back, with what came back with them',
        '  deleted again 1 record(s) the rewind made again, with what was deleted with them',
      ]),
    );
  });

  it('says of the records a rewind deleted that they were added since, created or brought back from the recycle bin they were in when the checkpoint was taken, never all created since', () => {
    const lines = rewindLines('DEV-SB', checkpoint, resultOf(DID));

    expect(lines.filter((line) => line.startsWith('  deleted '))).toEqual([
      '  deleted 1 record(s) added since the checkpoint — created, or brought back from the recycle bin they were in when it was taken — (in the recycle bin for up to 15 days)',
    ]);
    expect(lines.join('\n')).not.toContain('created since the checkpoint');
  });

  it('names the field a record was made again with a made-up value in, and what writes what the checkpoint holds', () => {
    const recreated = [
      {
        objectApiName: 'Contact',
        planned: 1,
        created: 1,
        refused: 0,
        reasons: [],
        madeUp: ['LastName'],
      },
    ];
    expect(rewindLines('DEV-SB', checkpoint, resultOf({ ...DID, recreated }))).toContain(
      '  made again with a made-up value in Contact.LastName, which Salesforce requires and ' +
        'DataOps masked since the checkpoint: to write what it held before the masking, rewind ' +
        'again with --accept-unmask, which unmasks the org',
    );
  });

  it('says what a rewind made again with new Ids, counts it in its JSON, and names an insert the org refused', () => {
    const result = resultOf({
      ...DID,
      status: 'partial',
      recreated: [
        {
          objectApiName: 'Contact',
          planned: 3,
          created: 2,
          refused: 1,
          reasons: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: A phone is required'],
          without: ['Email', 'Department'],
          withoutMasked: ['Email'],
        },
      ],
    });

    const lines = rewindLines('DEV-SB', checkpoint, result);
    expect(lines).toContain(
      '  made again 2 record(s) the recycle bin no longer held, with new Ids',
    );
    expect(lines).toContain(
      '  made again without Contact.Department, not compared (you chose): to write it, untick it in ' +
        "Stop comparing fields… of 'Before UAT' in the Checkpoint panel, then rewind again",
    );
    expect(lines).toContain(
      '  made again without Contact.Email, masked since the checkpoint: rewind again with ' +
        '--accept-unmask to write what it held before the masking, which unmasks the org',
    );
    // Both: unticked alone, the next rewind leaves it masked; accepted alone, not compared.
    expect(
      rewindLines('DEV-SB', { ...checkpoint, ignoredFields: ['contact.email'] }, result),
    ).toContain(
      '  made again without Contact.Email, not compared (you chose) and masked since the ' +
        'checkpoint: to write what it held before the masking, untick it in Stop comparing ' +
        "fields… of 'Before UAT' in the Checkpoint panel, then rewind again with " +
        '--accept-unmask, which unmasks the org',
    );
    const json = resultJson('rewind', 'DEV-SB', checkpoint, result);
    expect(json.recreated).toEqual({ planned: 3, done: 2, left: 1 });
    expect(json.objects).toContainEqual({
      object: 'Contact',
      deleted: 0,
      givenBack: 0,
      broughtBack: 0,
      refused: 1,
    });
  });
});

describe('files', () => {
  const checkpoint = {
    checkpointId: 'ck-20261022-160000-cccc',
    name: 'Before UAT',
    takenAt: '2026-10-20T14:05:31.000Z',
    ignoredFields: [],
  };
  const estimate = { records: 4, apiRequests: 12, apiRequestsLeft: 14_900, seconds: 3, bytes: 0 };
  const MB = 1_048_576;
  /** The files of a diff, nothing to do unless `patch` says so. */
  const filesOf = (patch: Partial<NonNullable<RewindDiff['files']>> = {}): RewindDiff['files'] => ({
    unlink: 0,
    relink: 0,
    updateLinks: 0,
    outsideAdded: 0,
    outsideDeleted: 0,
    storage: { bringBack: 0, undo: 0 },
    ...patch,
  });
  /**
   * A diff of a checkpoint that holds files: a file attached since deleted, one
   * deleted since brought back, one given a new version, the links of files
   * and records that stay, and files no record of the checkpoint links to.
   */
  const withFiles = (): RewindDiff =>
    diffOf(
      [
        object({
          objectApiName: 'ContentDocument',
          toDelete: { createdSince: 1, broughtBackSince: 0, comesBackWithParent: 0 },
          toBringBack: { inBin: 1, withParent: 0, deletedWhileTaken: 0 },
          cannotUndo: [{ reason: 'newFileVersion', count: 1 }],
        }),
      ],
      {
        files: filesOf({
          unlink: 1,
          relink: 2,
          updateLinks: 1,
          outsideAdded: 2,
          outsideDeleted: 1,
          storage: { bringBack: 12 * MB, remaining: 40 * MB, undo: 3 * MB },
        }),
      },
    );

  it('says the org differs for a link to remove, put back or give its sharing back, and for files no record of the checkpoint links to, on their own', () => {
    for (const files of [
      filesOf({ unlink: 1 }),
      filesOf({ relink: 1 }),
      filesOf({ updateLinks: 1 }),
      filesOf({ outsideAdded: 1 }),
      filesOf({ outsideDeleted: 1 }),
    ]) {
      const diff = diffOf([object({ objectApiName: 'ContentDocument' })], { files });
      expect(orgDiffers(diff)).toBe(true);
      expect(previewExitCode(diff, true)).toBe(3);
    }
    const same = diffOf([object({ objectApiName: 'ContentDocument' })], { files: filesOf() });
    expect(orgDiffers(same)).toBe(false);
    expect(previewLines('DEV-SB', checkpoint, { diff: same, estimate })).toContain(
      "  DEV-SB is as it was at 'Before UAT' among the objects and fields it holds: nothing to rewind.",
    );
  });

  it('says what a rewind does to the links between files and records, what it leaves of the org’s files, and the file storage it takes', () => {
    const lines = previewLines('DEV-SB', checkpoint, { diff: withFiles(), estimate });
    expect(lines).toEqual(
      expect.arrayContaining([
        "  can't be undone: ContentDocument 1 — files given a new version since: Salesforce deletes no version and won’t make an older one the latest again, so they keep their new content; the content each had is still in its version history, and their titles are given back",
        '  links to remove: 1 added since between a file and a record that both stay — the file stays, no longer attached to that record',
        '  links to put back: 2 removed since between a file and a record that both stay, each under a new Id: Salesforce keeps no removed link in the recycle bin',
        "  links to give their sharing back: 1 — who sees the file from the record, and with what access; a link to an account keeps its access, which Salesforce doesn't let change",
        "  kept: 2 file(s) added since, as no record of this checkpoint links to them (a user's own, a library's)",
        '  left in the recycle bin: 1 file(s) deleted since, as no record of this checkpoint linked to them',
        '  file storage: bringing back 1 file(s) takes 12 MB again; DEV-SB has 40 MB left',
        '  undo would bring back the files this rewind deletes: 3 MB of file storage again',
      ]),
    );
    // A user with Query All Files sees every file: no blind spot to say.
    expect(lines.filter((line) => line.includes('Query All Files'))).toEqual([]);
  });

  it('says what a user without Query All Files does not see, and file storage the org did not say it has left', () => {
    const diff = diffOf(
      [
        object({
          objectApiName: 'ContentDocument',
          toBringBack: { inBin: 2, withParent: 0, deletedWhileTaken: 0 },
        }),
      ],
      { files: filesOf({ storage: { bringBack: 2 * MB, undo: 0 }, blindSpot: true }) },
    );
    const lines = previewLines('DEV-SB', checkpoint, { diff, estimate });
    expect(lines).toContain(
      '  file storage: bringing back 2 file(s) takes 2 MB again; DEV-SB did not say how much it has left',
    );
    expect(lines).toContain(
      "  the user the alias connects as doesn't have Query All Files: other users' files that no record of the checkpoint is attached to (in a library the user is not a member of, say) are not seen, nor counted among the files left; files attached to its records are seen",
    );
  });

  it('says the files a rewind deletes that are attached outside the checkpoint too as files, never as records created under them', () => {
    const diff = diffOf(
      [
        object({
          objectApiName: 'ContentDocument',
          toDelete: { createdSince: 2, broughtBackSince: 0, comesBackWithParent: 0 },
          outside: [{ objectApiName: 'ContentDocumentLink', count: 3, parents: 2 }],
        }),
      ],
      { files: filesOf() },
    );
    const lines = previewLines('DEV-SB', checkpoint, { diff, estimate });
    expect(lines).toContain(
      '  also attached outside the checkpoint: 2 file(s) it deletes, by 3 link(s) to a library, a group or a record of another object — deleting them removes them from there as well',
    );
    expect(lines.filter((line) => line.includes('ContentDocumentLink created under'))).toEqual([]);
  });

  it('says the duplicate record sets the rules made of the records it deletes as theirs, never as records created under them', () => {
    const diff = diffOf([
      object({
        objectApiName: 'Contact',
        toDelete: { createdSince: 2, broughtBackSince: 0, comesBackWithParent: 0 },
        outside: [],
        platformRows: [
          { objectApiName: 'DuplicateRecordItem', count: 2, parents: 2 },
          { objectApiName: 'DuplicateRecordSet', count: 1, parents: 2 },
          { objectApiName: 'FeedItem', count: 3, parents: 2 },
        ],
      }),
    ]);
    const lines = previewLines('DEV-SB', checkpoint, { diff, estimate });
    expect(lines).toContain(
      '  also deleted with them, outside the checkpoint: 2 DuplicateRecordItem Salesforce wrote itself about 2 Contact',
    );
    expect(lines).toContain(
      '  also deleted with them, outside the checkpoint: 3 FeedItem Salesforce wrote itself as 2 Contact were created or changed, that no one commented or liked',
    );
    expect(lines).toContain(
      "  also deleted with them, outside the checkpoint: 1 DuplicateRecordSet in which DEV-SB's duplicate rules reported 2 Contact since the checkpoint — an undo brings it back without its items, which Salesforce does not return",
    );
    expect(lines.filter((line) => line.includes('created under'))).toEqual([]);
  });

  it('says the records outside a rewind keeps, without --accept-outside, kept with what they hang from, and what Salesforce wrote about a record it keeps staying with it', () => {
    const diff = diffOf([
      object({
        objectApiName: 'Contact',
        toDelete: { createdSince: 0, broughtBackSince: 0, comesBackWithParent: 0 },
        outside: [{ objectApiName: 'Task', count: 2, parents: 2 }],
        platformRows: [{ objectApiName: 'DuplicateRecordSet', count: 1, parents: 2 }],
      }),
    ]);
    const lines = previewLines('DEV-SB', checkpoint, { diff, estimate }, undefined, false, {
      records: 3,
      withFlag: 2_019 + 2,
      limited: false,
    });

    expect(lines[2]).toBe(
      '  3 kept of what it would delete: records made since outside the checkpoint hang from ' +
        'them, or from what they hold, which deleting them would delete too — with ' +
        '--accept-outside, 2,021 to delete, those records with them',
    );
    expect(lines).toContain(
      '  kept with what they hang from, outside the checkpoint: 2 Task created ' +
        'under 2 Contact — --accept-outside deletes them with what they hang from',
    );
    expect(lines).toContain(
      "  also deleted with them, outside the checkpoint: 1 DuplicateRecordSet in which DEV-SB's " +
        'duplicate rules reported 2 Contact since the checkpoint — an undo brings it back ' +
        'without its items, which Salesforce does not return; those of a record it keeps stay ' +
        'with it',
    );
    expect(lines.join('\n')).not.toContain('2 Task created under 2 Contact\n');
  });

  it('counts in its table’s Can’t undo what Undo couldn’t bring back of what it deletes, as the line under it says', () => {
    const diff = {
      ...diffOf([
        object({
          objectApiName: 'Opportunity',
          toDelete: { createdSince: 1, broughtBackSince: 0, comesBackWithParent: 0 },
        }),
      ]),
      undoCannot: [
        { objectApiName: 'Opportunity', count: 1, reason: 'deletedBeforeParent' as const },
      ],
    };
    const lines = previewLines('DEV-SB', checkpoint, { diff, estimate });

    const row = lines.find((line) => line.startsWith('  Opportunity '));
    expect(row?.trim().split(/\s+/)).toEqual(['Opportunity', '1', '0', '0', '1']);
    expect(lines.some((line) => line.startsWith("  undo couldn't bring back: Opportunity 1"))).toBe(
      true,
    );
  });

  it('says nothing of files for a checkpoint taken before they were held', () => {
    const lines = previewLines('DEV-SB', checkpoint, {
      diff: diffOf([object({ toGiveBack: { records: 1, fields: 1, clearedLookups: 0 } })]),
      estimate,
    });
    expect(lines.filter((line) => /link|file/i.test(line))).toEqual([]);
  });

  it('names the link between a file and a record among what each step of a rewind writes, and refuses a trigger on links without --accept-automation', () => {
    const diff = diffOf([object({ objectApiName: 'ContentDocument' })], {
      files: filesOf({ unlink: 1, relink: 1, updateLinks: 1 }),
    });
    expect(rewindStepsOf(diff)).toMatchObject({
      delete: ['ContentDocumentLink'],
      recreate: ['ContentDocumentLink'],
      giveBack: ['ContentDocumentLink'],
    });
    const onLinks = automation({ objects: [triggerOn('ContentDocumentLink', ['afterInsert'])] });
    expect(
      acceptanceRefusal('DEV-SB', { diff, automation: onLinks }, NOTHING_ACCEPTED)?.message,
    ).toBe(
      'DEV-SB: 1 flow(s), trigger(s) or rule(s) of ContentDocumentLink run as the rewind brings ' +
        'records back, gives them their values back or deletes them. Rewind refused; give ' +
        '--accept-automation to rewind all the same. No record was written.',
    );
    // A checkpoint that holds no files writes no link.
    expect(rewindStepsOf(diffOf([object()])).delete).toEqual([]);
  });

  it('asks before a rewind that puts links between files and records back, saying how many', () => {
    const diff = diffOf([object({ objectApiName: 'ContentDocument' })], {
      files: filesOf({ unlink: 1, relink: 2 }),
    });
    expect(rewindQuestion('DEV-SB', checkpoint, diff)).toContain(
      'and brings back 0 record(s) from the recycle bin, and puts 3 link(s) between files and records back as they were — whoever made these changes.',
    );
    expect(rewindQuestion('DEV-SB', checkpoint, diffOf([object()]))).not.toContain('link');
  });

  it('says what a rewind and an undo did to the links between files and records, each in its words, and answers it in --json', () => {
    const files = { unlinked: 2, relinked: 1, linksUpdated: 1, linksRefused: 1 };
    expect(rewindLines('DEV-SB', checkpoint, resultOf({ status: 'partial', files }))).toEqual(
      expect.arrayContaining([
        '  removed 2 link(s) added since between files and records: the files stay',
        '  put back 1 link(s) removed since between files and records, under new Ids',
        '  gave 1 link(s) between files and records their sharing back',
        '  DEV-SB refused to write 1 link(s) between files and records',
      ]),
    );
    expect(
      undoLines('DEV-SB', checkpoint, resultOf({ files: { ...files, linksRefused: 0 } })),
    ).toEqual(
      expect.arrayContaining([
        '  removed again 2 link(s) between files and records the rewind put back',
        '  put back 1 link(s) between files and records the rewind removed, under new Ids',
        '  gave 1 link(s) between files and records back the sharing they had before the rewind',
      ]),
    );
    expect(resultJson('rewind', 'DEV-SB', checkpoint, resultOf({ files })).files).toEqual(files);
    expect(resultJson('undo', 'DEV-SB', checkpoint, resultOf({ files })).files).toEqual(files);
    // A rewind that wrote no link says none, and answers none.
    expect(rewindLines('DEV-SB', checkpoint, resultOf()).filter((l) => l.includes('link'))).toEqual(
      [],
    );
    expect(resultJson('rewind', 'DEV-SB', checkpoint, resultOf())).not.toHaveProperty('files');
  });

  it('says once that an object was left out, before why, whichever words its reason starts with', () => {
    // On a scratch org: "left out: CreditMemoInvApplication, ProcessInstance —
    // Left out: Salesforce alone creates its records…".
    const created =
      'Left out: Salesforce alone creates its records, such as approvals, Einstein insights, ' +
      'Data.com clean info and invoices, and no permission lets a user create one.';
    const setup =
      "Users, permissions and setup are left out, and so are the org's own logs and jobs.";
    const scope = {
      mode: 'picked' as const,
      objects: [],
      leftOut: [
        { objectApiName: 'BulkApiResultEventStore', code: 'setup' as const, reason: setup },
        {
          objectApiName: 'CreditMemoInvApplication',
          code: 'platformCreated' as const,
          reason: created,
        },
        { objectApiName: 'ProcessInstance', code: 'platformCreated' as const, reason: created },
        {
          objectApiName: 'Widget__c',
          code: 'excludedByUser' as const,
          reason: 'Left out as asked.',
        },
      ],
      estimate,
    };

    const lines = scopeLines('DEV-SB', scope);

    expect(lines).toEqual(
      expect.arrayContaining([
        `  left out: BulkApiResultEventStore — ${setup}`,
        '  left out: CreditMemoInvApplication, ProcessInstance — Salesforce alone creates its ' +
          'records, such as approvals, Einstein insights, Data.com clean info and invoices, and ' +
          'no permission lets a user create one.',
        '  left out: Widget__c — as asked.',
      ]),
    );
    expect(lines.filter((line) => line.includes('— Left out'))).toEqual([]);
    // The answer in --json keeps each reason whole: it is read on its own there.
    expect(scopeJson(scope).leftOut).toEqual(scope.leftOut);
  });

  it("names, past a take's limit, --exclude-object and the --max-total the take is not refused at, or that none is past a million", () => {
    // "--max-total <n>" left the reader to raise the limit to the records
    // said, and the objects left out for their size came back in past it.
    const refusal = (holdingLimit?: number) => ({
      code: 'TOO_MANY_RECORDS' as const,
      message:
        'The objects this checkpoint would keep hold 3887 records in DEV-SB, past its limit of ' +
        '3000: pick fewer objects. No record was read.',
      ...(holdingLimit !== undefined ? { holdingLimit } : {}),
    });
    const said = (words: string) =>
      'The objects this checkpoint would keep hold 3887 records in DEV-SB, past its limit of ' +
      `3000: pick fewer objects (--exclude-object <ApiName> leaves one out)${words}. No record ` +
      'was read.';

    expect(takeRefusalWords(refusal(10_902)).message).toBe(
      said(', or raise the limit with --max-total 10902 (500,000 unless given)'),
    );
    expect(takeRefusalWords(refusal(1_500_000)).message).toBe(
      said(': no --max-total holds them all, 1,000,000 at most'),
    );
    // A refusal that does not say it, as one from another surface, is left to the reader.
    expect(takeRefusalWords(refusal()).message).toBe(
      said(', or raise the limit with --max-total <n> (500,000 unless given)'),
    );
  });

  it('names what holds an object past the limit with every object no larger, or that none does past a million', () => {
    const past = (objectApiName: string, records: number, limit: number) => ({
      objectApiName,
      code: 'pastTheLimit' as const,
      records,
      limit,
      reason:
        `${objectApiName} has ${records} records, past the checkpoint's limit of ${limit} for ` +
        'one object: left out of the checkpoint, as part of it would be taken for all of it.',
    });
    const task = {
      objectApiName: 'Task',
      code: 'pastTheLimit' as const,
      records: 2_000_000,
      limit: 1_000_000,
      reason:
        'Task has 2000000 records, more than any checkpoint holds of one object (1000000): ' +
        'left out of the checkpoint, and a rewind to it does not touch Task. Data Export, in ' +
        'Setup, or a Bulk API query keeps a copy of it.',
    };
    const scope = {
      mode: 'everything' as const,
      objects: [],
      leftOut: [past('Account', 600_000, 500_000), past('Contact', 550_000, 500_000), task],
      estimate,
      refusal: {
        code: 'TOO_MANY_RECORDS' as const,
        message:
          'The objects this checkpoint would keep hold 700000 records in DEV-SB, past its limit ' +
          'of 500000: pick fewer objects. No record was read.',
        holdingLimit: 1_850_000,
      },
    };

    const lines = scopeLines('DEV-SB', scope);

    // Held at 550000, Contact is kept alone of the three; any more keeps Account too.
    expect(lines).toContain(
      `  left out: Contact — ${past('Contact', 550_000, 500_000).reason} --max-total 550000 ` +
        'holds it.',
    );
    // Held, Account keeps Contact with it: 1150000 records, past any limit.
    expect(lines).toContain(
      `  left out: Account — ${past('Account', 600_000, 500_000).reason} With it, every object ` +
        'no larger is kept, more than 1000000 records in all, past any --max-total: ' +
        '--exclude-object <ApiName> leaves some out.',
    );
    expect(lines.find((line) => line.startsWith('  left out: Task'))).not.toContain('--max-total');
    expect(lines.at(-1)).toBe(`refused: ${takeRefusalWords(scope.refusal).message}`);
    // Where the limit keeps every object a limit can, a higher one keeps them too.
    expect(
      scopeLines('DEV-SB', { ...scope, leftOut: [past('Account', 600_000, 500_000), task] }),
    ).toContain(
      `  left out: Account — ${past('Account', 600_000, 500_000).reason} --max-total 600000 or ` +
        'more holds it.',
    );
  });

  it('says before a take the files it keeps, the objects of files added to those picked, and what a user without Query All Files does not see; and answers them in --json', () => {
    const scope = {
      mode: 'picked' as const,
      objects: [],
      leftOut: [],
      estimate,
      files: { held: true, queryAllFiles: false, addedToPicked: ['ContentDocument', 'Attachment'] },
    };
    const lines = scopeLines('DEV-SB', scope);
    expect(lines).toEqual(
      expect.arrayContaining([
        "  files: it keeps which files are attached to its records (Salesforce Files, classic attachments) and each file's latest version, not its content; a rewind deletes the files attached to them since and brings back those deleted since. A file attached to no record it holds, a user's own or a library's, is left as it is",
        '  added to the objects picked: ContentDocument, Attachment — without them a rewind would leave the files attached since as they are',
        "  the user the alias connects as doesn't have Query All Files: other users' files that no record of the checkpoint is attached to (in a library the user is not a member of, say) are not seen, nor counted among the files left; files attached to its records are seen",
      ]),
    );
    expect(scopeJson(scope).files).toEqual(scope.files);
    expect(
      scopeLines('DEV-SB', {
        ...scope,
        files: { held: false, queryAllFiles: true, addedToPicked: [] },
      }),
    ).toContain('  files: not kept — a rewind leaves the files attached since as they are');
  });

  it('says after a take the files it kept attached to its records, and the objects whose links it read by lists of Ids', () => {
    const kept = {
      checkpointId: 'ck-20261022-160000-cccc',
      name: 'Before UAT',
      org: { organizationId: '00D000000000001AAA', alias: 'DEV-SB', username: 'admin@example.com' },
      readFrom: '2026-10-22T16:00:00.000Z',
      takenAt: '2026-10-22T16:01:00.000Z',
      objects: [],
      scope: { mode: 'everything', leftOut: [] },
      ignoredFields: [],
      movedWhileTaken: { changed: 0, deleted: 0, created: 0 },
      bytes: 2048,
      expiresAt: null,
      takenBy: { userId: '005000000000001AAA', viewAllData: true, modifyAllData: true },
      files: { documents: 9, links: 14, anchored: 7, readByIds: ['Case'] },
    } as unknown as OrgCheckpoint;
    expect(takeLines(kept, '/store/ck')).toEqual(
      expect.arrayContaining([
        '  files: 7 attached to its records by 14 link(s): a rewind undoes what is attached to them since',
        '  the links of Case were read by lists of record Ids: DEV-SB refused one query, or answered too late',
      ]),
    );
    const without = { ...kept };
    delete without.files;
    expect(takeLines(without, '/store/ck').filter((line) => line.includes('link'))).toEqual([]);
  });

  it('says after a take, as its estimate said, the objects of files added to those picked and what a user without Query All Files does not see', () => {
    const picked = {
      checkpointId: 'ck-20261022-160000-dddd',
      name: 'Before UAT',
      org: { organizationId: '00D000000000001AAA', alias: 'DEV-SB', username: 'admin@example.com' },
      readFrom: '2026-10-22T16:00:00.000Z',
      takenAt: '2026-10-22T16:01:00.000Z',
      objects: ['Account', 'ContentDocument', 'Attachment'].map((objectApiName) => ({
        objectApiName,
        records: 1,
        fields: [],
        leftOutFields: [],
      })),
      scope: { mode: 'picked', leftOut: [] },
      ignoredFields: [],
      movedWhileTaken: { changed: 0, deleted: 0, created: 0 },
      bytes: 2048,
      expiresAt: null,
      takenBy: {
        userId: '005000000000001AAA',
        viewAllData: true,
        modifyAllData: true,
        queryAllFiles: false,
      },
      files: { documents: 5, links: 5, anchored: 5 },
    } as unknown as OrgCheckpoint;

    const lines = takeLines(picked, '/store/ck', ['Account']);

    expect(lines).toEqual(
      expect.arrayContaining([
        '  added to the objects picked: ContentDocument, Attachment — without them a rewind would leave the files attached since as they are',
        "  the user the alias connects as doesn't have Query All Files: other users' files that no record of the checkpoint is attached to (in a library the user is not a member of, say) are not seen, nor counted among the files left; files attached to its records are seen",
      ]),
    );
    // Picked by name, a file object is not said added; with Query All Files, nothing is out of sight.
    const named = takeLines(
      { ...picked, takenBy: { ...picked.takenBy, queryAllFiles: true } },
      '/store/ck',
      ['Account', 'contentdocument'],
    );
    expect(named.filter((line) => line.includes('added to the objects picked'))).toEqual([
      '  added to the objects picked: Attachment — without them a rewind would leave the files attached since as they are',
    ]);
    expect(named.filter((line) => line.includes('Query All Files'))).toEqual([]);
  });
});

describe('custom settings', () => {
  const estimate = { records: 4, apiRequests: 12, apiRequestsLeft: 14_900, seconds: 3, bytes: 0 };

  it('keeps the custom settings each --custom-setting names, or all of them, in either mode', () => {
    const named = parseArgs(
      argv(
        'take',
        '--org',
        'DEV-SB',
        '--custom-setting',
        'Endpoints__c',
        '--custom-setting',
        'acme__Switches__c',
      ),
    );
    const all = parseArgs(
      argv(
        'take',
        '--org',
        'DEV-SB',
        '--object',
        'Account',
        '--custom-setting',
        'Endpoints__c',
        '--custom-setting',
        'all',
      ),
    );
    const none = parseArgs(argv('take', '--org', 'DEV-SB'));

    expect(named).toMatchObject({
      take: { mode: 'everything', customSettings: ['Endpoints__c', 'acme__Switches__c'] },
    });
    expect(all).toMatchObject({
      take: { mode: 'picked', objects: ['Account'], customSettings: 'all' },
    });
    expect(none.command === 'take' && 'customSettings' in none.take).toBe(false);
  });

  it('refuses, before any org is reached, a custom setting not named by its API name, one named twice, and a misspelt flag', () => {
    const cases: Array<[string[], string]> = [
      [
        ['--custom-setting', 'Account'],
        "--custom-setting: A custom setting's API name ends in __c",
      ],
      [
        ['--custom-setting', 'Endpoints__c', '--custom-setting', 'endpoints__c'],
        '--custom-setting: A custom setting is named twice',
      ],
      [['--custom-setting'], '--custom-setting wants a value'],
    ];
    for (const [flags, said] of cases) {
      const { code, stderr } = refused('take', '--org', 'DEV-SB', ...flags);
      expect(code, flags.join(' ')).toBe(2);
      expect(stderr).toContain(said);
    }
    const misspelt = refused('take', '--org', 'DEV-SB', '--custom-settings', 'Endpoints__c');
    expect(misspelt.code).toBe(2);
    expect(misspelt.stderr).toContain('--custom-settings');
  });

  it('documents the flag and the permission it needs', () => {
    const { stdout } = refused('take', '--help');
    expect(stdout).toContain(
      '--custom-setting <ApiName|all> keep a custom setting, or all of them',
    );
    expect(stdout).toContain(
      'A checkpoint that keeps custom settings\nneeds Customize Application too',
    );
  });

  it('says before a take whether the user lacks View Encrypted Data, or the org would not say', () => {
    const scope = (unread?: string) => ({
      mode: 'everything' as const,
      objects: [
        {
          objectApiName: 'Contact',
          label: 'Contact',
          records: 2,
          undeletable: true,
          leftOutFields: [
            { field: 'SSN__c', reason: 'encrypted' as const, ...(unread ? { unread } : {}) },
          ],
        },
      ],
      leftOut: [],
      estimate,
    });

    const [lacks] = scopeLines('DEV-SB', scope()).filter((line) => line.includes('Contact.SSN__c'));
    expect(lacks).not.toContain('could not be read');
    expect(scopeLines('DEV-SB', scope('ECONNRESET'))).toContain(
      '  fields left out (1): Contact.SSN__c — encrypted, and whether the user SandForge ' +
        'connects as has View Encrypted Data could not be read (ECONNRESET): Rewind won’t touch them',
    );
  });

  it('names before a take the fields the user may not write, the ones Salesforce sets itself among them', () => {
    const lines = scopeLines('DEV-SB', {
      mode: 'everything' as const,
      objects: [
        {
          objectApiName: 'Case',
          label: 'Case',
          records: 2,
          undeletable: true,
          leftOutFields: [
            { field: 'ClosedDate', reason: 'fls' as const },
            { field: 'Tier__c', reason: 'fls' as const },
          ],
        },
      ],
      leftOut: [],
      estimate,
    });
    expect(lines).toContain(
      '  fields left out (2): Case.ClosedDate, Case.Tier__c — the user SandForge connects as may ' +
        'not write them, as Salesforce sets them itself or as that user has no edit access to ' +
        'them: Rewind won’t put them back',
    );
  });

  it('says before a take the custom settings it keeps, with their kinds and rows, and those it leaves with the flag that keeps them; and answers them in --json', () => {
    const scope = {
      mode: 'everything' as const,
      objects: [
        {
          objectApiName: 'Endpoints__c',
          label: 'Endpoints',
          records: 2,
          undeletable: true,
          leftOutFields: [],
          customSetting: 'list' as const,
        },
      ],
      leftOut: [],
      estimate,
      customSettings: [
        {
          objectApiName: 'App_Switches__c',
          label: 'Switches',
          kind: 'hierarchy' as const,
          records: 3,
        },
        { objectApiName: 'Endpoints__c', label: 'Endpoints', kind: 'list' as const, records: 2 },
        { objectApiName: 'Hidden__c', label: 'Hidden' },
      ],
    };

    expect(scopeLines('DEV-SB', scope)).toEqual(
      expect.arrayContaining([
        '  custom settings kept: Endpoints__c (list, 2 rows) — a rewind sets their rows back as the checkpoint holds them, whoever changed them since',
        '  custom settings not kept: App_Switches__c (hierarchy, 3 rows), Hidden__c — --custom-setting <ApiName|all> keeps them',
      ]),
    );
    expect(scopeJson(scope).customSettings).toEqual(scope.customSettings);
    const empty = scopeLines('DEV-SB', { ...scope, objects: [], customSettings: [] });
    expect(empty.filter((line) => line.includes('custom setting'))).toEqual([]);
  });

  it('says after a take the custom settings it kept, and nothing of them when it kept none', () => {
    const kept = {
      checkpointId: 'ck-20261022-160000-cccc',
      name: 'Before UAT',
      org: { organizationId: '00D000000000001AAA', alias: 'DEV-SB', username: 'admin@example.com' },
      readFrom: '2026-10-22T16:00:00.000Z',
      takenAt: '2026-10-22T16:01:00.000Z',
      objects: [
        { objectApiName: 'Account', records: 4, leftOutFields: [], undeletable: true },
        {
          objectApiName: 'App_Switches__c',
          records: 1,
          leftOutFields: [],
          undeletable: true,
          customSetting: 'hierarchy',
        },
      ],
      scope: { mode: 'everything', leftOut: [] },
      ignoredFields: [],
      movedWhileTaken: { changed: 0, deleted: 0, created: 0 },
      bytes: 2048,
      expiresAt: null,
    } as unknown as OrgCheckpoint;

    expect(takeLines(kept, '/store/ck')).toContain(
      '  custom settings kept: App_Switches__c (hierarchy, 1 row) — a rewind sets their rows back as the checkpoint holds them',
    );
    const none = { ...kept, objects: [kept.objects[0]] } as OrgCheckpoint;
    expect(takeLines(none, '/store/ck').filter((line) => line.includes('custom setting'))).toEqual(
      [],
    );
  });
});

describe('resultExitCode', () => {
  it('ends a rewind or an undo 0 done, 3 partial, 4 unstable, 1 when nothing went through, and with the code of the signal that stopped it', () => {
    expect(resultExitCode('success')).toBe(0);
    expect(resultExitCode('partial')).toBe(3);
    expect(resultExitCode('unstable')).toBe(4);
    expect(resultExitCode('failure')).toBe(1);
    expect(resultExitCode('cancelled', 'SIGINT')).toBe(130);
    expect(resultExitCode('cancelled', 'SIGTERM')).toBe(143);
    expect(resultExitCode('cancelled', 'SIGHUP')).toBe(129);
    // Stopped by nothing this command sent: what it asked was not done.
    expect(resultExitCode('cancelled')).toBe(1);
  });
});

describe('selectionLines and keptLines', () => {
  /** A plan of a rewind limited to Contact, its acts as told. */
  const planOf = (acts: RewindSelectionPlan['acts']): RewindSelectionPlan => ({
    objects: ['Contact'],
    acts,
    left: [],
    needs: [],
    undoCannot: [],
  });
  const contacts = {
    objectApiName: 'Contact',
    picked: true,
    toDelete: 1_000,
    toGiveBack: 0,
    toBringBack: 0,
    toRecreate: 0,
  };

  it('says the relations that go with the contacts a rewind of contacts alone deletes, never as deleted again', () => {
    const lines = selectionLines(
      planOf([
        {
          objectApiName: 'AccountContactRelation',
          picked: false,
          toDelete: 1_000,
          withParent: 1_000,
          toGiveBack: 0,
          toBringBack: 0,
          toRecreate: 0,
        },
        contacts,
      ]),
    );

    expect(lines[0]).toBe(
      '  limited to Contact: the other objects are left as they are, but for the records said ' +
        'below, and what still differs in them is counted apart',
    );
    expect(lines).toContain(
      '  also deleted with them, outside the objects named: AccountContactRelation 1,000 — made ' +
        'since under the records it deletes, they go to the recycle bin with them, and an undo ' +
        'brings them back with them',
    );
    expect(lines.join('\n')).not.toContain('also deletes again');
  });

  it('says apart what it deletes again and what goes with what it deletes, of one object', () => {
    const lines = selectionLines(
      planOf([
        {
          objectApiName: 'Case',
          picked: false,
          toDelete: 5,
          withParent: 3,
          toGiveBack: 0,
          toBringBack: 0,
          toRecreate: 0,
        },
        contacts,
      ]),
    );

    expect(lines.find((line) => line.startsWith('  also deletes again'))).toContain('Case 2');
    expect(lines.find((line) => line.startsWith('  also deleted with them'))).toContain('Case 3');
  });

  it('says apart what it deletes on its own of an object not named, which Undo couldn’t bring back, never as deleted again', () => {
    const lines = selectionLines({
      ...planOf([
        {
          objectApiName: 'Opportunity',
          picked: false,
          toDelete: 3,
          withParent: 2,
          toGiveBack: 0,
          toBringBack: 0,
          toRecreate: 0,
        },
        contacts,
      ]),
      undoCannot: [{ objectApiName: 'Opportunity', count: 1, reason: 'deletedBeforeParent' }],
    });

    expect(lines.join('\n')).not.toContain('also deletes again');
    expect(lines).toContain(
      '  also deleted on their own, outside the objects named: Opportunity 1 — made since under ' +
        'the records it deletes, they point at a record it deletes after them, and Salesforce ' +
        "keeps them in the recycle bin for good once it is deleted: Undo couldn't bring them back",
    );
    expect(lines.find((line) => line.startsWith('  also deleted with them'))).toContain(
      'Opportunity 2',
    );
  });

  it('says an order of an object not named that goes with what it deletes is set back to Draft first, and comes back a draft', () => {
    const lines = selectionLines(
      planOf([
        {
          objectApiName: 'Order',
          picked: false,
          toDelete: 1,
          withParent: 1,
          toGiveBack: 0,
          toBringBack: 0,
          toRecreate: 0,
        },
        contacts,
      ]),
    );

    expect(lines).toContain(
      '  set back to Draft first: Order 1 — past Draft, an order keeps the record it goes ' +
        'with from its delete; an undo brings it back a draft',
    );
    expect(
      selectionLines(
        planOf([{ ...contacts, objectApiName: 'Case', picked: false, withParent: 1 }]),
      ).join('\n'),
    ).not.toContain('Draft');
  });

  it('leaves the other objects as they are, said so plainly, when it deletes nothing of them', () => {
    expect(selectionLines(planOf([contacts]))[0]).toBe(
      '  limited to Contact: the other objects are left as they are, and what still differs in ' +
        'them is counted apart',
    );
  });

  it('names a contact’s relation to its own account kept with the contact, in the words of why', () => {
    expect(
      keptLines({
        left: [{ objectApiName: 'AccountContactRelation', reason: 'contactKept', count: 2 }],
      }),
    ).toEqual([
      '  kept: 2 AccountContactRelation record(s) — the relation of a contact made since to its ' +
        'own account, which Salesforce deletes only with the contact, and this rewind leaves the ' +
        'contact: kept with it',
    ]);
  });
});
