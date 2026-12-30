import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AutomaticMaskingPlan, BaseMessage } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { SlicedOrg, type SlicedRow } from '../../test/slicedOrg.js';
import {
  editStoppingPoint,
  keptByEarlierVersion,
  stoppingPointOf,
} from '../../test/keptMaskings.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * The rules of the automatic masking template after a run that stopped: they
 * are drawn from the org as a run starts, and the store keeps those of a run
 * that left records behind. A resume of that run masks with them; every other
 * run, whatever asked for it, masks with what the org says that day.
 */

const TEMPLATE = 'tpl-auto-personal';

/** A contact of the org, its title the org's admin may classify later. */
function contact(n: number, lastName: string): SlicedRow {
  return {
    Id: `003${String(n).padStart(12, '0')}AAA`,
    FirstName: `First${n}`,
    LastName: lastName,
    Email: `person${n}@example.com`,
    Phone: '+33 1 00 00 00 00',
    Title: `Head nurse, ward ${n}`,
    CreatedDate: '2020-01-01T00:00:00.000Z',
  };
}

/** The first contact of the run that stops, which a validation rule refuses. */
const REFUSED = contact(1, 'Quist 1').Id;

interface Posted {
  type: string;
  payload: Record<string, unknown>;
}

describe('the rules of the automatic template after a run that stopped', () => {
  let dir: string;
  let config: ConfigStore;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let org: SlicedOrg;
  /** The fields the org shows the user, taken away as an admin does. */
  let fields: string[];
  /** The fields the org classifies as personal. */
  let classified: Set<string>;

  /** Whether the org gives an error for each describe, as it does while it is moved. */
  let unreadable: boolean;

  /** Open the connections on an org: its rows, and which fields its admin classified. */
  function connectTo(to: SlicedOrg): void {
    const { describe, ...connection } = to.connection as Record<string, unknown> & {
      describe: () => Promise<unknown>;
    };
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...connection,
      describe: async () => {
        if (unreadable) throw new Error('UNKNOWN_EXCEPTION: an unexpected error occurred');
        return describe();
      },
      tooling: {
        query: async () => ({
          done: true,
          records: [...classified].map((QualifiedApiName) => ({
            EntityDefinition: { QualifiedApiName: 'Contact' },
            QualifiedApiName,
            ComplianceGroup: 'PII',
          })),
        }),
      },
    } as never);
  }

  function newHandler(onCommandLine = true): DataOpsHandler {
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
      services: { getSandforgeSetting: (_key: string, fallback: unknown) => fallback },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: vi.fn(async () => false) }),
        backgroundRegistry: new BackgroundOperationRegistry(),
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    const made = new DataOpsHandler(deps);
    made.setBackupRecordStore(new BackupRecordStore(nodeBackupFiles(dir)));
    made.setDuplicatesSettle(0);
    made.setTargetAutomation({
      read: async () => ({
        objectsRead: ['Contact'],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      }),
    });
    made.setOnCommandLine(onCommandLine);
    return made;
  }

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'sandforge-automatic-rules-'));
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    // Last names no masking makes up: its own begin with Ash or Birch among others,
    // and a masked contact would come under the filter of the next run.
    const rows = [contact(1, 'Quist 1'), contact(2, 'Quist 2'), contact(3, 'Zeller 3')];
    fields = Object.keys(rows[0]);
    classified = new Set();
    org = new SlicedOrg(rows, { fields });
    unreadable = false;
    connectTo(org);
    handler = newHandler();
    org.refuse.set(REFUSED, 'A contact of ward 1 is not changed.');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  async function send(
    type: string,
    payload: Record<string, unknown>,
    id: string,
    by: DataOpsHandler = handler,
  ): Promise<Posted> {
    await by.handle(
      inboundRequest({
        id,
        type,
        timestamp: Date.now(),
        payload: { orgId: 'org-1', templateId: TEMPLATE, ...payload },
      } as BaseMessage),
    );
    const answer = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as Posted)
      .filter((m) => m.type === `${type}:response` || m.type === 'dataops:error')
      .at(-1);
    if (!answer) throw new Error(`${type} was not answered`);
    return answer;
  }

  const ofQuist = { objects: ['Contact'], where: "LastName LIKE 'Quist%'" };
  const ofZeller = { objects: ['Contact'], where: "LastName LIKE 'Zeller%'" };

  /** Where the run of the test stopped, as the store keeps it. */
  const stoppingPoint = () => stoppingPointOf<{ rules: unknown[] }>(config, 'org-1', TEMPLATE);

  /** A run that masks each contact it is asked but the refused one: its rules are kept. */
  async function runThatStops(asked: Record<string, unknown> = ofQuist, masked = 1): Promise<void> {
    const { payload } = await send('dataops:anonymize', { ...asked, snapshot: true }, 'run-1');
    expect(payload).toMatchObject({
      status: 'partial',
      recordsProcessed: masked,
      recordsNotMasked: 1,
    });
    expect(stoppingPoint()?.rules.length).toBeGreaterThan(0);
  }

  /** What this machine keeps of a run to resume: its checkpoint, its notes, its journal. */
  function kept(): string[] {
    const folder = path.join(dir, 'masking-journal');
    return [
      ...config.getKeysByPrefix('anonymization:checkpoint:'),
      ...config.getKeysByPrefix('anonymization:writing'),
      ...(existsSync(folder) ? readdirSync(folder) : []),
    ];
  }

  /** The fields a plan masks. */
  function masks(plan: unknown): string[] {
    return (plan as AutomaticMaskingPlan).rules.map((r) => r.fieldPattern.split('.')[1]);
  }

  /** How the plan masks the job title: read for the people it names, or replaced whole once classified. */
  function ofTheTitle(plan: unknown): string | undefined {
    return (plan as AutomaticMaskingPlan).rules.find((r) => r.fieldPattern === 'Contact.Title')
      ?.ruleType;
  }

  it('masks with another filter a field the org classified since', async () => {
    await runThatStops();
    classified.add('Title');

    const { payload } = await send('dataops:anonymize', { ...ofZeller, snapshot: true }, 'run-2');

    expect(payload).toMatchObject({ status: 'success', recordsProcessed: 1 });
    expect(ofTheTitle(payload.automatic)).toBe('fake');
    expect(payload.automatic).not.toHaveProperty('frozen');
    expect(org.row(contact(3, '').Id)?.Title).not.toBe('Head nurse, ward 3');
  });

  it('masks every record again with the rules of the day, asked without a resume', async () => {
    await runThatStops({ objects: ['Contact'] }, 2);
    classified.add('Title');
    org.refuse.clear();

    const coverage = await send('dataops:anonymize:coverage', { objects: ['Contact'] }, 'cover');
    expect(ofTheTitle(coverage.payload.automatic)).toBe('fake');
    const { payload } = await send(
      'dataops:anonymize',
      { objects: ['Contact'], snapshot: true },
      'run-2',
    );

    expect(payload).toMatchObject({ status: 'success', recordsProcessed: 3 });
    expect(org.rows.map((row) => row.Title)).not.toContain('Head nurse, ward 1');
    expect(org.rows.map((row) => row.Title)).not.toContain('Head nurse, ward 2');
    // It ended: nothing of the run before it is kept.
    expect(kept()).toEqual([]);
  });

  it('resumes the run with the rules it started with, and names what the resume leaves', async () => {
    await runThatStops();
    classified.add('Title');
    org.refuse.clear();

    // What the page asks: what a run would mask, and beside it what a resume would.
    const page = (await send('dataops:anonymize:coverage', ofQuist, 'cover')).payload;
    expect(ofTheTitle(page.automatic)).toBe('fake');
    const checkpoint = page.checkpoint as Record<string, unknown>;
    expect(checkpoint).toMatchObject({
      id: 'run-1',
      automatic: { frozen: true },
      recognizedSince: ['Contact.Title'],
    });
    expect(ofTheTitle(checkpoint.automatic)).toBe('redact');
    // What a line with --resume asks: the rules of the resume itself.
    const line = (await send('dataops:anonymize:coverage', { ...ofQuist, resume: true }, 'cover-2'))
      .payload;
    expect(line.automatic).toEqual(checkpoint.automatic);

    const { payload } = await send(
      'dataops:anonymize',
      { ...ofQuist, resumeFrom: 'run-1' },
      'run-2',
    );
    expect(payload).toMatchObject({ status: 'success', recordsProcessed: 1 });
    expect(masks(payload.automatic)).toEqual(masks(checkpoint.automatic));
    expect(org.row(REFUSED)?.LastName).not.toBe('Quist 1');
    expect(org.row(REFUSED)?.Title).toBe('Head nurse, ward 1');
    expect(kept()).toEqual([]);
  });

  it('says what a resume leaves is not known when the org does not answer', async () => {
    await runThatStops();
    // A window opened since: it has no plan of its own yet.
    handler = newHandler();
    unreadable = true;

    const { payload } = await send('dataops:anonymize:coverage', { ...ofQuist, resume: true }, 'c');
    expect(payload.checkpoint).toMatchObject({ id: 'run-1' });
    expect(payload.checkpoint).not.toHaveProperty('recognizedSince');
    expect((payload.checkpoint as Record<string, unknown>).recognizedSinceUnread).toContain(
      'UNKNOWN_EXCEPTION',
    );
  });

  it('refuses a resume whose field the org no longer shows, and masks every record without it', async () => {
    await runThatStops({ objects: ['Contact'] }, 2);
    fields.splice(fields.indexOf('Phone'), 1);
    org.refuse.clear();

    // Said by the dry run as by the resume: the field, and the line that works.
    const { payload: said } = await send(
      'dataops:anonymize:coverage',
      { objects: ['Contact'], resume: true },
      'cover',
    );
    expect(said).not.toHaveProperty('checkpoint');
    expect(said.resumeRefusedCode).toBe('MASKING_FIELDS_UNSEEN');
    // Named for the page, which says it in the language of the interface.
    expect(said.resumeRefusedGaps).toMatchObject({
      fieldsNotFound: [{ objectApiName: 'Contact', fieldApiName: 'Phone' }],
    });
    expect(said.resumeRefused).toContain('Contact.Phone');
    expect(said.resumeRefused).toContain(
      'or mask every record again with the rules the org gives now (the same line without --resume)',
    );
    const refused = await send(
      'dataops:anonymize',
      { objects: ['Contact'], resumeFrom: 'run-1' },
      'run-2',
    );
    expect(refused).toMatchObject({
      type: 'dataops:error',
      payload: { code: 'MASKING_FIELDS_UNSEEN', message: said.resumeRefused },
    });

    // The way out it names, played.
    const { payload } = await send(
      'dataops:anonymize',
      { objects: ['Contact'], snapshot: true },
      'run-3',
    );
    expect(payload).toMatchObject({ status: 'success', recordsProcessed: 3 });
    expect(kept()).toEqual([]);
  });

  it('resumes no run whose rules name the users, as a version before kept them, and gives it up', async () => {
    await runThatStops({ objects: ['Contact'] }, 2);
    // Kept as that version did, which said nothing of the objects asked for.
    keptByEarlierVersion(config, 'org-1', TEMPLATE);
    editStoppingPoint(config, 'org-1', TEMPLATE, (left) => ({
      ...left,
      rules: [
        ...(left.rules as unknown[]),
        { fieldPattern: 'User.Email', ruleType: 'fake', description: '' },
      ],
    }));
    org.refuse.clear();
    const written = org.journal.length;

    const refused = await send('dataops:anonymize', { resumeFrom: 'run-1' }, 'run-2');

    expect(refused).toMatchObject({
      type: 'dataops:error',
      payload: { code: 'OBJECT_NEVER_MASKED' },
    });
    expect(org.journal).toHaveLength(written);
    // What the refused resume leaves is given up as any other.
    expect(await send('dataops:anonymize', { abandon: true }, 'run-3')).toMatchObject({
      type: 'dataops:anonymize:response',
    });
    expect(kept()).toEqual([]);
  });

  it('gives up a run of whole objects that stopped, and says so once: what it kept leaves the store', async () => {
    await runThatStops();

    const { payload } = await send('dataops:anonymize', { abandon: true }, 'give-up');
    expect(payload).toMatchObject({ status: 'success', abandoned: true, recordsProcessed: 0 });
    expect(payload.message).toMatch(
      /^Masking run run-1 on ORG, stopped at \S+, is given up: no resume carries it on\./,
    );
    expect(payload.message).toContain('--restore run-1-snapshot');
    expect(kept()).toEqual([]);
    // Its values can still be put back.
    expect(config.has('backup:run-1-snapshot')).toBe(true);
    expect((await send('dataops:anonymize:coverage', ofQuist, 'cover')).payload).not.toHaveProperty(
      'checkpoint',
    );

    expect(await send('dataops:anonymize', { abandon: true }, 'again')).toMatchObject({
      type: 'dataops:error',
      payload: {
        code: 'NOTHING_TO_ABANDON',
        message: expect.stringMatching(
          /^No masking run of this template is open or stopped on ORG/,
        ),
      },
    });
  });

  it('gives up nothing of a run that still writes', async () => {
    let answer: Posted | undefined;
    org = new SlicedOrg([contact(1, 'Quist 1')], {
      fields,
      afterUpdate: () => {
        pending ??= send('dataops:anonymize', { abandon: true }, 'give-up').then((said) => {
          answer = said;
        });
      },
    });
    let pending: Promise<void> | undefined;
    connectTo(org);

    await send('dataops:anonymize', { ...ofQuist, snapshot: true }, 'run-1');
    await pending;
    expect(answer).toMatchObject({ type: 'dataops:error', payload: { code: 'BACKUP_BUSY' } });
    expect(answer?.payload.message).toContain('Masking run run-1 is still going on');
  });

  it('forgets a run once its resume is refused for a snapshot deleted since', async () => {
    await runThatStops();
    const listed = () => handler.waiting.saidOn('org-1')[0];
    expect(listed()).toHaveProperty('resume');
    config.delete('backup:run-1-snapshot');
    expect(listed()).toMatchObject({ id: 'run-1', notResumed: 'snapshotGone' });

    const { payload: said } = await send('dataops:anonymize:coverage', ofQuist, 'cover');
    expect(said).toMatchObject({ resumeRefusedCode: 'NOTHING_TO_RESUME', resumeGone: true });
    // Read alone, it is left where it is: the page says it for as long as it is asked.
    expect(stoppingPoint()).toBeDefined();

    const refused = await send('dataops:anonymize', { ...ofQuist, resumeFrom: 'run-1' }, 'run-2');
    expect(refused).toMatchObject({
      type: 'dataops:error',
      payload: { code: 'NOTHING_TO_RESUME', message: said.resumeRefused },
    });
    expect(kept()).toEqual([]);
  });

  it('names the run that stopped when the request is another than its own', async () => {
    await runThatStops();
    const { payload } = await send('dataops:anonymize:coverage', ofZeller, 'cover');
    expect(payload).not.toHaveProperty('checkpoint');
    expect(payload).not.toHaveProperty('resumeRefused');
    expect(payload.stoppedRun).toMatchObject({ id: 'run-1' });
  });

  it('masks nothing with rules other than those shown an hour before, and masks once they are', async () => {
    handler = newHandler(false);
    const shown = await send('dataops:anonymize:coverage', ofZeller, 'cover-1');
    expect(ofTheTitle(shown.payload.automatic)).toBe('redact');
    classified.add('Title');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61 * 60_000 });
    try {
      const refused = await send('dataops:anonymize', { ...ofZeller, snapshot: true }, 'run-1');
      expect(refused).toMatchObject({
        type: 'dataops:error',
        payload: {
          code: 'MASKING_RULES_CHANGED',
          message: expect.stringContaining('Contact.Title') as string,
        },
      });
      expect(org.row(contact(3, '').Id)?.LastName).toBe('Zeller 3');

      const again = await send('dataops:anonymize:coverage', ofZeller, 'cover-2');
      expect(ofTheTitle(again.payload.automatic)).toBe('fake');
      const { payload } = await send('dataops:anonymize', { ...ofZeller, snapshot: true }, 'run-2');
      expect(payload).toMatchObject({ status: 'success', recordsProcessed: 1 });
      expect(org.row(contact(3, '').Id)?.Title).not.toBe('Head nurse, ward 3');
    } finally {
      vi.useRealTimers();
    }
  });

  it('masks a pipeline’s step with what the org says as it runs, whatever a page was shown', async () => {
    await runThatStops();
    // A page left open on the template keeps the plan it showed.
    await send('dataops:anonymize:coverage', ofZeller, 'cover');
    classified.add('Title');

    const { result } = await handler.anonymizeForPipeline({
      orgId: 'org-1',
      templateId: TEMPLATE,
      object: ofZeller.objects[0],
      where: ofZeller.where,
      pipeline: { name: 'Nightly' },
      answer: { approved: false },
    });
    expect(result.status).toBe('success');
    expect(ofTheTitle(result.automatic)).toBe('fake');
    expect(org.row(contact(3, '').Id)?.Title).not.toBe('Head nurse, ward 3');
  });
});
