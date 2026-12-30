import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transport } from 'jsforce/lib/transport';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  MaskingVerification,
  RunAndVerification,
  SlicePlan,
  SliceSetResult,
} from '@sandforge/shared';

const sf = vi.hoisted(() => ({ ran: [] as string[], module: {} as Record<string, unknown> }));
vi.mock('child_process', async () => {
  const { fakeSf } = await import('../src/test/wiredOrg.js');
  Object.assign(sf, fakeSf());
  return sf.module;
});

import { SlicedOrg, type SlicedOrgOptions, type SlicedRow } from '../src/test/slicedOrg.js';
import { WiredOrg, type WiredOrgOptions } from '../src/test/wiredOrg.js';
import { main } from './sandforge-dataops.js';

/*
 * What a masking in slices sends its org against what it says it sent, and
 * against the bound it was given: counted by the org, over the wire, from the
 * `sf` that loads it to the last read of the run.
 */

const idOf = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

function contactsOf(count: number, created = '2020-01-01T00:00:00.000Z'): SlicedRow[] {
  return Array.from({ length: count }, (_, i) => ({
    Id: idOf('003', i + 1),
    FirstName: `First${i + 1}`,
    LastName: `Last${i + 1}`,
    Email: `person${i + 1}@example.com`,
    Phone: '+33 1 00 00 00',
    MailingStreet: `${i + 1} rue Example`,
    MailingCity: 'Example City',
    MailingPostalCode: '75000',
    Birthdate: '1980-01-01',
    CreatedDate: created,
  }));
}

describe('what a masking in slices sends its org', () => {
  let store: string;
  let stdout: string;
  let stderr: string;

  beforeEach(() => {
    store = mkdtempSync(join(tmpdir(), 'sandforge-dataops-requests-'));
    process.exitCode = undefined;
    // What a duplicate rule writes is waited for: the waits, passed over.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.setTimerTickMode('nextTimerAsync');
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    process.exitCode = undefined;
    rmSync(store, { recursive: true, force: true });
  });

  function orgOf(
    count: number,
    options: WiredOrgOptions = {},
    contacts: SlicedOrgOptions = {},
  ): { org: WiredOrg; held: SlicedOrg } {
    const held = new SlicedOrg(contactsOf(count), contacts);
    const org = new WiredOrg([held], options);
    return { org, held };
  }

  /** What a line of the command came to: its exit code, its JSON, and what the org counted of it. */
  const run = (org: WiredOrg, ...more: string[]) =>
    line(org, '--max-records', '100', '--slices', ...more);
  async function line(org: WiredOrg, ...more: string[]) {
    stdout = '';
    stderr = '';
    process.exitCode = undefined;
    org.answerAll(Transport);
    const from = org.received.length;
    const loaded = sf.ran.length;
    await main([
      ...['node', 'sandforge-dataops.ts', 'anonymize', '--org', 'ORG', '--object', 'Contact'],
      ...['--template', 'tpl-gdpr-standard', '--store', store, '--json', ...more],
    ]);
    const said = JSON.parse(stdout) as {
      posted: Array<{ type: string; payload: Record<string, unknown> }>;
      refused?: { code: string; message: string };
      verification?: MaskingVerification;
    };
    const payload = (type: string) => said.posted.find((m) => m.type === type)?.payload ?? {};
    return {
      code: process.exitCode as number | undefined,
      counted: org.counted(from) + sf.ran.length - loaded,
      asked: org.received.slice(from),
      refused: said.refused,
      set: payload('dataops:anonymize:response').slices as SliceSetResult | undefined,
      plan: payload('dataops:anonymize:coverage:response').plan as SlicePlan | undefined,
      whole: payload('dataops:anonymize:coverage:response').wholeRun as
        | RunAndVerification
        | undefined,
      verification: said.verification,
    };
  }

  /** The same describe, or the same statement of what the org runs, sent more than once. */
  const askedTwice = (asked: WiredOrg['received']): string[] => {
    const setup = asked
      .filter(
        (r) =>
          /describe$|^\/tooling\/|^\/limits/.test(r.path) || / FROM \w+Rule\b/.test(r.what ?? ''),
      )
      .map((r) => `${r.path} ${r.what ?? ''}`);
    return setup.filter((each, i) => setup.indexOf(each) !== i);
  };

  /** What a run given no bound counted, but for the records tied to its own: one it is given leaves them last. */
  const masksOn = ({ counted, asked }: Awaited<ReturnType<typeof run>>): number =>
    counted -
    asked.filter(({ what }) =>
      /^SELECT COUNT.* FROM (Task|Event|Case|EmailMessage(Relation)?) /.test(what ?? ''),
    ).length;

  /** The records that still hold the values they had. */
  const inClear = (held: SlicedOrg): number =>
    held.rows.filter((row) => String(row.Email).startsWith('person')).length;

  it('says every request the org counted, from the moment it is loaded, and asks nothing twice', async () => {
    const { org, held } = orgOf(250, { duplicateRules: ['Contact'] });

    const { code, counted, set, asked } = await run(org, '--yes');

    expect(code).toBeUndefined();
    expect(set?.state).toBe('done');
    expect(inClear(held)).toBe(0);
    expect(set?.requestsSpent).toBe(counted);
    expect(askedTwice(asked)).toEqual([]);
  });

  /** An org that tracks the emails and phones of its contacts, and what its history of them holds. */
  const TRACKED: WiredOrgOptions = {
    rowsOf: {
      FieldDefinition: ['Email', 'Phone'].map((QualifiedApiName) => ({
        QualifiedApiName,
        IsFieldHistoryTracked: true,
      })),
      ContactHistory: Array.from({ length: 230 }, (_, i) => ({ Id: idOf('017', i + 1) })),
    },
    describes: {
      Contact: {
        childRelationships: [
          { childSObject: 'ContactHistory', field: 'ContactId', relationshipName: 'Histories' },
        ],
      },
      ContactHistory: { name: 'ContactHistory', deletable: true, fields: [] },
    },
  };

  it('asks once which fields the org tracks, and counts the history left to delete in its last check, whose number makes it', async () => {
    const whole = await run(orgOf(382, TRACKED).org, '--yes', '--purge-history');
    expect(whole.asked.filter((r) => r.method === 'DELETE').length).toBeGreaterThan(0);
    expect(askedTwice(whole.asked)).toEqual([]);

    let historyLeft = 0;
    for (let short = 1; short <= 6; short++) {
      rmSync(store, { recursive: true, force: true });
      const { org, held } = orgOf(382, TRACKED);
      const most = String(masksOn(whole) - short);
      const stopped = await run(org, '--yes', '--purge-history', '--max-requests', most);
      if (stopped.code === undefined) continue;
      expect(inClear(held)).toBe(0);
      const { requests } = stopped.set!.lastCheckLeft!;
      if (/history of 82 masked record\(s\) was not reached/.test(stderr)) {
        historyLeft++;
        expect(stderr).toContain(
          'The same line with --resume deletes the field history of 82 record(s) not reached, ' +
            `then makes it, in about ${requests} request(s)`,
        );
      }

      const { set, counted, code } = await run(
        org,
        ...['--yes', '--resume', '--max-requests', String(requests)],
      );

      expect({ short, state: set?.state, code }).toEqual({ short, state: 'done', code: undefined });
      expect(stderr).not.toContain('was not reached');
      expect(counted).toBeLessThanOrEqual(requests);
    }
    expect(historyLeft).toBeGreaterThan(0);
  });

  it('says in a dry run what the run then sends, within a few requests, what it reads before it writes among them', async () => {
    const { org } = orgOf(250, { duplicateRules: ['Contact'] });
    const { plan } = await run(org, '--dry-run');

    const { counted } = await run(org, '--yes');

    expect(plan!.requests).toBeGreaterThanOrEqual(counted);
    expect(plan!.requests - counted).toBeLessThanOrEqual(4);
    expect(plan!.requests).toBe(plan!.parts.snapshots + plan!.parts.updates + plan!.parts.reads);
  });

  it.each([
    ['150 records', 150, {}, []],
    ['2,000 records, a page whose end takes another', 2000, {}, []],
    ['2,300 records', 2300, {}, []],
    ['an object with a duplicate rule', 450, { duplicateRules: ['Contact'] }, []],
    ['the field history deleted', 382, TRACKED, ['--purge-history']],
  ] as Array<[string, number, WiredOrgOptions, string[]]>)(
    'says in a dry run what a run of whole objects then sends, within a few requests, its verification apart: %s',
    async (_which, records, options, flags) => {
      const { org, held } = orgOf(records, options);
      const said = (await line(org, '--dry-run', ...flags)).whole!;

      const { counted, code } = await line(org, '--yes', ...flags);

      expect(code).toBeUndefined();
      expect(inClear(held)).toBe(0);
      expect(said.requests).toBeGreaterThanOrEqual(counted);
      expect(said.requests - counted).toBeLessThanOrEqual(5);
      const verified = await line(orgOf(records, options).org, '--yes', '--verify', ...flags);
      expect(verified.verification).toBeDefined();
      const verify = verified.counted - counted;
      expect(said.verify! - verify).toBeGreaterThanOrEqual(0);
      expect(said.verify! - verify).toBeLessThanOrEqual(2);
    },
  );

  it('says of a run of whole objects what it takes where none holds a record, and nothing of one in slices or resumed', async () => {
    const none = await line(orgOf(0).org, '--dry-run');
    expect(none.whole).toEqual({ requests: expect.any(Number) as number, verify: 0 });
    expect((await line(orgOf(0).org, '--yes')).counted).toBeLessThanOrEqual(none.whole!.requests);

    expect(await run(orgOf(250).org, '--dry-run')).toMatchObject({ whole: undefined });
    expect(await line(orgOf(250).org, '--dry-run', '--resume')).toMatchObject({
      plan: undefined,
      whole: undefined,
    });
  });

  describe('of contacts created minutes before, as a refresh that loads them and then masks them leaves them', () => {
    /** 250 of them, in three slices: the last check goes through each. */
    const loaded = (count = 250): ReturnType<typeof orgOf> => {
      const made = orgOf(count);
      const at = new Date(Date.now() - 60_000).toISOString();
      for (const row of made.held.rows) row.CreatedDate = at;
      return made;
    };

    it('ends on the number its dry run says, its verification in what that gives it', async () => {
      const { org, held } = loaded();
      const { plan } = await run(org, '--dry-run');
      const both = plan!.requests + plan!.verify!;

      const { code, counted, set, verification } = await run(
        org,
        ...['--yes', '--verify', '--max-requests', String(both)],
      );

      expect({ code, state: set?.state }).toEqual({ code: undefined, state: 'done' });
      expect(verification).toMatchObject({ verdict: 'clean', totals: { verified: 250 } });
      expect(inClear(held)).toBe(0);
      expect(counted).toBeLessThanOrEqual(both);
      expect(plan!.requests - set!.requestsSpent).toBeLessThanOrEqual(4);
    });

    it('says, wherever its bound stops it past its last slice, the number a resume makes its last check in', async () => {
      const { plan } = await run(loaded().org, '--dry-run');
      let past = 0;
      for (let most = plan!.requests; most > 0; most--) {
        rmSync(store, { recursive: true, force: true });
        const { org, held } = loaded();
        // One the org refuses as it is masked: a resume sends it again before its check.
        held.refuse.set(idOf('003', 7), 'Ask the owner.');
        const stopped = await run(org, '--yes', '--max-requests', String(most));
        // The one refused, and a slice left once the bound stops it before its last.
        if (inClear(held) > 1) break;
        if (stopped.set!.lateNotCounted === undefined) continue;
        past++;
        const { requests } = stopped.set!.lastCheckLeft!;
        expect(stderr).toContain(`then makes it, in about ${requests} request(s)`);

        const dry = await run(org, '--dry-run', '--resume');
        const low = await run(
          org,
          ...['--yes', '--resume', '--max-requests', String(dry.plan!.firstSlice! - 1)],
        );
        expect(low.refused?.message).toContain(`: ${dry.plan!.firstSlice} are needed`);
        held.refuse.clear();
        const resumed = await run(
          org,
          ...['--yes', '--resume', '--max-requests', String(requests)],
        );

        expect({ most, state: resumed.set?.state, code: resumed.code }).toEqual({
          most,
          state: 'done',
          code: undefined,
        });
        expect(resumed.counted).toBeLessThanOrEqual(requests);
      }
      expect(past).toBeGreaterThan(2);
    });
  });

  it('says the number of the next line too when what came as it went takes its last check past its bound', async () => {
    /** An org where someone creates a contact in the first range, once the last slice was read. */
    const orgWritten = (): ReturnType<typeof orgOf> => {
      let updates = 0;
      const made = orgOf(
        250,
        {},
        {
          afterUpdate: () => {
            if (++updates !== 3) return;
            made.held.insert({
              ...contactsOf(1)[0]!,
              Id: '003000000000050AAB',
              CreatedDate: undefined,
            });
          },
        },
      );
      return made;
    };
    const whole = await run(orgWritten().org, '--yes');
    expect(whole.set).toMatchObject({ lateRecords: 1 });

    let cut = 0;
    // One request less at a time, until a slice is left: the check comes between
    // the slices and the counts of the records tied to those masked.
    for (let most = whole.counted - 1; most > 0; most--) {
      rmSync(store, { recursive: true, force: true });
      const { org, held } = orgWritten();
      const { set, counted } = await run(org, '--yes', '--max-requests', String(most));
      if (inClear(held) > 1) break;
      expect(counted).toBeLessThanOrEqual(most);
      if (set!.lateNotCounted === undefined) continue;
      cut++;
      expect({ most, left: set!.lastCheckLeft }).toEqual({
        most,
        left: { requests: expect.any(Number) },
      });
      expect(stderr).toContain(
        `The same line with --resume makes it, in about ${set!.lastCheckLeft!.requests} request(s)`,
      );
      expect(stderr).not.toContain('could not be read for Contact');
    }
    expect(cut).toBeGreaterThan(3);
  });

  it('holds --max-requests over all it sends, whatever it is, and a resume to its own', async () => {
    const whole = await run(orgOf(450, { duplicateRules: ['Contact'] }).org, '--yes');
    const { plan } = await run(orgOf(450, { duplicateRules: ['Contact'] }).org, '--dry-run');
    const least = plan!.firstSlice!;
    expect(least).toBeLessThan(whole.counted);

    for (let most = least; most <= whole.counted + 2; most += 2) {
      rmSync(store, { recursive: true, force: true });
      const { org, held } = orgOf(450, { duplicateRules: ['Contact'] });
      const bound = ['--yes', '--max-requests', String(most)];
      let ran = await run(org, ...bound);
      expect(inClear(held)).toBeLessThanOrEqual(350);
      for (let resumes = 0; ran.set?.state !== 'done'; resumes++) {
        expect(resumes).toBeLessThan(8);
        expect({ most, code: ran.code, counted: ran.set?.requestsSpent }).toEqual({
          most,
          code: 3,
          counted: ran.counted,
        });
        expect(ran.counted).toBeLessThanOrEqual(most);
        ran = await run(org, ...bound, '--resume');
      }
      expect(ran.counted).toBeLessThanOrEqual(most);
      expect(ran.set?.requestsSpent).toBe(ran.counted);
      expect(inClear(held)).toBe(0);
    }
  });

  it('refuses a bound that does not reach the first slice before it writes, with the number that does', async () => {
    const { org, held } = orgOf(250, { duplicateRules: ['Contact'] });
    const { plan } = await run(org, '--dry-run');
    const least = plan!.firstSlice!;

    for (const most of [1, 7, 8, 12, 20, least - 1]) {
      const { code, counted, refused, asked } = await run(
        org,
        ...['--yes', '--max-requests', String(most)],
      );
      expect({ most, code, refused: refused?.code }).toEqual({
        most,
        code: 1,
        refused: 'MAX_REQUESTS_TOO_LOW',
      });
      expect(counted).toBeLessThanOrEqual(most);
      expect(asked.filter((r) => r.method !== 'GET')).toEqual([]);
      expect(stderr).toContain(`--max-requests ${most} would not reach the end of its first slice`);
      const named = Number(/(\d+) are needed/.exec(refused!.message)![1]);
      expect(named).toBeGreaterThan(most);
    }
    expect(stderr).toContain(`: ${least} are needed`);
    expect(inClear(held)).toBe(250);

    // The way out it names: the same line, that number given.
    const { code, set } = await run(org, '--yes', '--max-requests', String(least));

    expect(code).toBe(3);
    expect(set?.requestsSpent).toBeLessThanOrEqual(least);
    expect(inClear(held)).toBe(150);
  });

  it('says in a dry run the least a bound may be, and that a lower one is refused, holding itself to none', async () => {
    const { org } = orgOf(250);

    const { code, counted, plan } = await run(org, '--dry-run', '--max-requests', '15');

    const least = plan!.firstSlice!;
    expect(code).toBe(1);
    expect(counted).toBeGreaterThan(15);
    expect(stderr).toContain(`--max-requests: at least ${least}, for what the run reads`);
    expect(stderr).toContain(
      'a run would be refused: --max-requests 15 would not reach the end of its first slice',
    );
    expect(stderr).toContain(`${least} are needed`);
    expect((await run(org, '--dry-run', '--max-requests', String(least))).code).toBeUndefined();
  });

  it('says of a resume what is left of its set, and holds it to a bound of its own', async () => {
    const { org, held } = orgOf(450);
    const { plan: whole } = await run(org, '--dry-run');
    await run(org, '--yes', '--max-requests', String(whole!.firstSlice!));
    expect(inClear(held)).toBe(350);

    const { plan, asked } = await run(org, '--dry-run', '--resume');
    expect(asked.filter((r) => r.method !== 'GET')).toEqual([]);
    expect(stderr).toContain(`requests: about ${plan!.requests} (`);
    const low = await run(
      org,
      '--yes',
      '--resume',
      '--max-requests',
      String(plan!.firstSlice! - 3),
    );
    expect(low.refused?.code).toBe('MAX_REQUESTS_TOO_LOW');
    expect(low.refused?.message).toContain('the next step of its set');
    expect(inClear(held)).toBe(350);

    const { counted, set } = await run(org, '--yes', '--resume');

    expect(set?.state).toBe('done');
    expect(plan!.requests).toBeGreaterThanOrEqual(counted);
    expect(plan!.requests - counted).toBeLessThanOrEqual(4);
  });

  it('says of a run whose slices all went through that its last check alone is left, the line that makes it and what that takes', async () => {
    const whole = await run(orgOf(382).org, '--yes');
    rmSync(store, { recursive: true, force: true });
    const { org, held } = orgOf(382);

    // Short of the whole by its two counts of what came meanwhile.
    const short = await run(org, '--yes', '--max-requests', String(masksOn(whole) - 2));

    expect(inClear(held)).toBe(0);
    expect(short.code).toBe(3);
    expect(short.set).toMatchObject({
      state: 'open',
      slicesLeft: false,
      lateNotCounted: ['Contact'],
    });
    const { requests } = short.set!.lastCheckLeft!;
    expect(stderr).toContain(
      'Every record the run counted is in a slice it went through. One check is left, of the ' +
        'records created while it went, which no slice holds',
    );
    expect(stderr).toContain(
      `The same line with --resume makes it, in about ${requests} request(s)`,
    );
    expect(stderr).not.toMatch(/slice\(s\) left|masks the rest|counts them again/);

    // Its dry run says no less.
    expect((await run(org, '--dry-run', '--resume')).plan?.firstSlice).toBe(requests);
    // The way it names, held to what it says that takes.
    const { set, counted, code } = await run(
      org,
      ...['--yes', '--resume', '--max-requests', String(requests)],
    );

    expect(set?.state).toBe('done');
    expect(set?.lastCheckLeft).toBeUndefined();
    expect(code).toBeUndefined();
    expect(counted).toBeLessThanOrEqual(requests);
  });

  /** Contacts all created since an hour before the masking began: a load just before it, or the like. */
  const orgJustLoaded = (count: number) => {
    const held = new SlicedOrg(contactsOf(count, new Date().toISOString()));
    return { org: new WiredOrg([held]), held };
  };
  it.each([
    ['none of them created lately', orgOf, 200],
    ['all of them created in the hour before it', orgJustLoaded, 200],
    ['none of them created lately, in more slices', orgOf, 450],
    ['all of them created in the hour before it, in more slices', orgJustLoaded, 450],
    ['all of them created in the hour before it, past a page of two thousand', orgJustLoaded, 2100],
  ])(
    'masks all it counted, its last check made, on the number each of its lines says: %s',
    async (_which, made, count) => {
      const { org, held } = made(count);
      const planned = (await run(org, '--dry-run')).plan!.requests;
      const ran = await run(org, ...['--yes', '--max-requests', String(planned)]);
      const { set, counted, code } = ran;
      expect(set).toMatchObject({ state: 'done', slicesLeft: false });
      expect(set).not.toHaveProperty('lateNotCounted');
      expect(code).toBeUndefined();
      expect(inClear(held)).toBe(0);
      expect(counted).toBeLessThanOrEqual(planned);

      // Stopped at each request of the last check, before it or in it: the line says what makes it.
      let stops = 0;
      for (let most = masksOn(ran) - 1; ; most--) {
        rmSync(store, { recursive: true, force: true });
        const again = made(count);
        const short = await run(again.org, '--yes', '--max-requests', String(most));
        if (short.set?.slicesLeft !== false) break;
        stops++;
        expect(short).toMatchObject({ code: 3, set: { lateNotCounted: ['Contact'] } });
        const { requests } = short.set.lastCheckLeft!;
        expect(stderr).toContain(
          `The same line with --resume makes it, in about ${requests} request(s)`,
        );
        const resumed = await run(
          again.org,
          ...['--yes', '--resume', '--max-requests', String(requests)],
        );
        expect(resumed.set).toMatchObject({ state: 'done' });
        expect(resumed.code).toBeUndefined();
        expect(resumed.counted).toBeLessThanOrEqual(requests);
      }
      expect(stops).toBeGreaterThan(1);
    },
  );

  /** A validation rule that names no field: a phone or an email may be what it wants otherwise. */
  const PHONES = { types: { Email: 'email', Phone: 'phone' } };
  /** That rule as the org lists it, its formula with it: what the run reads of it, in two queries. */
  const RULE = {
    Id: '03d000000000001AAA',
    ValidationName: 'Ask_The_Owner',
    NamespacePrefix: null,
    ErrorMessage: 'Ask the owner.',
    EntityDefinition: { QualifiedApiName: 'Contact' },
    Metadata: { errorConditionFormula: 'NOT(ISBLANK(Phone))' },
  };
  it.each([
    ['refused for another field', {}, {}],
    ['of an object with a duplicate rule', { duplicateRules: ['Contact'] }, {}],
    ['sent again with other phones and emails', {}, PHONES],
    ['sent again as the rule read wants', { rowsOf: { ValidationRule: [RULE] } }, PHONES],
  ])(
    'counts in its last check the records the org refused, which its resume sends again first: %s',
    async (_which, options, contacts) => {
      /** Five records of three slices, which the org refuses however they are written. */
      const orgRefusing = () => {
        const { org, held } = orgOf(382, options, contacts);
        for (const n of [3, 42, 120, 380, 381]) held.refuse.set(idOf('003', n), 'Ask the owner.');
        return { org, held };
      };
      const whole = await run(orgRefusing().org, '--yes');
      expect(whole.set?.lateNotCounted).toBeUndefined();

      for (let short = 1; short <= 2; short++) {
        rmSync(store, { recursive: true, force: true });
        const { org, held } = orgRefusing();
        const most = String(masksOn(whole) - short);
        const stopped = await run(org, '--yes', '--max-requests', most);
        expect(stopped).toMatchObject({ code: 3, set: { slicesLeft: false } });
        expect(inClear(held)).toBe(5);
        const { requests } = stopped.set!.lastCheckLeft!;
        expect(stderr).toContain(
          'Every record the run counted is in a slice it went through, 5 of them refused by the org.',
        );
        expect(stderr).toContain(
          'The same line with --resume sends the 5 record(s) refused again, then makes it, in about ' +
            `${requests} request(s)`,
        );
        // Its dry run says no less.
        expect((await run(org, '--dry-run', '--resume')).plan?.firstSlice).toBe(requests);

        const low = await run(
          org,
          ...['--yes', '--resume', '--max-requests', String(requests - 1)],
        );
        expect(low.refused?.code).toBe('MAX_REQUESTS_TOO_LOW');
        expect(low.refused?.message).toContain(`: ${requests} are needed`);
        const { set, counted, code } = await run(
          org,
          ...['--yes', '--resume', '--max-requests', String(requests)],
        );

        // The check is made: what is left is what the org refuses still.
        expect(set).toMatchObject({ state: 'open', slicesLeft: false });
        expect(set?.lateNotCounted).toBeUndefined();
        expect(set?.lastCheckLeft).toBeUndefined();
        expect(code).toBe(3);
        expect(counted).toBeLessThanOrEqual(requests);
        // Two of them for the records created lately, had there been any, checked first and last.
        expect(requests - counted).toBeLessThanOrEqual(4 + 2);
      }
    },
  );

  it('writes no phone and no email another way for a rule its bound does not let it read', async () => {
    const orgRuled = () => {
      const { org, held } = orgOf(250, { rowsOf: { ValidationRule: [RULE] } }, PHONES);
      held.refuse.set(idOf('003', 3), RULE.ErrorMessage);
      return org;
    };
    const firstSlice = (await run(orgRuled(), '--dry-run')).plan!.firstSlice!;
    const updates: number[] = [];
    for (let left = 1; left <= 5; left++) {
      rmSync(store, { recursive: true, force: true });
      const most = String(firstSlice + left);
      const { asked } = await run(orgRuled(), '--yes', '--max-requests', most);
      updates.push(asked.filter((sent) => sent.method === 'PATCH').length);
    }

    // The rules of the object, then the formula of the one met: two requests each.
    expect(updates).toEqual([1, 1, 1, 1, 2]);
  });

  /** A contact as wide as an org makes one: a read by Id takes it in two. */
  const WIDE: SlicedOrgOptions = {
    fields: [
      ...Object.keys(contactsOf(1)[0]!),
      ...Array.from({ length: 110 }, (_, i) => `Note_${i}__c`),
    ],
  };
  it.each([
    ['of contacts', {}, {}],
    ['of contacts whose history the org keeps', TRACKED, {}],
    ['of contacts read in two', {}, WIDE],
  ])(
    'says in a dry run about how many more requests --verify takes, and the run given both is verified whole: %s',
    async (_which, options, contacts) => {
      const { plan } = await run(orgOf(450, options, contacts).org, '--dry-run');
      const both = plan!.requests + plan!.verify!;
      expect(stderr).toContain(
        `--verify: about ${plan!.verify} more, which --max-requests holds too: ${both} for the ` +
          'run and its verification',
      );
      const { org, held } = orgOf(450, options, contacts);

      const { counted, verification } = await run(
        org,
        ...['--yes', '--verify', '--max-requests', String(both)],
      );

      expect(inClear(held)).toBe(0);
      expect(verification?.reads.stoppedAtBound).toBe(false);
      expect(verification?.totals).toMatchObject({ kept: 450, verified: 450, notRead: 0 });
      expect(counted).toBeLessThanOrEqual(both);
      expect(both - counted).toBeLessThanOrEqual(4);
      expect(stderr).not.toContain('may not hold it too');
    },
  );

  it('says before it masks that the bound may not hold --verify too, then what the verification lacked and the line that makes it', async () => {
    const whole = await run(orgOf(450).org, '--yes');
    const { verify } = whole.plan!;

    for (const left of [0, 1, 4]) {
      rmSync(store, { recursive: true, force: true });
      const { org, held } = orgOf(450);
      const most = whole.counted + left;
      const { code, counted, verification } = await run(
        org,
        ...['--yes', '--verify', '--max-requests', String(most)],
      );

      expect({ left, code }).toEqual({ left, code: 1 });
      expect(inClear(held)).toBe(0);
      expect(counted).toBeLessThanOrEqual(most);
      const warned = stderr.indexOf(`--max-requests ${most} may not hold it too`);
      expect(warned).toBeGreaterThan(-1);
      expect(warned).toBeLessThan(stderr.indexOf('masking…'));
      if (left === 0) expect(verification).toBeUndefined();
      else expect(verification?.totals.verified).toBe(100 * left);
      const said = stderr.trimEnd().split('\n').at(-1)!;
      expect(said).toContain(
        left === 0
          ? `--verify: not made, the run having sent the ${most} requests of --max-requests`
          : `--verify: stopped at ${left} request(s), what the run left of --max-requests ${most}`,
      );
      expect(said).toContain(`it takes about ${verify}. `);

      // The line it names, with requests of its own.
      const line = /dataops(?:\.ts)? (verify --org ORG .*?) (?:makes it|reads every record)/.exec(
        said,
      )![1]!;
      process.exitCode = undefined;
      org.answerAll(Transport);
      // Its words as a shell reads them back: a path of Windows is printed in quotes.
      const words = (line.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((word) =>
        word.replace(/^(["'])(.*)\1$/, '$2'),
      );
      await main(['node', 'sandforge-dataops.ts', ...words]);
      expect(process.exitCode).toBeUndefined();
    }
  });

  it('counts for a resume the verification of the whole set, the slices masked before among it', async () => {
    const { org } = orgOf(450);
    const { plan: whole } = await run(org, '--dry-run');
    await run(org, '--yes', '--max-requests', String(whole!.firstSlice!));

    const { plan } = await run(org, '--dry-run', '--resume');

    expect(plan!.requests).toBeLessThan(whole!.requests);
    expect(plan!.verify).toBe(whole!.verify);
  });
});
