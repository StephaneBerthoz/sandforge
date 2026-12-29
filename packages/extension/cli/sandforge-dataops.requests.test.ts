import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transport } from 'jsforce/lib/transport';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SlicePlan, SliceSetResult } from '@sandforge/shared';

const sf = vi.hoisted(() => ({ ran: [] as string[], module: {} as Record<string, unknown> }));
vi.mock('child_process', async () => {
  const { fakeSf } = await import('../src/test/wiredOrg.js');
  Object.assign(sf, fakeSf());
  return sf.module;
});

import { SlicedOrg, type SlicedRow } from '../src/test/slicedOrg.js';
import { WiredOrg, type WiredOrgOptions } from '../src/test/wiredOrg.js';
import { main } from './sandforge-dataops.js';

/*
 * What a masking in slices sends its org against what it says it sent, and
 * against the bound it was given: counted by the org, over the wire, from the
 * `sf` that loads it to the last read of the run.
 */

const idOf = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

function contactsOf(count: number): SlicedRow[] {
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
    CreatedDate: '2020-01-01T00:00:00.000Z',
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

  function orgOf(count: number, options: WiredOrgOptions = {}): { org: WiredOrg; held: SlicedOrg } {
    const held = new SlicedOrg(contactsOf(count));
    const org = new WiredOrg([held], options);
    return { org, held };
  }

  /** What a line of the command came to: its exit code, its JSON, and what the org counted of it. */
  async function run(org: WiredOrg, ...more: string[]) {
    stdout = '';
    stderr = '';
    process.exitCode = undefined;
    org.answerAll(Transport);
    const from = org.received.length;
    const loaded = sf.ran.length;
    await main([
      ...['node', 'sandforge-dataops.ts', 'anonymize', '--org', 'ORG', '--object', 'Contact'],
      ...['--template', 'tpl-gdpr-standard', '--max-records', '100', '--slices'],
      ...['--store', store, '--json', ...more],
    ]);
    const said = JSON.parse(stdout) as {
      posted: Array<{ type: string; payload: Record<string, unknown> }>;
      refused?: { code: string; message: string };
    };
    const payload = (type: string) => said.posted.find((m) => m.type === type)?.payload ?? {};
    return {
      code: process.exitCode as number | undefined,
      counted: org.counted(from) + sf.ran.length - loaded,
      asked: org.received.slice(from),
      refused: said.refused,
      set: payload('dataops:anonymize:response').slices as SliceSetResult | undefined,
      plan: payload('dataops:anonymize:coverage:response').plan as SlicePlan | undefined,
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

  it('says in a dry run what the run then sends, within a few requests, what it reads before it writes among them', async () => {
    const { org } = orgOf(250, { duplicateRules: ['Contact'] });
    const { plan } = await run(org, '--dry-run');

    const { counted } = await run(org, '--yes');

    expect(plan!.requests).toBeGreaterThanOrEqual(counted);
    expect(plan!.requests - counted).toBeLessThanOrEqual(4);
    expect(plan!.requests).toBe(plan!.parts.snapshots + plan!.parts.updates + plan!.parts.reads);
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
    const short = await run(org, '--yes', '--max-requests', String(whole.counted - 2));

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
});
