import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  BaseMessage,
  DataOpsAnonymizeCoverageResponse,
  DataOpsAnonymizePreviewResponse,
  DataOpsAnonymizeResponse,
} from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { BackupSetStore } from '../../modules/dataops/slices/backupSet.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { SlicedOrg, asOneOrg, type SlicedRow } from '../../test/slicedOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * The records Salesforce lets no one change, though its describe says
 * updateable: an email sent or received. A masking of two said "A real run
 * would go", masked none, and offered a resume the org refuses for good, which
 * every later masking of the org recalled.
 */

const ORG = 'org-1';
const CREATED = '2020-01-01T00:00:00.000Z';

const contact = (n: number): SlicedRow => ({
  Id: `003${String(n).padStart(12, '0')}AAA`,
  LastName: `Quist ${n}`,
  CreatedDate: CREATED,
});
const SENT = '3';
const RECEIVED = '1';
const DRAFT = '5';
const email = (n: number, Status: string): SlicedRow => ({
  Id: `02s${String(n).padStart(12, '0')}AAA`,
  FromName: `Quist ${n}`,
  Status,
  CreatedDate: CREATED,
});
const post = (n: number): SlicedRow => ({
  Id: `0D5${String(n).padStart(12, '0')}AAA`,
  Title: `Quist ${n}`,
  CreatedDate: CREATED,
});

type Result = DataOpsAnonymizeResponse['payload'];
type Coverage = DataOpsAnonymizeCoverageResponse['payload'];

describe('a masking of records Salesforce lets no one change', () => {
  let dir: string;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let contacts: SlicedOrg;
  let emails: SlicedOrg;
  let posts: SlicedOrg;
  /** What the org answers to the update of a post, or of a contact, or nothing where it takes it. */
  let ofAPost: { statusCode: string; message: string } | undefined;
  let ofAContact: { statusCode: string; message: string } | undefined;
  let templateId: string;
  /** The rows of a slice, where not the setting's own. */
  let rowsPerSlice: number | undefined;
  /** Called after each update of the emails. */
  let afterEmails: () => void;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'sandforge-locked-emails-'));
    ofAPost = undefined;
    ofAContact = undefined;
    rowsPerSlice = undefined;
    afterEmails = () => undefined;
    contacts = new SlicedOrg([contact(1)], {
      objectApiName: 'Contact',
      refuses: () => ofAContact,
    });
    emails = new SlicedOrg([email(1, SENT), email(2, RECEIVED), email(3, DRAFT)], {
      objectApiName: 'EmailMessage',
      afterUpdate: () => afterEmails(),
    });
    posts = new SlicedOrg([post(1), post(2)], {
      objectApiName: 'FeedItem',
      refuses: () => ofAPost,
    });
    vi.mocked(getJsforceConnection).mockResolvedValue(
      Object.assign(asOneOrg([contacts, emails, posts]), {
        tooling: { query: async () => ({ done: true, records: [] }) },
      }) as never,
    );
    const config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    let ids = 0;
    deps = {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager: { getOrg: vi.fn(() => ({ alias: 'ORG', orgType: 'Sandbox' })) },
      orgRegistry: {},
      configStore: config,
      secretVault: {},
      authProvider: {},
      sfdxBridge: {},
      services: {
        getSandforgeSetting: (key: string, fallback: unknown) =>
          key === 'backup.maxRecordsPerObject' ? (rowsPerSlice ?? fallback) : fallback,
      },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: vi.fn(async () => false) }),
        backgroundRegistry: new BackgroundOperationRegistry(),
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    handler = new DataOpsHandler(deps);
    handler.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(dir)));
    handler.setDuplicatesSettle(0);
    handler.setTargetAutomation({
      read: async (_org, objects) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      }),
    });
    const saved = await send('dataops:anonymization-template:save', {
      name: 'names',
      rules: ['Contact.LastName', 'EmailMessage.FromName', 'FeedItem.Title'].map(
        (fieldPattern) => ({ fieldPattern, ruleType: 'fake' }),
      ),
    });
    templateId = (saved.template as { id: string }).id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  async function send(
    type: string,
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const posted = vi.mocked(deps.broker.postToWebview);
    posted.mockClear();
    await handler.handle(
      inboundRequest({
        id: `${type}-${String(Math.random()).slice(2)}`,
        type,
        timestamp: Date.now(),
        payload,
      } as unknown as BaseMessage),
    );
    const answer = posted.mock.calls
      .map(([message]) => message as unknown as { type: string; payload: Record<string, unknown> })
      .filter((message) => message.type === `${type}:response` || message.type.endsWith('error'))
      .at(-1);
    if (!answer) throw new Error(`${type} was not answered`);
    return answer.payload;
  }

  const mask = async (objects: string[], more: Record<string, unknown> = {}): Promise<Result> =>
    (await send('dataops:anonymize', {
      orgId: ORG,
      templateId,
      objects,
      snapshot: true,
      ...more,
    })) as unknown as Result;
  const covered = async (objects: string[], more: Record<string, unknown> = {}) =>
    (await send('dataops:anonymize:coverage', {
      orgId: ORG,
      templateId,
      objects,
      ...more,
    })) as unknown as Coverage;
  const updated = (org: SlicedOrg): string[] =>
    org.journal.flatMap(({ kind, ids = [] }) => (kind === 'update' ? ids : []));

  it('says before it how many emails of them there are, and shows and counts the drafts alone', async () => {
    const objects = ['Contact', 'EmailMessage'];

    const coverage = await covered(objects);
    expect(coverage.objects).toMatchObject([
      { objectApiName: 'Contact', count: 1 },
      { objectApiName: 'EmailMessage', count: 1, neverChanged: 2 },
    ]);
    expect(coverage.objects[0]).not.toHaveProperty('neverChanged');
    expect(coverage).not.toHaveProperty('nothingToChange');

    const preview = (await send('dataops:anonymize:preview', {
      orgId: ORG,
      templateId,
      objects,
    })) as unknown as DataOpsAnonymizePreviewResponse['payload'];
    expect(preview.objects[1].rows.map(({ id }) => id)).toEqual([email(3, DRAFT).Id]);
  });

  it.each([
    ['kept their values', true, /restore the values it kept first/, false],
    ['kept none of them', false, /it kept no copy of their values, so no masking finds/, false],
    // They have the names they had: nothing is to be restored first, nor lost.
    ['was refused every one', true, /--anonymize-everything, with no --object\. /, true],
    ['kept none and was refused every one', false, /with no --object\. /, true],
  ])(
    'says what is left to do of the tasks tied to the contacts, of a run that %s',
    async (_which, snapshot, way, refused) => {
      if (refused) ofAContact = { statusCode: 'CANNOT_UPDATE', message: 'a rule of the org' };
      const conn = await getJsforceConnection(ORG, deps.orgRegistry, deps.orgManager);
      const query = conn.query.bind(conn) as (...args: unknown[]) => unknown;
      vi.spyOn(conn, 'query').mockImplementation(((soql: string, ...rest: unknown[]) =>
        soql.startsWith('SELECT COUNT() FROM Task ')
          ? Promise.resolve({ totalSize: 2, done: true, records: [] })
          : query(soql, ...rest)) as never);

      const result = await mask(['Contact'], { snapshot });

      expect(result.tied).toContainEqual({ objectApiName: 'Task', records: 2 });
      expect(result.message).toMatch(way);
      expect(result.message.includes('restore the values')).toBe(snapshot && !refused);
      expect(result.message.includes('it kept no copy')).toBe(!snapshot && !refused);
    },
  );

  it('masks what the org lets it, sends it none of those emails, and names them as it ends', async () => {
    const result = await mask(['Contact', 'EmailMessage']);

    expect(updated(emails)).toEqual([email(3, DRAFT).Id]);
    expect(contacts.rows[0].LastName).not.toBe('Quist 1');
    expect(emails.rows.map((row) => row.FromName)).toEqual([
      'Quist 1',
      'Quist 2',
      expect.not.stringContaining('Quist'),
    ]);
    // They still hold what the masking was asked to take away: it is no success.
    expect(result).toMatchObject({
      status: 'partial',
      recordsProcessed: 2,
      recordsFailed: 0,
      recordsNotMasked: 2,
    });
    expect(result.objects).toMatchObject([
      { objectApiName: 'Contact', notMasked: 0 },
      { objectApiName: 'EmailMessage', total: 1, processed: 1, notMasked: 2, neverChanged: 2 },
    ]);
    expect(result.message).toContain('2 EmailMessage');
    expect(result.message).toContain('Salesforce lets no one change an email sent or received');
    expect(result.message).toContain('--objects EmailMessage --dry-run');
    expect(result.message).not.toMatch(/resume/i);
    expect(new AuditTrailStore(deps.configStore).list().entries[0]).toMatchObject({
      outcome: 'partial',
      objects: [
        { objectApiName: 'Contact', updated: 1 },
        { objectApiName: 'EmailMessage', updated: 1, failed: 0, notSent: 2 },
      ],
    });
  });

  it.each([
    ['of whole objects', {}],
    ['in slices', { snapshot: undefined, slices: true }],
  ])('leaves nothing to resume for them, %s', async (_which, how) => {
    await mask(['Contact', 'EmailMessage'], how);

    const after = await covered(['Contact', 'EmailMessage']);
    expect(after).not.toHaveProperty('checkpoint');
    expect(after).not.toHaveProperty('waiting');
    expect(after).not.toHaveProperty('sliceSet');
  });

  it('is refused before it writes when there is nothing else to mask, with what can be done', async () => {
    emails.rows.pop();

    const coverage = await covered(['EmailMessage']);
    expect(coverage.objects).toMatchObject([{ count: 0, neverChanged: 2 }]);
    expect(coverage.nothingToChange).toMatchObject({ code: 'RECORDS_NEVER_CHANGED' });
    // Asked from the page, or not: each is told what it can do where it is.
    const onPage = await mask(['EmailMessage'], { fromPage: true });
    expect(onPage).toMatchObject(coverage.nothingToChange ?? {});
    expect(onPage.message).toMatch(/^Nothing was masked: .*2 EmailMessage.*Emptying tab/);
    const refused = await mask(['EmailMessage']);
    expect(refused).toMatchObject({ code: 'RECORDS_NEVER_CHANGED' });
    expect(refused.message).toContain('--objects EmailMessage --dry-run');
    expect(updated(emails)).toEqual([]);
    expect(await covered(['EmailMessage'])).not.toHaveProperty('waiting');
    expect(new AuditTrailStore(deps.configStore).list().entries[0]).toMatchObject({
      outcome: 'stopped',
      details: { code: 'RECORDS_NEVER_CHANGED' },
    });
  });

  it('in a pipeline, is simulated with those emails said, and refused where there is nothing else', async () => {
    const request = {
      orgId: ORG,
      templateId,
      object: 'EmailMessage',
      pipeline: { name: 'Nightly' },
      answer: { approved: true },
    } as const;

    await expect(handler.previewMaskingForPipeline(request)).resolves.toMatchObject({
      objects: [{ objectApiName: 'EmailMessage', records: 1, neverChanged: 2 }],
    });
    emails.rows.pop();
    await expect(handler.previewMaskingForPipeline(request)).rejects.toMatchObject({
      code: 'RECORDS_NEVER_CHANGED',
    });
  });

  describe('resumed from a run that knew none of them, refused all it sent', () => {
    const HOW: Array<[string, Record<string, unknown>]> = [
      ['of whole objects', {}],
      ['in slices', { snapshot: undefined, slices: true }],
    ];
    /** Each of them still a draft as that run sent it, refused, and kept to try again. */
    const sentAndRefused = async (count: number, how: Record<string, unknown>): Promise<string> => {
      emails.rows.splice(
        0,
        Infinity,
        ...Array.from({ length: count }, (_, i) => email(i + 1, DRAFT)),
      );
      for (const { Id } of emails.rows) emails.refuse.set(Id, 'Not now.');
      await mask(['EmailMessage'], how);
      const { checkpoint } = await covered(['EmailMessage']);
      emails.refuse.clear();
      emails.journal.length = 0;
      return String(checkpoint?.id);
    };
    const resume = (how: Record<string, unknown>, resumeFrom: string): Promise<Result> =>
      mask(['EmailMessage'], { ...how, snapshot: undefined, resumeFrom });
    const nothingToResume = async (): Promise<void> => {
      const after = await covered(['EmailMessage']);
      expect(after).not.toHaveProperty('checkpoint');
      expect(after).not.toHaveProperty('waiting');
      expect(after).not.toHaveProperty('sliceSet');
    };

    it.each(HOW)('counts each once, sends none again, and ends, %s', async (_which, how) => {
      const stopped = await sentAndRefused(3, how);
      for (const row of emails.rows) row.Status = SENT;

      const result = await resume(how, stopped);

      expect(result).toMatchObject({ status: 'partial', recordsFailed: 0, recordsNotMasked: 3 });
      expect(result.objects).toMatchObject([{ failed: 0, notMasked: 3, neverChanged: 3 }]);
      expect(result.message).toContain('Not masked: 3 EmailMessage, which no one may change');
      expect(updated(emails)).toEqual([]);
      await nothingToResume();
    });

    it.each(HOW)('masks the drafts among them, %s', async (_which, how) => {
      const stopped = await sentAndRefused(3, how);
      for (const row of emails.rows.slice(1)) row.Status = SENT;

      const result = await resume(how, stopped);

      expect(result.objects).toMatchObject([{ processed: 1, notMasked: 2, neverChanged: 2 }]);
      expect(updated(emails)).toEqual([email(1, DRAFT).Id]);
      await nothingToResume();
    });

    it('in slices, sends none of the slice it stopped in, and takes no slice of the others', async () => {
      const how = { snapshot: undefined, slices: true };
      rowsPerSlice = 300;
      // The org's day ends it after its first two hundred.
      afterEmails = () => (contacts.limitInfo = { apiUsage: { used: 99, limit: 100 } });
      const stopped = await sentAndRefused(400, how);
      contacts.limitInfo = undefined;
      for (const row of emails.rows) row.Status = SENT;
      // The set of such a run is held to no filter: it took every email.
      const sets = new BackupSetStore(deps.configStore);
      const set = sets.openFor(ORG, templateId);
      delete set?.objects[0].where;
      if (set) sets.save(set);

      const result = await resume(how, stopped);

      expect(result.objects).toMatchObject([{ failed: 0, notMasked: 400, neverChanged: 400 }]);
      expect(updated(emails)).toEqual([]);
      expect(sets.list().map(({ objects }) => objects[0].slices.length)).toEqual([1]);
      await nothingToResume();
    });
  });

  describe('of an object known by that refusal alone', () => {
    const NEVER = { statusCode: 'INVALID_OPERATION', message: 'operation is not allowed' };

    it.each([
      ['of whole objects', {}],
      ['in slices', { snapshot: undefined, slices: true }],
    ])('fails without a resume the org would refuse the same way, %s', async (_which, how) => {
      ofAPost = NEVER;

      const result = await mask(['FeedItem'], how);

      expect(result).toMatchObject({ status: 'failure', recordsFailed: 2, recordsNotMasked: 2 });
      const notAllowed = { codes: ['INVALID_OPERATION'], ids: [post(1).Id, post(2).Id] };
      expect(result.objects).toMatchObject([{ failed: 2, notMasked: 2, notAllowed }]);
      expect(result.message).toContain(
        `The org refused 2 FeedItem under INVALID_OPERATION (${notAllowed.ids.join(', ')})`,
      );
      expect(result.message).not.toMatch(/--objects|no one|--resume|Resume/);
      const after = await covered(['FeedItem']);
      expect(after).not.toHaveProperty('checkpoint');
      expect(after).not.toHaveProperty('waiting');
      expect(after).not.toHaveProperty('sliceSet');
    });

    it.each([
      ['of whole objects', {}],
      ['in slices', { snapshot: undefined, slices: true }],
    ])('ends one that stopped before it was known so, once resumed, %s', async (_which, how) => {
      ofAPost = { statusCode: 'UNABLE_TO_LOCK_ROW', message: 'unable to lock this row' };
      await mask(['FeedItem'], how);
      const { checkpoint } = await covered(['FeedItem']);
      expect(checkpoint).toBeDefined();
      ofAPost = NEVER;

      const again = await mask(['FeedItem'], {
        ...how,
        snapshot: undefined,
        resumeFrom: checkpoint?.id,
      });

      expect(again.objects).toMatchObject([{ failed: 2, notAllowed: { records: 2 } }]);
      const after = await covered(['FeedItem']);
      expect(after).not.toHaveProperty('checkpoint');
      expect(after).not.toHaveProperty('waiting');
      expect(after).not.toHaveProperty('sliceSet');
    });

    it('and keeps a resume for the records refused beside them for another reason', async () => {
      ofAPost = NEVER;
      posts.refuse.set(post(1).Id, 'Not now.');

      const result = await mask(['FeedItem']);

      expect(result.objects).toMatchObject([
        { failed: 2, notMasked: 2, notAllowed: { records: 1 } },
      ]);
      const { checkpoint } = await covered(['FeedItem']);
      expect(checkpoint?.objects).toMatchObject([{ objectApiName: 'FeedItem', toRetry: 1 }]);
    });
  });
});
