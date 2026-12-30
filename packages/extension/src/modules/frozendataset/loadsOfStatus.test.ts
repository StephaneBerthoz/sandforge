import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadsOfStatus, sinceVerified } from './loadsOfStatus.js';
import { SasPathGuard } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';

const guard = new SasPathGuard(path.join(os.tmpdir(), 'no-repository-here'));
const dirs: string[] = [];

function makeSas(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-loads-of-status-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const FIRST = '2026-09-24T10:00:00.000Z';
const FIRST_ENDED = '2026-09-24T10:02:00.000Z';
const VERIFIED = '2026-09-24T10:02:30.000Z';
const REMOVED = '2026-09-24T10:30:00.000Z';
const KILLED = '2026-09-24T11:00:00.000Z';
const STOPPED = '2026-09-24T11:05:00.000Z';
const ACCOUNT = '001XX00000AbCdEAAA';
const OTHER_ACCOUNT = '001XX00000KlMnOAAA';
/** A process that is not running: the window whose load was killed. */
const GONE = 2_147_483_646;

const storeOf = (dir: string, orgId: string, now: string) =>
  new SasReferenceIdMappingStore(dir, { guard, orgId, now: () => new Date(now) });

/** A load of one account into `orgId` that ended, and wrote its mapping. */
async function loaded(dir: string, orgId: string): Promise<void> {
  await storeOf(dir, orgId, FIRST_ENDED).persist(new Map([['Account-1', ACCOUNT]]), {
    created: [{ objectApiName: 'Account', referenceIds: ['Account-1'] }],
    startedAt: new Date(FIRST),
    earlier: { settled: [] },
  });
}

/** A removal of that load that took its account. */
async function removed(dir: string, orgId: string): Promise<void> {
  await storeOf(dir, orgId, REMOVED).recordRemoval(FIRST_ENDED, {
    gone: [ACCOUNT],
    stamps: {},
    mark: { removedAt: REMOVED, deleted: 1, alreadyGone: 0, kept: 0, refused: 0 },
  });
}

/** The journal of a load into `orgId` whose window was killed, as `lines` left it. */
function killed(dir: string, orgId: string, lines: readonly unknown[], head = {}): void {
  fs.writeFileSync(
    path.join(dir, `referenceid-mapping.${orgId}.load-${Date.parse(KILLED)}.ndjson`),
    [{ journal: { startedAt: KILLED, pid: GONE, ...head } }, ...lines]
      .map((line) => `${JSON.stringify(line)}\n`)
      .join(''),
  );
}

const ACCOUNT_CREATED = {
  at: '2026-09-24T11:00:05.000Z',
  object: 'Account',
  created: [['Account-2', '001XX00000FgHiJAAA']],
};
const CONTACTS_SENT = { at: '2026-09-24T11:00:06.000Z', object: 'Contact', sending: 150 };

describe('loadsOfStatus', () => {
  it('names each org a load stopped in before its end, and the call it was killed during', async () => {
    const dir = makeSas();
    await loaded(dir, 'org-done');
    await loaded(dir, 'org-cut');
    await removed(dir, 'org-cut');
    killed(dir, 'org-cut', [ACCOUNT_CREATED, CONTACTS_SENT]);

    const { loadsCutShort, loadRecords, since } = await loadsOfStatus(dir, guard, 200);

    expect(loadsCutShort).toEqual([
      {
        orgId: 'org-cut',
        startedAt: KILLED,
        // The load as its card names it.
        loadedAt: loadRecords.find((load) => load.orgId === 'org-cut')?.loadedAt,
        call: { objectApiName: 'Contact', rows: 150 },
      },
    ]);
    expect(loadsCutShort[0]?.loadedAt).toEqual(expect.any(String));
    // The verdict kept of that org is of the load removed since, whatever was
    // loaded after it; the other org's still holds.
    expect(since('org-cut', VERIFIED)).toEqual({ loadRemovedAt: REMOVED });
    expect(since('org-done', VERIFIED)).toEqual({});
    expect(since('org-unknown', VERIFIED)).toEqual({});
  });

  it('names one killed between two calls, and one killed before it named a record', async () => {
    const dir = makeSas();
    killed(dir, 'org-between', [ACCOUNT_CREATED]);
    killed(dir, 'org-first-call', [CONTACTS_SENT]);
    killed(dir, 'org-nothing-sent', []);

    const { loadsCutShort, loadRecords } = await loadsOfStatus(dir, guard, 200);

    expect(loadsCutShort).toEqual([
      { orgId: 'org-between', startedAt: KILLED, loadedAt: ACCOUNT_CREATED.at },
      {
        orgId: 'org-first-call',
        startedAt: KILLED,
        loadedAt: CONTACTS_SENT.at,
        call: { objectApiName: 'Contact', rows: 150 },
      },
    ]);
    // The card of the second is what takes its call back: nothing said how.
    expect(loadRecords.map((load) => [load.orgId, load.loadedAt, load.created.length])).toEqual([
      ['org-between', ACCOUNT_CREATED.at, 1],
      ['org-first-call', CONTACTS_SENT.at, 0],
    ]);
  });

  it('shows, beside the load a removal takes next, the one a call is all that is left of', async () => {
    const dir = makeSas();
    await loaded(dir, 'org-cut');
    killed(dir, 'org-cut', [
      { clock: { at: KILLED, ahead: 0 } },
      { ...CONTACTS_SENT, object: 'Case' },
    ]);

    const { loadRecords } = await loadsOfStatus(dir, guard, 200);

    expect(loadRecords).toEqual([
      expect.objectContaining({
        loadedAt: FIRST_ENDED,
        created: [{ objectApiName: 'Account', count: 1 }],
      }),
      expect.objectContaining({
        loadedAt: CONTACTS_SENT.at,
        created: [],
        forItsCall: true,
        inFlightCall: { objectApiName: 'Case', rows: 150, at: CONTACTS_SENT.at, datable: true },
      }),
    ]);
    expect(loadRecords[0]).not.toHaveProperty('forItsCall');
  });

  it('says its own journal stopped the load, when what is told of the runs says so', async () => {
    const dir = makeSas();
    killed(dir, 'org-full', [ACCOUNT_CREATED]);
    killed(dir, 'org-closed', [ACCOUNT_CREATED]);
    const asked: string[][] = [];

    const { loadsCutShort } = await loadsOfStatus(dir, guard, 200, {
      load: (orgId, startedAt) => {
        asked.push([orgId, startedAt]);
        return orgId === 'org-full';
      },
    });

    expect(loadsCutShort.map(({ orgId, stoppedByFile }) => [orgId, stoppedByFile]).sort()).toEqual([
      ['org-closed', undefined],
      ['org-full', true],
    ]);
    expect(asked.sort()).toEqual([
      ['org-closed', KILLED],
      ['org-full', KILLED],
    ]);
  });

  it('tells the loads a key holds of the orgs its reader knows them by', async () => {
    const dir = makeSas();
    await loaded(dir, 'org-now');
    killed(dir, 'org-now', [ACCOUNT_CREATED]);
    await loaded(dir, 'org-before');
    const asked: string[] = [];

    const { loadRecords, loadsCutShort, since } = await loadsOfStatus(
      dir,
      guard,
      200,
      { load: (orgId) => (asked.push(orgId), false) },
      (key) => (key === 'org-now' ? [{ orgId: 'org-registered', alsoIn: [] }] : []),
    );

    expect(loadRecords.map((load) => load.orgId)).toEqual(['org-registered']);
    expect(loadsCutShort.map((load) => load.orgId)).toEqual(['org-registered']);
    expect(asked).toEqual(['org-registered']);
    expect(since('org-registered', FIRST_ENDED)).toEqual({ loadedSince: KILLED });
  });

  it('tells the loads two keys hold of one org as those of one', async () => {
    const dir = makeSas();
    const organizationId = '00D000000000002AAA';
    const load = async (orgId: string, id: string, minute: string): Promise<void> => {
      const now = new Date(`2026-09-24T1${minute}:00.000Z`);
      const store = { guard, orgId, organizationId, now: () => now };
      await new SasReferenceIdMappingStore(dir, store).persist(new Map([['Account-1', id]]), {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-1'] }],
        startedAt: now,
        earlier: { settled: [] },
      });
    };
    await load('org-registered', ACCOUNT, '0:00');
    await load('org-now', OTHER_ACCOUNT, '1:00');

    const { loadRecords } = await loadsOfStatus(dir, guard, 200, undefined, (key) =>
      key === 'org-registered' ? [{ orgId: 'org-registered', alsoIn: ['org-now'] }] : [],
    );

    // The last of them is the one a removal takes first.
    expect(loadRecords).toMatchObject([
      { orgId: 'org-registered', loadedAt: '2026-09-24T11:00:00.000Z' },
    ]);
  });

  it('names it no more once a removal took it back', async () => {
    const dir = makeSas();
    killed(dir, 'org-cut', [ACCOUNT_CREATED]);
    await storeOf(dir, 'org-cut', REMOVED).recordRemoval(ACCOUNT_CREATED.at, {
      gone: ['001XX00000FgHiJAAA'],
      stamps: {},
      mark: { removedAt: REMOVED, deleted: 1, alreadyGone: 0, kept: 0, refused: 0 },
    });

    expect((await loadsOfStatus(dir, guard, 200)).loadsCutShort).toEqual([]);
  });

  it('names no call of an org a refresh replaced', async () => {
    const dir = makeSas();
    await new SasReferenceIdMappingStore(dir, {
      guard,
      orgId: 'org-cut',
      organizationId: '00D000000000002AAA',
      now: () => new Date('2026-09-24T12:00:00.000Z'),
    }).persist(new Map([['Account-1', ACCOUNT]]), {
      created: [{ objectApiName: 'Account', referenceIds: ['Account-1'] }],
      startedAt: new Date('2026-09-24T11:59:00.000Z'),
      earlier: { settled: [] },
    });
    killed(dir, 'org-cut', [CONTACTS_SENT], { organizationId: '00D000000000001AAA' });

    expect((await loadsOfStatus(dir, guard, 200)).loadsCutShort).toEqual([]);
  });

  /** A load of another account that stopped part way, and kept its mapping: verified by nothing. */
  async function stoppedPartWay(dir: string, settled: readonly string[]): Promise<void> {
    await storeOf(dir, 'org-dev', STOPPED).persist(new Map([['Account-2', OTHER_ACCOUNT]]), {
      created: [{ objectApiName: 'Account', referenceIds: ['Account-2'] }],
      startedAt: new Date(KILLED),
      earlier: { settled },
    });
  }

  it('gives a verdict of a load removed whole back to nobody once the next load stopped part way', async () => {
    const dir = makeSas();
    await loaded(dir, 'org-dev');
    await removed(dir, 'org-dev');
    await stoppedPartWay(dir, []);

    // The file names the load verified no more, nor when it was removed.
    const { since } = await loadsOfStatus(dir, guard, 200);
    expect(since('org-dev', VERIFIED)).toEqual({ loadedSince: KILLED });
  });

  it('says a load began since of one whose records a reload purged before it stopped, some or all', async () => {
    const some = makeSas();
    await storeOf(some, 'org-dev', FIRST_ENDED).persist(
      new Map([
        ['Account-1', ACCOUNT],
        ['Contact-1', '003XX00000AbCdEAAA'],
      ]),
      {
        created: [
          { objectApiName: 'Account', referenceIds: ['Account-1'] },
          { objectApiName: 'Contact', referenceIds: ['Contact-1'] },
        ],
        startedAt: new Date(FIRST),
        earlier: { settled: [] },
      },
    );
    await stoppedPartWay(some, ['003XX00000AbCdEAAA']);
    const all = makeSas();
    await loaded(all, 'org-dev');
    await stoppedPartWay(all, [ACCOUNT]);

    for (const dir of [some, all]) {
      const { since } = await loadsOfStatus(dir, guard, 200);
      expect(since('org-dev', VERIFIED)).toEqual({ loadedSince: KILLED });
    }
  });

  it('keeps the verdict of a load the next one took nothing of, and drops it for one killed since', async () => {
    const dir = makeSas();
    await loaded(dir, 'org-dev');
    await stoppedPartWay(dir, []);
    await loaded(dir, 'org-cut');
    killed(dir, 'org-cut', [ACCOUNT_CREATED]);

    const { since } = await loadsOfStatus(dir, guard, 200);
    expect(since('org-dev', VERIFIED)).toEqual({});
    // Killed, it said nothing of what it had purged by then.
    expect(since('org-cut', VERIFIED)).toEqual({ loadedSince: KILLED });
  });

  it('hides no org behind another whose mapping cannot be read', async () => {
    const dir = makeSas();
    fs.writeFileSync(path.join(dir, 'referenceid-mapping.org-broken.json'), '{"version":1,');
    killed(dir, 'org-cut', [ACCOUNT_CREATED]);

    const { loadsCutShort, loadRecords } = await loadsOfStatus(dir, guard, 200);

    expect(loadsCutShort.map((load) => load.orgId)).toEqual(['org-cut']);
    expect(loadRecords.map((load) => load.orgId)).toEqual(['org-cut']);
  });
});

describe('sinceVerified', () => {
  const load = (endedAt: string, removedAt?: string) => ({
    endedAt,
    ...(removedAt
      ? { removal: { removedAt, deleted: 1, alreadyGone: 0, kept: 0, refused: 0 } }
      : {}),
  });

  it('is of the load the verification measured, not of one loaded since nor of one before', () => {
    const later = load('2026-09-24T12:00:00.000Z', '2026-09-24T13:00:00.000Z');
    const before = load('2026-09-24T09:00:00.000Z', '2026-09-24T14:00:00.000Z');

    expect(sinceVerified([later, load(FIRST_ENDED), before], [], VERIFIED)).toEqual({});
    expect(sinceVerified([later, load(FIRST_ENDED, REMOVED), before], [], VERIFIED)).toEqual({
      loadRemovedAt: REMOVED,
    });
    expect(sinceVerified([], [], VERIFIED)).toEqual({});
  });

  it('leaves the verdict of a verification made once a removal had taken what it took', () => {
    const verifiedAfter = '2026-09-24T10:45:00.000Z';

    expect(sinceVerified([load(FIRST_ENDED, REMOVED)], [], verifiedAfter)).toEqual({});
  });
});
