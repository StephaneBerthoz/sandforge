import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AutomaticMaskingPlan, BaseMessage, MaskingVerification } from '@sandforge/shared';
import { DataOpsHandler } from './DataOpsHandler.js';
import { DataOpsVerifyHandler } from './DataOpsVerifyHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { BackupRecordStore, nodeBackupFiles } from '../../modules/dataops/BackupRecordStore.js';
import { SlicedOrg, asOneOrg, type SlicedRow } from '../../test/slicedOrg.js';
import { fieldsClassified } from '../../test/noFieldClassified.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

/*
 * A masking of everything recognized, of records whose texts of one line name
 * the person they are tied to: the subject of a draft, the name of an
 * opportunity or of a custom record. The person's own record is not among the
 * objects it masks. A draft kept "Rappeler Cordelia Fairbourne" in its subject
 * beside a body that named someone made up, and the verification that followed
 * found nothing left.
 */

const CONTACT = '003000000000001AAA';
const DRAFT = '02s000000000001AAA';
const DEAL = '006000000000001AAA';
const VISIT = 'a00000000000001AAA';
const CREATED = '2020-01-01T00:00:00.000Z';
const WHO = 'Cordelia Fairbourne';

const REFERENCES: Readonly<Record<string, string>> = {
  RelationId: 'Contact',
  EmailMessageId: 'EmailMessage',
  ContactId: 'Contact',
  OpportunityId: 'Opportunity',
  Patient__c: 'Contact',
};

type Rows = Readonly<Record<string, SlicedRow>>;

/** The records of the org, `more` over them. */
const rowsOf = (more: Readonly<Record<string, Record<string, unknown>>> = {}): Rows => ({
  Contact: { Id: CONTACT, FirstName: 'Cordelia', LastName: 'Fairbourne', CreatedDate: CREATED },
  EmailMessage: {
    Id: DRAFT,
    Status: '5',
    Subject: `Rappeler ${WHO}`,
    TextBody: `Bonjour ${WHO}`,
    CreatedDate: CREATED,
    ...more.EmailMessage,
  },
  EmailMessageRelation: {
    Id: '0Es000000000001AAA',
    EmailMessageId: DRAFT,
    RelationId: CONTACT,
    RelationType: 'ToAddress',
  },
  Opportunity: {
    Id: DEAL,
    Name: `${WHO} - 1200 lamps`,
    NextStep: 'Commande ACME-2291',
    Reference__c: `${WHO} 12`,
    CreatedDate: CREATED,
    ...more.Opportunity,
  },
  OpportunityContactRole: {
    Id: '00K000000000001AAA',
    OpportunityId: DEAL,
    ContactId: CONTACT,
  },
  Visit__c: {
    Id: VISIT,
    Name: `Visite de ${WHO}`,
    Room__c: 'B 12',
    Patient__c: CONTACT,
    CreatedDate: CREATED,
    ...more.Visit__c,
  },
});

describe('DataOpsHandler — the texts of one line of a masking of everything recognized', () => {
  let folder: string;
  let deps: HandlerDeps;
  let handler: DataOpsHandler;
  let verifier: DataOpsVerifyHandler;
  let orgs: Record<string, SlicedOrg>;

  function connect(
    rows: Rows,
    facts: Record<string, { externalId?: boolean; length?: number }> = {},
    encrypted: readonly string[] = [],
    classified: readonly string[] = [],
  ): void {
    orgs = Object.fromEntries(
      Object.entries(rows).map(([objectApiName, row]) => [
        objectApiName,
        new SlicedOrg([row], {
          objectApiName,
          types: {
            TextBody: 'textarea',
            ...Object.fromEntries(encrypted.map((name) => [name, 'encryptedstring'])),
          },
          facts,
        }),
      ]),
    );
    const connection = asOneOrg(Object.values(orgs));
    const { describe: read, query } = connection as Record<
      string,
      (name: string, options?: unknown) => Promise<unknown>
    >;
    // The user reads what the org encrypts masked.
    connection.query = async (soql: string, options?: unknown) =>
      soql.includes('FROM UserPermissionAccess')
        ? { records: [{ PermissionsViewEncryptedData: false }], done: true, totalSize: 1 }
        : query(soql, options);
    connection.describe = async (name: string) => {
      const described = (await read(name)) as { fields: Array<{ name: string }> };
      return {
        ...described,
        fields: described.fields.map((field) =>
          REFERENCES[field.name]
            ? { ...field, type: 'reference', referenceTo: [REFERENCES[field.name]] }
            : field,
        ),
      };
    };
    connection.tooling = {
      query: async (soql: string) => {
        const byObject: Record<string, string[]> = {};
        for (const path of classified) {
          const [object, field] = path.split('.');
          (byObject[object] ??= []).push(field);
        }
        return fieldsClassified(soql, byObject);
      },
    };
    vi.mocked(getJsforceConnection).mockResolvedValue(connection as never);
  }

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'sandforge-one-line-'));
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
      services: { getSandforgeSetting: (_key: string, fallback: unknown) => fallback },
      infraServices: {
        productionGuard: new ProductionGuard({ requestConfirmation: vi.fn(async () => false) }),
        backgroundRegistry: new BackgroundOperationRegistry(),
      },
      nextId: () => String(++ids),
    } as unknown as HandlerDeps;
    handler = new DataOpsHandler(deps);
    verifier = new DataOpsVerifyHandler(deps);
    const store = new BackupRecordStore(nodeBackupFiles(folder));
    handler.setBackupRecordStore(store);
    verifier.setBackupRecordStore(store);
    handler.setDuplicatesSettle(0);
    handler.setTargetAutomation({
      read: async (_org: string, objects: readonly string[]) => ({
        objectsRead: [...objects],
        objects: [],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      }),
    } as never);
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  async function ask(type: string, payload: Record<string, unknown>, id = 'run-1') {
    const by = type === 'dataops:anonymize:verify' ? verifier : handler;
    await by.handle(
      inboundRequest({
        id,
        type,
        timestamp: Date.now(),
        payload: { orgId: 'org-1', ...payload },
      } as BaseMessage),
    );
    const answer = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([m]) => m as unknown as BaseMessage & { payload: Record<string, unknown> })
      .filter((m) => m.type === `${type}:response` || m.type.endsWith('error'))
      .at(-1);
    return answer?.payload ?? {};
  }

  const mask = (object: string) =>
    ask('dataops:anonymize', {
      templateId: 'tpl-auto-personal',
      objects: [object],
      snapshot: true,
    });

  const verify = async (): Promise<MaskingVerification> =>
    (await ask(
      'dataops:anonymize:verify',
      { backupId: 'run-1-snapshot' },
      'verify-1',
    )) as unknown as MaskingVerification;

  it.each([
    ['EmailMessage', 'Subject', /^Rappeler (?!Cordelia)\p{Lu}\S+ (?!Fairbourne)\p{Lu}\S+$/u],
    ['Opportunity', 'Name', /^(?!Cordelia)\p{Lu}\S+ (?!Fairbourne)\p{Lu}\S+ - 1200 lamps$/u],
    ['Visit__c', 'Name', /^Visite de (?!Cordelia)\p{Lu}\S+ (?!Fairbourne)\p{Lu}\S+$/u],
  ])(
    'takes the name of the person a record is tied to out of the %s.%s, and verifies it clean',
    async (object, field, masked) => {
      connect(rowsOf());

      expect(await mask(object)).toMatchObject({ status: 'success', recordsProcessed: 1 });

      expect(orgs[object].rows[0][field]).toMatch(masked);
      expect(await verify()).toMatchObject({ verdict: 'clean' });
    },
  );

  it('gives the person one made-up name in the subject and in the text of their email', async () => {
    connect(rowsOf());
    await mask('EmailMessage');
    const { Subject, TextBody } = orgs.EmailMessage.rows[0];
    expect(String(TextBody).replace('Bonjour ', '')).toBe(String(Subject).replace('Rappeler ', ''));
  });

  it('names the texts it cut to the length of their field, with the records the org took', async () => {
    const TextBody = 'Ask jo@corp.test, second floor';
    connect(rowsOf({ EmailMessage: { TextBody } }), { TextBody: { length: 40 } });

    const masked = await mask('EmailMessage');

    expect(orgs.EmailMessage.rows[0].TextBody).toMatch(/^Ask [^\s@]+@example\.invalid,$/);
    expect(masked).toMatchObject({ objects: [{ textsCut: { TextBody: 1 } }] });
    expect(masked.message).toContain(
      ' Cut to the length of their field, their end left out: EmailMessage.TextBody (1 record(s)). ',
    );
    // One that fits is not named.
    connect(rowsOf({ EmailMessage: { TextBody } }), { TextBody: { length: 255 } });
    expect(JSON.stringify(await mask('EmailMessage'))).not.toMatch(/textsCut|their end left out/);
  });

  it('writes none of the codes a text of one line holds over', async () => {
    connect(rowsOf());
    await mask('Opportunity');
    expect(orgs.Opportunity.rows[0].NextStep).toBe('Commande ACME-2291');
    await mask('Visit__c');
    expect(orgs.Visit__c.rows[0].Room__c).toBe('B 12');
  });

  it('leaves an encrypted text it reads masked, names it before the run, and its verification says it read none of it', async () => {
    connect(rowsOf({ Visit__c: { Known_As__c: 'XXXXXXXX' } }), {}, ['Known_As__c']);

    const masked = await mask('Visit__c');

    // A rule on it had the run refused whole: the values it writes over could not be kept.
    expect(masked).toMatchObject({ status: 'success', recordsProcessed: 1 });
    expect((masked.automatic as AutomaticMaskingPlan).encryptedLeft).toEqual([
      { objectApiName: 'Visit__c', fieldApiName: 'Known_As__c' },
    ]);
    expect(orgs.Visit__c.rows[0].Known_As__c).toBe('XXXXXXXX');
    const { verdict, objects } = await verify();
    expect(objects[0].textsNotRead).toEqual(['Known_As__c']);
    expect(verdict).toBe('incomplete');
  });

  it('leaves an External ID as it is, names it before the run, and its verification finds the name it holds', async () => {
    connect(rowsOf(), { Reference__c: { externalId: true } });

    const { automatic } = await mask('Opportunity');

    expect((automatic as AutomaticMaskingPlan).keysLeft).toEqual([
      { objectApiName: 'Opportunity', fieldApiName: 'Reference__c' },
    ]);
    expect(orgs.Opportunity.rows[0].Reference__c).toBe(`${WHO} 12`);
    const { verdict, objects } = await verify();
    expect(verdict).toBe('left');
    expect(objects[0].elsewhere).toEqual([
      { fieldApiName: 'Reference__c', as: 'name', records: 1, ids: [DEAL] },
    ]);
  });

  it('empties that External ID once the org classifies it as personal, and its verification finds nothing left', async () => {
    connect(rowsOf(), { Reference__c: { externalId: true } }, [], ['Opportunity.Reference__c']);

    const { automatic } = await mask('Opportunity');

    expect(automatic).not.toHaveProperty('keysLeft');
    expect(orgs.Opportunity.rows[0].Reference__c).toBeNull();
    expect(await verify()).toMatchObject({ verdict: 'clean' });
  });
});
