import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** What happens between what the command showed and the run it then asks for: nothing. */
const meanwhile = vi.hoisted(() => ({ happens: undefined as (() => void) | undefined }));

// What the org runs as a masking writes its records: nothing.
vi.mock('../src/modules/forge/TargetAutomationReader.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/modules/forge/TargetAutomationReader.js')>()),
  TargetAutomationReader: class {
    read(_orgId: string, objects: readonly string[]) {
      meanwhile.happens?.();
      return Promise.resolve({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      });
    }
  },
}));

/** What happens once a masking looked for another of its org, before it notes that it begins. */
const looked = vi.hoisted(() => ({ then: undefined as (() => void) | undefined }));

vi.mock('../src/modules/dataops/maskingElsewhere.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../src/modules/dataops/maskingElsewhere.js')>();
  return {
    ...actual,
    maskingsElsewhere: (...asked: Parameters<typeof actual.maskingsElsewhere>) => {
      const found = actual.maskingsElsewhere(...asked);
      looked.then?.();
      return found;
    },
  };
});

// The org is reached through these three, and through nothing else.
vi.mock('./sfSession.js', () => ({ loadOrg: vi.fn() }));
vi.mock('../src/core/connection/AuthProvider.js', () => ({
  AuthProvider: class {
    validateConnection = validateConnection;
  },
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

const validateConnection = vi.hoisted(() => vi.fn());

import { loadOrg } from './sfSession.js';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { SlicedOrg, type SlicedRow } from '../src/test/slicedOrg.js';
import { BackupSetStore } from '../src/modules/dataops/slices/backupSet.js';
import { storageWrittenDirOf } from '../src/modules/forge/storageWritten.js';
import { fileConfigStore } from './fileConfigStore.js';
import { main } from './sandforge-dataops';

/*
 * The command line after a masking of whole objects that stopped short: the
 * lines that carry it on, mask again without it or give it up, against an org
 * that refuses a record, classifies a field and hides another in between.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** A contact of the org. */
function contact(n: number): SlicedRow {
  return {
    Id: `003${String(n).padStart(12, '0')}AAA`,
    FirstName: `First${n}`,
    LastName: `Last${n}`,
    Email: `person${n}@example.com`,
    Phone: '+33 1 00 00 00 00',
    Title: `Head nurse, ward ${n}`,
    CreatedDate: '2020-01-01T00:00:00.000Z',
  };
}

const REFUSED = contact(1).Id;

/** What `--json` prints. */
interface Printed {
  type?: string;
  refused?: { code: string; message: string };
  wouldBeRefused?: Array<string | { code: string; message: string }>;
  wouldBeRefusedCodes?: string[];
}

describe('sandforge-dataops after a masking that stopped', () => {
  let stdout: string;
  let stderr: string;
  let store: string;
  let org: SlicedOrg;
  let fields: string[];
  let classified: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    store = mkdtempSync(join(tmpdir(), 'sandforge-dataops-stopped-'));
    process.exitCode = undefined;
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
    vi.mocked(loadOrg).mockResolvedValue({
      alias: 'ORG',
      username: 'user@example.com',
      instanceUrl: 'https://org.example.com',
      accessToken: 'token',
    });
    validateConnection.mockResolvedValue({
      userId: '005000000000001AAA',
      username: 'user@example.com',
      displayName: 'User',
      orgId: '00D000000000001AAA',
      orgName: 'Example',
      orgType: 'Developer Edition',
      isSandbox: false,
    });
    const rows = [contact(1), contact(2), contact(3)];
    fields = Object.keys(rows[0]);
    classified = [];
    org = new SlicedOrg(rows, { fields });
    org.refuse.set(REFUSED, 'A contact of ward 1 is not changed.');
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.connection,
      tooling: {
        query: async () => ({
          done: true,
          records: classified.map((QualifiedApiName) => ({
            EntityDefinition: { QualifiedApiName: 'Contact' },
            QualifiedApiName,
            ComplianceGroup: 'PII',
          })),
        }),
      },
    } as never);
  });

  afterEach(() => {
    meanwhile.happens = undefined;
    looked.then = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(store, { recursive: true, force: true });
  });

  /** Run the line over the contacts with `more`, and the exit code it ended on. */
  const run = (...more: string[]): Promise<number | undefined> =>
    typed('--object', 'Contact', '--anonymize-everything', ...more);

  /** Run `anonymize` on the org with these flags alone, and the exit code it ended on. */
  async function typed(...flags: string[]): Promise<number | undefined> {
    stdout = '';
    stderr = '';
    process.exitCode = undefined;
    const line = ['anonymize', '--org', 'ORG', ...flags];
    try {
      await main(['node', 'sandforge-dataops.ts', ...line, '--store', store]);
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
    return typeof process.exitCode === 'number' ? process.exitCode : undefined;
  }

  /** What the store keeps of a run to resume. */
  const kept = (): string[] => {
    const config = fileConfigStore(join(store, 'snapshots.json'));
    return [
      ...config.getKeysByPrefix('anonymization:checkpoint:'),
      ...config.getKeysByPrefix('anonymization:writing'),
    ];
  };

  /** The run that stops: two contacts masked, the third refused by the org. */
  async function stopped(): Promise<void> {
    expect(await run('--yes')).toBe(3);
    expect(kept()).toHaveLength(1);
    org.refuse.clear();
  }

  /** The note another program of this machine leaves as its masking of the org begins. */
  function otherBegins(): void {
    mkdirSync(storageWrittenDirOf(), { recursive: true });
    const begun = {
      at: new Date().toISOString(),
      begunMB: 0,
      run: 'run-other',
      pid: process.ppid,
      host: hostname(),
      action: 'anonymize_execute',
      side: 'terminal',
    };
    appendFileSync(
      join(storageWrittenDirOf(), '00D000000000001.ndjson'),
      `${JSON.stringify(begun)}\n`,
    );
  }

  it('masks a number typed between the stop and the resume, keeps it, and its restore gives it back, both saying so', async () => {
    await stopped();
    const said = (): string => stdout + stderr;
    const typedIn = '+33 6 11 22 33 46';
    org.row(REFUSED)!.Phone = typedIn;
    const snapshots = fileConfigStore(join(store, 'snapshots.json'));
    const [snapshotId] = snapshots
      .getKeysByPrefix('backup:')
      .map((key) => key.slice('backup:'.length))
      .filter((id) => !id.includes(':'));

    expect((await run('--resume', '--dry-run')) ?? 0).toBe(0);
    expect(said()).toContain('of a record someone changed since the snapshot read it');
    expect(org.row(REFUSED)?.Phone).toBe(typedIn);

    expect((await run('--resume', '--yes')) ?? 0).toBe(0);
    expect(said()).toContain(`1 record(s) had changed since snapshot ${snapshotId} read them`);
    expect(said()).toContain('changed since the snapshot 1');
    expect(org.row(REFUSED)?.Phone).not.toBe(typedIn);

    expect((await typed('--restore', String(snapshotId), '--yes')) ?? 0).toBe(0);
    expect(org.row(REFUSED)).toMatchObject({ Phone: typedIn, Email: 'person1@example.com' });
    expect(org.row(contact(2).Id)).toMatchObject({ Phone: contact(2).Phone });
    expect(said()).toContain(
      '1 of them had changed between the snapshot and their masking, and hold the values they ' +
        'held last',
    );
    expect(said()).toContain('or, for 1 of them, those it held last');
  });

  it.each([
    ['--json', '--yes'],
    ['--json', '--yes', '--verify'],
  ])(
    'gives the code of the masking that lost, of two started together, where a script reads it: %s %s %s',
    async (...line) => {
      rmSync(storageWrittenDirOf(), { recursive: true, force: true });
      let looks = 0;
      // Past the look of the command, before its question, and that of its run.
      looked.then = () => {
        looks += 1;
        if (looks === 2) otherBegins();
      };
      try {
        expect(await run(...line)).toBe(1);
      } finally {
        rmSync(storageWrittenDirOf(), { recursive: true, force: true });
      }

      const answer = JSON.parse(stdout) as Printed;
      expect(looks).toBe(2);
      expect(answer.refused?.code).toBe('MASKING_UNDER_WAY');
      expect(answer.refused?.message).toContain('run run-other');
      expect(stderr).toMatch(/^refused \(MASKING_UNDER_WAY\): .*run run-other/m);
      expect(stderr.match(/run run-other/g)).toHaveLength(1);
      expect(org.journal.filter((call) => call.kind === 'update')).toHaveLength(0);
    },
  );

  it('says before a resume the fields personal in the org since, which it leaves, and masks them without --resume', async () => {
    await stopped();
    classified.push('Title');

    expect(await run('--resume', '--dry-run')).toBeUndefined();
    const left =
      'left as they are by a resume, personal in the org since that run began: Contact.Title. ' +
      'The same line without --resume masks them, on every record';
    expect(stdout + stderr).toContain(left);

    expect(await run('--resume', '--yes')).toBeUndefined();
    expect(stdout + stderr).toContain(left);
    expect(org.row(REFUSED)?.LastName).not.toBe('Last1');
    expect(org.row(REFUSED)?.Title).toBe('Head nurse, ward 1');

    // The line it names, played.
    expect(await run('--yes')).toBeUndefined();
    expect(org.rows.map((row) => String(row.Title)).join()).not.toContain('Head nurse');
    expect(kept()).toEqual([]);
  });

  it('says on the resume that writes the rules it masks with, those of the run that stopped, as its dry run does', async () => {
    await stopped();
    classified.push('Title');
    /** The rules the run or its dry run says it masks with. */
    const rules = (): string | undefined =>
      stdout.split('\n').find((line) => line.includes('anonymize everything:'));

    expect(await run('--resume', '--dry-run')).toBeUndefined();
    const dry = rules();
    expect(dry).toContain(
      '5 rule(s) drawn from the org, those of the run that stopped, kept with where it stopped',
    );
    // The run that stopped read the job titles for the people they name.
    expect(stdout).toMatch(/^ {4}Contact: .*\bTitle \(redact\)/m);
    expect(await run('--resume', '--yes')).toBeUndefined();
    expect(rules()).toBe(dry);

    // The line without --resume draws them from the org, and replaces them whole.
    stdout = '';
    expect(await run('--dry-run')).toBeUndefined();
    expect(rules()).toContain('5 rule(s) drawn from the org on Contact');
    expect(stdout).toMatch(/^ {4}Contact: .*\bTitle \(fake\)/m);
  });

  it('names at the end of a resume, in its answer and in its attestation, the fields personal since, which it left in clear', async () => {
    await stopped();
    classified.push('Title');
    const attestation = join(store, 'attestation.md');

    const line = ['--resume', '--yes', '--verify', '--out', attestation];
    expect(await run(...line, '--json')).toBeUndefined();

    expect(org.row(REFUSED)?.Title).toBe('Head nurse, ward 1');
    const answer = JSON.parse(stdout) as {
      posted: Array<{ type: string; payload: Record<string, unknown> }>;
      verification: { verdict: string; recognizedSince?: string[] };
    };
    const ended = answer.posted.find((m) => m.type === 'dataops:anonymize:response')?.payload;
    expect(ended?.recognizedSince).toEqual(['Contact.Title']);
    expect(ended?.message).toContain('Not masked, as a resume keeps to the rules its run began');
    expect(ended?.message).toContain('The same line without --resume masks them');
    expect(answer.verification).toMatchObject({
      verdict: 'clean',
      recognizedSince: ['Contact.Title'],
    });
    expect(stderr).toContain('  not masked: Contact.Title: personal in the org since');
    expect(stderr).toContain('No value left in the fields the run masked');
    const attested = readFileSync(attestation, 'utf8');
    expect(attested).toMatch(
      /those SandForge recognized as personal when the run began, on \S+\. /,
    );
    expect(attested).toContain('- Not masked: Contact.Title');

    // A run of its own masks it, and says no more of it.
    expect(await run('--yes', '--verify', '--out', attestation)).toBeUndefined();
    expect(readFileSync(attestation, 'utf8')).not.toContain('Not masked');
    expect(stdout).toContain('No value left: every record kept was read');
  });

  it('keeps with a set of slices the fields its resume left, for the verification asked of it later', async () => {
    const inSlices = ['--slices', '--max-records', '100', '--yes'];
    expect(await run(...inSlices)).toBe(3);
    org.refuse.clear();
    classified.push('Title');

    expect(await run('--resume', ...inSlices)).toBeUndefined();
    expect(stdout).toContain('Not masked, as a resume keeps to the rules its run began with');

    const [set] = new BackupSetStore(fileConfigStore(join(store, 'snapshots.json'))).list();
    expect(set).toMatchObject({ state: 'done', recognizedSince: ['Contact.Title'] });
    stdout = '';
    await main(
      ['node', 'sandforge-dataops.ts', 'verify', '--org', 'ORG', '--backup', set!.setId].concat([
        '--store',
        store,
      ]),
    );
    expect(stdout).toContain('  not masked: Contact.Title: personal in the org since');
  });

  it('refuses a resume, and its dry run, for a field the org hides since, naming the line that works', async () => {
    await stopped();
    fields.splice(fields.indexOf('Phone'), 1);

    expect(await run('--resume', '--dry-run', '--json')).toBe(1);
    const dry = JSON.parse(stdout) as Printed;
    expect(dry.wouldBeRefusedCodes).toEqual(['MASKING_FIELDS_UNSEEN']);
    expect(stderr).toContain('Contact.Phone');
    expect(await run('--resume', '--yes', '--json')).toBe(1);
    const real = JSON.parse(stdout) as Printed;
    expect(real.refused?.code).toBe('MASKING_FIELDS_UNSEEN');
    expect(real.refused?.message).toContain(
      'or mask every record again with the rules the org gives now (the same line without --resume)',
    );

    expect(await run('--yes')).toBeUndefined();
    expect(org.row(REFUSED)?.LastName).not.toBe('Last1');
    expect(kept()).toEqual([]);
  });

  it('gives up a run of whole objects with --abandon, asked first, and resumes nothing after', async () => {
    await stopped();

    // No terminal to answer: the question is asked, and nothing is given up.
    expect(await run('--abandon')).toBe(2);
    expect(stdout + stderr).toMatch(/Give up run \S+ of .+ on ORG, stopped at \S+\?/);
    expect(kept()).toHaveLength(1);

    expect(await run('--abandon', '--yes')).toBeUndefined();
    expect(stdout + stderr).toMatch(/Masking run \S+ on ORG, stopped at \S+, is given up/);
    expect(stdout + stderr).toMatch(
      /What it masked stays masked\. The same command with --restore \S+-snapshot puts its values back/,
    );
    expect(kept()).toEqual([]);

    expect(await run('--resume', '--yes', '--json')).toBe(1);
    expect((JSON.parse(stdout) as Printed).refused).toMatchObject({
      code: 'NOTHING_TO_RESUME',
      message: expect.stringMatching(/^There is nothing to resume: no run of this template/),
    });
    expect(await run('--abandon', '--yes')).toBe(1);
    expect(stdout + stderr).toContain('there is nothing to give up');
  });

  it('names the run that stopped when the line resumed is another than its own', async () => {
    await stopped();
    expect(await run('--where', "Id > '003'", '--resume', '--yes')).toBe(1);
    expect(stdout + stderr).toMatch(
      /There is nothing to resume for this object, filter and rules: run \S+ of this template, which stopped at \S+, was given others\./,
    );
    // Its own line carries it on.
    expect(await run('--resume', '--yes')).toBeUndefined();
    expect(kept()).toEqual([]);
  });

  it('says with --json the filter of a masking that stopped without the name it compares with, whole in what its resume is asked for alone', async () => {
    const filter = "LastName LIKE 'Last%'";
    expect(await run('--where', filter, '--yes')).toBe(3);

    for (const how of [['--dry-run'], ['--resume', '--dry-run'], ['--resume', '--yes']]) {
      await run('--where', filter, ...how, '--json');
      const resumes: unknown[] = [];
      const said = JSON.stringify(
        JSON.parse(stdout, (key, held: unknown) => {
          if (key !== 'resume') return held;
          resumes.push(held);
          return undefined;
        }),
      );

      expect(said).not.toContain('Last%');
      if (how.length > 1) continue;
      expect(said).toContain(`"where":"LastName LIKE '…'"`);
      expect(resumes).toEqual([{ objects: ['Contact'], where: filter }]);
    }
  });

  it('forgets a run whose snapshot was deleted once its resume is refused, never on a dry run', async () => {
    await stopped();
    const config = fileConfigStore(join(store, 'snapshots.json'));
    const [snapshot] = config.getKeysByPrefix('backup:').filter((key) => key.endsWith('-snapshot'));
    config.delete(snapshot);

    expect(await run('--resume', '--dry-run', '--json')).toBe(1);
    expect((JSON.parse(stdout) as Printed).wouldBeRefusedCodes).toEqual(['NOTHING_TO_RESUME']);
    expect(kept()).toHaveLength(1);
    expect(await run('--resume', '--yes', '--json')).toBe(1);
    expect((JSON.parse(stdout) as Printed).refused?.code).toBe('NOTHING_TO_RESUME');
    expect(stderr).toMatch(
      /Masking run \S+ is withdrawn: it waits no more, with nothing to give up/,
    );
    expect(kept()).toEqual([]);

    // Named after that, the store says it was withdrawn, and never that it keeps none.
    const runId = snapshot.slice('backup:'.length, -'-snapshot'.length);
    expect(await typed('--abandon', runId, '--yes')).toBe(1);
    expect(stderr).toMatch(
      new RegExp(
        `Masking run ${runId} was withdrawn on \\S+: no resume could carry it on, as the snapshot ` +
          'it reads back is no longer kept\\. There is nothing to give up\\.',
      ),
    );
    expect(stdout + stderr).not.toContain('This store keeps no masking run');
  });

  it('masks nothing with rules the org changed while the question waited, and masks with them once shown', async () => {
    org.refuse.clear();
    vi.useFakeTimers({ toFake: ['Date'] });
    // The question stood open for over an hour, and the org classified a field meanwhile.
    meanwhile.happens = () => {
      if (classified.length > 0) return;
      classified = ['Title'];
      vi.setSystemTime(Date.now() + 61 * 60_000);
    };

    expect(await run('--yes', '--json')).toBe(1);
    const said = JSON.parse(stdout) as { posted: Array<{ type: string; payload: unknown }> };
    expect(said.posted.at(-1)).toMatchObject({
      type: 'dataops:error',
      payload: { code: 'MASKING_RULES_CHANGED' },
    });
    expect(stderr).toMatch(/now masks Contact\.Title \(\w+\)\. Nothing was masked\./);
    expect(org.row(REFUSED)).toMatchObject({ LastName: 'Last1', Title: 'Head nurse, ward 1' });

    // The same line again lists them first.
    expect(await run('--yes')).toBeUndefined();
    expect(stdout + stderr).toMatch(/^ {4}Contact: .*\bTitle \(fake\)/m);
    expect(org.row(REFUSED)?.Title).not.toBe('Head nurse, ward 1');
  });
});
