import { describe, expect, it, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { changedAsItWrote } from '../../core/engine/changedAsItWrote.js';
import { inItsOwnRun } from '../../core/engine/runStop.js';
import { SWEEP_MADE_PER_OBJECT } from '../forge/ForgeRemovalPlanStore.js';
import { FROZEN_EARLIER_LOAD_OPEN, earlierLoadOpenBefore } from './earlierLoadOpen.js';
import { loadRecordsLeft } from './loadRecords.js';
import { callsOutIn } from '../sync/callsOut.js';
import { InsideRepoPathError, SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import {
  REFERENCEID_MAPPING_FILENAME,
  SasReferenceIdMappingStore,
  loadOfJournal,
  mappedOrgIds,
  referenceIdMappingFileName,
} from './SasReferenceIdMappingStore.js';

const repoRoot = findRepoRoot(process.cwd());
const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-mapping-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop() as string, { recursive: true, force: true });
  }
});

describe('SasReferenceIdMappingStore', () => {
  it('returns an empty mapping when the file does not exist yet', async () => {
    const store = new SasReferenceIdMappingStore(makeTmpDir(), {
      guard: new SasPathGuard(repoRoot),
    });
    await expect(store.load()).resolves.toEqual(new Map());
  });

  it('names a mapping cut short, and what to do, rather than failing on its JSON', async () => {
    const dir = makeTmpDir();
    const store = () =>
      new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        orgId: '00D-target',
      });
    await store().persist(new Map([['Account-000001', '001000000000001AAA']]), {
      created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
      startedAt: new Date(),
    });
    const whole = fs.readFileSync(store().filePath, 'utf8');
    fs.writeFileSync(store().filePath, whole.slice(0, whole.length / 2));

    const err = await store()
      .recordedLoads()
      .catch((e: unknown) => e);

    expect(err).not.toBeInstanceOf(SyntaxError);
    expect((err as Error).message).toBe(
      `The mapping of the loads of this sas, ${store().filePath}, does not read as JSON: a ` +
        'write of it was cut short. Put back a copy of it from a backup of the sas; without ' +
        'one, move it out of the sas: the loads it recorded are then no longer known, and the ' +
        'records they created stay in the org until you delete them or refresh the sandbox.',
    );
    // The way out it names: moved out, the sas reads as one no load went into.
    fs.renameSync(store().filePath, path.join(makeTmpDir(), 'mapping.json'));
    await expect(store().recordedLoads()).resolves.toEqual([]);
  });

  it('persists and reloads the referenceId→Id mapping (roundtrip)', async () => {
    const dir = makeTmpDir();
    const store = new SasReferenceIdMappingStore(dir, {
      guard: new SasPathGuard(repoRoot),
      orgId: '00D-target',
      now: () => new Date('2026-02-01T10:00:00.000Z'),
    });
    const mapping = new Map([
      ['Contact-000001', '003REAL0000000001'],
      ['Account-000001', '001REAL0000000001'],
    ]);

    await store.persist(mapping);

    // The file of the loads into the target org, which a load into another leaves alone.
    expect(store.filePath).toBe(path.join(dir, 'referenceid-mapping.00D-target.json'));
    const payload = JSON.parse(fs.readFileSync(store.filePath, 'utf8')) as {
      version: number;
      orgId: string;
      updatedAt: string;
      mapping: Record<string, string>;
    };
    expect(payload.version).toBe(1);
    expect(payload.orgId).toBe('00D-target');
    expect(payload.updatedAt).toBe('2026-02-01T10:00:00.000Z');
    // Sorted keys for stable diffs of the sas artifact.
    expect(Object.keys(payload.mapping)).toEqual(['Account-000001', 'Contact-000001']);

    const reloaded = await new SasReferenceIdMappingStore(dir, {
      guard: new SasPathGuard(repoRoot),
      orgId: '00D-target',
    }).load();
    expect(reloaded).toEqual(mapping);
  });

  it('replaces the file on persist (purged entries disappear)', async () => {
    const dir = makeTmpDir();
    const guard = new SasPathGuard(repoRoot);
    const store = new SasReferenceIdMappingStore(dir, { guard });
    await store.persist(new Map([['Account-000001', '001OLD']]));
    await store.persist(new Map([['Contact-000001', '003NEW']]));
    await expect(store.load()).resolves.toEqual(new Map([['Contact-000001', '003NEW']]));
  });

  it('refuses to read an unreadable mapping as empty', async () => {
    const dir = makeTmpDir();
    // A directory where the mapping file should be: it exists, yet cannot be
    // read as a file, which is not the same as a first load.
    fs.mkdirSync(path.join(dir, REFERENCEID_MAPPING_FILENAME));
    const store = new SasReferenceIdMappingStore(dir, { guard: new SasPathGuard(repoRoot) });
    await expect(store.load()).rejects.toThrow();
  });

  describe('after a sandbox refresh', () => {
    // Org ids in the shape `Organization.Id` answers with: the target as it
    // was when the load wrote its records, and as it is after a refresh.
    const LOADED_INTO = '00DXX00000AbCdE2A1';
    const REFRESHED_TO = '00Dxx00000FgHiJ3B2';

    async function writtenTo(dir: string, organizationId: string | undefined): Promise<void> {
      await new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        orgId: 'org-target',
        organizationId,
      }).persist(new Map([['Account-000001', '001XX00000AbCdEAAA']]));
    }

    function readBy(dir: string, organizationId: string | undefined): SasReferenceIdMappingStore {
      return new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        orgId: 'org-target',
        organizationId,
      });
    }

    it('records the org the records were written to', async () => {
      const dir = makeTmpDir();
      await writtenTo(dir, LOADED_INTO);

      const payload = JSON.parse(
        fs.readFileSync(path.join(dir, referenceIdMappingFileName('org-target')), 'utf8'),
      ) as { organizationId?: string };
      expect(payload.organizationId).toBe(LOADED_INTO);
    });

    it('answers with no mapping once the target is another org', async () => {
      const dir = makeTmpDir();
      await writtenTo(dir, LOADED_INTO);

      const store = readBy(dir, REFRESHED_TO);

      await expect(store.load()).resolves.toEqual(new Map());
      await expect(store.isStale()).resolves.toBe(true);
    });

    it('keeps the mapping of the org the target still is, whatever the id length', async () => {
      const dir = makeTmpDir();
      await writtenTo(dir, LOADED_INTO);

      const store = readBy(dir, LOADED_INTO.slice(0, 15));

      await expect(store.load()).resolves.toEqual(
        new Map([['Account-000001', '001XX00000AbCdEAAA']]),
      );
      await expect(store.isStale()).resolves.toBe(false);
    });

    it('never calls stale a mapping that recorded no org', async () => {
      // Written before the org was recorded: nothing says which org it was.
      const dir = makeTmpDir();
      await writtenTo(dir, undefined);

      const store = readBy(dir, REFRESHED_TO);

      await expect(store.isStale()).resolves.toBe(false);
      await expect(store.load()).resolves.toHaveProperty('size', 1);
    });

    it('never calls stale a mapping read without knowing the org the target is', async () => {
      const dir = makeTmpDir();
      await writtenTo(dir, LOADED_INTO);

      await expect(readBy(dir, undefined).isStale()).resolves.toBe(false);
    });

    it('has nothing stale before the first load', async () => {
      await expect(readBy(makeTmpDir(), REFRESHED_TO).isStale()).resolves.toBe(false);
    });

    it('asks the target which org it is on first use, and once', async () => {
      const dir = makeTmpDir();
      await writtenTo(dir, LOADED_INTO);
      let asked = 0;
      const store = new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        orgId: 'org-target',
        organizationId: async () => {
          asked += 1;
          return REFRESHED_TO;
        },
      });
      expect(asked).toBe(0);

      await expect(store.isStale()).resolves.toBe(true);
      await expect(store.load()).resolves.toEqual(new Map());
      await store.persist(new Map());

      expect(asked).toBe(1);
      const payload = JSON.parse(
        fs.readFileSync(path.join(dir, referenceIdMappingFileName('org-target')), 'utf8'),
      ) as { organizationId?: string };
      expect(payload.organizationId).toBe(REFRESHED_TO);
    });
  });

  describe('what a load created, for its removal', () => {
    const ACCOUNT = '001XX00000AbCdEAAA';
    const CONTACT = '003XX00000AbCdEAAA';
    const BOOK = '01sXX00000AbCdEAAA';
    const STARTED = new Date('2026-09-24T10:00:00.000Z');
    const ENDED = '2026-09-24T10:02:00.000Z';

    /** A load that matched the standard book and inserted an account and a contact. */
    async function loaded(dir: string, now = ENDED): Promise<SasReferenceIdMappingStore> {
      const store = new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        orgId: 'org-dev',
        now: () => new Date(now),
      });
      await store.persist(
        new Map([
          ['Pricebook2-000001', BOOK],
          ['Account-000001', ACCOUNT],
          ['Contact-000001', CONTACT],
        ]),
        {
          created: [
            { objectApiName: 'Account', referenceIds: ['Account-000001'] },
            { objectApiName: 'Contact', referenceIds: ['Contact-000001', 'Contact-000404'] },
          ],
          startedAt: STARTED,
        },
      );
      return store;
    }

    it('keeps which records the load created, and when it began and ended', async () => {
      const store = await loaded(makeTmpDir());

      await expect(store.recorded()).resolves.toEqual({
        orgId: 'org-dev',
        mapping: new Map([
          ['Account-000001', ACCOUNT],
          ['Contact-000001', CONTACT],
          ['Pricebook2-000001', BOOK],
        ]),
        // A key the mapping does not hold is not kept as created.
        created: [
          { objectApiName: 'Account', referenceIds: ['Account-000001'] },
          { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
        ],
        startedAt: STARTED.toISOString(),
        endedAt: ENDED,
        removalStamps: {},
        removalSpans: [],
      });
      expect((await store.previousLoads())[0]?.created).toHaveLength(2);
    });

    it('says nothing of what a load created in a file written before it was kept', async () => {
      const dir = makeTmpDir();
      const store = new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        now: () => new Date(ENDED),
      });
      await store.persist(new Map([['Account-000001', ACCOUNT]]));

      const recorded = await store.recorded();

      expect(recorded?.created).toBeUndefined();
      // The load is named by when its mapping was written.
      expect(recorded?.endedAt).toBe(ENDED);
      const [previous] = await store.previousLoads();
      expect(previous?.mapping).toEqual(new Map([['Account-000001', ACCOUNT]]));
      expect(previous?.created).toBeUndefined();
    });

    it('has no load to tell of before the first one', async () => {
      const store = new SasReferenceIdMappingStore(makeTmpDir(), {
        guard: new SasPathGuard(repoRoot),
      });
      await expect(store.recorded()).resolves.toBeUndefined();
    });

    it('forgets the records a removal took, keeps what it left on the others, and marks the load', async () => {
      const dir = makeTmpDir();
      await loaded(dir);
      const store = new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        orgId: 'org-dev',
        now: () => new Date('2026-09-24T11:00:00.000Z'),
      });
      const span = {
        first: '2026-09-24T10:59:00.000Z',
        last: '2026-09-24T11:00:10.000Z',
        userId: '005XX0000001AAA',
        // Theirs for the next removal too, though dated within this one.
        changedAsItWrote: [ACCOUNT],
      };
      const mark = {
        removedAt: '2026-09-24T11:00:00.000Z',
        deleted: 1,
        alreadyGone: 0,
        kept: 1,
        refused: 0,
      };

      const written = await store.recordRemoval(ENDED, {
        // Named by 15 characters: the same record.
        gone: [CONTACT.slice(0, 15)],
        stamps: { [ACCOUNT]: '2026-09-24T10:59:30.000Z' },
        span,
        mark,
      });

      expect(written).toBe(true);
      const recorded = await store.recorded();
      expect(recorded?.mapping).toEqual(
        new Map([
          ['Account-000001', ACCOUNT],
          ['Pricebook2-000001', BOOK],
        ]),
      );
      expect(recorded?.created).toEqual([
        { objectApiName: 'Account', referenceIds: ['Account-000001'] },
      ]);
      expect(recorded?.removalStamps).toEqual({ [ACCOUNT]: '2026-09-24T10:59:30.000Z' });
      expect(recorded?.removalSpans).toEqual([span]);
      expect(recorded?.removal).toEqual(mark);
      // Still the same load: its span is not the removal's.
      expect(recorded?.endedAt).toBe(ENDED);
    });

    it('reads back from the file what a cancelled removal did not reach, with its mark', async () => {
      const dir = makeTmpDir();
      const store = await loaded(dir);
      const mark = {
        removedAt: '2026-09-24T11:00:00.000Z',
        deleted: 1,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
        notReached: 1,
      };

      await store.recordRemoval(ENDED, { gone: [CONTACT], stamps: {}, mark });

      expect((await store.recorded())?.removal).toEqual(mark);
    });

    it('drops a stamp a later removal left on a record that then went', async () => {
      const dir = makeTmpDir();
      const store = await loaded(dir);
      await store.recordRemoval(ENDED, {
        gone: [],
        stamps: { [ACCOUNT]: '2026-09-24T10:59:30.000Z' },
      });

      await store.recordRemoval(ENDED, { gone: [ACCOUNT], stamps: {} });

      const recorded = await store.recorded();
      expect(recorded?.removalStamps).toEqual({});
      expect(recorded?.removal).toBeUndefined();
    });

    it('writes nothing into the mapping of a load that ran since', async () => {
      const dir = makeTmpDir();
      await loaded(dir);
      // Another load wrote its own mapping meanwhile.
      const store = await loaded(dir, '2026-09-24T12:00:00.000Z');

      const written = await store.recordRemoval(ENDED, {
        gone: [ACCOUNT],
        stamps: {},
        mark: { removedAt: ENDED, deleted: 1, alreadyGone: 0, kept: 0, refused: 0 },
      });

      expect(written).toBe(false);
      const recorded = await store.recorded();
      expect(recorded?.removal).toBeUndefined();
      expect(recorded?.mapping.get('Account-000001')).toBe(ACCOUNT);
    });

    it('drops what an earlier removal kept once a load writes its own mapping', async () => {
      const dir = makeTmpDir();
      const store = await loaded(dir);
      await store.recordRemoval(ENDED, {
        gone: [CONTACT],
        stamps: { [ACCOUNT]: '2026-09-24T10:59:30.000Z' },
        mark: { removedAt: ENDED, deleted: 1, alreadyGone: 0, kept: 1, refused: 0 },
      });

      await loaded(dir, '2026-09-24T12:00:00.000Z');

      const recorded = await store.recorded();
      expect(recorded?.removal).toBeUndefined();
      expect(recorded?.removalStamps).toEqual({});
    });
  });

  describe("the person accounts' contacts a load linked", () => {
    const PERSON = '001XX00000PeRsNAAA';
    const PERSON_CONTACT = '003XX00000PeRsNAAA';
    const FOUND = '001XX00000FoUnDAAA';
    const CONTACT_OF_FOUND = '003XX00000FoUnDAAA';
    const OTHER = '001XX00000OtHeRAAA';
    const ENDED = '2026-09-24T10:02:00.000Z';

    function storeAt(dir: string, now = ENDED) {
      return new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        orgId: 'org-dev',
        now: () => new Date(now),
      });
    }

    /**
     * A load that created a person account and linked the contact the
     * platform wrote with it, and linked an account a reload found, with its
     * contact.
     */
    async function loaded(dir: string): Promise<void> {
      await storeAt(dir).persist(
        new Map([
          ['Account-000001', PERSON],
          ['Contact-000001', PERSON_CONTACT],
          ['Account-000002', FOUND],
          ['Contact-000002', CONTACT_OF_FOUND],
        ]),
        {
          created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
          startedAt: new Date('2026-09-24T10:00:00.000Z'),
          personContacts: {
            'Contact-000001': 'Account-000001',
            'Contact-000002': 'Account-000002',
            'Contact-000404': 'Account-000001',
          },
        },
      );
    }

    it('keeps each with the key of its account, of the contacts the mapping names', async () => {
      const dir = makeTmpDir();
      await loaded(dir);

      expect((await storeAt(dir).recorded())?.personContacts).toEqual({
        'Contact-000001': 'Account-000001',
        'Contact-000002': 'Account-000002',
      });
    });

    it('forgets a contact with its account once a removal took the account: the platform deleted it with the account', async () => {
      const dir = makeTmpDir();
      await loaded(dir);

      await storeAt(dir, '2026-09-24T11:00:00.000Z').recordRemoval(ENDED, {
        gone: [PERSON],
        stamps: {},
      });

      const recorded = await storeAt(dir).recorded();
      expect(recorded?.mapping).toEqual(
        new Map([
          ['Account-000002', FOUND],
          ['Contact-000002', CONTACT_OF_FOUND],
        ]),
      );
      expect(recorded?.personContacts).toEqual({ 'Contact-000002': 'Account-000002' });
    });

    it('forgets the contact of an account a reload purged, with the account, of the load it keeps', async () => {
      const dir = makeTmpDir();
      await storeAt(dir).persist(
        new Map([
          ['Account-000001', PERSON],
          ['Contact-000001', PERSON_CONTACT],
          ['Account-000003', OTHER],
        ]),
        {
          created: [
            { objectApiName: 'Account', referenceIds: ['Account-000001', 'Account-000003'] },
          ],
          startedAt: new Date('2026-09-24T10:00:00.000Z'),
          personContacts: { 'Contact-000001': 'Account-000001' },
        },
      );

      // A reload purged the person account, and nothing else of that load.
      await storeAt(dir, '2026-09-24T11:05:00.000Z').persist(new Map(), {
        created: [],
        startedAt: new Date('2026-09-24T11:00:00.000Z'),
        earlier: { settled: [PERSON] },
      });

      const [, earlier] = await storeAt(dir, '2026-09-24T12:00:00.000Z').recordedLoads();
      expect(earlier.mapping).toEqual(new Map([['Account-000003', OTHER]]));
      expect(earlier.personContacts).toBeUndefined();
    });
  });

  describe('what the platform wrote with a record a load created', () => {
    const ACCOUNT = '001XX00000AcCnTAAA';
    const CONTACT = '003XX00000CoNtCAAA';
    const RELATION = '07kXX00000ReLaTAAA';
    const EMAIL = '02sXX00000EmAiLAAA';
    const TASK = '00TXX00000TaSkKAAA';
    const ENDED = '2026-09-24T10:02:00.000Z';
    /** A record's key, as an extraction writes it: its object, then its number on six digits. */
    const ref = (objectApiName: string, n = 1): string =>
      `${objectApiName}-${String(n).padStart(6, '0')}`;

    function storeAt(dir: string, now = ENDED) {
      return new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        orgId: 'org-dev',
        now: () => new Date(now),
      });
    }

    /**
     * A load that created an account, a contact and an email, and linked the
     * contact's direct relation and the email's task, which the platform
     * wrote with them.
     */
    async function loaded(dir: string): Promise<void> {
      await storeAt(dir).persist(
        new Map([
          ['Account-000001', ACCOUNT],
          ['Contact-000001', CONTACT],
          ['AccountContactRelation-000001', RELATION],
          ['EmailMessage-000001', EMAIL],
          [ref('Task'), TASK],
        ]),
        {
          created: [
            { objectApiName: 'Account', referenceIds: ['Account-000001'] },
            { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
            { objectApiName: 'EmailMessage', referenceIds: ['EmailMessage-000001'] },
          ],
          startedAt: new Date('2026-09-24T10:00:00.000Z'),
          withTheirRecord: {
            'AccountContactRelation-000001': 'Contact-000001',
            [ref('Task')]: 'EmailMessage-000001',
            [ref('Task', 404)]: 'EmailMessage-000001',
          },
        },
      );
    }

    it('keeps each with the key of the record it goes with, of those the mapping names', async () => {
      const dir = makeTmpDir();
      await loaded(dir);

      expect((await storeAt(dir).recorded())?.withTheirRecord).toEqual({
        'AccountContactRelation-000001': 'Contact-000001',
        [ref('Task')]: 'EmailMessage-000001',
      });
    });

    it('forgets each with its record once a removal took that record: the platform deleted it with it', async () => {
      const dir = makeTmpDir();
      await loaded(dir);

      await storeAt(dir, '2026-09-24T11:00:00.000Z').recordRemoval(ENDED, {
        gone: [CONTACT, EMAIL],
        stamps: {},
      });

      const recorded = await storeAt(dir).recorded();
      expect(recorded?.mapping).toEqual(new Map([['Account-000001', ACCOUNT]]));
      expect(recorded?.withTheirRecord).toBeUndefined();
    });

    it('forgets each with its record once a reload purged that record, of the load it keeps', async () => {
      const dir = makeTmpDir();
      await loaded(dir);

      // A reload purged the email, and nothing else of that load.
      await storeAt(dir, '2026-09-24T11:05:00.000Z').persist(new Map(), {
        created: [],
        startedAt: new Date('2026-09-24T11:00:00.000Z'),
        earlier: { settled: [EMAIL] },
      });

      const [, earlier] = await storeAt(dir, '2026-09-24T12:00:00.000Z').recordedLoads();
      expect(earlier.mapping).toEqual(
        new Map([
          ['Account-000001', ACCOUNT],
          ['Contact-000001', CONTACT],
          ['AccountContactRelation-000001', RELATION],
        ]),
      );
      expect(earlier.withTheirRecord).toEqual({
        'AccountContactRelation-000001': 'Contact-000001',
      });
    });
  });

  describe('the loads before the last one', () => {
    const FIRST_ACCOUNT = '001XX00000FirStAAA';
    const FIRST_CONTACT = '003XX00000FirStAAA';
    const SECOND_ACCOUNT = '001XX00000SecNdAAA';
    const BOOK = '01sXX00000AbCdEAAA';
    const ORGANIZATION = '00DXX00000AbCdE2A1';

    function storeAt(dir: string, ended: string, organizationId = ORGANIZATION) {
      return new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        orgId: 'org-dev',
        organizationId,
        now: () => new Date(ended),
      });
    }

    /** The first load: it matched the standard book, and created an account and a contact. */
    async function firstLoad(dir: string): Promise<void> {
      await storeAt(dir, '2026-09-24T10:05:00.000Z').persist(
        new Map([
          ['Pricebook2-000001', BOOK],
          ['Account-000001', FIRST_ACCOUNT],
          ['Contact-000001', FIRST_CONTACT],
        ]),
        {
          created: [
            { objectApiName: 'Account', referenceIds: ['Account-000001'] },
            { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
          ],
          startedAt: new Date('2026-09-24T10:00:00.000Z'),
          writtenBetween: {
            first: '2026-09-24T10:00:02.000Z',
            last: '2026-09-24T10:04:58.000Z',
          },
        },
      );
    }

    /** A second load, of an account, keeping the loads before it without `settled`. */
    async function secondLoad(dir: string, settled: string[], organizationId?: string) {
      await storeAt(dir, '2026-09-24T11:05:00.000Z', organizationId).persist(
        new Map([['Account-000001', SECOND_ACCOUNT]]),
        {
          created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
          startedAt: new Date('2026-09-24T11:00:00.000Z'),
          earlier: { settled },
        },
      );
    }

    it('keeps the load before, with its records and its dates, behind the last one', async () => {
      const dir = makeTmpDir();
      await firstLoad(dir);

      await secondLoad(dir, []);

      const loads = await storeAt(dir, '2026-09-24T12:00:00.000Z').recordedLoads();
      expect(loads.map((load) => [load.endedAt, load.earlier === true])).toEqual([
        ['2026-09-24T11:05:00.000Z', false],
        ['2026-09-24T10:05:00.000Z', true],
      ]);
      expect(loads[1]).toMatchObject({
        orgId: 'org-dev',
        mapping: new Map([
          ['Account-000001', FIRST_ACCOUNT],
          ['Contact-000001', FIRST_CONTACT],
          ['Pricebook2-000001', BOOK],
        ]),
        created: [
          { objectApiName: 'Account', referenceIds: ['Account-000001'] },
          { objectApiName: 'Contact', referenceIds: ['Contact-000001'] },
        ],
        startedAt: '2026-09-24T10:00:00.000Z',
        writtenBetween: { first: '2026-09-24T10:00:02.000Z', last: '2026-09-24T10:04:58.000Z' },
      });
      // The last load is still the one the mapping, and its verification, read.
      await expect(storeAt(dir, '2026-09-24T12:00:00.000Z').load()).resolves.toEqual(
        new Map([['Account-000001', SECOND_ACCOUNT]]),
      );
      // And a reload reads both, the last one first.
      const previous = await storeAt(dir, '2026-09-24T12:00:00.000Z').previousLoads();
      expect(previous.map((load) => [...load.mapping.values()])).toEqual([
        [SECOND_ACCOUNT],
        [FIRST_ACCOUNT, FIRST_CONTACT, BOOK],
      ]);
    });

    it('keeps of the load before only what the last one did not settle, and drops it once nothing is left', async () => {
      const dir = makeTmpDir();
      await firstLoad(dir);

      // Settled by 15 characters: the same record.
      await secondLoad(dir, [FIRST_CONTACT.slice(0, 15)]);

      const [, first] = await storeAt(dir, '2026-09-24T12:00:00.000Z').recordedLoads();
      expect(first.created).toEqual([
        { objectApiName: 'Account', referenceIds: ['Account-000001'] },
      ]);
      expect(first.mapping.has('Contact-000001')).toBe(false);

      // A reload over both: each record they created settled.
      await secondLoad(dir, [FIRST_ACCOUNT, SECOND_ACCOUNT]);
      await expect(storeAt(dir, '2026-09-24T12:00:00.000Z').recordedLoads()).resolves.toHaveLength(
        1,
      );
    });

    it('keeps a load nothing is left of while the reload’s sweep of it still owes, with its dates and its user', async () => {
      const dir = makeTmpDir();
      await firstLoad(dir);

      await storeAt(dir, '2026-09-24T11:05:00.000Z').persist(
        new Map([['Account-000001', SECOND_ACCOUNT]]),
        {
          created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
          startedAt: new Date('2026-09-24T11:00:00.000Z'),
          earlier: {
            settled: [FIRST_ACCOUNT, FIRST_CONTACT],
            stillToSweep: ['2026-09-24T10:05:00.000Z'],
          },
        },
      );

      const [, first] = await storeAt(dir, '2026-09-24T12:00:00.000Z').recordedLoads();
      expect(first).toMatchObject({
        endedAt: '2026-09-24T10:05:00.000Z',
        earlier: true,
        created: [],
        writtenBetween: { first: '2026-09-24T10:00:02.000Z', last: '2026-09-24T10:04:58.000Z' },
      });
      // What it linked is not its own to purge or remove.
      expect(loadRecordsLeft(first)).toEqual([]);
    });

    it('lets that load go once a removal’s sweep took all it found, and keeps one that still names records', async () => {
      const dir = makeTmpDir();
      await firstLoad(dir);
      await storeAt(dir, '2026-09-24T11:05:00.000Z').persist(
        new Map([['Account-000001', SECOND_ACCOUNT]]),
        {
          created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
          startedAt: new Date('2026-09-24T11:00:00.000Z'),
          earlier: {
            settled: [FIRST_ACCOUNT, FIRST_CONTACT],
            stillToSweep: ['2026-09-24T10:05:00.000Z'],
          },
        },
      );
      const store = storeAt(dir, '2026-09-24T12:00:00.000Z');

      // The last load, and a load no file holds, are not its to let go.
      await expect(store.letSweptGo(['2026-09-24T11:05:00.000Z'])).resolves.toBe(false);
      await expect(store.letSweptGo([])).resolves.toBe(false);
      expect(await store.recordedLoads()).toHaveLength(2);

      await expect(store.letSweptGo(['2026-09-24T10:05:00.000Z'])).resolves.toBe(true);
      const loads = await store.recordedLoads();
      expect(loads.map((load) => load.endedAt)).toEqual(['2026-09-24T11:05:00.000Z']);
      await expect(store.load()).resolves.toEqual(new Map([['Account-000001', SECOND_ACCOUNT]]));

      // One whose records are still to take stays, whatever its sweep took.
      const other = makeTmpDir();
      await firstLoad(other);
      await secondLoad(other, []);
      await expect(
        storeAt(other, '2026-09-24T12:00:00.000Z').letSweptGo(['2026-09-24T10:05:00.000Z']),
      ).resolves.toBe(false);
      expect(await storeAt(other, '2026-09-24T12:00:00.000Z').recordedLoads()).toHaveLength(2);
    });

    describe('what a reload deactivated in place', () => {
      const DEACTIVATED = { keys: new Set([FIRST_CONTACT.slice(0, 15)]), whole: true };

      const known = (dir: string, organizationId?: string) =>
        storeAt(dir, '2026-09-24T12:00:00.000Z', organizationId).deactivatedByReloads();

      /** A reload that settled the first load's records, its contact deactivated. */
      async function reloaded(dir: string, organizationId?: string): Promise<void> {
        await storeAt(dir, '2026-09-24T11:05:00.000Z', organizationId).persist(
          new Map([['Account-000001', SECOND_ACCOUNT]]),
          {
            created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
            startedAt: new Date('2026-09-24T11:00:00.000Z'),
            earlier: { settled: [FIRST_CONTACT], deactivated: [FIRST_CONTACT] },
          },
        );
      }

      /** The file, as a version that recorded none of it wrote it. */
      function olderFile(dir: string): void {
        const { filePath } = storeAt(dir, '2026-09-24T12:00:00.000Z');
        const older = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        delete older.deactivated;
        fs.writeFileSync(filePath, JSON.stringify(older));
      }

      it('is none, and known whole, before the first load and after it', async () => {
        const dir = makeTmpDir();
        await expect(known(dir)).resolves.toEqual({ keys: new Set(), whole: true });
        await firstLoad(dir);
        await expect(known(dir)).resolves.toEqual({ keys: new Set(), whole: true });
      });

      it('is still named once a later load, a removal, a stamp or a sweep wrote the file again', async () => {
        const dir = makeTmpDir();
        await firstLoad(dir);
        await reloaded(dir);
        await expect(known(dir)).resolves.toEqual(DEACTIVATED);

        const store = storeAt(dir, '2026-09-24T11:30:00.000Z');
        await store.recordStamps({ [SECOND_ACCOUNT]: '2026-09-24T11:20:00.000Z' });
        await expect(known(dir)).resolves.toEqual(DEACTIVATED);
        await store.recordMade('2026-09-24T11:05:00.000Z', ['00TXX00000AbCdEAAA']);
        await expect(known(dir)).resolves.toEqual(DEACTIVATED);
        await secondLoad(dir, [SECOND_ACCOUNT]);
        await expect(known(dir)).resolves.toEqual(DEACTIVATED);
      });

      it('is not known whole in a file written before it was recorded, until nothing of its loads is left', async () => {
        const dir = makeTmpDir();
        await firstLoad(dir);
        olderFile(dir);
        await expect(known(dir)).resolves.toEqual({ keys: new Set(), whole: false });

        // The first load's account stays: what hangs from it is not known.
        await reloaded(dir);
        await expect(known(dir)).resolves.toEqual({ ...DEACTIVATED, whole: false });

        await storeAt(dir, '2026-09-24T11:45:00.000Z').persist(
          new Map([['Account-000001', '001XX00000ThIrDAAA']]),
          {
            created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
            startedAt: new Date('2026-09-24T11:40:00.000Z'),
            earlier: { settled: [FIRST_ACCOUNT, SECOND_ACCOUNT] },
          },
        );
        await expect(known(dir)).resolves.toEqual(DEACTIVATED);
      });

      it('is none of an org a refresh replaced', async () => {
        const dir = makeTmpDir();
        await firstLoad(dir);
        await reloaded(dir);
        const refreshed = '00Dxx00000FgHiJ3B2';

        await expect(known(dir, refreshed)).resolves.toEqual({ keys: new Set(), whole: true });
        await secondLoad(dir, [], refreshed);
        await expect(known(dir, refreshed)).resolves.toEqual({ keys: new Set(), whole: true });
      });
    });

    it('keeps nothing of a load written to another org than the target is', async () => {
      const dir = makeTmpDir();
      await firstLoad(dir);

      // The sandbox was refreshed: the first load's records went with it.
      await secondLoad(dir, [], '00Dxx00000FgHiJ3B2');

      await expect(
        storeAt(dir, '2026-09-24T12:00:00.000Z', '00Dxx00000FgHiJ3B2').recordedLoads(),
      ).resolves.toHaveLength(1);
    });

    it('keeps a load that does not say what it created whole, for the next reload to judge', async () => {
      const dir = makeTmpDir();
      await storeAt(dir, '2026-09-24T10:05:00.000Z').persist(
        new Map([['Account-000001', FIRST_ACCOUNT]]),
      );

      await secondLoad(dir, []);

      const previous = await storeAt(dir, '2026-09-24T12:00:00.000Z').previousLoads();
      // Named by when its mapping was written, which is what its removal dates it by.
      expect(previous[1]).toEqual({
        mapping: new Map([['Account-000001', FIRST_ACCOUNT]]),
        endedAt: '2026-09-24T10:05:00.000Z',
      });
    });

    it('records the removal of the load before in its own entry, and forgets what went everywhere', async () => {
      const dir = makeTmpDir();
      await firstLoad(dir);
      await secondLoad(dir, []);
      const mark = {
        removedAt: '2026-09-24T12:00:00.000Z',
        deleted: 2,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      };

      const written = await storeAt(dir, '2026-09-24T12:00:00.000Z').recordRemoval(
        '2026-09-24T10:05:00.000Z',
        { gone: [FIRST_ACCOUNT, FIRST_CONTACT], stamps: {}, mark },
      );

      expect(written).toBe(true);
      const [last, first] = await storeAt(dir, '2026-09-24T12:00:00.000Z').recordedLoads();
      expect(first.removal).toEqual(mark);
      expect(first.created).toEqual([]);
      expect(first.mapping).toEqual(new Map([['Pricebook2-000001', BOOK]]));
      // The last load is as it was: its own record, unmarked.
      expect(last.removal).toBeUndefined();
      expect(last.mapping).toEqual(new Map([['Account-000001', SECOND_ACCOUNT]]));
      expect(last.endedAt).toBe('2026-09-24T11:05:00.000Z');
    });

    describe('what a reload left on the records it did not delete', () => {
      const LEFT_AT = '2026-09-24T12:00:03.000+0000';

      it('keeps it with the load that names the record, and changes nothing else', async () => {
        const dir = makeTmpDir();
        await firstLoad(dir);
        await secondLoad(dir, []);
        const store = storeAt(dir, '2026-09-24T12:00:00.000Z');
        const file = path.join(dir, referenceIdMappingFileName('org-dev'));
        const before = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;

        const written = await store.recordStamps({ [FIRST_ACCOUNT]: LEFT_AT });

        expect(written).toBe(true);
        const [last, first] = await store.recordedLoads();
        expect(first.removalStamps).toEqual({ [FIRST_ACCOUNT]: LEFT_AT });
        expect(last.removalStamps).toEqual({});
        // Both named as they were, and the mapping written when it was: a load
        // recorded before loads kept their span is named by that date.
        expect([last.endedAt, first.endedAt]).toEqual([
          '2026-09-24T11:05:00.000Z',
          '2026-09-24T10:05:00.000Z',
        ]);
        const after = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
        expect(after.updatedAt).toBe(before.updatedAt);
        // And a reload is handed it with the load's dates, to judge the record by.
        const [, previous] = await store.previousLoads();
        expect(previous).toMatchObject({
          writtenBetween: { first: '2026-09-24T10:00:02.000Z', last: '2026-09-24T10:04:58.000Z' },
          removalStamps: { [FIRST_ACCOUNT]: LEFT_AT },
        });
      });

      it('replaces an older stamp of the record, whichever length its id is written in', async () => {
        const dir = makeTmpDir();
        await firstLoad(dir);
        const store = storeAt(dir, '2026-09-24T12:00:00.000Z');
        await store.recordStamps({ [FIRST_ACCOUNT.slice(0, 15)]: '2026-09-24T11:00:00.000+0000' });

        await store.recordStamps({ [FIRST_ACCOUNT]: LEFT_AT });

        expect((await store.recorded())?.removalStamps).toEqual({ [FIRST_ACCOUNT]: LEFT_AT });
      });

      it('writes nothing for a record no load names', async () => {
        const dir = makeTmpDir();
        await firstLoad(dir);
        const file = path.join(dir, referenceIdMappingFileName('org-dev'));
        const before = fs.readFileSync(file, 'utf8');

        const written = await storeAt(dir, '2026-09-24T12:00:00.000Z').recordStamps({
          [SECOND_ACCOUNT]: LEFT_AT,
        });

        expect(written).toBe(false);
        expect(fs.readFileSync(file, 'utf8')).toBe(before);
      });

      it('keeps the stamp when the reload then writes its own mapping', async () => {
        const dir = makeTmpDir();
        await firstLoad(dir);
        await storeAt(dir, '2026-09-24T12:00:00.000Z').recordStamps({ [FIRST_ACCOUNT]: LEFT_AT });

        await secondLoad(dir, [FIRST_CONTACT]);

        const [, first] = await storeAt(dir, '2026-09-24T12:00:00.000Z').recordedLoads();
        expect(first.removalStamps).toEqual({ [FIRST_ACCOUNT]: LEFT_AT });
      });
    });
  });

  describe('the loads of each target org', () => {
    // One file per sas, a load into a second org replaced the first org's
    // mapping: its loads were no longer named, and neither removed nor
    // purged by a reload.
    const A_ACCOUNT = '001XX00000OrgAaAAA';
    const B_ACCOUNT = '001XX00000OrgBbAAA';
    const A_ORGANIZATION = '00DXX00000OrgAa2A1';
    const B_ORGANIZATION = '00DXX00000OrgBb2A1';

    function storeOf(dir: string, orgId: string, organizationId: string, ended: string) {
      return new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        orgId,
        organizationId,
        now: () => new Date(ended),
      });
    }

    /** A load of one account into `orgId`, keeping the loads before it into that org. */
    async function loadInto(
      dir: string,
      orgId: string,
      organizationId: string,
      account: string,
      ended: string,
    ): Promise<void> {
      await storeOf(dir, orgId, organizationId, ended).persist(
        new Map([['Account-000001', account]]),
        {
          created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
          startedAt: new Date(Date.parse(ended) - 60_000),
          earlier: { settled: [] },
        },
      );
    }

    it('keeps the loads into one org whole when a load goes into another', async () => {
      const dir = makeTmpDir();
      await loadInto(dir, 'org-a', A_ORGANIZATION, A_ACCOUNT, '2026-09-24T10:05:00.000Z');

      await loadInto(dir, 'org-b', B_ORGANIZATION, B_ACCOUNT, '2026-09-24T11:05:00.000Z');

      const ofA = storeOf(dir, 'org-a', A_ORGANIZATION, '2026-09-24T12:00:00.000Z');
      const ofB = storeOf(dir, 'org-b', B_ORGANIZATION, '2026-09-24T12:00:00.000Z');
      const loadsOfA = await ofA.recordedLoads();
      expect(loadsOfA).toHaveLength(1);
      expect(loadsOfA[0]).toMatchObject({
        orgId: 'org-a',
        endedAt: '2026-09-24T10:05:00.000Z',
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
      });
      expect(loadsOfA[0].mapping).toEqual(new Map([['Account-000001', A_ACCOUNT]]));
      // A reload into the first org still purges what its load created.
      const previousOfA = await ofA.previousLoads();
      expect(previousOfA.map((load) => [...load.mapping.values()])).toEqual([[A_ACCOUNT]]);
      // And the second org's load stands on its own, with nothing of the first.
      const loadsOfB = await ofB.recordedLoads();
      expect(loadsOfB.map((load) => [load.orgId, load.earlier === true])).toEqual([
        ['org-b', false],
      ]);
      expect(loadsOfB[0].mapping).toEqual(new Map([['Account-000001', B_ACCOUNT]]));
      expect(ofA.filePath).not.toBe(ofB.filePath);
    });

    it('empties the mapping of a refreshed org only', async () => {
      const dir = makeTmpDir();
      await loadInto(dir, 'org-a', A_ORGANIZATION, A_ACCOUNT, '2026-09-24T10:05:00.000Z');
      await loadInto(dir, 'org-b', B_ORGANIZATION, B_ACCOUNT, '2026-09-24T11:05:00.000Z');

      // The first sandbox was refreshed: it answers with another id now.
      const refreshed = storeOf(dir, 'org-a', '00DXX00000NewAa2A1', '2026-09-24T12:00:00.000Z');

      await expect(refreshed.isStale()).resolves.toBe(true);
      await expect(refreshed.load()).resolves.toEqual(new Map());
      const ofB = storeOf(dir, 'org-b', B_ORGANIZATION, '2026-09-24T12:00:00.000Z');
      await expect(ofB.isStale()).resolves.toBe(false);
      await expect(ofB.load()).resolves.toEqual(new Map([['Account-000001', B_ACCOUNT]]));
    });

    describe('in a sas that kept one file for every org', () => {
      /** The one file of before, written by a load into `org-a`. */
      async function singleFileOfA(dir: string): Promise<void> {
        await loadInto(dir, 'org-a', A_ORGANIZATION, A_ACCOUNT, '2026-09-24T10:05:00.000Z');
        fs.renameSync(
          path.join(dir, referenceIdMappingFileName('org-a')),
          path.join(dir, REFERENCEID_MAPPING_FILENAME),
        );
      }

      it('reads it for the org it names, and for no other', async () => {
        const dir = makeTmpDir();
        await singleFileOfA(dir);

        const loadsOfA = await storeOf(
          dir,
          'org-a',
          A_ORGANIZATION,
          '2026-09-24T12:00:00.000Z',
        ).recordedLoads();
        expect(loadsOfA.map((load) => load.endedAt)).toEqual(['2026-09-24T10:05:00.000Z']);
        await expect(
          storeOf(dir, 'org-b', B_ORGANIZATION, '2026-09-24T12:00:00.000Z').recordedLoads(),
        ).resolves.toEqual([]);
        await expect(mappedOrgIds(dir, new SasPathGuard(repoRoot))).resolves.toEqual(['org-a']);
      });

      it('leaves it to its org when a load goes into another', async () => {
        const dir = makeTmpDir();
        await singleFileOfA(dir);

        await loadInto(dir, 'org-b', B_ORGANIZATION, B_ACCOUNT, '2026-09-24T11:05:00.000Z');

        expect(fs.existsSync(path.join(dir, REFERENCEID_MAPPING_FILENAME))).toBe(true);
        const [ofB] = await storeOf(
          dir,
          'org-b',
          B_ORGANIZATION,
          '2026-09-24T12:00:00.000Z',
        ).recordedLoads();
        expect(ofB.mapping).toEqual(new Map([['Account-000001', B_ACCOUNT]]));
        await expect(mappedOrgIds(dir, new SasPathGuard(repoRoot))).resolves.toEqual([
          'org-a',
          'org-b',
        ]);
      });

      it('rewrites it as the file of its org at the next load into that org', async () => {
        const dir = makeTmpDir();
        await singleFileOfA(dir);

        await loadInto(
          dir,
          'org-a',
          A_ORGANIZATION,
          '001XX00000OrgA2AAA',
          '2026-09-24T11:05:00.000Z',
        );

        expect(fs.existsSync(path.join(dir, REFERENCEID_MAPPING_FILENAME))).toBe(false);
        const loads = await storeOf(
          dir,
          'org-a',
          A_ORGANIZATION,
          '2026-09-24T12:00:00.000Z',
        ).recordedLoads();
        // The load before, which the single file held, is kept behind the new one.
        expect(loads.map((load) => [load.endedAt, load.earlier === true])).toEqual([
          ['2026-09-24T11:05:00.000Z', false],
          ['2026-09-24T10:05:00.000Z', true],
        ]);
        await expect(mappedOrgIds(dir, new SasPathGuard(repoRoot))).resolves.toEqual(['org-a']);
      });
    });

    it('lists no org of a sas that does not exist yet', async () => {
      await expect(
        mappedOrgIds(path.join(makeTmpDir(), 'not-yet'), new SasPathGuard(repoRoot)),
      ).resolves.toEqual([]);
    });

    it('refuses an org id that would name a file outside the sas', () => {
      const store = new SasReferenceIdMappingStore(makeTmpDir(), {
        guard: new SasPathGuard(repoRoot),
        orgId: '../elsewhere',
      });
      expect(() => store.filePath).toThrow(/Not an org id/);
    });
  });

  describe('as which user a load wrote, and what sweeps found made for it', () => {
    const USER = '005XX00000AbCdEAAA';
    const TASK = '00TXX00000AbCdEAAA';
    const FEED = '0D5XX00000AbCdEAAA';
    const STARTED = new Date('2026-10-20T10:00:00.000Z');
    const ENDED = '2026-10-20T10:02:00.000Z';

    function storeOf(dir: string): SasReferenceIdMappingStore {
      return new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        orgId: 'org-dev',
        now: () => new Date(ENDED),
      });
    }

    async function loaded(dir: string, runUserId?: string): Promise<void> {
      await storeOf(dir).persist(new Map([['Account-000001', '001XX00000AbCdEAAA']]), {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
        startedAt: STARTED,
        earlier: { settled: [] },
        ...(runUserId ? { runUserId } : {}),
      });
    }

    it('keeps the user with the load, and says nothing of one a file does not name', async () => {
      const dir = makeTmpDir();
      await loaded(dir, USER);
      await expect(storeOf(dir).recorded()).resolves.toMatchObject({ runUserId: USER });

      const other = makeTmpDir();
      await loaded(other);
      expect(await storeOf(other).recorded()).not.toHaveProperty('runUserId');
    });

    it('reads no user from a file that does not hold an id', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await loaded(dir, USER);
      const file = JSON.parse(fs.readFileSync(store.filePath, 'utf8')) as Record<string, unknown>;
      fs.writeFileSync(store.filePath, JSON.stringify({ ...file, runUserId: "x' OR ''='" }));

      expect(await store.recorded()).not.toHaveProperty('runUserId');
    });

    it('keeps the user of the load before, once another load carries it on', async () => {
      const dir = makeTmpDir();
      await loaded(dir, USER);
      await new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        orgId: 'org-dev',
        now: () => new Date('2026-10-20T11:02:00.000Z'),
      }).persist(new Map([['Account-000002', '001XX00000FgHiJAAA']]), {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000002'] }],
        startedAt: new Date('2026-10-20T11:00:00.000Z'),
        earlier: { settled: [] },
      });

      const loads = await storeOf(dir).recordedLoads();

      expect(loads[0]).not.toHaveProperty('runUserId');
      expect(loads[1]).toMatchObject({ earlier: true, runUserId: USER });
    });

    it('keeps what a sweep found made for the load, each record once, across sweeps', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await loaded(dir);

      await expect(store.recordMade(ENDED, [TASK, FEED])).resolves.toBe(true);
      await expect(store.recordMade(ENDED, [TASK.slice(0, 15)])).resolves.toBe(true);

      expect((await store.recorded())?.madeEarlier).toEqual([TASK, FEED]);
    });

    it('keeps apart what a sweep found made late for the load, and writes no empty list', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await loaded(dir);

      await expect(store.recordMade(ENDED, [], [TASK])).resolves.toBe(true);

      expect(await store.recorded()).toMatchObject({ lateEarlier: [TASK] });
      expect(await store.recorded()).not.toHaveProperty('madeEarlier');
    });

    it('keeps no more what the sweep said gone, kept by an earlier sweep or found by this one', async () => {
      // Run for real on the trap org: after a removal, the mapping kept as
      // made late the ids of 25 duplicate record items the same removal said
      // no longer in the org.
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await loaded(dir);
      const ITEM = '0GLXX0000000001AAA';
      await store.recordMade(ENDED, [TASK], [ITEM]);

      await expect(store.recordMade(ENDED, [FEED], [ITEM], [ITEM, TASK])).resolves.toBe(true);

      const recorded = await store.recorded();
      expect(recorded?.madeEarlier).toEqual([FEED]);
      expect(recorded).not.toHaveProperty('lateEarlier');
    });

    it('keeps who had last modified what the first sweep found, as that one counted it', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await loaded(dir);
      const counted = (records: number) => [
        { objectApiName: 'Task', records, by: [{ userId: USER, records, soon: records }] },
      ];

      await store.recordMade(ENDED, [TASK], [], [], counted(5));
      await store.recordMade(ENDED, [TASK], [], [], counted(1));

      expect((await store.recorded())?.countedEarlier).toEqual(counted(5));

      // Read as anything else, it is left out alone.
      const file = JSON.parse(fs.readFileSync(store.filePath, 'utf8')) as Record<string, unknown>;
      fs.writeFileSync(store.filePath, JSON.stringify({ ...file, countedEarlier: 'five' }));
      expect(await store.recorded()).toMatchObject({ madeEarlier: [TASK] });
      expect(await store.recorded()).not.toHaveProperty('countedEarlier');
    });

    it('keeps it through the removal that follows the sweep', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await loaded(dir);
      await store.recordMade(ENDED, [TASK]);

      await store.recordRemoval(ENDED, { gone: [], stamps: {} });

      expect((await store.recorded())?.madeEarlier).toEqual([TASK]);
    });

    it('leaves what names the load as it was: the removal still finds it', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await loaded(dir);
      const before = await store.recorded();

      await store.recordMade(ENDED, [TASK]);

      expect((await store.recorded())?.endedAt).toBe(before?.endedAt);
    });

    it('writes nothing for a load the file no longer records, nor a file that is not there', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await expect(store.recordMade(ENDED, [TASK])).resolves.toBe(false);

      await loaded(dir);
      await expect(store.recordMade('2026-10-19T00:00:00.000Z', [TASK])).resolves.toBe(false);
      expect(await store.recorded()).not.toHaveProperty('madeEarlier');
    });

    it('takes no more of an object than a run of Forge keeps, and nothing that is no id', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await loaded(dir);
      const many = Array.from(
        { length: SWEEP_MADE_PER_OBJECT + 5 },
        (_, n) => `00TXX${String(n).padStart(10, '0')}AAA`,
      );

      await store.recordMade(ENDED, [...many, "x' OR ''='"]);

      expect((await store.recorded())?.madeEarlier).toHaveLength(SWEEP_MADE_PER_OBJECT);
    });
  });

  it('keeps the dates the target gave the records a load created', async () => {
    const dir = makeTmpDir();
    const store = new SasReferenceIdMappingStore(dir, { guard: new SasPathGuard(repoRoot) });
    const writtenBetween = { first: '2026-09-24T10:00:02.000Z', last: '2026-09-24T10:04:58.000Z' };

    await store.persist(new Map([['Account-000001', '001XX00000AbCdEAAA']]), {
      created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
      startedAt: new Date('2026-09-24T10:00:00.000Z'),
      writtenBetween,
    });

    await expect(store.recorded()).resolves.toMatchObject({ writtenBetween });
  });

  it('refuses a sas directory inside the repository', async () => {
    const store = new SasReferenceIdMappingStore(path.join(repoRoot, 'exports'), {
      guard: new SasPathGuard(repoRoot),
    });
    await expect(store.persist(new Map())).rejects.toThrow(InsideRepoPathError);
    await expect(store.load()).rejects.toThrow(InsideRepoPathError);
  });

  describe('a load killed before its mapping was written', () => {
    const FIRST_ACCOUNT = '001XX00000AbCdEAAA';
    const ACCOUNT = '001XX00000FgHiJAAA';
    const CONTACTS = ['003XX00000FgHiJAAA', '003XX00000KlMnOAAA'];
    const USER = '005XX00000FgHiJAAA';
    const FIRST = new Date('2026-09-24T10:00:00.000Z');
    const KILLED = new Date('2026-09-24T11:00:00.000Z');
    /** A process that is not running: the window whose load was killed. */
    const GONE = 2_147_483_646;

    /** The store, on a machine that started that morning, before the loads did, unless given. */
    function storeOf(
      dir: string,
      now = '2026-09-24T12:00:00.000Z',
      bootedAt = '2026-09-24T06:00:00.000Z',
    ): SasReferenceIdMappingStore {
      return new SasReferenceIdMappingStore(dir, {
        guard: new SasPathGuard(repoRoot),
        orgId: 'org-dev',
        now: () => new Date(now),
        writerChecks: { bootedAt: () => Date.parse(bootedAt) },
      });
    }

    /** The journal a load killed in process `pid` left: an account, then two contacts. */
    function killedJournal(dir: string, pid = GONE): string {
      const file = path.join(dir, `referenceid-mapping.org-dev.load-${KILLED.getTime()}.ndjson`);
      const lines = [
        { journal: { startedAt: KILLED.toISOString(), pid } },
        {
          at: '2026-09-24T11:00:05.000Z',
          object: 'Account',
          created: [['Account-000002', ACCOUNT]],
        },
        {
          at: '2026-09-24T11:00:09.000Z',
          object: 'Contact',
          created: [
            ['Contact-000002', CONTACTS[0]],
            ['Contact-000003', CONTACTS[1]],
          ],
        },
      ];
      // The last line cut short as the process died.
      fs.writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n{"at":"2026-09`);
      return file;
    }

    /** A first load that ended, at two past ten, and wrote its mapping. */
    async function firstLoad(dir: string): Promise<void> {
      await storeOf(dir, '2026-09-24T10:02:00.000Z').persist(
        new Map([['Account-000001', FIRST_ACCOUNT]]),
        {
          created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
          startedAt: FIRST,
          earlier: { settled: [] },
        },
      );
    }

    describe('once its sandbox was refreshed, a load before the refresh in the file', () => {
      const BEFORE = '00D000000000001AAA';
      const NOW = '00D000000000002AAA';

      /** The store of the sandbox as it is since its refresh. */
      function refreshed(dir: string): SasReferenceIdMappingStore {
        return new SasReferenceIdMappingStore(dir, {
          guard: new SasPathGuard(repoRoot),
          orgId: 'org-dev',
          organizationId: NOW,
          now: () => new Date('2026-09-24T12:00:00.000Z'),
        });
      }

      /** The file says the first load was in `org`; the journal of the killed one, in `killedIn`. */
      async function loadsOf(dir: string, org: string, killedIn: string): Promise<string> {
        await firstLoad(dir);
        const file = storeOf(dir).filePath;
        const payload = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
        fs.writeFileSync(file, JSON.stringify({ ...payload, organizationId: org }));
        const journal = killedJournal(dir);
        const [head, ...rest] = fs.readFileSync(journal, 'utf8').split('\n');
        const { journal: said } = JSON.parse(head) as { journal: Record<string, unknown> };
        fs.writeFileSync(
          journal,
          [JSON.stringify({ journal: { ...said, organizationId: killedIn } }), ...rest].join('\n'),
        );
        return journal;
      }

      it('is still a load to remove and to purge, the one before the refresh gone with its records', async () => {
        // Read as of the org the file names, the load killed since was taken
        // for one a refresh erased: no removal took it, the next load wrote
        // its records a second time, and its journal went.
        const dir = makeTmpDir();
        const journal = await loadsOf(dir, BEFORE, NOW);

        await expect(refreshed(dir).isStale()).resolves.toBe(false);
        expect((await refreshed(dir).recordedLoads()).map((load) => [...load.mapping])).toEqual([
          [
            ['Account-000002', ACCOUNT],
            ['Contact-000002', CONTACTS[0]],
            ['Contact-000003', CONTACTS[1]],
          ],
        ]);
        await expect(refreshed(dir).previousLoads()).resolves.toHaveLength(1);

        // Kept by the load after it, whose mapping then names its org.
        await refreshed(dir).persist(new Map([['Account-000003', FIRST_ACCOUNT]]), {
          created: [{ objectApiName: 'Account', referenceIds: ['Account-000003'] }],
          startedAt: new Date('2026-09-24T11:59:00.000Z'),
          earlier: { settled: [] },
        });
        expect(fs.existsSync(journal)).toBe(false);
        expect((await refreshed(dir).recordedLoads()).map((load) => load.mapping.size)).toEqual([
          1, 3,
        ]);
      });

      it('is gone with its records when it was killed before the refresh', async () => {
        const dir = makeTmpDir();
        await loadsOf(dir, BEFORE, BEFORE);

        await expect(refreshed(dir).isStale()).resolves.toBe(true);
        await expect(refreshed(dir).previousLoads()).resolves.toEqual([]);
      });

      it('says in its journal which org it writes to, asked once its first call goes', async () => {
        const dir = makeTmpDir();
        const asked = vi.fn(async () => NOW);
        const store = new SasReferenceIdMappingStore(dir, {
          guard: new SasPathGuard(repoRoot),
          orgId: 'org-dev',
          organizationId: asked,
        });
        const journal = store.journal(KILLED);
        expect(asked).not.toHaveBeenCalled();

        await journal.sending?.('Account', 1);

        const file = path.join(dir, `referenceid-mapping.org-dev.load-${KILLED.getTime()}.ndjson`);
        expect(JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[0])).toEqual({
          journal: {
            startedAt: KILLED.toISOString(),
            pid: process.pid,
            jobsNamed: true,
            organizationId: NOW,
          },
        });
      });

      it('notes its calls while they are out, for a rewind of the org, and one that broke after it', async () => {
        const store = new SasReferenceIdMappingStore(makeTmpDir(), {
          guard: new SasPathGuard(repoRoot),
          orgId: 'org-dev',
          organizationId: async () => NOW,
        });
        const journal = store.journal(KILLED);
        const out = () => callsOutIn(NOW).map(({ by, rows, job }) => ({ by, rows, job }));

        await journal.sending('Contact', 200);
        expect(out()).toEqual([{ by: 'load', rows: 200, job: undefined }]);
        await journal.sending('Contact', 200, '750000000000001AAA');
        expect(out()).toEqual([{ by: 'load', rows: 200, job: '750000000000001AAA' }]);
        journal.created('Contact', []);
        expect(out()).toEqual([]);

        await journal.sending('Contact', 7);
        journal.broken('Contact', 7);
        journal.created('Contact', []);
        expect(out()).toEqual([{ by: 'load', rows: 7, job: undefined }]);
        await journal.close();
      });

      it('asks again at its end when the org did not answer as it began', async () => {
        const dir = makeTmpDir();
        const asked = vi.fn(async (): Promise<string | undefined> => NOW);
        asked.mockResolvedValueOnce(undefined);
        const store = new SasReferenceIdMappingStore(dir, {
          guard: new SasPathGuard(repoRoot),
          orgId: 'org-dev',
          organizationId: asked,
        });
        await store.journal(KILLED).sending?.('Account', 1);

        await store.persist(new Map([['Account-000002', ACCOUNT]]));

        expect(JSON.parse(fs.readFileSync(store.filePath, 'utf8'))).toMatchObject({
          organizationId: NOW,
        });
      });
    });

    describe('the records someone changed while a call of the load waited to go again', () => {
      const KEYS = ['Contact-000002', 'Contact-000003'];
      /** A load that wrote two contacts, told that someone changed the first, twice. */
      const wrote = async (store: SasReferenceIdMappingStore) => {
        const journal = store.journal(KILLED);
        await journal.sending('Contact', 2);
        journal.created('Contact', [
          [KEYS[0], CONTACTS[0]],
          [KEYS[1], CONTACTS[1]],
        ]);
        changedAsItWrote('Contact', [CONTACTS[0]]);
        changedAsItWrote('Contact', [CONTACTS[0]]);
        await journal.flush();
        return journal;
      };
      const contactsOf = (...keys: string[]) =>
        new Map(keys.map((key): [string, string] => [key, CONTACTS[KEYS.indexOf(key)]]));

      it('are in its journal once a call told of them, for a load killed since', async () => {
        const dir = makeTmpDir();
        await inItsOwnRun(async () => wrote(storeOf(dir)));

        const file = path.join(dir, `referenceid-mapping.org-dev.load-${KILLED.getTime()}.ndjson`);
        const text = fs.readFileSync(file, 'utf8');
        expect(text.match(/changedAsItWrote/g)).toHaveLength(1);
        expect(loadOfJournal(text)?.load.changedAsItWrote).toEqual([CONTACTS[0]]);
      });

      it('are kept with it, until a removal took them', async () => {
        const store = storeOf(makeTmpDir());
        await inItsOwnRun(async () => {
          const journal = await wrote(store);
          await store.persist(contactsOf(...KEYS), {
            created: [{ objectApiName: 'Contact', referenceIds: KEYS }],
            startedAt: KILLED,
          });
          await journal.close();
        });
        const [load] = await store.recordedLoads();
        expect(load.changedAsItWrote).toEqual([CONTACTS[0]]);

        await store.recordRemoval(load.endedAt, { gone: [CONTACTS[1]], stamps: {} });
        expect((await store.recorded())?.changedAsItWrote).toEqual([CONTACTS[0]]);
        await store.recordRemoval(load.endedAt, { gone: [CONTACTS[0]], stamps: {} });
        expect((await store.recorded())?.changedAsItWrote).toBeUndefined();
      });

      it('are kept with the load that names them once another came after it', async () => {
        const store = storeOf(makeTmpDir());
        const created = (key: string) => [{ objectApiName: 'Contact', referenceIds: [key] }];
        await store.persist(contactsOf(KEYS[0]), {
          created: created(KEYS[0]),
          startedAt: new Date(KILLED.getTime() - 60_000),
        });
        // The load after it writes to a contact of the first one.
        await inItsOwnRun(async () => {
          const journal = store.journal(KILLED);
          journal.created('Contact', [[KEYS[1], CONTACTS[1]]]);
          changedAsItWrote('Contact', [CONTACTS[0]]);
          await store.persist(contactsOf(KEYS[1]), {
            created: created(KEYS[1]),
            startedAt: KILLED,
            earlier: { settled: [] },
          });
          await journal.close();
        });
        const told = async () =>
          (await store.recordedLoads()).map((load) => load.changedAsItWrote ?? []);
        expect(await told()).toEqual([[], [CONTACTS[0]]]);

        // One that finds it again keeps it as its own, changed still.
        await store.persist(contactsOf(...KEYS), {
          created: created(KEYS[0]),
          startedAt: new Date(KILLED.getTime() + 60_000),
          earlier: { settled: [...CONTACTS] },
        });
        expect(await told()).toEqual([[CONTACTS[0]]]);
      });
    });

    it('writes a line per batch as the batch answers, before the load ends', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      const journal = store.journal(KILLED);

      journal.created('Account', [['Account-000002', ACCOUNT]]);
      journal.created('Contact', [
        ['Contact-000002', CONTACTS[0]],
        ['Contact-000003', 'not an id'],
      ]);
      await expect(journal.flush()).resolves.toBeUndefined();

      const file = path.join(dir, `referenceid-mapping.org-dev.load-${KILLED.getTime()}.ndjson`);
      const read = loadOfJournal(fs.readFileSync(file, 'utf8'));
      expect(read).toMatchObject({
        startedAt: KILLED.toISOString(),
        pid: process.pid,
        load: {
          mapping: { 'Account-000002': ACCOUNT, 'Contact-000002': CONTACTS[0] },
          created: [
            { objectApiName: 'Account', referenceIds: ['Account-000002'] },
            { objectApiName: 'Contact', referenceIds: ['Contact-000002'] },
          ],
        },
      });
      // Still writing in this process: never read as a load that stopped.
      expect((await store.recordedLoads()).map((load) => load.endedAt)).toEqual([]);
      await journal.close();
    });

    it('reads the journal a killed load left as the last load, removable, the load before it kept', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await firstLoad(dir);
      killedJournal(dir);

      const [last, before] = await store.recordedLoads();

      expect(last).toMatchObject({
        orgId: 'org-dev',
        startedAt: KILLED.toISOString(),
        endedAt: '2026-09-24T11:00:09.000Z',
        created: [
          { objectApiName: 'Account', referenceIds: ['Account-000002'] },
          { objectApiName: 'Contact', referenceIds: ['Contact-000002', 'Contact-000003'] },
        ],
      });
      expect([...(last?.mapping.values() ?? [])]).toEqual([ACCOUNT, ...CONTACTS]);
      expect(before).toMatchObject({ earlier: true, startedAt: FIRST.toISOString() });
      // A reload purges both.
      expect(await store.previousLoads()).toHaveLength(2);
      // And the org is listed, though its file says nothing of the killed load.
      await expect(mappedOrgIds(dir, new SasPathGuard(repoRoot))).resolves.toEqual(['org-dev']);
    });

    it('lists the org of a first load killed before any mapping was written', async () => {
      const dir = makeTmpDir();
      killedJournal(dir);

      await expect(mappedOrgIds(dir, new SasPathGuard(repoRoot))).resolves.toEqual(['org-dev']);
      await expect(storeOf(dir).recorded()).resolves.toMatchObject({
        endedAt: '2026-09-24T11:00:09.000Z',
      });
    });

    it('keeps the killed load with the next one, its journal gone, and its records still named', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await firstLoad(dir);
      const killed = killedJournal(dir);
      const next = new Date('2026-09-24T12:00:00.000Z');
      const journal = store.journal(next);
      journal.created('Account', [['Account-000009', '001XX00000PqRsTAAA']]);

      await store.persist(new Map([['Account-000009', '001XX00000PqRsTAAA']]), {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000009'] }],
        startedAt: next,
        earlier: { settled: [] },
      });
      await journal.close();

      expect(fs.existsSync(killed)).toBe(false);
      expect(fs.readdirSync(dir).filter((name) => name.endsWith('.ndjson'))).toEqual([]);
      const loads = await storeOf(dir).recordedLoads();
      expect(loads.map((load) => load.startedAt)).toEqual([
        next.toISOString(),
        KILLED.toISOString(),
        FIRST.toISOString(),
      ]);
    });

    it('keeps with the load, ended or killed, the records someone changed before it wrote to them again', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      const found = (n: number) => ({
        objectApiName: 'Contact',
        records: 0,
        by: [],
        before: [{ id: CONTACTS[n], at: '2026-09-24T11:00:05.000Z', by: '005XX000001SvwXYAW' }],
      });
      const [first, second] = [found(0), found(1)];
      const journal = store.journal(KILLED);
      // One of a load before it, whose status it gives back: not its own.
      journal.changedBefore?.(first);
      journal.created('Contact', [
        ['Contact-000002', CONTACTS[0]],
        ['Contact-000003', CONTACTS[1]],
      ]);
      journal.changedBefore?.(first);
      journal.changedBefore?.(second);
      await journal.flush();

      const [file = ''] = fs.readdirSync(dir).filter((name) => name.endsWith('.ndjson'));
      const read = loadOfJournal(fs.readFileSync(path.join(dir, file), 'utf8'));
      expect(read?.load.changedBefore).toEqual([first, second]);

      await store.persist(
        new Map([
          ['Contact-000002', CONTACTS[0]],
          ['Contact-000003', CONTACTS[1]],
        ]),
        {
          created: [
            { objectApiName: 'Contact', referenceIds: ['Contact-000002', 'Contact-000003'] },
          ],
          startedAt: KILLED,
        },
      );
      await journal.close();
      const [ended] = await storeOf(dir).recordedLoads();
      expect(ended?.changedBefore).toEqual([first, second]);

      // One a removal took is said no more.
      await storeOf(dir).recordRemoval(ended?.endedAt ?? '', { gone: [CONTACTS[0]], stamps: {} });
      const [left] = await storeOf(dir).recordedLoads();
      expect(left?.changedBefore).toEqual([second]);
    });

    it('keeps beside the file the one whose clock of the target does not read, which dates the calls of the load', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await firstLoad(dir);
      const kept = JSON.parse(fs.readFileSync(store.filePath, 'utf8')) as Record<string, unknown>;
      const whole = JSON.stringify({ ...kept, clock: [{ at: FIRST.toISOString() }] });
      fs.writeFileSync(store.filePath, whole);
      const [load] = await storeOf(dir).recordedLoads();
      expect(load).not.toHaveProperty('clock');

      await storeOf(dir).recordRemoval(load?.endedAt ?? '', { gone: [], stamps: {} });

      const [aside = ''] = fs
        .readdirSync(dir)
        .filter((name) => name.startsWith(`${path.basename(store.filePath)}.unread-`));
      expect(fs.readFileSync(path.join(dir, aside), 'utf8')).toBe(whole);
    });

    it('keeps beside the file the journal of the killed load when a line of it is none this version knows', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await firstLoad(dir);
      const killed = killedJournal(dir);
      const line = '{"at":"2026-09-24T11:00:08.000Z","object":"Contact","merged":["one"]}';
      const whole = `${fs.readFileSync(killed, 'utf8').trimEnd()}\n${line}\n`;
      fs.writeFileSync(killed, whole);
      const next = new Date('2026-09-24T12:00:00.000Z');
      const persisted = {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000009'] }],
        startedAt: next,
        earlier: { settled: [] },
      };

      await store.persist(new Map([['Account-000009', '001XX00000PqRsTAAA']]), persisted);

      expect(fs.existsSync(killed)).toBe(false);
      const [aside = ''] = fs
        .readdirSync(dir)
        .filter((name) => name.startsWith(`${path.basename(killed)}.unread-`));
      expect(fs.readFileSync(path.join(dir, aside), 'utf8')).toBe(whole);
      // The file holds the load, once.
      const loads = await storeOf(dir).recordedLoads();
      expect(loads.map((load) => load.startedAt)).toEqual([
        next.toISOString(),
        KILLED.toISOString(),
        FIRST.toISOString(),
      ]);
    });

    it('writes the killed load into the file with what its removal did, and lets its journal go', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await firstLoad(dir);
      const killed = killedJournal(dir);

      const written = await store.recordRemoval('2026-09-24T11:00:09.000Z', {
        gone: [ACCOUNT, ...CONTACTS],
        stamps: {},
        mark: {
          removedAt: '2026-09-24T12:00:00.000Z',
          deleted: 3,
          alreadyGone: 0,
          kept: 0,
          refused: 0,
        },
      });

      expect(written).toBe(true);
      expect(fs.existsSync(killed)).toBe(false);
      const [last] = await storeOf(dir).recordedLoads();
      expect(last).toMatchObject({ startedAt: KILLED.toISOString(), removal: { deleted: 3 } });
      expect(last?.created).toEqual([]);
    });

    it('leaves alone the journal of a load another window has under way', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      await firstLoad(dir);
      killedJournal(dir, process.ppid);

      expect((await store.recordedLoads()).map((load) => load.startedAt)).toEqual([
        FIRST.toISOString(),
      ]);
    });

    it('names the user the load wrote as, read back from its journal once it was killed', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      const journal = store.journal(KILLED);
      journal.writtenAs(USER);
      journal.created('Account', [['Account-000002', ACCOUNT]]);
      await journal.close();

      await expect(store.recorded()).resolves.toMatchObject({
        startedAt: KILLED.toISOString(),
        runUserId: USER,
      });
    });

    it('reads a journal written before it kept the user as a load that does not say', async () => {
      const dir = makeTmpDir();
      killedJournal(dir);

      const load = await storeOf(dir).recorded();

      expect(load).toBeDefined();
      expect(load).not.toHaveProperty('runUserId');
    });

    it('takes no user from a journal that does not hold an id', () => {
      const line = JSON.stringify({
        journal: { startedAt: KILLED.toISOString(), pid: GONE, runUserId: "005' OR ''='" },
      });

      expect(loadOfJournal(line)).toBeUndefined();
    });

    // Both pair the source org's records with the target's: no other local
    // user reads them, on a shared runner as on a laptop.
    it.skipIf(process.platform === 'win32')(
      'makes the sas, the mapping and the journal of a load their owner’s alone, and leaves a sas it is given with its mode',
      async () => {
        const modeOf = (target: string): number => fs.statSync(target).mode & 0o777;
        const dir = makeTmpDir();
        const made = path.join(dir, 'sas');
        const given = path.join(dir, 'team-sas');
        fs.mkdirSync(given, { mode: 0o755 });
        fs.chmodSync(given, 0o755);

        for (const sasDir of [made, given]) {
          const store = storeOf(sasDir);
          const journal = store.journal(KILLED);
          journal.created('Account', [['Account-000002', ACCOUNT]]);
          await journal.flush();
          const journalFile = path.join(
            sasDir,
            `referenceid-mapping.org-dev.load-${KILLED.getTime()}.ndjson`,
          );
          expect(modeOf(journalFile)).toBe(0o600);
          await journal.close();
          await store.persist(new Map([['Account-000001', FIRST_ACCOUNT]]));
          expect(modeOf(store.filePath)).toBe(0o600);
        }

        expect(modeOf(made)).toBe(0o700);
        expect(modeOf(given)).toBe(0o755);

        // A mapping written with no journal before it makes the sas itself.
        const persisted = storeOf(path.join(dir, 'persisted-sas'));
        await persisted.persist(new Map([['Account-000001', FIRST_ACCOUNT]]));
        expect(modeOf(path.join(dir, 'persisted-sas'))).toBe(0o700);
        expect(modeOf(persisted.filePath)).toBe(0o600);
      },
    );

    it('leaves no journal of a load that created nothing, and keeps the one of a load whose mapping was never written', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      const nothing = store.journal(FIRST);
      await nothing.close();
      const unwritten = store.journal(KILLED);
      unwritten.created('Account', [['Account-000002', ACCOUNT]]);
      await unwritten.close();

      expect(fs.readdirSync(dir)).toEqual([
        `referenceid-mapping.org-dev.load-${KILLED.getTime()}.ndjson`,
      ]);
      // Closed, it is no load under way: read as one that stopped.
      await expect(store.recorded()).resolves.toMatchObject({ startedAt: KILLED.toISOString() });
    });

    /** The file of the journal of the load killed, as `lines` and a process that is gone left it. */
    function writeJournal(dir: string, lines: readonly unknown[], pid = GONE): string {
      const file = path.join(dir, `referenceid-mapping.org-dev.load-${KILLED.getTime()}.ndjson`);
      const head = { journal: { startedAt: KILLED.toISOString(), pid } };
      fs.writeFileSync(file, [head, ...lines].map((line) => `${JSON.stringify(line)}\n`).join(''));
      return file;
    }

    /** The account the killed load created, five seconds in. */
    const ACCOUNT_CREATED = {
      at: '2026-09-24T11:00:05.000Z',
      object: 'Account',
      created: [['Account-000002', ACCOUNT]],
    };

    it('writes each call down before it goes, and its answer after it, one that created nothing included', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      const journal = store.journal(KILLED);

      void journal.sending('Account', 1);
      journal.created('Account', [['Account-000002', ACCOUNT]]);
      void journal.sending('Contact', 2);
      journal.created('Contact', []);
      // Told again with nothing once answered: no call is under way, nothing to write.
      journal.created('Contact', []);
      await expect(journal.flush()).resolves.toBeUndefined();

      const file = path.join(dir, `referenceid-mapping.org-dev.load-${KILLED.getTime()}.ndjson`);
      const text = fs.readFileSync(file, 'utf8');
      const at = '2026-09-24T12:00:00.000Z';
      // Every call answered, the one that created nothing included: none is under way.
      expect(loadOfJournal(text)).not.toHaveProperty('inFlight');
      expect(
        text
          .trim()
          .split('\n')
          .slice(1)
          .map((line) => JSON.parse(line) as unknown),
      ).toEqual([
        { at, object: 'Account', sending: 1 },
        { at, object: 'Account', created: [['Account-000002', ACCOUNT]] },
        { at, object: 'Contact', sending: 2 },
        { at, object: 'Contact', created: [] },
      ]);
      await journal.close();
    });

    it.each([
      ['named what it created', [['Account-000002', ACCOUNT]] as const],
      ['created nothing', [] as const],
    ])(
      'has the prints of a call that %s go once its answer is written, a load killed then leaving none',
      async (_what, created) => {
        const dir = makeTmpDir();
        const journal = storeOf(dir).journal(KILLED);
        const prints = () => fs.readdirSync(dir).filter((name) => name.endsWith('.prints.json'));

        await journal.sending('Account', 1, undefined, [{ Name: 'Riverside Clinic' }]);
        expect(prints()).toHaveLength(1);
        journal.created('Account', created);
        await journal.flush();
        expect(prints()).toEqual([]);

        // One that broke once out keeps its own, until it is settled.
        await journal.sending('Account', 1, undefined, [{ Name: 'Harbour School' }]);
        journal.broken?.('Account', 1);
        await journal.flush();
        await journal.close();
        expect(prints()).toHaveLength(1);
      },
    );

    it("hands back, for each call said, the promise of its line, resolved once the line is in the journal's file", async () => {
      // Put in the queue and left there, the line could still be on its way
      // to the disk as the call went: a load killed then named no call.
      const dir = makeTmpDir();
      const journal = storeOf(dir).journal(KILLED);
      const file = path.join(dir, `referenceid-mapping.org-dev.load-${KILLED.getTime()}.ndjson`);

      await journal.sending('Contact', 2);

      expect(loadOfJournal(fs.readFileSync(file, 'utf8'))).toBeUndefined();
      expect(fs.readFileSync(file, 'utf8')).toContain(
        `${JSON.stringify({ at: '2026-09-24T12:00:00.000Z', object: 'Contact', sending: 2 })}\n`,
      );
      journal.created('Contact', []);
      await journal.close();
    });

    it('rejects the promise of a line the sas could not take, for the call not to go, and says why at the flush', async () => {
      const dir = makeTmpDir();
      // A folder where the journal's file should be: no line can be added to it.
      fs.mkdirSync(path.join(dir, `referenceid-mapping.org-dev.load-${KILLED.getTime()}.ndjson`));
      const journal = storeOf(dir).journal(KILLED);

      // One nobody waits on raises nothing: a writer that does not wait yet
      // ignores it.
      void journal.sending('Account', 1);
      const refused: unknown = await Promise.resolve(journal.sending('Contact', 2)).catch(
        (err: unknown) => err,
      );
      expect(refused).toMatchObject({ code: 'RUN_FILE_UNWRITTEN' });
      expect((refused as Error).message).toMatch(
        /^The load's journal could not take the line of a call of 2 Contact row\(s\) \(.+\): the call was not sent, nor any after it, and the load stopped there\.$/,
      );
      await expect(journal.flush()).resolves.toMatch(/EISDIR|EPERM|EACCES/);
      fs.rmdirSync(path.join(dir, `referenceid-mapping.org-dev.load-${KILLED.getTime()}.ndjson`));
      await journal.close();
    });

    it('leaves no journal of a load whose calls answered and created nothing', async () => {
      const dir = makeTmpDir();
      const journal = storeOf(dir).journal(KILLED);

      void journal.sending('Contact', 2);
      journal.created('Contact', []);
      await journal.close();

      expect(fs.readdirSync(dir)).toEqual([]);
    });

    it('reads a load killed during a call with the call under way, the last time it was said, and its writes to then', async () => {
      const dir = makeTmpDir();
      await firstLoad(dir);
      const file = writeJournal(dir, [
        ACCOUNT_CREATED,
        { at: '2026-09-24T11:00:09.000Z', object: 'Contact', sending: 150 },
        // Tried again after a wait: said again, the last one stands.
        { at: '2026-09-24T11:00:40.000Z', object: 'Contact', sending: 150 },
      ]);
      const call = { objectApiName: 'Contact', rows: 150, at: '2026-09-24T11:00:40.000Z' };

      expect(loadOfJournal(fs.readFileSync(file, 'utf8'))).toMatchObject({
        inFlight: call,
        load: { load: { startedAt: KILLED.toISOString(), endedAt: call.at } },
      });
      const [last] = await storeOf(dir).recordedLoads();
      expect(last).toMatchObject({
        startedAt: KILLED.toISOString(),
        endedAt: call.at,
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000002'] }],
      });
      await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([
        {
          call,
          startedAt: KILLED.toISOString(),
          journal: file,
          loadedAt: call.at,
          // Its account answered before any call was said: dated from its start.
          calls: { first: KILLED.toISOString(), last: ACCOUNT_CREATED.at },
          namesRecords: true,
        },
      ]);
    });

    it('keeps the call with the load once a removal writes the load into the file, its journal gone', async () => {
      // Its journal the only trace of the call, a removal that wrote the load
      // into the file let it go, and no preview after it named the call.
      const dir = makeTmpDir();
      await firstLoad(dir);
      const file = writeJournal(dir, [
        ACCOUNT_CREATED,
        { at: '2026-09-24T11:00:09.000Z', object: 'Contact', sending: 150 },
      ]);
      const call = { objectApiName: 'Contact', rows: 150, at: '2026-09-24T11:00:09.000Z' };

      const written = await storeOf(dir).recordRemoval(call.at, {
        gone: [ACCOUNT],
        stamps: {},
        mark: {
          removedAt: '2026-09-24T12:00:00.000Z',
          deleted: 1,
          alreadyGone: 0,
          kept: 0,
          refused: 0,
        },
      });

      expect(written).toBe(true);
      expect(fs.existsSync(file)).toBe(false);
      // Kept with when the removal ran: what it took of the call is recorded nowhere.
      await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([
        {
          call,
          startedAt: KILLED.toISOString(),
          loadedAt: call.at,
          removedAt: '2026-09-24T12:00:00.000Z',
          calls: { first: KILLED.toISOString(), last: ACCOUNT_CREATED.at },
        },
      ]);
    });

    it('keeps the Bulk API job of a load that ended without its answer, which the next load is refused for', async () => {
      const dir = makeTmpDir();
      const store = storeOf(dir);
      const journal = store.journal(KILLED);
      await journal.sending('Account', 1);
      journal.created('Account', [['Account-000002', ACCOUNT]]);
      await journal.sending('Contact', 900);
      await journal.sending('Contact', 900, '750000000000001AAA');
      // Its state could not be read: the load went on, ended, and was written.
      await store.persist(new Map([['Account-000002', ACCOUNT]]), {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000002'] }],
        startedAt: KILLED,
        earlier: { settled: [] },
      });
      await journal.close();
      expect(fs.readdirSync(dir).filter((name) => name.endsWith('.ndjson'))).toEqual([]);

      const [open] = await storeOf(dir).stoppedCalls();
      expect(open).toMatchObject({
        call: { objectApiName: 'Contact', rows: 900, job: '750000000000001AAA' },
        namesRecords: true,
      });
      const refused = await earlierLoadOpenBefore(() => storeOf(dir), 'TGT');
      expect(refused).toMatchObject({ code: FROZEN_EARLIER_LOAD_OPEN });
    });

    it('keeps the call of a load taken back whole when a later load that keeps those before it is written', async () => {
      // None of its records is named any more: read as a load with nothing to
      // look for, it was left out of the file, and its call with it.
      const dir = makeTmpDir();
      writeJournal(dir, [
        ACCOUNT_CREATED,
        { at: '2026-09-24T11:00:09.000Z', object: 'Contact', sending: 150 },
      ]);
      const call = { objectApiName: 'Contact', rows: 150, at: '2026-09-24T11:00:09.000Z' };
      await storeOf(dir).recordRemoval(call.at, { gone: [ACCOUNT], stamps: {} });

      await storeOf(dir).persist(new Map([['Account-000009', '001XX00000PqRsTAAA']]), {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000009'] }],
        startedAt: new Date('2026-09-24T12:00:00.000Z'),
        earlier: { settled: [] },
      });

      await expect(storeOf(dir).stoppedCalls()).resolves.toMatchObject([
        { call, loadedAt: call.at },
      ]);
    });

    describe('an update of the load', () => {
      const SENT = [{ Id: CONTACTS[0], ReportsToId: CONTACTS[1] }];
      /** The clock of the load, a second on at every line. */
      const ticking = () => {
        let at = Date.parse('2026-09-24T11:00:00.000Z');
        return () => new Date((at += 1_000));
      };
      /** A load of an account and two contacts, its journal under way. */
      async function loading(dir: string) {
        const store = new SasReferenceIdMappingStore(dir, {
          guard: new SasPathGuard(repoRoot),
          orgId: 'org-dev',
          now: ticking(),
        });
        const journal = store.journal(KILLED);
        journal.writtenAs(USER);
        await journal.sending('Contact', 2);
        journal.created('Contact', [
          ['Contact-000002', CONTACTS[0]],
          ['Contact-000003', CONTACTS[1]],
        ]);
        return { store, journal };
      }

      it('is in its journal before it goes, a digest of its values and none of them, and dates the load once answered', async () => {
        const dir = makeTmpDir();
        const { journal } = await loading(dir);

        const kept = journal.updating?.('Contact', SENT);
        await kept?.line;
        const [name] = fs.readdirSync(dir);
        const line = fs.readFileSync(path.join(dir, name), 'utf8').trim().split('\n').at(-1);
        expect(line).toContain('["updating",');
        expect(line).toContain(CONTACTS[0]);
        expect(line).not.toContain(CONTACTS[1]);

        kept?.answered();
        await journal.close();

        // Ended with its last insert, what it filled in after read as changed since.
        const [load] = await storeOf(dir).recordedLoads();
        expect(load).toMatchObject({ endedAt: '2026-09-24T11:00:04.000Z' });
        expect(load).not.toHaveProperty('updatesSent');
      });

      it('no answer came for is read back with the load, its removal and a reload told of it', async () => {
        const dir = makeTmpDir();
        const { journal } = await loading(dir);
        const kept = journal.updating?.('Contact', SENT);
        await kept?.opened('750000000000001AAA');
        await journal.close();

        const updatesSent = [
          {
            objectApiName: 'Contact',
            at: '2026-09-24T11:00:03.000Z',
            job: '750000000000001AAA',
            rows: [{ fields: ['ReportsToId'], records: [[CONTACTS[0], expect.any(String)]] }],
          },
        ];
        // It dates no end of the load: what someone changed before it is theirs.
        const [load] = await storeOf(dir).recordedLoads();
        expect(load).toMatchObject({ endedAt: '2026-09-24T11:00:02.000Z', updatesSent });
        expect(await storeOf(dir).previousLoads()).toMatchObject([
          { updatesSent, runUserId: USER },
        ]);

        // The file holds it once a removal writes the load there, its journal gone.
        await storeOf(dir).recordRemoval(load.endedAt, { gone: [CONTACTS[1]], stamps: {} });
        expect(fs.readdirSync(dir)).toEqual([path.basename(storeOf(dir).filePath)]);
        expect((await storeOf(dir).recordedLoads())[0]).toMatchObject({ updatesSent });
      });

      it('no answer came for stays with a load that went on to its end', async () => {
        const dir = makeTmpDir();
        const { store, journal } = await loading(dir);
        const kept = journal.updating?.('Contact', SENT);
        await kept?.line;
        await store.persist(new Map(CONTACTS.map((id, i) => [`Contact-00000${i + 2}`, id])), {
          created: [
            { objectApiName: 'Contact', referenceIds: ['Contact-000002', 'Contact-000003'] },
          ],
          startedAt: KILLED,
        });
        await journal.close();

        const [load] = await storeOf(dir).recordedLoads();
        expect(load.updatesSent).toMatchObject([{ objectApiName: 'Contact' }]);
        // No insert was left with it.
        expect(load).not.toHaveProperty('calls');
      });

      it('before its first insert is of the loads a reload purges, and begins no journal', async () => {
        const dir = makeTmpDir();
        const journal = storeOf(dir).journal(KILLED);

        expect(journal.updating?.('Order', [{ Id: ACCOUNT, Status: 'Draft' }])).toBeUndefined();
        await journal.flush();
        expect(fs.readdirSync(dir)).toEqual([]);
        await journal.close();
      });

      it('goes all the same when the sas takes no line of it', async () => {
        const dir = makeTmpDir();
        // A folder where the journal's file should be: no line can be added to it.
        const file = path.join(dir, `referenceid-mapping.org-dev.load-${KILLED.getTime()}.ndjson`);
        fs.mkdirSync(file);
        const journal = storeOf(dir).journal(KILLED);
        await expect(journal.sending('Contact', 2)).rejects.toThrow();

        await expect(journal.updating?.('Contact', SENT)?.line).resolves.toBeUndefined();

        await expect(journal.flush()).resolves.toMatch(/EISDIR|EPERM|EACCES/);
        fs.rmdirSync(file);
        await journal.close();
      });
    });

    it('reads a load killed during its first call as no load to purge, says the call, and takes it back for that call alone', async () => {
      // Begun with its first answer, the journal of a load killed during its
      // first call was never written: up to two hundred records of it in the
      // target, and nothing anywhere said so.
      const dir = makeTmpDir();
      await firstLoad(dir);
      const file = writeJournal(dir, [
        { at: '2026-09-24T11:00:02.000Z', object: 'Account', sending: 1 },
      ]);
      const store = storeOf(dir);

      expect(loadOfJournal(fs.readFileSync(file, 'utf8'))).toBeUndefined();
      // Read as a load, it would come first, with no mapping: a reload would
      // find nothing of the load before it, and insert it all again.
      expect((await store.recordedLoads()).map((load) => load.startedAt)).toEqual([
        FIRST.toISOString(),
      ]);
      expect(await store.previousLoads()).toHaveLength(1);
      await expect(store.load()).resolves.toEqual(new Map([['Account-000001', FIRST_ACCOUNT]]));
      await expect(store.stoppedCalls()).resolves.toEqual([
        {
          call: { objectApiName: 'Account', rows: 1, at: '2026-09-24T11:00:02.000Z' },
          startedAt: KILLED.toISOString(),
          journal: file,
          asLoad: '2026-09-24T11:00:02.000Z',
        },
      ]);
      const [alone, before] = await store.loadsToTakeBack();
      expect(alone).toMatchObject({
        callsAlone: true,
        created: [],
        startedAt: KILLED.toISOString(),
        endedAt: '2026-09-24T11:00:02.000Z',
      });
      expect(before?.startedAt).toBe(FIRST.toISOString());

      // No mapping holds what it sent: a load after it leaves its journal, which still says it.
      const next = new Date('2026-09-24T12:00:00.000Z');
      await store.persist(new Map([['Account-000009', '001XX00000PqRsTAAA']]), {
        created: [{ objectApiName: 'Account', referenceIds: ['Account-000009'] }],
        startedAt: next,
        earlier: { settled: [] },
      });
      expect(fs.existsSync(file)).toBe(true);
      await expect(storeOf(dir).stoppedCalls()).resolves.toHaveLength(1);
    });

    describe('the window a sweep dated it by', () => {
      const CALL = { objectApiName: 'Contact', rows: 150, at: '2026-09-24T11:00:09.000Z' };
      const LINES = [ACCOUNT_CREATED, { at: CALL.at, object: 'Contact', sending: 150 }];
      /** As the org dated the account. */
      const DATED = { first: '2026-09-24T11:00:05.000Z', last: '2026-09-24T11:00:05.000Z' };

      it('keeps it with the load read from its journal, which the file then holds, with its call', async () => {
        const dir = makeTmpDir();
        const file = writeJournal(dir, LINES);

        await expect(storeOf(dir).recordWindow(CALL.at, DATED)).resolves.toBe(true);

        expect(fs.existsSync(file)).toBe(false);
        const [load] = await storeOf(dir).recordedLoads();
        expect(load).toMatchObject({
          endedAt: CALL.at,
          sweepWindow: DATED,
          inFlight: CALL,
          calls: { first: KILLED.toISOString(), last: ACCOUNT_CREATED.at },
        });
        expect(load).not.toHaveProperty('writtenBetween');
        // Its call still open, named from the file.
        await expect(storeOf(dir).stoppedCalls()).resolves.toMatchObject([{ call: CALL }]);
      });

      it('keeps the first window alone: a later one never widens it', async () => {
        const dir = makeTmpDir();
        writeJournal(dir, LINES);
        await storeOf(dir).recordWindow(CALL.at, DATED);

        await expect(
          storeOf(dir).recordWindow(CALL.at, { first: DATED.first, last: CALL.at }),
        ).resolves.toBe(false);

        await expect(storeOf(dir).recorded()).resolves.toMatchObject({ sweepWindow: DATED });
      });

      it('keeps none for a load the target dated, nor for a load the file does not record', async () => {
        const dir = makeTmpDir();
        await firstLoad(dir);
        await storeOf(dir).persist(new Map([['Account-000001', FIRST_ACCOUNT]]), {
          created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
          startedAt: FIRST,
          writtenBetween: { first: FIRST.toISOString(), last: '2026-09-24T10:01:00.000Z' },
        });
        const before = fs.readFileSync(storeOf(dir).filePath, 'utf8');
        const [dated] = await storeOf(dir).recordedLoads();

        await expect(storeOf(dir).recordWindow(dated!.endedAt, DATED)).resolves.toBe(false);
        await expect(storeOf(dir).recordWindow(CALL.at, DATED)).resolves.toBe(false);

        expect(fs.readFileSync(storeOf(dir).filePath, 'utf8')).toBe(before);
      });

      it('keeps it once a removal took the records that dated it, and once a reload kept the load', async () => {
        const dir = makeTmpDir();
        writeJournal(dir, LINES);
        await storeOf(dir).recordWindow(CALL.at, DATED);

        await storeOf(dir).recordRemoval(CALL.at, { gone: [ACCOUNT], stamps: {} });
        await expect(storeOf(dir).recorded()).resolves.toMatchObject({
          created: [],
          sweepWindow: DATED,
        });

        // A reload that kept it for what its sweep left.
        await storeOf(dir).persist(new Map([['Account-000009', '001XX00000PqRsTAAA']]), {
          created: [{ objectApiName: 'Account', referenceIds: ['Account-000009'] }],
          startedAt: new Date('2026-09-24T12:00:00.000Z'),
          earlier: { settled: [ACCOUNT], stillToSweep: [CALL.at] },
        });
        const kept = (await storeOf(dir).recordedLoads()).find((load) => load.endedAt === CALL.at);
        expect(kept).toMatchObject({ earlier: true, sweepWindow: DATED });
      });

      it('reads no window that is not one, as a file edited by hand may hold', async () => {
        const dir = makeTmpDir();
        await firstLoad(dir);
        const payload = JSON.parse(fs.readFileSync(storeOf(dir).filePath, 'utf8')) as Record<
          string,
          unknown
        >;
        fs.writeFileSync(
          storeOf(dir).filePath,
          JSON.stringify({ ...payload, sweepWindow: { first: 1, last: 'x' } }),
        );

        await expect(storeOf(dir).recorded()).resolves.not.toHaveProperty('sweepWindow');
        await expect(
          storeOf(dir).recordWindow(CALL.at, { first: 1, last: 2 } as never),
        ).resolves.toBe(false);
      });
    });

    describe('a call settled', () => {
      const CALL = { objectApiName: 'Contact', rows: 150, at: '2026-09-24T11:00:09.000Z' };
      const LINES = [ACCOUNT_CREATED, { at: CALL.at, object: 'Contact', sending: 150 }];
      const SETTLED_AT = '2026-09-24T12:30:00.000Z';

      it('is named no more once a sweep settled it in its journal, its load still dated by it', async () => {
        const dir = makeTmpDir();
        const file = writeJournal(dir, LINES);
        const store = storeOf(dir);

        await expect(store.settleCall(CALL, CALL.at, 'sweep', SETTLED_AT)).resolves.toBe(true);

        await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([]);
        expect(fs.readFileSync(file, 'utf8')).toContain(
          `\n${JSON.stringify({ callSettled: { object: 'Contact', at: CALL.at, by: 'sweep', settledAt: SETTLED_AT } })}\n`,
        );
        // The load keeps its name: what a removal of it records is found again.
        const [load] = await storeOf(dir).recordedLoads();
        expect(load?.endedAt).toBe(CALL.at);
      });

      it('stays settled once a removal writes the load into the file, its journal gone', async () => {
        const dir = makeTmpDir();
        const file = writeJournal(dir, LINES);
        await storeOf(dir).settleCall(CALL, CALL.at, 'sweep-list', SETTLED_AT);

        await storeOf(dir).recordRemoval(CALL.at, { gone: [ACCOUNT], stamps: {} });

        expect(fs.existsSync(file)).toBe(false);
        await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([]);
        const payload = JSON.parse(fs.readFileSync(storeOf(dir).filePath, 'utf8')) as {
          inFlight?: unknown;
        };
        expect(payload.inFlight).toEqual({
          ...CALL,
          settlement: { by: 'sweep-list', settledAt: SETTLED_AT },
        });
      });

      it('settles a call the file holds, the mark kept with its load', async () => {
        const dir = makeTmpDir();
        await firstLoad(dir);
        writeJournal(dir, LINES);
        await storeOf(dir).recordRemoval(CALL.at, { gone: [ACCOUNT], stamps: {} });
        await expect(storeOf(dir).stoppedCalls()).resolves.toHaveLength(1);

        await expect(storeOf(dir).settleCall(CALL, CALL.at, 'accepted', SETTLED_AT)).resolves.toBe(
          true,
        );

        await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([]);
        // The load before it untouched.
        const loads = await storeOf(dir).recordedLoads();
        expect(loads.map((load) => load.endedAt)).toEqual([CALL.at, '2026-09-24T10:02:00.000Z']);
      });

      it('settles the call of a load stopped before it named a record, in its journal', async () => {
        const dir = makeTmpDir();
        const first = { objectApiName: 'Account', rows: 1, at: '2026-09-24T11:00:02.000Z' };
        writeJournal(dir, [{ at: first.at, object: 'Account', sending: 1 }]);

        await expect(
          storeOf(dir).settleCall(first, undefined, 'accepted', SETTLED_AT),
        ).resolves.toBe(true);

        await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([]);
      });

      it('writes no mark of a call it does not hold open: another, one settled already, one under way', async () => {
        const dir = makeTmpDir();
        const file = writeJournal(dir, LINES);
        const store = storeOf(dir);

        await expect(
          store.settleCall(
            { ...CALL, at: '2026-09-24T11:00:10.000Z' },
            CALL.at,
            'sweep',
            SETTLED_AT,
          ),
        ).resolves.toBe(false);
        await expect(store.settleCall(CALL, undefined, 'sweep', SETTLED_AT)).resolves.toBe(false);
        expect(fs.readFileSync(file, 'utf8')).not.toContain('callSettled');
        await expect(store.settleCall(CALL, CALL.at, 'sweep', SETTLED_AT)).resolves.toBe(true);
        // Settled already: said so the same way, refused another, written once.
        await expect(store.settleCall(CALL, CALL.at, 'sweep', SETTLED_AT)).resolves.toBe(true);
        await expect(store.settleCall(CALL, CALL.at, 'accepted', SETTLED_AT)).resolves.toBe(false);
        await expect(store.settleCall(CALL, CALL.at, 'sweep-list', SETTLED_AT)).resolves.toBe(
          false,
        );
        expect(fs.readFileSync(file, 'utf8').match(/callSettled/g)).toHaveLength(1);

        const elsewhere = makeTmpDir();
        const underWay = writeJournal(elsewhere, LINES, process.ppid);
        await expect(
          storeOf(elsewhere).settleCall(CALL, CALL.at, 'sweep', SETTLED_AT),
        ).resolves.toBe(false);
        expect(fs.readFileSync(underWay, 'utf8')).not.toContain('callSettled');
      });

      it('tells a load another process writes, for a load not to go on beside it', async () => {
        // The pid of a process still running: a load in another window, or a
        // killed load whose id another process took since. Read as no load,
        // its call was named nowhere, and the load went on.
        const dir = makeTmpDir();
        const file = writeJournal(dir, LINES, process.ppid);

        await expect(storeOf(dir).openCalls()).resolves.toEqual({
          stopped: [],
          elsewhere: [{ journal: file, pid: process.ppid, startedAt: KILLED.toISOString() }],
        });
      });

      it('reads a load begun before this machine started as one that stopped, whatever process has its id', async () => {
        const dir = makeTmpDir();
        writeJournal(dir, LINES, process.ppid);

        const { stopped, elsewhere } = await storeOf(
          dir,
          '2026-09-24T12:00:00.000Z',
          '2026-09-24T11:30:00.000Z',
        ).openCalls();

        expect(elsewhere).toEqual([]);
        expect(stopped).toMatchObject([{ call: CALL, loadedAt: CALL.at }]);
      });

      it('reads a load whose journal has no new line for a day as one that stopped, its call settled for good', async () => {
        const dir = makeTmpDir();
        writeJournal(dir, LINES, process.ppid);
        // A minute short of a day after the call went, then a minute past it.
        const within = await storeOf(dir, '2026-09-25T10:59:09.000Z').openCalls();
        expect(within).toMatchObject({ stopped: [], elsewhere: [{ pid: process.ppid }] });
        const past = storeOf(dir, '2026-09-25T11:01:09.000Z');
        await expect(past.openCalls()).resolves.toMatchObject({
          stopped: [{ call: CALL }],
          elsewhere: [],
        });

        // The mark that settles it is no write of the load: read as one, the
        // load was under way again for a day.
        await expect(
          past.settleCall(CALL, CALL.at, 'accepted', '2026-09-25T11:01:09.000Z'),
        ).resolves.toBe(true);
        await expect(past.openCalls()).resolves.toEqual({ stopped: [], elsewhere: [] });
      });

      it('names no call the file holds of an org a refresh replaced; one a journal holds stays open', async () => {
        const dir = makeTmpDir();
        writeJournal(dir, LINES);
        await storeOf(dir).recordRemoval(CALL.at, { gone: [], stamps: {} });
        const payload = JSON.parse(fs.readFileSync(storeOf(dir).filePath, 'utf8')) as Record<
          string,
          unknown
        >;
        fs.writeFileSync(
          storeOf(dir).filePath,
          JSON.stringify({ ...payload, organizationId: '00D000000000001AAA' }),
        );
        const refreshed = new SasReferenceIdMappingStore(dir, {
          guard: new SasPathGuard(repoRoot),
          orgId: 'org-dev',
          organizationId: '00D000000000002AAA',
        });
        const same = new SasReferenceIdMappingStore(dir, {
          guard: new SasPathGuard(repoRoot),
          orgId: 'org-dev',
          organizationId: '00D000000000001AAA',
        });

        await expect(refreshed.stoppedCalls()).resolves.toEqual([]);
        await expect(same.stoppedCalls()).resolves.toHaveLength(1);

        // A load killed since, read from its journal alone, names no org.
        const later = path.join(dir, 'referenceid-mapping.org-dev.load-1790251200000.ndjson');
        fs.writeFileSync(
          later,
          [
            { journal: { startedAt: '2026-09-24T12:00:00.000Z', pid: GONE } },
            { at: '2026-09-24T12:00:01.000Z', object: 'Account', sending: 1 },
          ]
            .map((line) => `${JSON.stringify(line)}\n`)
            .join(''),
        );
        await expect(refreshed.stoppedCalls()).resolves.toMatchObject([
          { call: { objectApiName: 'Account' }, journal: later },
        ]);

        // One that names the org it went to is open in that org alone.
        const [head, call] = fs.readFileSync(later, 'utf8').split('\n');
        const { journal } = JSON.parse(head) as { journal: Record<string, unknown> };
        const killedIn = (organizationId: string): void =>
          fs.writeFileSync(
            later,
            `${JSON.stringify({ journal: { ...journal, organizationId } })}\n${call}\n`,
          );
        killedIn('00D000000000001AAA');
        await expect(refreshed.stoppedCalls()).resolves.toEqual([]);
        killedIn('00D000000000002AAA');
        await expect(refreshed.stoppedCalls()).resolves.toHaveLength(1);
      });

      it('asks the target which org it is only when the file holds a call open', async () => {
        // Read by a load before its entry guards, the calls asked the target
        // its id for any sas that held a mapping: a production org the tier
        // guard then refused had been read first.
        const dir = makeTmpDir();
        await firstLoad(dir);
        const payload = JSON.parse(fs.readFileSync(storeOf(dir).filePath, 'utf8')) as Record<
          string,
          unknown
        >;
        fs.writeFileSync(
          storeOf(dir).filePath,
          JSON.stringify({ ...payload, organizationId: '00D000000000001AAA' }),
        );
        const asked = vi.fn(async () => '00D000000000001AAA');
        const reading = (): SasReferenceIdMappingStore =>
          new SasReferenceIdMappingStore(dir, {
            guard: new SasPathGuard(repoRoot),
            orgId: 'org-dev',
            organizationId: asked,
          });

        await expect(reading().openCalls()).resolves.toEqual({ stopped: [], elsewhere: [] });
        expect(asked).not.toHaveBeenCalled();

        writeJournal(dir, LINES);
        await storeOf(dir).recordRemoval(CALL.at, { gone: [], stamps: {} });
        await expect(reading().stoppedCalls()).resolves.toHaveLength(1);
        expect(asked).toHaveBeenCalledTimes(1);
      });

      it('fails the read of the calls when a journal cannot be read, rather than naming none', async () => {
        const dir = makeTmpDir();
        // A folder under a journal's name: its read fails as an unreadable file's does.
        fs.mkdirSync(path.join(dir, `referenceid-mapping.org-dev.load-${KILLED.getTime()}.ndjson`));

        await expect(storeOf(dir).stoppedCalls()).rejects.toThrow(
          /The journal .*load-\d+\.ndjson \(EISDIR.*\) of a load could not be read/,
        );
        // What reads the loads alone reads past it, as before.
        await expect(storeOf(dir).recordedLoads()).resolves.toEqual([]);
      });
    });

    describe('a call that broke once it was out, and a Bulk API job', () => {
      const JOB = '750000000000001AAA';
      const AT = '2026-09-24T12:00:00.000Z';

      /** The load's mapping written as it ends, its journal let go. */
      async function ended(store: SasReferenceIdMappingStore): Promise<void> {
        await store.persist(new Map([['Account-000002', ACCOUNT]]), {
          created: [{ objectApiName: 'Account', referenceIds: ['Account-000002'] }],
          startedAt: KILLED,
          earlier: { settled: [] },
        });
      }

      it('keeps the call that broke with the load, which went on after it and ended', async () => {
        // Answered with its rows refused, it was written down as a call that
        // had created nothing, and the next load wrote its records again.
        const dir = makeTmpDir();
        const store = storeOf(dir);
        const journal = store.journal(KILLED);
        await journal.sending('Contact', 200);
        journal.broken('Contact', 200);
        journal.created('Contact', []);
        await journal.sending('Account', 1);
        journal.created('Account', [['Account-000002', ACCOUNT]]);
        await journal.flush();
        await ended(store);
        await journal.close();

        const call = { objectApiName: 'Contact', rows: 200, at: AT, broke: true, jobsNamed: true };
        expect(fs.readdirSync(dir)).toEqual([path.basename(store.filePath)]);
        await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([
          expect.objectContaining({ call, loadedAt: AT, namesRecords: true }),
        ]);

        // Settled in the file, it is named no more, by the load or the next.
        await expect(
          storeOf(dir).settleCall({ objectApiName: 'Contact', at: AT }, AT, 'sweep', AT),
        ).resolves.toBe(true);
        await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([]);
      });

      it('keeps the journal of a load whose one call broke, which no mapping holds', async () => {
        const dir = makeTmpDir();
        const journal = storeOf(dir).journal(KILLED);
        await journal.sending('Contact', 200);
        journal.broken('Contact', 200);
        journal.created('Contact', []);
        await journal.close();

        await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([
          expect.objectContaining({ call: expect.objectContaining({ rows: 200, broke: true }) }),
        ]);
      });

      it.each([
        ['whose one call broke', false],
        ['whose mapping could not be written', true],
      ])(
        'says in the journal it keeps of a load %s that the load is over, whatever process reads it',
        async (_name, createdSome) => {
          // The window the load ran in goes on, so its process does: read by
          // the terminal, the load was under way elsewhere for a day, and the
          // word its window named settled nothing.
          const dir = makeTmpDir();
          const journal = storeOf(dir).journal(KILLED);
          if (createdSome) journal.created('Account', [['Account-000002', ACCOUNT]]);
          await journal.sending('Contact', 200);
          journal.broken('Contact', 200);
          journal.created('Contact', []);
          await journal.flush();
          const [name] = fs.readdirSync(dir);
          const asAnother = (): void => {
            const file = path.join(dir, name);
            const text = fs.readFileSync(file, 'utf8');
            expect(text).toContain(`"pid":${process.pid}`);
            fs.writeFileSync(file, text.replace(`"pid":${process.pid}`, `"pid":${process.ppid}`));
          };
          await journal.close();
          asAnother();

          const { stopped, elsewhere } = await storeOf(dir).openCalls();
          expect(elsewhere).toEqual([]);
          expect(stopped).toMatchObject([
            { call: { objectApiName: 'Contact', rows: 200, broke: true } },
          ]);
          expect(stopped[0]?.loadedAt !== undefined).toBe(createdSome);

          await expect(
            storeOf(dir).settleCall(stopped[0].call, stopped[0].loadedAt, 'accepted', AT),
          ).resolves.toBe(true);
          await expect(storeOf(dir).openCalls()).resolves.toEqual({ stopped: [], elsewhere: [] });
        },
      );

      it('names each of two calls a killed load left, the one that broke and the one under way', async () => {
        const dir = makeTmpDir();
        writeJournal(dir, [
          ACCOUNT_CREATED,
          { at: '2026-09-24T11:00:06.000Z', object: 'Contact', sending: 200 },
          { at: '2026-09-24T11:00:06.000Z', object: 'Contact', broken: 200 },
          { at: '2026-09-24T11:00:06.100Z', object: 'Contact', created: [] },
          { at: '2026-09-24T11:00:09.000Z', object: 'Case', sending: 10 },
        ]);

        const calls = await storeOf(dir).stoppedCalls();
        expect(calls.map(({ call }) => [call.objectApiName, call.broke === true])).toEqual([
          ['Case', false],
          ['Contact', true],
        ]);
        // Both named by the load's last write, which settling one does not move.
        const loadedAt = calls[0].loadedAt;
        await storeOf(dir).settleCall(calls[1].call, loadedAt, 'sweep', AT);
        await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([
          expect.objectContaining({
            loadedAt,
            call: expect.objectContaining({ objectApiName: 'Case' }),
          }),
        ]);
      });

      it('names the job of a load killed once it was opened, and puts what it created with that load', async () => {
        const dir = makeTmpDir();
        await firstLoad(dir);
        writeJournal(dir, [
          { at: '2026-09-24T11:00:04.000Z', object: 'Account', sending: 1 },
          ACCOUNT_CREATED,
          { at: '2026-09-24T11:00:09.000Z', object: 'Contact', sending: 900 },
          { at: '2026-09-24T11:00:09.200Z', object: 'Contact', sending: 900, job: JOB },
        ]);

        const [stopped, ...more] = await storeOf(dir).stoppedCalls();
        expect(more).toEqual([]);
        expect(stopped.call).toMatchObject({ objectApiName: 'Contact', rows: 900, job: JOB });

        await expect(
          storeOf(dir).answerJob(stopped, { ids: CONTACTS, endedAt: '2026-09-24T11:03:00.000Z' }),
        ).resolves.toBe(true);

        await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([]);
        const [load] = await storeOf(dir).recordedLoads();
        // Named as before by its last write: a removal confirmed on it finds it.
        expect(load.endedAt).toBe(stopped.loadedAt);
        expect(load.jobEndedAt).toBe('2026-09-24T11:03:00.000Z');
        expect(load.created).toEqual([
          { objectApiName: 'Account', referenceIds: ['Account-000002'] },
          { objectApiName: 'Contact', referenceIds: [`job:${JOB}:1`, `job:${JOB}:2`] },
        ]);
        expect([...load.mapping.values()]).toEqual([ACCOUNT, ...CONTACTS]);
        // Answered once.
        await expect(storeOf(dir).answerJob(stopped, { ids: CONTACTS })).resolves.toBe(false);
      });

      it('keeps the job of a load that ended without reading its state, and its answer in the file', async () => {
        const dir = makeTmpDir();
        const store = storeOf(dir);
        const journal = store.journal(KILLED);
        await journal.sending('Account', 1);
        journal.created('Account', [['Account-000002', ACCOUNT]]);
        await journal.sending('Contact', 900);
        await journal.sending('Contact', 900, JOB);
        await ended(store);
        await journal.close();

        const [stopped] = await storeOf(dir).stoppedCalls();
        expect(stopped.call.job).toBe(JOB);
        expect(stopped.journal).toBeUndefined();

        await expect(
          storeOf(dir).answerJob(stopped, { ids: CONTACTS, endedAt: '2026-09-24T12:03:00.000Z' }),
        ).resolves.toBe(true);
        const [load] = await storeOf(dir).recordedLoads();
        expect([...load.mapping.values()]).toEqual([ACCOUNT, ...CONTACTS]);
        expect(load.jobEndedAt).toBe('2026-09-24T12:03:00.000Z');
        await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([]);
      });

      it('leaves to the next removal what the job wrote once a removal took the load back while it ran', async () => {
        const dir = makeTmpDir();
        writeJournal(dir, [
          ACCOUNT_CREATED,
          { at: '2026-09-24T11:00:09.000Z', object: 'Contact', sending: 900, job: JOB },
        ]);
        const [taken] = await storeOf(dir).recordedLoads();
        await storeOf(dir).recordRemoval(taken.endedAt, {
          gone: [ACCOUNT],
          stamps: {},
          mark: {
            removedAt: '2026-09-24T11:02:00.000Z',
            deleted: 1,
            alreadyGone: 0,
            kept: 0,
            refused: 0,
          },
        });

        const [stopped] = await storeOf(dir).stoppedCalls();
        await storeOf(dir).answerJob(stopped, { ids: CONTACTS });

        const [load] = await storeOf(dir).recordedLoads();
        expect(load.removal).toMatchObject({ deleted: 1, notReached: 2 });
        expect(
          loadRecordsLeft(load)
            .flatMap(({ ids }) => ids)
            .sort(),
        ).toEqual([...CONTACTS].sort());
      });

      it('settles a job that wrote nothing, no record put with its load', async () => {
        const dir = makeTmpDir();
        writeJournal(dir, [
          ACCOUNT_CREATED,
          { at: '2026-09-24T11:00:09.000Z', object: 'Contact', sending: 900, job: JOB },
        ]);
        const [stopped] = await storeOf(dir).stoppedCalls();

        await expect(storeOf(dir).answerJob(stopped, { ids: [] })).resolves.toBe(true);

        await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([]);
        const [load] = await storeOf(dir).recordedLoads();
        expect(load.created).toEqual([
          { objectApiName: 'Account', referenceIds: ['Account-000002'] },
        ]);
      });

      it('asks the job again when its answer was cut short between two lines', async () => {
        const dir = makeTmpDir();
        writeJournal(dir, [
          ACCOUNT_CREATED,
          { at: '2026-09-24T11:00:09.000Z', object: 'Contact', sending: 900, job: JOB },
          {
            at: '2026-09-24T11:00:09.000Z',
            object: 'Contact',
            created: [[`job:${JOB}:1`, CONTACTS[0]]],
            job: JOB,
            more: true,
          },
        ]);

        await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([
          expect.objectContaining({ call: expect.objectContaining({ job: JOB }) }),
        ]);
      });
    });

    it('says no call of a load still under way, in another window', async () => {
      const dir = makeTmpDir();
      writeJournal(
        dir,
        [ACCOUNT_CREATED, { at: '2026-09-24T11:00:09.000Z', object: 'Contact', sending: 150 }],
        process.ppid,
      );

      await expect(storeOf(dir).stoppedCalls()).resolves.toEqual([]);
    });
  });
});
