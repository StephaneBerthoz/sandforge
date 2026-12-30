import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BaseMessage } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { PipelineMaskingRequest } from './anonymizePipeline.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import type { UnreadClassificationQuestion } from '../../core/precheck/unreadClassification.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { fieldsClassified } from '../../test/noFieldClassified.js';
import { oneObjectHeld } from '../../test/oneObjectHeld.js';
import { SlicedOrg, type SlicedRow } from '../../test/slicedOrg.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * A masking of what is recognized as personal, in an org that does not say how
 * it classifies the fields of an object: a field its admin alone classified,
 * `Badge__c`, cannot be told from any other, and the masking ended a success
 * with its value left.
 */

const TEMPLATE = 'tpl-auto-personal';
/** What an org answers for the whole statement when the user may not read Setup. */
const REFUSED = 'INSUFFICIENT_ACCESS: insufficient access rights on object id';
const BADGE = 'B-1077';

function contact(n: number): SlicedRow {
  return {
    Id: `003${String(n).padStart(12, '0')}AAA`,
    FirstName: `First${n}`,
    LastName: `Quist ${n}`,
    Email: `person${n}@example.com`,
    Phone: '+33 1 00 00 00 00',
    Badge__c: BADGE,
    CreatedDate: '2020-01-01T00:00:00.000Z',
  };
}

interface Posted {
  type: string;
  payload: Record<string, unknown>;
}

describe('a masking the org does not say the classification of', () => {
  let dir: string;
  let config: ConfigStore;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let org: SlicedOrg;
  /** Whether the org gives its classification. */
  let readable: boolean;
  /** Whether it answers a read of it with no row, rather than a refusal, when it does not. */
  let silent: boolean;
  /** What the window is asked, and what it is answered; none, nobody is there. */
  let confirm: ReturnType<typeof vi.fn<(asked: UnreadClassificationQuestion) => Promise<boolean>>>;

  function newHandler(asks: boolean): DataOpsHandler {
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
        ...(asks ? { confirmUnreadClassification: confirm } : {}),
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
    made.setOnCommandLine(!asks);
    return made;
  }

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'sandforge-masking-unread-'));
    config = new ConfigStore(new InMemoryConfigStoreBackend());
    config.initialize();
    const rows = [contact(1), contact(2)];
    org = new SlicedOrg(rows, { fields: Object.keys(rows[0]) });
    readable = false;
    silent = false;
    confirm = vi.fn(async () => false);
    vi.mocked(getJsforceConnection).mockResolvedValue({
      ...org.connection,
      tooling: {
        query: async (soql: string) => {
          if (readable) return fieldsClassified(soql, { Contact: ['Badge__c'] });
          if (silent) return { done: true, records: [] };
          throw new Error(REFUSED);
        },
      },
    } as never);
    handler = newHandler(false);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  async function mask(payload: Record<string, unknown> = {}, id = 'run-1'): Promise<Posted> {
    await handler.handle(
      inboundRequest({
        id,
        type: 'dataops:anonymize',
        timestamp: Date.now(),
        payload: {
          orgId: 'org-1',
          templateId: TEMPLATE,
          objects: ['Contact'],
          snapshot: true,
          ...payload,
        },
      } as BaseMessage),
    );
    const answer = (deps.broker.postToWebview as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => c[0] as Posted)
      .filter((m) => m.type === 'dataops:anonymize:response' || m.type === 'dataops:error')
      .at(-1);
    if (!answer) throw new Error('The masking was not answered');
    return answer;
  }

  const badges = () => org.rows.map((row) => row.Badge__c);
  const names = () => org.rows.map((row) => row.LastName);
  const nothingWritten = () => {
    expect(org.journal.filter(({ kind }) => kind === 'update')).toEqual([]);
    expect(config.getKeysByPrefix('backup:')).toEqual([]);
    expect(names()).toEqual(['Quist 1', 'Quist 2']);
  };

  it('masks the field its admin classified once the org says it', async () => {
    readable = true;
    expect((await mask()).payload).toMatchObject({ status: 'success', recordsProcessed: 2 });
    expect(badges()).not.toContain(BADGE);
  });

  it('writes nothing while nobody accepted the object, and says what lets it through', async () => {
    const { type, payload } = await mask();

    expect(type).toBe('dataops:error');
    expect(payload.code).toBe('CLASSIFICATION_UNREAD');
    expect(payload.message).toBe(
      `ORG did not say how it classifies in Setup the fields of Contact (${REFUSED}). This ` +
        'masking writes over personal fields, and a field that classification alone names as ' +
        'personal would be left as the org holds it. Give the user SandForge connects to ORG ' +
        'as the permission View Setup and Configuration, then run again; or accept that such a ' +
        'field is left as it is: --accept-unread-classification Contact. Nothing was masked.',
    );
    nothingWritten();
  });

  it('writes nothing when the org answers no field of the object, which says nothing of them', async () => {
    silent = true;
    const { payload } = await mask();

    expect(payload.code).toBe('CLASSIFICATION_UNREAD');
    expect(payload.message).toContain(
      'did not say how it classifies in Setup the fields of Contact (the org listed no field there)',
    );
    nothingWritten();

    expect(
      (await mask({ acceptUnreadClassification: ['Contact'] }, 'run-2')).payload,
    ).toMatchObject({ status: 'success', recordsProcessed: 2 });
    expect(names()).not.toContain('Quist 1');
  });

  it('masks what it recognizes once the object is accepted by name, whatever its case', async () => {
    const { type, payload } = await mask({ acceptUnreadClassification: ['contact'] });

    expect(type).toBe('dataops:anonymize:response');
    expect(payload).toMatchObject({
      status: 'success',
      recordsProcessed: 2,
      automatic: { classificationRefused: [{ objectApiName: 'Contact', message: REFUSED }] },
    });
    expect(names()).not.toContain('Quist 1');
    expect(badges()).toEqual([BADGE, BADGE]);
  });

  it('is refused for the object no one named among those accepted', async () => {
    expect((await mask({ acceptUnreadClassification: ['Lead'] })).payload).toMatchObject({
      code: 'CLASSIFICATION_UNREAD',
    });
    nothingWritten();
  });

  it('asks in the window, on the object named, before Production Guard and the snapshot', async () => {
    handler = newHandler(true);
    expect((await mask()).payload).toMatchObject({ code: 'GUARD_DECLINED' });
    expect(confirm).toHaveBeenCalledWith({
      act: 'masking',
      org: 'ORG',
      unread: [{ objectApiName: 'Contact', message: REFUSED }],
    });
    nothingWritten();

    confirm.mockResolvedValue(true);
    expect((await mask({}, 'run-2')).payload).toMatchObject({ status: 'success' });
    expect(names()).not.toContain('Quist 1');
  });

  it('asks nothing for a template of written rules, which reads no classification', async () => {
    handler = newHandler(true);
    expect((await mask({ templateId: 'tpl-sandbox-scrub' })).payload).toMatchObject({
      status: 'success',
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('says of a resume that the org no longer gives its classification', async () => {
    readable = true;
    org.refuse.set(contact(1).Id, 'A contact is not changed.');
    expect((await mask()).payload).toMatchObject({ status: 'partial', recordsNotMasked: 1 });
    readable = false;
    org.refuse.clear();
    // A resume masks with the rules of the run that stopped, which the org had classified.
    const { payload } = await mask({ snapshot: false, resumeFrom: 'run-1' }, 'run-2');
    expect(payload).toMatchObject({
      status: 'success',
      recognizedSinceUnread: `Contact: ${REFUSED}`,
    });
    expect(badges()).not.toContain(BADGE);
  });

  it('refuses the step of a pipeline as its dry run says, the window asked nothing', async () => {
    handler = newHandler(true);
    const step: PipelineMaskingRequest = {
      orgId: 'org-1',
      templateId: TEMPLATE,
      object: 'Contact',
      pipeline: { name: 'Nightly' },
      answer: { approved: true },
    };
    const refused = {
      code: 'CLASSIFICATION_UNREAD',
      message: expect.stringContaining('from the DataOps page, which asks you') as string,
    };
    await expect(handler.previewMaskingForPipeline(step)).rejects.toMatchObject(refused);
    await expect(handler.anonymizeForPipeline(step)).rejects.toMatchObject(refused);
    expect(confirm).not.toHaveBeenCalled();
    nothingWritten();
  });

  describe('that names no object, the search for the others its admin classified refused', () => {
    /** The object its admin alone classified: no template that ships masks it. */
    const PATIENT = 'Patient__c';
    /** Whether the org answers which of its objects hold a field it classifies. */
    let searchable: boolean;

    /** The org of one object, the others of it empty, which says the classification of each asked by name. */
    function orgOf(objectApiName: string, rows: SlicedRow[]): void {
      org = new SlicedOrg(rows, { objectApiName, fields: Object.keys(rows[0]) });
      vi.mocked(getJsforceConnection).mockResolvedValue({
        ...oneObjectHeld(org, ['Contact', PATIENT]),
        tooling: {
          query: async (soql: string) => {
            if (soql.includes('!= null') && !searchable) throw new Error(REFUSED);
            return fieldsClassified(soql, { Contact: ['Badge__c'], [PATIENT]: ['Badge__c'] });
          },
        },
      } as never);
    }

    const patient: SlicedRow = {
      Id: 'a01000000000001AAA',
      Badge__c: BADGE,
      CreatedDate: '2020-01-01T00:00:00.000Z',
    };
    const updates = () => org.journal.filter(({ kind }) => kind === 'update');

    beforeEach(() => {
      searchable = false;
      orgOf('Contact', [contact(1), contact(2)]);
    });

    it('writes nothing, says what may be left, and the two ways through', async () => {
      const { type, payload } = await mask({ objects: undefined });

      expect(type).toBe('dataops:error');
      expect(payload.code).toBe('CLASSIFICATION_UNREAD');
      expect(payload.message).toBe(
        'ORG did not say which of its other objects hold a field its admin alone classified as ' +
          `personal in Setup (${REFUSED}). This masking writes over personal fields, and the ` +
          'records of such an object would be left as the org holds them. Give the user ' +
          'SandForge connects to ORG as the permission View Setup and Configuration, then run ' +
          'again; or name the object to mask, one a run: --object <Object>. Nothing was masked.',
      );
      nothingWritten();
    });

    it('writes nothing although the objects the templates mask hold no record', async () => {
      orgOf(PATIENT, [patient]);
      const { payload } = await mask({ objects: undefined });

      expect(payload.code).toBe('CLASSIFICATION_UNREAD');
      expect(payload.message).toContain('which of its other objects');
      expect(updates()).toEqual([]);

      searchable = true;
      expect((await mask({ objects: undefined }, 'run-2')).payload).toMatchObject({
        status: 'success',
        recordsProcessed: 1,
      });
      expect(badges()).not.toContain(BADGE);
    });

    it('is not let through by an object accepted, and goes once the object is named', async () => {
      orgOf(PATIENT, [patient]);
      expect(
        (await mask({ objects: undefined, acceptUnreadClassification: ['Contact', PATIENT] }))
          .payload,
      ).toMatchObject({ code: 'CLASSIFICATION_UNREAD' });
      expect(updates()).toEqual([]);

      expect((await mask({ objects: [PATIENT] }, 'run-2')).payload).toMatchObject({
        status: 'success',
        recordsProcessed: 1,
      });
      expect(badges()).not.toContain(BADGE);
    });

    it('asks it in the window, which goes on or stops there', async () => {
      handler = newHandler(true);
      expect((await mask({ objects: undefined })).payload).toMatchObject({
        code: 'GUARD_DECLINED',
      });
      expect(confirm).toHaveBeenCalledWith({
        act: 'masking',
        org: 'ORG',
        unread: [],
        search: REFUSED,
      });
      nothingWritten();

      confirm.mockResolvedValue(true);
      expect((await mask({ objects: undefined }, 'run-2')).payload).toMatchObject({
        status: 'success',
      });
      expect(names()).not.toContain('Quist 1');
    });

    it('refuses the step of a pipeline that names none, as its dry run says', async () => {
      const step: PipelineMaskingRequest = {
        orgId: 'org-1',
        templateId: TEMPLATE,
        pipeline: { name: 'Nightly' },
        answer: { approved: true },
      };
      const refused = {
        code: 'CLASSIFICATION_UNREAD',
        message: expect.stringContaining('from the DataOps page, which asks you') as string,
      };
      await expect(handler.previewMaskingForPipeline(step)).rejects.toMatchObject(refused);
      await expect(handler.anonymizeForPipeline(step)).rejects.toMatchObject(refused);
      nothingWritten();
    });
  });
});
