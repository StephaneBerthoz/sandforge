import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transport } from 'jsforce/lib/transport';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TIED_PAST_BOUND, type MaskingVerification, type SliceSetResult } from '@sandforge/shared';

/** The two orgs of a clone, by the aliases a test loads them with. */
const ORGS = vi.hoisted(() => ({
  SRC: { instanceUrl: 'https://source.my.salesforce.com', orgId: '00D000000000009AAA' },
}));
const sf = vi.hoisted(() => ({ ran: [] as string[], module: {} as Record<string, unknown> }));
vi.mock('child_process', async () => {
  const { fakeSf } = await import('../src/test/wiredOrg.js');
  Object.assign(sf, fakeSf(ORGS));
  return sf.module;
});

import { cloneRan } from '../src/modules/audit/orgInventory.fixtures.js';
import { SlicedOrg, type SlicedRow } from '../src/test/slicedOrg.js';
import { answerTogether, WiredOrg } from '../src/test/wiredOrg.js';
import { boundTooLowToRead, CloneVerifyRequests, LEAST_TO_READ } from './readBound.js';
import { main as audit } from './sandforge-audit.js';
import { main as clone } from './sandforge-clone.js';
import { main as dataops } from './sandforge-dataops.js';

/*
 * What the commands that read under a bound of requests send, against what
 * they say they sent and the bound they were given: counted by the orgs, over
 * the wire, from the `sf` that loads each to the last read.
 */

const TARGET = '00D000000000001AAA';
const idOf = (prefix: string, n: number, of = 'AAA'): string =>
  `${prefix}${String(n).padStart(12, '0')}${of}`;

function contactsOf(count: number, of = 'AAA'): SlicedRow[] {
  return Array.from({ length: count }, (_, i) => ({
    Id: idOf('003', i + 1, of),
    FirstName: `First${i + 1}`,
    LastName: `Last${i + 1}`,
    Email: `person${i + 1}@example.com`,
    Phone: '+33 1 00 00 00',
    MailingStreet: `${i + 1} rue Example`,
    MailingCity: 'Example City',
    MailingPostalCode: '75000',
    Birthdate: '1980-01-01',
    CreatedDate: '2020-01-01T00:00:00.000Z',
    LastModifiedDate: '2020-01-01T00:00:00.000Z',
    LastModifiedById: idOf('005', 1),
    CreatedById: idOf('005', 1),
  }));
}

/** The plan a dry run answers, wherever it is: the requests of the run, and those of its verification. */
function planIn(answer: unknown): { requests: number; verify: number } | undefined {
  if (typeof answer !== 'object' || answer === null) return undefined;
  const { requests, verify } = answer as Record<string, unknown>;
  if (typeof requests === 'number' && typeof verify === 'number') return { requests, verify };
  for (const each of Object.values(answer)) {
    const plan = planIn(each);
    if (plan) return plan;
  }
  return undefined;
}

/** Thrown in place of `process.exit`, which would end the test's process. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${String(code)}`);
  }
}

describe('what a command that reads under a bound sends', () => {
  let dir: string;
  let stdout: string;
  let stderr: string;
  const journal = process.env.SANDFORGE_JOURNAL_DIR;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-read-bound-'));
    process.env.SANDFORGE_JOURNAL_DIR = join(dir, 'journal');
    process.exitCode = undefined;
    // The waits of a command, passed over.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.setTimerTickMode('nextTimerAsync');
    const heard = (hear: (text: string) => void) => (chunk: string | Uint8Array) => {
      hear(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, 'write').mockImplementation(heard((text) => (stdout += text)));
    vi.spyOn(process.stderr, 'write').mockImplementation(heard((text) => (stderr += text)));
    vi.spyOn(console, 'log').mockImplementation((line: string) => (stdout += `${line}\n`));
    vi.spyOn(console, 'error').mockImplementation((line: string) => (stderr += `${line}\n`));
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Exited(code);
    }) as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    process.exitCode = undefined;
    if (journal === undefined) delete process.env.SANDFORGE_JOURNAL_DIR;
    else process.env.SANDFORGE_JOURNAL_DIR = journal;
    rmSync(dir, { recursive: true, force: true });
  });

  /** What a command came to: its exit code, what it printed, and what `orgs` counted of it. */
  async function run(orgs: readonly WiredOrg[], command: () => Promise<void>) {
    stdout = '';
    stderr = '';
    process.exitCode = undefined;
    answerTogether(Transport, orgs);
    const from = orgs.map((org) => org.received.length);
    const loaded = sf.ran.length;
    let code: number | undefined;
    try {
      await command();
      code = process.exitCode as number | undefined;
    } catch (err: unknown) {
      if (!(err instanceof Exited)) throw err;
      code = err.code;
    }
    return {
      code,
      counted: orgs.reduce((sum, org, i) => sum + org.counted(from[i]), 0) + sf.ran.length - loaded,
      stdout,
      stderr,
    };
  }

  const masking = (org: WiredOrg, ...more: string[]) =>
    run([org], () =>
      dataops([
        ...['node', 'sandforge-dataops.ts', 'anonymize', '--org', 'ORG', '--object', 'Contact'],
        ...['--template', 'tpl-gdpr-standard', '--max-records', '100', '--slices'],
        ...['--store', join(dir, 'store'), '--yes', '--json', ...more],
      ]),
    );

  describe('dataops verify', () => {
    /** A masking in slices of `count` contacts, and a verification of it with `more`. */
    async function masked(count: number) {
      const org = new WiredOrg([new SlicedOrg(contactsOf(count))]);
      const ran = await masking(org);
      const { posted } = JSON.parse(ran.stdout) as {
        posted: Array<{ type: string; payload: { slices?: SliceSetResult } }>;
      };
      const set = posted.find((m) => m.type === 'dataops:anonymize:response')!.payload.slices!;
      return async (...more: string[]) => {
        const verified = await run([org], () =>
          dataops([
            ...['node', 'sandforge-dataops.ts', 'verify', '--org', 'ORG', '--backup', set.setId],
            ...['--store', join(dir, 'store'), '--json', ...more],
          ]),
        );
        const said = verified.stdout === '' ? undefined : JSON.parse(verified.stdout);
        return {
          ...verified,
          reads: (said as { verification?: MaskingVerification })?.verification,
        };
      };
    }

    it('says every request the org counted, the org loaded among them', async () => {
      const verify = await masked(450);

      const { code, counted, reads } = await verify();

      expect(code).toBeUndefined();
      expect(reads!.verdict).toBe('clean');
      expect(reads!.reads).toMatchObject({ requests: counted, stoppedAtBound: false });
    });

    it('sends no more than --max-requests, whatever it is, and says what it did not read', async () => {
      const verify = await masked(450);
      const whole = (await verify()).counted;

      for (let most = LEAST_TO_READ; most <= whole; most++) {
        const { counted, reads } = await verify('--max-requests', String(most));

        expect(counted).toBeLessThanOrEqual(most);
        expect(reads!.reads.requests).toBe(counted);
        expect(reads!.reads.stoppedAtBound).toBe(most < whole);
        expect(reads!.totals.verified + reads!.totals.notRead).toBe(450);
        // The records masked first: a bound that holds them all cuts the reads of those tied to them.
        const { notRead } = reads!.totals;
        expect(reads!.verdict).toBe(notRead > 0 ? 'incomplete' : 'clean');
        const cut = reads!.tied!.some(({ unread }) => unread === TIED_PAST_BOUND);
        expect(cut || notRead > 0).toBe(most < whole);
      }
    });

    it('refuses a bound connecting may take whole before the org is asked, with one that reads', async () => {
      const verify = await masked(100);

      const { code, counted, stderr } = await verify('--max-requests', '7');

      expect({ code, counted }).toEqual({ code: 2, counted: 0 });
      expect(stderr).toContain('--max-requests 7 leaves nothing to read');
      expect(stderr).toContain('Give 8 or more');
      expect((await verify('--max-requests', '8')).reads!.totals.verified).toBeGreaterThan(0);
    });
  });

  it.each([
    ['in slices', 1],
    ['in slices', 101],
    ['in slices', 450],
    ['whole', 1],
    ['whole', 450],
  ])(
    'says of a masking %s of %i contact(s), by its dry run, no fewer requests than it sends, nor than its --verify does',
    async (how, count) => {
      const ran = async (...more: string[]) => {
        rmSync(join(dir, 'store'), { recursive: true, force: true });
        return run([new WiredOrg([new SlicedOrg(contactsOf(count))])], () =>
          dataops([
            ...['node', 'sandforge-dataops.ts', 'anonymize', '--org', 'ORG', '--object', 'Contact'],
            ...['--template', 'tpl-gdpr-standard', '--store', join(dir, 'store'), '--json'],
            ...(how === 'whole' ? ['--max-records', '2000'] : ['--slices', '--max-records', '100']),
            ...more,
          ]),
        );
      };
      const dry = await ran('--dry-run');
      // The plan of the run: its requests, and those of its verification.
      const { requests, verify } = planIn(JSON.parse(dry.stdout))!;

      const alone = await ran('--yes');
      const verified = await ran('--yes', '--verify');

      expect([alone.code, verified.code]).toEqual([undefined, undefined]);
      expect(requests).toBeGreaterThanOrEqual(alone.counted);
      expect(requests + verify).toBeGreaterThanOrEqual(verified.counted);
      // Above what is sent by little: a bound given as it says it is no guess.
      expect(requests - alone.counted).toBeLessThanOrEqual(3);
      expect(requests + verify - verified.counted).toBeLessThanOrEqual(5);
    },
  );

  it('holds a masking and its --verify to one --max-requests, and says a verification it left no room for', async () => {
    const contacts = () => new WiredOrg([new SlicedOrg(contactsOf(450))]);
    const alone = await masking(contacts());
    rmSync(join(dir, 'store'), { recursive: true });
    const both = await masking(contacts(), '--verify');
    expect(both.code).toBeUndefined();
    expect(both.counted).toBeGreaterThan(alone.counted);

    let notMade = 0;
    for (let most = alone.counted; most <= both.counted; most++) {
      rmSync(join(dir, 'store'), { recursive: true });
      const { code, counted, stdout, stderr } = await masking(
        contacts(),
        ...['--verify', '--max-requests', String(most)],
      );
      expect(counted).toBeLessThanOrEqual(most);
      const { verification } = JSON.parse(stdout) as { verification?: MaskingVerification };
      expect(code).toBe(verification?.verdict === 'clean' ? undefined : 1);
      if (most === both.counted) expect(verification!.verdict).toBe('clean');
      if (verification) continue;
      notMade += 1;
      expect(stderr).toContain(`--verify: not made, the run having sent the ${most} requests`);
      expect(stderr).toMatch(/verify --org ORG --backup \S+ --store \S+ makes it/);
    }
    expect(notMade).toBeGreaterThan(0);
    expect(notMade).toBeLessThan(5);
  });

  describe('clone --verify --values', () => {
    const COUNT = 450;

    /** The summary of a clone of `COUNT` contacts that anonymized their email, and the orgs it read and wrote. */
    function cloned() {
      const source = new WiredOrg([new SlicedOrg(contactsOf(COUNT, 'SRC'))], {
        address: ORGS.SRC,
      });
      const copies = contactsOf(COUNT).map((row, i) => ({
        ...row,
        Email: `x${i}@example.invalid`,
        LastModifiedDate: '2026-10-01T10:00:02.000Z',
        CreatedDate: '2026-10-01T10:00:02.000Z',
      }));
      const target = new WiredOrg([new SlicedOrg(copies)]);
      const sourceIds = contactsOf(COUNT, 'SRC').map(({ Id }) => Id);
      const summary = join(dir, 'summary.json');
      writeFileSync(
        summary,
        JSON.stringify({
          tool: 'sandforge-clone',
          version: 1,
          source: 'SRC',
          target: 'TGT',
          targetOrgId: TARGET,
          record: sourceIds[0],
          dryRun: false,
          anonymize: true,
          anonymizedFields: { Contact: ['Email'] },
          result: {
            remapTable: Object.fromEntries(sourceIds.map((id, i) => [id, copies[i]!.Id])),
            existingSourceIds: [],
            updatedSourceIds: [],
            createdByObject: [{ objectApiName: 'Contact', sourceIds }],
            writtenBetween: { first: '2026-10-01T10:00:00.000Z', last: '2026-10-01T10:00:05.000Z' },
            anonymizedAsWritten: [],
          },
          elapsedMs: 9_000,
          finishedAt: '2026-10-01T10:00:06.000Z',
        }),
      );
      return async (...more: string[]) => {
        const verified = await run([source, target], () =>
          clone([
            ...['node', 'sandforge-clone.ts', '--verify', summary, '--target', 'TGT', '--values'],
            ...['--json', ...more],
          ]),
        );
        const said = verified.stdout === '' ? {} : JSON.parse(verified.stdout);
        return {
          ...verified,
          said: said as {
            masking?: MaskingVerification;
            requests?: number;
            refused?: { code: string; message: string };
          },
        };
      };
    }

    it('says every request both orgs counted, the records verified and the orgs loaded among them', async () => {
      const verify = cloned();

      const { counted, said, stderr } = await verify();

      expect(said.masking!.verdict).toBe('clean');
      expect(said.masking!.totals.verified).toBe(COUNT);
      expect(said.requests).toBe(counted);
      expect(stderr).toContain(`in all: ${counted} request(s) to both orgs`);
      // Without a bound, the values are counted on their own.
      expect(said.masking!.reads.requests).toBeLessThan(counted);
    });

    it('holds all of them to --max-requests, and refuses one that reaches no value with the number that does', async () => {
      const verify = cloned();
      const whole = (await verify()).counted;

      const low = await verify('--max-requests', '20');
      expect(low.code).toBe(1);
      expect(low.counted).toBeLessThanOrEqual(20);
      expect(low.said.refused!.code).toBe('MAX_REQUESTS_TOO_LOW');
      const least = Number(/Give (\d+) or more/.exec(low.said.refused!.message)![1]);
      const hopeless = await verify('--max-requests', '15');
      expect({ code: hopeless.code, counted: hopeless.counted }).toEqual({ code: 1, counted: 0 });
      expect(hopeless.said.refused!.message).toContain('Give 16 or more');

      expect(least).toBeLessThan(whole);
      for (let most = least; most <= whole + 1; most++) {
        const { counted, said } = await verify('--max-requests', String(most));

        expect(counted).toBeLessThanOrEqual(most);
        expect(said.masking!.reads).toMatchObject({ requests: counted, maxRequests: most });
        expect(said.requests).toBe(counted);
        expect(said.masking!.totals.verified).toBeGreaterThan(0);
        expect(said.masking!.totals.verified + said.masking!.totals.notRead).toBe(COUNT);
        expect(said.masking!.verdict).toBe(
          said.masking!.reads.stoppedAtBound ? 'incomplete' : 'clean',
        );
      }
    });
  });

  it('says every request the org counted of audit --left --recount, and sends no more than its bound', async () => {
    const org = new WiredOrg([new SlicedOrg(contactsOf(900))]);
    await cloneRan(
      join(dir, 'journal'),
      'clone-1',
      TARGET,
      contactsOf(900).map(({ Id }) => ['Contact', Id] as const),
    );
    const recount = (...more: string[]) =>
      run([org], () =>
        audit([
          ...['node', 'sandforge-audit.ts', '--org', 'ORG', '--left', '--recount', '--json'],
          ...more,
        ]),
      );
    const recountOf = (out: string) =>
      (JSON.parse(out) as { recount: { requests: number; stoppedByBudget?: true } }).recount;

    const whole = await recount();
    expect(recountOf(whole.stdout)).toMatchObject({ requests: whole.counted });
    expect(whole.stderr).toContain(`about ${whole.counted} request(s), read only`);

    for (let most = LEAST_TO_READ; most < whole.counted; most++) {
      const { counted, stdout } = await recount('--max-requests', String(most));
      expect(counted).toBe(most);
      expect(recountOf(stdout)).toMatchObject({ requests: most, stoppedByBudget: true });
    }
  });
});

describe('the bound of a command that reads', () => {
  it('is refused when connecting to the org may take it whole, and never when there is none', () => {
    expect(boundTooLowToRead(undefined)).toBeUndefined();
    expect(boundTooLowToRead(LEAST_TO_READ)).toBeUndefined();
    expect(boundTooLowToRead(1)).toBe(
      '--max-requests 1 leaves nothing to read: connecting to the org is counted in it. ' +
        'Give 8 or more, or leave it out.',
    );
  });

  it('holds two orgs only when it is given, and says what both were sent when it is not', () => {
    const records = [{ objectApiName: 'Contact', ids: contactsOf(450).map(({ Id }) => Id) }];

    const unbound = new CloneVerifyRequests(undefined);
    expect(unbound.tooLow(records)).toBeUndefined();
    expect(unbound.ofTheValues().alreadySent).toBeUndefined();
    expect(unbound.inAll()).toContain('in all: 0 request(s) to both orgs');

    const bound = new CloneVerifyRequests(17);
    expect(bound.tooLow()).toBeUndefined();
    expect(bound.tooLow(records)).toMatchObject({ code: 'MAX_REQUESTS_TOO_LOW' });
    expect(bound.ofTheValues().alreadySent).toBe(0);
    expect(bound.inAll()).toBeUndefined();
  });
});
