import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { archivingOrg } from './archivingOrg.js';
import { CalendarTarget, readCalendar } from './calendarOrg.js';
import { caseOrg } from './caseOrg.js';
import { compositeOrg } from './compositeOrg.js';
import { answeringDeliverability } from './deliverabilityOrg.js';
import { duplicateRuleOrg } from './duplicateRuleOrg.js';
import { EmptyFixtureOrg } from './emptyFixtureOrg.js';
import { selectRows } from './fakeSoql.js';
import { hiddenFlowDeps } from './hiddenFlowOrg.js';
import { idField, keptTargetOrg, textField } from './keptTargetOrg.js';
import { countingConnection, largeOrg } from './largeOrg.js';
import { limitTriggerOrg } from './limitTriggerOrg.js';
import { lockedParentOrg } from './lockedParentOrg.js';
import { connectionTo, DroppingOrg } from './droppingOrg.js';
import { MemoryFileOrg } from './memoryFileOrg.js';
import { followInFeed } from './followedOrg.js';
import { MemoryKnowledgeOrg } from './memoryKnowledgeOrg.js';
import { memoryPermissionOrg } from './memoryPermissionOrg.js';
import { MemoryRemovalOrg } from './memoryRemovalOrg.js';
import { MemoryRestoreOrg } from './memoryRestoreOrg.js';
import { parseSoql } from './memorySoql.js';
import { PersonAccountOrg } from './personAccountOrg.js';
import { QueryRootsOrg } from './queryRootsOrg.js';
import {
  MODE_VARIABLE,
  REAL_DESCRIBES_MODE,
  SURVEY_FILE_VARIABLE,
  forgetSurvey,
  readRefusal,
  realDescribe,
  realDescribesMode,
  surveyed,
  writeRefusal,
} from './realDescribes.js';
import { readBackOrg } from './readBackOrg.js';
import { restAndSoapOrg } from './restAndSoapOrg.js';
import { RuledContactsOrg } from './ruledContactsOrg.js';
import { SampleSourceOrg } from './sampleSourceOrg.js';
import { idOf as sharedId, SharedOrg } from './sharedOrg.js';
import { SlicedOrg } from './slicedOrg.js';
import { TeamSellingOrg } from './teamSellingOrg.js';
import { lookupField, textField as textOf, textsOrg } from './textsOrg.js';
import { tiedTargetOrg } from './tiedTargetOrg.js';
import { ValidationRulesOrg } from './validationRulesOrg.js';
import { contactId, writtenOverOrgs } from './writtenOverOrgs.js';

const FEED_ITEM = '0D5000000000001AAA';
const LINK = '06A000000000001AAA';
const ACCOUNT = '001000000000001AAA';
const OTHER_ACCOUNT = '001000000000002AAA';
const USER = '005000000000001AAA';
const FILE = '069000000000001AAA';
const RECORD_TYPE = '012000000000001AAA';
const THIS_FILE = 'src/test/realDescribes.test.ts';
const AT = '2026-01-01T00:00:00Z';

/** A validation rule a test gives an org: it refuses every record. */
const VALIDATION = {
  statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
  message: 'A rule of the org refuses it',
};

/** A read an org refuses whole, as a test tells a memory org to. */
const READ_REFUSED = {
  errorCode: 'INSUFFICIENT_ACCESS',
  message: 'insufficient access rights on object id',
};

beforeEach(() => forgetSurvey());

describe('the catalogue of real describes', () => {
  it('holds what a scratch org answered for the standard objects the modules touch', () => {
    expect(realDescribe('Account')?.fields.Name).toEqual([
      'string',
      'create',
      'update',
      'filter',
      'group',
      'sort',
    ]);
    expect(realDescribe('account')?.name).toBe('Account');
    // Captured from an org whose teams and splits are off: no opinion of them.
    expect(realDescribe('AccountTeamMember')).toBeUndefined();
    expect(realDescribe('Thing__c')).toBeUndefined();
  });

  it('refuses unless told otherwise: a fake org answers what the org would', () => {
    expect(REAL_DESCRIBES_MODE).toBe('refuse');
  });
});

describe('the mode every fake org answers in', () => {
  let held: string | undefined;

  beforeEach(() => {
    held = process.env[MODE_VARIABLE];
    delete process.env[MODE_VARIABLE];
  });

  afterEach(() => {
    if (held === undefined) delete process.env[MODE_VARIABLE];
    else process.env[MODE_VARIABLE] = held;
  });

  it("refuses, unless its variable says to survey, and a test's own word comes first", () => {
    expect(realDescribesMode({})).toBe('refuse');
    process.env[MODE_VARIABLE] = 'survey';
    expect(realDescribesMode({})).toBe('survey');
    expect(realDescribesMode({ mode: 'refuse' })).toBe('refuse');
    process.env[MODE_VARIABLE] = 'refused';
    expect(() => realDescribesMode({})).toThrow(/survey or refuse/);
  });

  it('switched to refusal for every fake org, a tied org refuses as the org does and describes the object as the org does', async () => {
    process.env[MODE_VARIABLE] = 'refuse';
    const org = tiedTargetOrg(USER);
    org.shape('ContentDocumentLink', {});
    const memory = new MemoryRemovalOrg();
    memory.add('ContentDocumentLink', { Id: LINK });

    const described = await org.conn.describe('ContentDocumentLink');

    expect((described.fields as Array<{ name: string }>).map(({ name }) => name)).toEqual([
      'Id',
      'SystemModstamp',
    ]);
    await expect(
      org.conn.query('SELECT Id, CreatedById FROM ContentDocumentLink'),
    ).rejects.toMatchObject({ errorCode: 'INVALID_FIELD' });
    await expect(
      memory.query('SELECT Id, CreatedById FROM ContentDocumentLink'),
    ).rejects.toMatchObject({ errorCode: 'INVALID_FIELD' });
    expect(surveyed()).toEqual([]);
  });
});

describe('the configuration of the org the catalogue was captured from', () => {
  it('judges no record type of an object that org gave none, nor a territory, partner or shared-activity column', () => {
    for (const object of ['Contact', 'Case', 'Lead', 'Task', 'Campaign']) {
      expect(
        readRefusal({ object, select: ['Id', 'RecordTypeId'], where: ['RecordTypeId'] }),
      ).toBeUndefined();
      expect(writeRefusal(object, 'create', { RecordTypeId: RECORD_TYPE })).toBeUndefined();
      expect(
        writeRefusal(object, 'update', { Id: ACCOUNT, RecordTypeId: RECORD_TYPE }),
      ).toBeUndefined();
    }
    expect(readRefusal({ object: 'Opportunity', select: ['Territory2Id'] })).toBeUndefined();
    expect(readRefusal({ object: 'Account', select: ['IsPartner'] })).toBeUndefined();
    expect(readRefusal({ object: 'Task', select: ['WhoCount'] })).toBeUndefined();
  });

  it('judges no column a Developer Edition added with its own functions, nor a permission of a license the catalogue lacks', () => {
    const added: Array<[string, string]> = [
      ['Case', 'SourceId'],
      ['Contact', 'IsPriorityRecord'],
      ['Event', 'ServiceAppointmentId'],
      ['Group', 'QueueRoutingConfigId'],
      ['Lead', 'IsPriorityRecord'],
      ['Product2', 'ProductClass'],
      ['Product2', 'Type'],
      ['PermissionSet', 'PermissionsAITestingUser'],
      ['Profile', 'PermissionsAITestingUser'],
      ['UserPermissionAccess', 'PermissionsAITestingUser'],
    ];
    for (const [object, field] of added) {
      expect(readRefusal({ object, select: ['Id', field] }), `${object}.${field}`).toBeUndefined();
    }
    // A permission column is not judged on the permission objects alone.
    expect(readRefusal({ object: 'User', select: ['PermissionsAITestingUser'] })).toMatchObject({
      fields: ['PermissionsAITestingUser'],
      errorCode: 'INVALID_FIELD',
    });
  });

  it("refuses a user's default currency in an org without multiple currencies", () => {
    const read = { object: 'User', select: ['DefaultCurrencyIsoCode'] };
    expect(readRefusal(read)).toBeUndefined();
    expect(readRefusal(read, { multiCurrency: false })).toMatchObject({
      fields: ['DefaultCurrencyIsoCode'],
      errorCode: 'INVALID_FIELD',
    });
  });

  it('judges a record type where that org held one, and still refuses a column no configuration gives', () => {
    expect(
      writeRefusal('Account', 'create', { Name: 'Acme', RecordTypeId: RECORD_TYPE }),
    ).toBeUndefined();
    expect(readRefusal({ object: 'Task', select: ['Name'] })).toMatchObject({
      fields: ['Name'],
      errorCode: 'INVALID_FIELD',
    });
    expect(readRefusal({ object: 'Contact', select: ['Territory2Id'] })).toMatchObject({
      fields: ['Territory2Id'],
    });
  });
});

describe('readRefusal', () => {
  it('refuses a feed item last modifier, which no feed item keeps', () => {
    expect(
      readRefusal({
        object: 'FeedItem',
        select: ['Id', 'ParentId', 'LastModifiedById'],
        where: ['Id'],
      }),
    ).toMatchObject({
      object: 'FeedItem',
      fields: ['LastModifiedById'],
      meets: 'select',
      errorCode: 'INVALID_FIELD',
      message: expect.stringMatching(/^No such column 'LastModifiedById' on entity 'FeedItem'\./),
    });
  });

  it('refuses a file link creator, which no file link keeps, in whichever clause it stands', () => {
    expect(readRefusal({ object: 'ContentDocumentLink', select: ['CreatedById'] })).toMatchObject({
      fields: ['CreatedById'],
      meets: 'select',
      errorCode: 'INVALID_FIELD',
    });
    expect(
      readRefusal({ object: 'ContentDocumentLink', select: [], where: ['CreatedById'] }),
    ).toMatchObject({ fields: ['CreatedById'], meets: 'where' });
  });

  it('reads what every org has, any case, and judges no custom field, no path and no object it does not hold', () => {
    expect(
      readRefusal({
        object: 'FeedItem',
        select: ['Id', 'createdbyid', 'CreatedDate', 'SystemModstamp'],
        where: ['ParentId', 'IsDeleted'],
        orderBy: ['Id'],
      }),
    ).toBeUndefined();
    expect(readRefusal({ object: 'Account', select: ['Region__c', 'Owner.Name'] })).toBeUndefined();
    expect(readRefusal({ object: 'Thing__c', select: ['Anything'] })).toBeUndefined();
  });

  // The org's words for these three are not probed yet: the refusal is held
  // to its code and its field, not to a sentence written from memory.
  it('refuses a field the org will not filter, sort or group by in that clause only', () => {
    expect(readRefusal({ object: 'Account', select: ['Description'] })).toBeUndefined();
    // The codes and words SF-C3-TARGET answered on 2026-12-06.
    expect(
      readRefusal({ object: 'Account', select: ['Id'], where: ['Description'] }),
    ).toMatchObject({
      fields: ['Description'],
      meets: 'where',
      errorCode: 'INVALID_FIELD',
      message: "field 'Description' can not be filtered in a query call",
    });
    expect(
      readRefusal({ object: 'Account', select: ['Id'], orderBy: ['Description'] }),
    ).toMatchObject({
      fields: ['Description'],
      meets: 'orderBy',
      errorCode: 'MALFORMED_QUERY',
      message: "field 'Description' can not be sorted in a query call",
    });
    expect(
      readRefusal({ object: 'Account', select: ['Id'], groupBy: ['CreatedDate'] }),
    ).toMatchObject({
      fields: ['CreatedDate'],
      meets: 'groupBy',
      errorCode: 'MALFORMED_QUERY',
      message: "field 'CreatedDate' can not be grouped in a query call",
    });
  });

  it('accepts a person account field and a currency by default, and refuses each in an org without them', () => {
    const read = {
      object: 'Account',
      select: ['PersonEmail', 'IsPersonAccount', 'CurrencyIsoCode'],
    };

    expect(readRefusal(read)).toBeUndefined();
    expect(readRefusal(read, { personAccounts: false })).toMatchObject({
      fields: ['PersonEmail'],
      errorCode: 'INVALID_FIELD',
    });
    expect(readRefusal(read, { personAccounts: false, multiCurrency: true })).toMatchObject({
      fields: ['PersonEmail'],
    });
    expect(
      readRefusal({ object: 'Contact', select: ['CurrencyIsoCode'] }, { multiCurrency: false }),
    ).toMatchObject({ fields: ['CurrencyIsoCode'] });
    expect(
      readRefusal({ object: 'RecordType', select: ['IsPersonType'] }, { personAccounts: false }),
    ).toMatchObject({ fields: ['IsPersonType'] });
    expect(
      readRefusal({ object: 'CurrencyType', select: ['IsoCode'] }, { multiCurrency: false }),
    ).toMatchObject({
      errorCode: 'INVALID_TYPE',
      message: "sObject type 'CurrencyType' is not supported.",
    });
  });

  it("accepts a state or country code where the org holds its text, unless the org's picklists are off", () => {
    const read = { object: 'Account', select: ['BillingStateCode', 'ShippingCountryCode'] };

    expect(readRefusal(read)).toBeUndefined();
    expect(readRefusal({ object: 'Lead', select: ['StateCode'] })).toBeUndefined();
    expect(readRefusal(read, { stateAndCountryPicklists: false })).toMatchObject({
      fields: ['BillingStateCode'],
      errorCode: 'INVALID_FIELD',
    });
    expect(readRefusal({ object: 'Account', select: ['NameCountryCode'] })).toMatchObject({
      fields: ['NameCountryCode'],
    });
  });
});

describe('writeRefusal', () => {
  it("refuses an account's creation date at its insert, as every org that does not let its user set audit fields does", () => {
    expect(
      writeRefusal('Account', 'create', { Name: 'Acme', CreatedDate: '2026-01-01T00:00:00Z' }),
    ).toEqual({
      object: 'Account',
      fields: ['CreatedDate'],
      meets: 'create',
      errorCode: 'INVALID_FIELD_FOR_INSERT_UPDATE',
      message:
        'Unable to create/update fields: CreatedDate. Please check the security settings of ' +
        'this field and verify that it is read/write for your profile or permission set.',
    });
  });

  it('names every field it will not write in one refusal, and leaves out the id of an update and the attributes', () => {
    expect(
      writeRefusal('ContentDocumentLink', 'update', {
        Id: LINK,
        attributes: { type: 'ContentDocumentLink' },
        LinkedEntityId: ACCOUNT,
        ContentDocumentId: '069000000000001AAA',
        ShareType: 'V',
      }),
    ).toMatchObject({ fields: ['LinkedEntityId', 'ContentDocumentId'], meets: 'update' });
    expect(writeRefusal('Account', 'update', { Id: ACCOUNT, Name: 'Acme' })).toBeUndefined();
    expect(
      writeRefusal('ContentDocumentLink', 'create', { LinkedEntityId: ACCOUNT }),
    ).toBeUndefined();
  });

  it('refuses a column the object does not have, and judges no custom field and no object it does not hold', () => {
    expect(writeRefusal('Task', 'create', { Name: 'Call' })).toMatchObject({
      fields: ['Name'],
      errorCode: 'INVALID_FIELD',
      message: "No such column 'Name' on sobject of type Task",
    });
    expect(writeRefusal('Account', 'create', { Region__c: 'EMEA' })).toBeUndefined();
    expect(writeRefusal('Thing__c', 'create', { Anything: 1 })).toBeUndefined();
  });

  it('lets a user set the audit fields at an insert where the org lets them, and never at an update', () => {
    const dated = {
      Name: 'Acme',
      CreatedDate: AT,
      CreatedById: USER,
      LastModifiedDate: AT,
      LastModifiedById: USER,
    };
    const audit = { auditFieldsOnInsert: true };

    expect(writeRefusal('Account', 'create', dated)).toMatchObject({
      fields: ['CreatedDate', 'CreatedById', 'LastModifiedDate', 'LastModifiedById'],
      errorCode: 'INVALID_FIELD_FOR_INSERT_UPDATE',
    });
    expect(writeRefusal('Account', 'create', dated, audit)).toBeUndefined();
    expect(
      writeRefusal('Account', 'update', { Id: ACCOUNT, CreatedDate: AT }, audit),
    ).toMatchObject({ fields: ['CreatedDate'] });
    expect(
      writeRefusal('Account', 'create', { Name: 'Acme', SystemModstamp: AT }, audit),
    ).toMatchObject({ fields: ['SystemModstamp'] });
    expect(writeRefusal('ContentDocumentLink', 'create', { CreatedDate: AT }, audit)).toMatchObject(
      { errorCode: 'INVALID_FIELD' },
    );
  });

  it('judges no field a record holds as undefined, which the JSON a write sends leaves out', () => {
    expect(
      writeRefusal('Account', 'create', { Name: 'A', CreatedDate: undefined }),
    ).toBeUndefined();
    expect(writeRefusal('Task', 'update', { Id: ACCOUNT, Name: undefined })).toBeUndefined();
  });

  it("writes a state code as its state's text writes, where the org's picklists hold it", () => {
    expect(writeRefusal('Account', 'create', { BillingStateCode: 'CA' })).toBeUndefined();
    expect(
      writeRefusal(
        'Account',
        'create',
        { BillingStateCode: 'CA' },
        { stateAndCountryPicklists: false },
      ),
    ).toMatchObject({ errorCode: 'INVALID_FIELD' });
  });
});

describe('the fake orgs, told to refuse as the org does', () => {
  it('a memory org refuses a feed item last modifier and a file link creator', async () => {
    const org = new MemoryRemovalOrg({}, { describes: { mode: 'refuse' } });
    org.add('FeedItem', { Id: FEED_ITEM, ParentId: ACCOUNT, CreatedById: USER });
    org.add('ContentDocumentLink', { Id: LINK, LinkedEntityId: ACCOUNT });

    await expect(
      org.query(`SELECT Id, LastModifiedById FROM FeedItem WHERE Id = '${FEED_ITEM}'`),
    ).rejects.toMatchObject({ errorCode: 'INVALID_FIELD', name: 'INVALID_FIELD' });
    await expect(
      org.query(`SELECT Id FROM ContentDocumentLink WHERE CreatedById = '${USER}'`),
    ).rejects.toMatchObject({ errorCode: 'INVALID_FIELD' });
    await expect(
      org.query(`SELECT Id, CreatedById FROM FeedItem WHERE Id = '${FEED_ITEM}'`),
    ).resolves.toMatchObject({ totalSize: 1 });
  });

  it("a memory org refuses a semi-join's inner column as the outer one", async () => {
    const org = new MemoryRemovalOrg({}, { describes: { mode: 'refuse' } });
    org.add('Account', { Id: ACCOUNT });
    org.add('ContentDocumentLink', { Id: LINK, LinkedEntityId: ACCOUNT });

    await expect(
      org.query(
        'SELECT Id FROM Account WHERE Id IN (SELECT LinkedEntityId FROM ContentDocumentLink ' +
          `WHERE CreatedById = '${USER}')`,
      ),
    ).rejects.toMatchObject({ errorCode: 'INVALID_FIELD' });
  });

  it('a memory org answers a refused read through the REST API as the org does, 400 and its words', async () => {
    const org = new MemoryRemovalOrg({}, { describes: { mode: 'refuse' } });
    org.add('FeedItem', { Id: FEED_ITEM });
    const soql = `SELECT LastModifiedById FROM FeedItem WHERE Id = '${FEED_ITEM}'`;

    await expect(
      org.request({
        method: 'GET',
        url: `/services/data/v66.0/query?q=${encodeURIComponent(soql)}`,
      }),
    ).rejects.toMatchObject({ errorCode: 'INVALID_FIELD' });
  });

  it("a memory org's update refuses a field the object never lets a user write", async () => {
    const org = new MemoryRemovalOrg({}, { describes: { mode: 'refuse' } });

    await expect(
      org.update('Account', [
        { Id: ACCOUNT, CreatedDate: '2026-01-01T00:00:00Z' },
        { Id: '001000000000002AAA', Name: 'Acme' },
      ]),
    ).resolves.toEqual([
      {
        id: ACCOUNT,
        success: false,
        errors: [
          {
            statusCode: 'INVALID_FIELD_FOR_INSERT_UPDATE',
            message: expect.stringMatching(/^Unable to create\/update fields: CreatedDate\./),
            fields: ['CreatedDate'],
          },
        ],
      },
    ]);
  });

  it("a restore org refuses an account's creation date at its insert and its system stamp at an update, and writes neither", async () => {
    const org = new MemoryRestoreOrg({}, { describes: { mode: 'refuse' } });
    org.add('Account', { Id: ACCOUNT, Name: 'Acme' });

    const made = await org.create('Account', [
      { Name: 'Made', CreatedDate: '2026-01-01T00:00:00Z' },
      { Name: 'Made too' },
    ]);
    const changed = await org.update('Account', [
      { Id: ACCOUNT, Name: 'Changed', SystemModstamp: '2026-01-01T00:00:00Z' },
    ]);

    expect(made).toEqual([
      {
        success: false,
        errors: [expect.objectContaining({ statusCode: 'INVALID_FIELD_FOR_INSERT_UPDATE' })],
      },
      expect.objectContaining({ success: true }),
    ]);
    expect(changed).toEqual([
      {
        id: ACCOUNT,
        success: false,
        errors: [expect.objectContaining({ fields: ['SystemModstamp'] })],
      },
    ]);
    expect(org.all('Account').map((row) => row.Name)).toEqual(['Acme', 'Made too']);
  });

  it('a restore org told to survey writes what the org would refuse, and counts it', async () => {
    const org = new MemoryRestoreOrg({}, { describes: { mode: 'survey' } });

    await org.create('Account', [{ Name: 'Made', CreatedDate: '2026-01-01T00:00:00Z' }]);

    expect(org.all('Account')).toHaveLength(1);
    expect(
      surveyed().map(({ fake, object, fields, meets }) => [fake, object, fields, meets]),
    ).toEqual([['memory', 'Account', ['CreatedDate'], 'create']]);
  });

  it("a restore org answers its own refusal of a write before the catalogue's", async () => {
    const org = new MemoryRestoreOrg({}, { describes: { mode: 'refuse' } });
    org.add('Account', { Id: ACCOUNT, Name: 'Acme' });
    org.refuseCreate = () => VALIDATION;
    org.refuseUpdate.set(ACCOUNT, VALIDATION);

    const made = await org.create('Account', [{ Name: 'Made', CreatedDate: AT }]);
    const changed = await org.update('Account', [{ Id: ACCOUNT, SystemModstamp: AT }]);

    expect(made).toEqual([{ success: false, errors: [VALIDATION] }]);
    expect(changed).toEqual([{ id: ACCOUNT, success: false, errors: [VALIDATION] }]);
  });

  it("a file org refuses a link's write the object never lets a user make, and makes none of it", async () => {
    const org = new MemoryFileOrg({}, { describes: { mode: 'refuse' } });
    org.add('Account', { Id: ACCOUNT });
    org.add('Account', { Id: OTHER_ACCOUNT });
    org.addFile({ documentId: FILE, title: 'Plan', links: [{ id: LINK, entityId: ACCOUNT }] });

    const made = await org.create('ContentDocumentLink', [
      { ContentDocumentId: FILE, LinkedEntityId: OTHER_ACCOUNT, ShareType: 'V', CreatedDate: AT },
    ]);
    const changed = await org.update('ContentDocumentLink', [
      { Id: LINK, LinkedEntityId: OTHER_ACCOUNT, Visibility: 'AllUsers' },
    ]);

    expect(made).toEqual([
      { success: false, errors: [expect.objectContaining({ statusCode: 'INVALID_FIELD' })] },
    ]);
    expect(changed).toEqual([
      {
        id: LINK,
        success: false,
        errors: [
          expect.objectContaining({
            statusCode: 'INVALID_FIELD_FOR_INSERT_UPDATE',
            fields: ['LinkedEntityId'],
          }),
        ],
      },
    ]);
    const links = await org.query(
      `SELECT Id, LinkedEntityId, ShareType FROM ContentDocumentLink WHERE ContentDocumentId = '${FILE}'`,
    );
    expect(links.records).toContainEqual({ Id: LINK, LinkedEntityId: ACCOUNT, ShareType: 'V' });
    expect(links.records.some((link) => link.LinkedEntityId === OTHER_ACCOUNT)).toBe(false);
  });

  it('a tied org refuses a feed item last modifier and a file link creator, though its shapes give every object both', async () => {
    const org = tiedTargetOrg(USER, { describes: { mode: 'refuse' } });
    org.shape('FeedItem', {});
    org.shape('ContentDocumentLink', {});

    await expect(
      org.conn.query(`SELECT Id, LastModifiedById FROM FeedItem WHERE Id IN ('${FEED_ITEM}')`),
    ).rejects.toMatchObject({ errorCode: 'INVALID_FIELD' });
    await expect(
      org.conn.query(`SELECT COUNT() FROM ContentDocumentLink WHERE CreatedById = '${USER}'`),
    ).rejects.toMatchObject({ errorCode: 'INVALID_FIELD' });
    await expect(org.conn.query('SELECT Id, CreatedById FROM FeedItem')).resolves.toMatchObject({
      totalSize: 0,
    });
  });

  it('a tied org describes an object it was given no columns for with those of its defaults the real one keeps', async () => {
    const org = tiedTargetOrg(USER, { describes: { mode: 'refuse' } });
    org.shape('ContentDocumentLink', {});
    org.shape('FeedItem', {});
    org.shape('Thing__c', {});
    org.shape('Task', { fields: ['Id', 'Subject', 'CreatedById'] });
    const names = async (object: string): Promise<string[]> =>
      ((await org.conn.describe(object)).fields as Array<{ name: string }>).map(({ name }) => name);

    expect(await names('ContentDocumentLink')).toEqual(['Id', 'SystemModstamp']);
    expect(await names('FeedItem')).toEqual([
      'Id',
      'CreatedById',
      'CreatedDate',
      'LastModifiedDate',
      'SystemModstamp',
    ]);
    expect(await names('Thing__c')).toEqual([
      'Id',
      'Name',
      'CreatedById',
      'CreatedDate',
      'LastModifiedDate',
      'LastModifiedById',
      'SystemModstamp',
    ]);
    expect(await names('Task')).toEqual(['Id', 'Subject', 'CreatedById']);
    await expect(
      org.conn.query('SELECT Id, SystemModstamp FROM ContentDocumentLink'),
    ).resolves.toMatchObject({ totalSize: 0 });
  });

  it('a tied org told to survey keeps describing every object with its defaults', async () => {
    const org = tiedTargetOrg(USER, { describes: { mode: 'survey' } });
    org.shape('ContentDocumentLink', {});

    const described = await org.conn.describe('ContentDocumentLink');

    expect((described.fields as Array<{ name: string }>).map(({ name }) => name)).toContain(
      'CreatedById',
    );
  });

  it("a tied org's update refuses a field the object never lets a user write", async () => {
    const org = tiedTargetOrg(USER, { describes: { mode: 'refuse' } });
    org.shape('Account', {});
    org.add('Account', { Id: ACCOUNT, Name: 'Acme' });

    const answers = await org.conn
      .sobject('Account')
      .update([{ Id: ACCOUNT, CreatedDate: '2026-01-01T00:00:00Z' }]);

    expect(answers).toEqual([
      {
        id: ACCOUNT,
        success: false,
        errors: [expect.objectContaining({ statusCode: 'INVALID_FIELD_FOR_INSERT_UPDATE' })],
      },
    ]);
    expect(org.row('Account', ACCOUNT)?.CreatedDate).toBeUndefined();
  });
});

/** The text sent in a field nobody writes: found in what a fake keeps, the record was written. */
const SENT = '2026-02-03T04:05:06.000Z';
const CASE = '500000000000001AAA';
const PERMISSION_SET = '0PS000000000001AAA';
const READ_FEED_ITEM = 'SELECT Id, LastModifiedById FROM FeedItem';

/**
 * A read of a column no org has, sent to each fake org that asks the
 * catalogue of a statement, or hands it on to one that does. The fake is
 * built as a test that says nothing of the catalogue builds it, and holds the
 * column itself: its own refusals let the statement through.
 */
const READS_OF_NO_COLUMN: Readonly<Record<string, () => Promise<unknown>>> = {
  'archivingOrg.ts': () => archivingOrg({ Task: [] })('SELECT Id, LastName FROM Task'),
  'calendarOrg.ts': async () => readCalendar({}, 'SELECT Id, LastName FROM Event'),
  'caseOrg.ts': () => caseOrg().queryRecords('dev', 'SELECT Id, LastName FROM Case LIMIT 1'),
  'compositeOrg.ts': () =>
    compositeOrg({
      tables: { FeedItem: [{ Id: FEED_ITEM, SystemModstamp: AT, LastModifiedById: USER }] },
    }).conn.query(READ_FEED_ITEM),
  'deliverabilityOrg.ts': () => {
    const soql = 'SELECT PermissionsEmailSingle, Name FROM UserPermissionAccess';
    const { request } = answeringDeliverability('withheld', async () => undefined);
    return request(`/query?${new URLSearchParams({ q: soql }).toString()}`);
  },
  'droppingOrg.ts': async () => {
    const { conn, close } = await connectionTo(new DroppingOrg());
    return Promise.resolve(conn.query('SELECT Id, LastName FROM Case')).finally(close);
  },
  'emptyFixtureOrg.ts': () =>
    new EmptyFixtureOrg([{ name: 'FeedItem', fields: [{ name: 'LastModifiedById' }] }]).count(
      `SELECT COUNT() FROM FeedItem WHERE LastModifiedById = '${USER}'`,
    ),
  'followedOrg.ts': () =>
    contactsOf(writtenOverOrgs(1).target).query(
      'SELECT Id, LastModifiedById, (SELECT FieldName FROM FeedTrackedChanges) FROM FeedItem ' +
        "WHERE Type = 'TrackedChange'",
    ),
  'readBackOrg.ts': () =>
    readBackOrg({ tables: { Case: [] } }).query('SELECT Id, LastName FROM Case'),
  'restAndSoapOrg.ts': async () =>
    (await restAndSoapOrg({ objectApiName: 'Case', fields: [] })).conn.query(
      'SELECT Id, LastName FROM Case',
    ),
  'writtenOverOrgs.ts': () =>
    contactsOf(writtenOverOrgs(1).target).query('SELECT Id, Nickname FROM Contact LIMIT 1'),
  'fakeSoql.ts': async () =>
    selectRows(
      { Case: [{ Id: CASE, Name: 'Late' }] },
      `SELECT Id, Name FROM Case WHERE Id IN ('${CASE}')`,
    ),
  'hiddenFlowOrg.ts': () =>
    hiddenFlowDeps('Task').query('tgt', 'SELECT Id, Namespace FROM FlowDefinitionView'),
  'keptTargetOrg.ts': () =>
    keptTargetOrg({ Order: [idField, textField('Nickname')] }, {}).deps.queryRecords(
      'tgt',
      "SELECT Id, Nickname FROM Order WHERE Id IN ('801000000000001AAA')",
    ),
  'largeOrg.ts': () => countingConnection(largeOrg()).conn.query('SELECT Id, Name FROM Case'),
  'memoryPermissionOrg.ts': () =>
    memoryPermissionOrg().connection.query(
      "SELECT Id, Subject FROM PermissionSet WHERE Name IN ('Sales')",
    ) as unknown as Promise<unknown>,
  'memoryRemovalOrg.ts': () => {
    const org = new MemoryRemovalOrg();
    org.add('FeedItem', { Id: FEED_ITEM, LastModifiedById: USER });
    return org.query(READ_FEED_ITEM);
  },
  'personAccountOrg.ts': () => {
    const org = new PersonAccountOrg().show('Case', 'Name');
    org.hold('Case', { Subject: 'Late' });
    return org.query('SELECT Id, Name FROM Case');
  },
  'queryRootsOrg.ts': () => {
    const org = new QueryRootsOrg();
    org.source.columns.set('FeedItem', ['Id', 'LastModifiedById']);
    return org.deps().queryRecords('src', READ_FEED_ITEM);
  },
  'ruledContactsOrg.ts': () => new RuledContactsOrg().connection.query(READ_FEED_ITEM),
  'sharedOrg.ts': () =>
    new SharedOrg(1).query(`SELECT Id, Nickname FROM Contact WHERE Id IN ('${sharedId(1)}')`),
  'sampleSourceOrg.ts': () => {
    const org = new SampleSourceOrg();
    org.add('FeedItem', { Id: FEED_ITEM, LastModifiedById: USER });
    return org.query(READ_FEED_ITEM);
  },
  'slicedOrg.ts': () => slicedFeedItems().query(READ_FEED_ITEM),
  'slicedOrg.ts, a count': () =>
    slicedFeedItems().query(`SELECT COUNT() FROM FeedItem WHERE LastModifiedById = '${USER}'`),
  'teamSellingOrg.ts': async () =>
    teamOrg().query(`SELECT Id, LastModifiedBy FROM Opportunity WHERE Id IN ('${ACCOUNT}')`),
  'textsOrg.ts': () => textsHeld().query('SELECT Id, LastName FROM Case'),
  'tiedTargetOrg.ts': () => {
    const org = tiedTargetOrg(USER);
    org.shape('FeedItem', { fields: ['Id', 'LastModifiedById'] });
    return org.conn.query(READ_FEED_ITEM);
  },
  'validationRulesOrg.ts': () => new ValidationRulesOrg([]).tooling(READ_FEED_ITEM),
};

/** A write sent to a fake org, and what the org holds after it, where it keeps what it is sent. */
interface SentWrite {
  readonly send: () => Promise<unknown>;
  readonly kept?: () => unknown;
}

/**
 * A record with a field nobody writes, sent through each path of each fake
 * org that asks the catalogue of a record. Built as the reads above.
 */
const WRITES_NOBODY_MAY: Readonly<Record<string, () => SentWrite>> = {
  'calendarOrg.ts: insert': () => {
    const org = new CalendarTarget();
    const dated = { Subject: 'Visit', CreatedDate: SENT };
    return { send: async () => org.insert('Event', [dated]), kept: () => org.tables['Event'] };
  },
  'droppingOrg.ts: insert': () => {
    const org = new DroppingOrg();
    const send = async (): Promise<unknown> => {
      const { conn, close } = await connectionTo(org);
      return conn.sobject('Account').create([DATED]).finally(close);
    };
    return { send, kept: () => [...org.records.values()] };
  },
  'droppingOrg.ts: update': () => {
    const org = new DroppingOrg({ Id: ACCOUNT });
    const send = async (): Promise<unknown> => {
      const { conn, close } = await connectionTo(org);
      return conn
        .sobject('Account')
        .update([{ Id: ACCOUNT, ...DATED }])
        .finally(close);
    };
    return { send, kept: () => [...org.records.values()] };
  },
  'restAndSoapOrg.ts: update': () => {
    const records = [{ Id: contactId(1) }];
    let kept: unknown[] = [];
    return {
      send: async () => {
        const org = await restAndSoapOrg({ objectApiName: 'Contact', fields: [], records });
        const answer = await org.conn.sobject('Contact').update([DATED_CONTACT]);
        kept = [...org.held.values()];
        return answer;
      },
      kept: () => kept,
    };
  },
  'followedOrg.ts: update': () => {
    const kept: unknown[] = [];
    const conn: Record<string, unknown> = {
      sobject: () => ({
        update: async (rows: Array<{ Id: string }>) => {
          kept.push(...rows);
          return rows.map(({ Id }) => ({ id: Id, success: true, errors: [] }));
        },
      }),
    };
    followInFeed(conn, { objectApiName: 'Contact', fields: [], recordOf: () => ({}) });
    return {
      send: () => contactsOf(conn).sobject('Contact').update([DATED_CONTACT]),
      kept: () => kept,
    };
  },
  'writtenOverOrgs.ts: update': () => {
    const { target, held } = writtenOverOrgs(1);
    return {
      send: () => contactsOf(target).sobject('Contact').update([DATED_CONTACT]),
      kept: () => [...held.values()],
    };
  },
  'writtenOverOrgs.ts: upsert': () => {
    const { target, held } = writtenOverOrgs(1);
    const sent = [{ Key__c: 'K-1', CreatedDate: SENT }];
    return {
      send: () => contactsOf(target).sobject('Contact').upsert(sent, 'Key__c'),
      kept: () => [...held.values()],
    };
  },
  'duplicateRuleOrg.ts: create': () => {
    const { connection } = duplicateRuleOrg();
    return { send: () => connection.sobject('Account').create([DATED]) };
  },
  'duplicateRuleOrg.ts: create, a record on its own': () => {
    const { connection } = duplicateRuleOrg();
    return { send: () => connection.sobject('Account').create(DATED) };
  },
  'duplicateRuleOrg.ts: upsert': () => {
    const { connection } = duplicateRuleOrg();
    return { send: () => connection.sobject('Account').upsert([DATED], 'Ref__c') };
  },
  'duplicateRuleOrg.ts: update': () => {
    const { connection } = duplicateRuleOrg();
    return { send: () => connection.sobject('Account').update([{ Id: ACCOUNT, ...DATED }]) };
  },
  'duplicateRuleOrg.ts: a job': () => {
    const { connection } = duplicateRuleOrg();
    return { send: () => jobOf(connection.bulk2) };
  },
  'keptTargetOrg.ts: insertRecords': () => {
    const { deps, rowsOf } = keptTargetOrg({}, {});
    return {
      send: () => deps.insertRecords('tgt', 'Account', [DATED]),
      kept: () => rowsOf('Account'),
    };
  },
  'keptTargetOrg.ts: updateRecords': () => {
    const { deps, rowsOf } = keptTargetOrg({}, {});
    rowsOf('Account').push({ Id: ACCOUNT });
    return {
      send: () => deps.updateRecords('tgt', 'Account', [{ Id: ACCOUNT, ...DATED }]),
      kept: () => rowsOf('Account'),
    };
  },
  'limitTriggerOrg.ts: create': () => {
    const { connection, written } = limitTriggerOrg();
    return { send: () => connection.sobject('Account').create([DATED]), kept: () => written };
  },
  'limitTriggerOrg.ts: upsert': () => {
    const { connection, written } = limitTriggerOrg();
    return {
      send: () => connection.sobject('Account').upsert([DATED], 'Ref__c'),
      kept: () => written,
    };
  },
  'limitTriggerOrg.ts: update': () => {
    const { connection, written } = limitTriggerOrg();
    return {
      send: () => connection.sobject('Account').update([{ Id: ACCOUNT, ...DATED }]),
      kept: () => written,
    };
  },
  'limitTriggerOrg.ts: a job': () => {
    const { connection, written } = limitTriggerOrg();
    return { send: () => jobOf(connection.bulk2), kept: () => written };
  },
  'lockedParentOrg.ts: create': () => {
    const { connection, written } = lockedParentOrg(UNLOCKED);
    return { send: () => connection.sobject('Account').create([DATED]), kept: () => written };
  },
  'lockedParentOrg.ts: upsert': () => {
    const { connection, written } = lockedParentOrg(UNLOCKED);
    return {
      send: () => connection.sobject('Account').upsert([DATED], 'Ref__c'),
      kept: () => written,
    };
  },
  'lockedParentOrg.ts: update': () => {
    const { connection, written } = lockedParentOrg(UNLOCKED);
    return {
      send: () => connection.sobject('Account').update([{ Id: ACCOUNT, ...DATED }]),
      kept: () => written,
    };
  },
  'lockedParentOrg.ts: a job': () => {
    const { connection, written } = lockedParentOrg(UNLOCKED);
    return { send: () => jobOf(connection.bulk2), kept: () => written };
  },
  'memoryFileOrg.ts: create': () => {
    const org = new MemoryFileOrg();
    org.add('Account', { Id: ACCOUNT });
    org.add('Account', { Id: OTHER_ACCOUNT });
    org.addFile({ documentId: FILE, title: 'Plan', links: [{ id: LINK, entityId: ACCOUNT }] });
    const link = { ContentDocumentId: FILE, LinkedEntityId: OTHER_ACCOUNT, SystemModstamp: SENT };
    return { send: () => org.create('ContentDocumentLink', [link]) };
  },
  'memoryFileOrg.ts: update': () => {
    const org = new MemoryFileOrg();
    org.add('Account', { Id: ACCOUNT });
    org.addFile({ documentId: FILE, title: 'Plan', links: [{ id: LINK, entityId: ACCOUNT }] });
    return {
      send: () => org.update('ContentDocumentLink', [{ Id: LINK, SystemModstamp: SENT }]),
    };
  },
  'memoryKnowledgeOrg.ts: create': () => {
    const org = new MemoryKnowledgeOrg();
    return {
      send: () => org.sobject('Case').create([{ Subject: 'Late', CreatedDate: SENT }]),
      kept: () => org.all('Case'),
    };
  },
  'memoryPermissionOrg.ts: create': () => {
    const org = memoryPermissionOrg({ sets: [{ id: PERMISSION_SET, name: 'Sales' }] });
    const assignment = { AssigneeId: USER, PermissionSetId: PERMISSION_SET, SystemModstamp: SENT };
    return {
      send: () => org.connection.sobject('PermissionSetAssignment').create(assignment),
    };
  },
  'memoryRemovalOrg.ts: update': () => {
    const org = new MemoryRemovalOrg();
    return { send: () => org.update('Account', [{ Id: ACCOUNT, ...DATED }]) };
  },
  'memoryRestoreOrg.ts: create': () => {
    const org = new MemoryRestoreOrg();
    return { send: () => org.create('Account', [DATED]), kept: () => org.all('Account') };
  },
  'memoryRestoreOrg.ts: update': () => {
    const org = new MemoryRestoreOrg();
    org.add('Account', { Id: ACCOUNT });
    return {
      send: () => org.update('Account', [{ Id: ACCOUNT, ...DATED }]),
      kept: () => org.all('Account'),
    };
  },
  'queryRootsOrg.ts: insertRecords': () => {
    const org = new QueryRootsOrg();
    return {
      send: () => org.deps().insertRecords('tgt', 'Account', [DATED]),
      kept: () => org.inserted.get('Account'),
    };
  },
  'queryRootsOrg.ts: updateRecords': () => {
    const org = new QueryRootsOrg();
    return {
      send: async () => org.deps().updateRecords?.('tgt', 'Account', [{ Id: ACCOUNT, ...DATED }]),
    };
  },
  'ruledContactsOrg.ts: create': () => {
    const org = new RuledContactsOrg();
    return {
      send: () => org.connection.sobject('Account').create([DATED]),
      kept: () => org.contacts,
    };
  },
  'ruledContactsOrg.ts: upsert': () => {
    const org = new RuledContactsOrg();
    return {
      send: () => org.connection.sobject('Account').upsert([DATED], 'Ref__c'),
      kept: () => org.contacts,
    };
  },
  'ruledContactsOrg.ts: update': () => {
    const org = new RuledContactsOrg([{ Id: ACCOUNT }]);
    return {
      send: () => org.connection.sobject('Account').update([{ Id: ACCOUNT, ...DATED }]),
      kept: () => org.contacts,
    };
  },
  'sharedOrg.ts: send': () => {
    const org = new SharedOrg(1, 'Account');
    return {
      send: () => org.send([{ Id: sharedId(1), ...DATED }], undefined),
      kept: () => [...org.records.values()],
    };
  },
  'slicedOrg.ts: update': () => {
    const { org, sobject } = slicedAccounts();
    return { send: () => sobject.update([{ Id: ACCOUNT, ...DATED }]), kept: () => org.rows };
  },
  'slicedOrg.ts: upsert': () => {
    const { org, sobject } = slicedAccounts();
    return { send: () => sobject.upsert([{ Id: ACCOUNT, ...DATED }]), kept: () => org.rows };
  },
  'personAccountOrg.ts: insert': () => {
    const org = new PersonAccountOrg().show('Account', 'CreatedDate');
    return { send: () => org.insert('Account', [DATED]), kept: () => org.all('Account') };
  },
  'personAccountOrg.ts: update': () => {
    const org = new PersonAccountOrg().show('Account', 'CreatedDate');
    const held = org.hold('Account', { Name: 'Acme' });
    return {
      send: () => org.update('Account', [{ Id: held, ...DATED }]),
      kept: () => org.all('Account'),
    };
  },
  'teamSellingOrg.ts: insert': () => {
    const org = teamOrg();
    return { send: async () => org.insert('Account', [DATED]), kept: () => org.tables['Account'] };
  },
  'textsOrg.ts: update': () => {
    const org = textsHeld();
    return {
      send: () => org.update('Account', [{ Id: ACCOUNT, ...DATED }]),
      kept: () => org.rowsOf('Account'),
    };
  },
  'tiedTargetOrg.ts: update': () => {
    const org = tiedTargetOrg(USER);
    org.shape('Account', {});
    org.add('Account', { Id: ACCOUNT });
    return {
      send: () => org.conn.sobject('Account').update([{ Id: ACCOUNT, ...DATED }]),
      kept: () => org.row('Account', ACCOUNT),
    };
  },
};

/** An account sent with the date it was created. */
const DATED = { Name: 'Acme', CreatedDate: SENT };

/** The same, of a contact the target of `writtenOverOrgs` holds. */
const DATED_CONTACT = { Id: contactId(1), CreatedDate: SENT };

/** What a fake connection made of plain objects answers, typed. */
interface FakeContacts {
  query(soql: string): Promise<unknown>;
  sobject(
    name: string,
  ): Record<'update' | 'upsert', (rows: unknown[], key?: string) => Promise<unknown>>;
}
const contactsOf = (conn: Record<string, unknown>): FakeContacts => conn as never;

/** An org whose record held is none a test sends. */
const UNLOCKED = { parent: OTHER_ACCOUNT, heldFor: 0 };

/** An org that sells in teams, with no split type. */
function teamOrg(): TeamSellingOrg {
  return new TeamSellingOrg({ runningUser: USER, splitTypes: [] });
}

/** An org of texts whose case has a last name, which none has, and whose account a date anyone writes. */
function textsHeld() {
  return textsOrg({
    Account: {
      fields: [lookupField('Id'), textOf('Name'), textOf('CreatedDate')],
      rows: [{ Id: ACCOUNT }],
    },
    Case: { fields: [lookupField('Id'), textOf('LastName')], rows: [] },
  });
}

/** The reads of an org of one feed item, which holds the last modifier no feed item keeps. */
function slicedFeedItems(): { query: (soql: string) => Promise<unknown> } {
  const rows = [{ Id: FEED_ITEM, LastModifiedById: USER }];
  return new SlicedOrg(rows, { objectApiName: 'FeedItem' }).connection as {
    query: (soql: string) => Promise<unknown>;
  };
}

/** An org of one account read in slices, and what writes its accounts. */
function slicedAccounts() {
  const org = new SlicedOrg([{ Id: ACCOUNT }], { objectApiName: 'Account' });
  type Write = (batch: Array<Record<string, unknown>>) => Promise<unknown>;
  const { sobject } = org.connection as { sobject: () => { update: Write; upsert: Write } };
  return { org, sobject: sobject() };
}

/** What a Bulk API job that inserts the dated account answers of it. */
async function jobOf(bulk2: {
  createJob: (options: { operation: string; object: string }) => unknown;
}): Promise<unknown> {
  const job = bulk2.createJob({ operation: 'insert', object: 'Account' }) as {
    open: () => Promise<void>;
    uploadData: (csv: string) => Promise<void>;
    close: () => Promise<void>;
    getAllResults: () => Promise<unknown>;
  };
  await job.open();
  await job.uploadData(`Name,CreatedDate\n"${DATED.Name}","${SENT}"`);
  await job.close();
  return job.getAllResults();
}

/** What a write was answered, or the error it threw, as one text. */
async function answered(send: () => Promise<unknown>): Promise<string> {
  try {
    return JSON.stringify(await send());
  } catch (thrown: unknown) {
    const { errorCode, message } = thrown as { errorCode?: string; message: string };
    return `${String(errorCode)}: ${message}`;
  }
}

describe('the fake orgs a test says nothing of the catalogue to', () => {
  const variables = [MODE_VARIABLE, SURVEY_FILE_VARIABLE];
  let before: Array<string | undefined>;

  beforeEach(() => {
    before = variables.map((name) => process.env[name]);
    for (const name of variables) delete process.env[name];
  });

  afterEach(() => {
    variables.forEach((name, at) => {
      const value = before[at];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  });

  // Each is sent the same again in a run told to survey, and takes it: what
  // refused it is the catalogue, and no refusal of the fake's own.
  it.each(Object.entries(READS_OF_NO_COLUMN))(
    '%s refuses a read of a column the object does not have',
    async (_fake, read) => {
      await expect(read()).rejects.toMatchObject({ errorCode: 'INVALID_FIELD' });

      process.env[MODE_VARIABLE] = 'survey';
      await expect(read()).resolves.toBeDefined();
    },
  );

  it.each(Object.entries(WRITES_NOBODY_MAY))(
    '%s refuses a field nobody writes, and keeps nothing of the record',
    async (_path, sentTo) => {
      const refusing = sentTo();

      expect(await answered(refusing.send)).toMatch(
        /INVALID_FIELD_FOR_INSERT_UPDATE\b.*Unable to create\/update fields: (?:CreatedDate|SystemModstamp)\./,
      );
      expect(JSON.stringify(refusing.kept?.() ?? null)).not.toContain(SENT);

      process.env[MODE_VARIABLE] = 'survey';
      const taking = sentTo();
      // The base memory org answers the records it refuses alone: none here.
      expect(await answered(taking.send)).toMatch(/"success":true|"successfulResults":\[\{|^\[\]$/);
      if (taking.kept) expect(JSON.stringify(taking.kept())).toContain(SENT);
    },
  );
});

describe('the survey', () => {
  let dir: string;
  const held = new Map<string, string | undefined>();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'describes-survey-'));
    for (const name of [SURVEY_FILE_VARIABLE, MODE_VARIABLE]) held.set(name, process.env[name]);
    process.env[MODE_VARIABLE] = 'survey';
  });

  afterEach(() => {
    for (const [name, value] of held) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('lets a memory org answer what the org would refuse, and counts it against the test file', async () => {
    const org = new MemoryRemovalOrg();
    org.add('FeedItem', { Id: FEED_ITEM, LastModifiedById: USER });

    const page = await org.query(
      `SELECT Id, LastModifiedById FROM FeedItem WHERE Id = '${FEED_ITEM}'`,
    );

    expect(page.records).toEqual([{ Id: FEED_ITEM, LastModifiedById: USER }]);
    expect(surveyed()).toEqual([
      {
        testFile: THIS_FILE,
        fake: 'memory',
        object: 'FeedItem',
        fields: ['LastModifiedById'],
        meets: 'select',
        errorCode: 'INVALID_FIELD',
      },
    ]);
  });

  it("counts nothing of a statement the fake org refuses on its own: what it measures is the fake org's leniency", async () => {
    const org = new MemoryRemovalOrg();
    org.missingFields.set('ContentDocumentLink', new Set(['CreatedDate']));
    org.add('ContentDocumentLink', { Id: LINK });

    await expect(
      org.query('SELECT Id, CreatedDate FROM ContentDocumentLink'),
    ).rejects.toMatchObject({ errorCode: 'INVALID_FIELD' });
    expect(surveyed()).toEqual([]);
  });

  it("counts nothing of a semi-join's inner statement when the org refuses the outer one on its own", async () => {
    const org = new MemoryRemovalOrg();
    org.refuseRead.set('Account', READ_REFUSED);
    org.add('Account', { Id: ACCOUNT });
    org.add('ContentDocumentLink', { Id: LINK, LinkedEntityId: ACCOUNT });

    await expect(
      org.query(
        'SELECT Id FROM Account WHERE Id IN (SELECT LinkedEntityId FROM ContentDocumentLink ' +
          `WHERE CreatedById = '${USER}')`,
      ),
    ).rejects.toMatchObject({ errorCode: READ_REFUSED.errorCode });
    expect(surveyed()).toEqual([]);
  });

  it('counts nothing of a write a restore org refuses on its own: what it measures is what the fake org lets through', async () => {
    const org = new MemoryRestoreOrg();
    org.add('Account', { Id: ACCOUNT, Name: 'Acme' });
    org.refuseCreate = () => VALIDATION;
    org.refuseUpdate.set(ACCOUNT, VALIDATION);

    const made = await org.create('Account', [{ Name: 'Made', CreatedDate: AT }]);
    const changed = await org.update('Account', [{ Id: ACCOUNT, SystemModstamp: AT }]);
    const gone = await org.update('Account', [{ Id: '001000000000009AAA', CreatedDate: AT }]);

    expect(made).toEqual([{ success: false, errors: [VALIDATION] }]);
    expect(changed).toEqual([{ id: ACCOUNT, success: false, errors: [VALIDATION] }]);
    expect(gone).toEqual([
      expect.objectContaining({
        success: false,
        errors: [expect.objectContaining({ statusCode: 'ENTITY_IS_DELETED' })],
      }),
    ]);
    expect(surveyed()).toEqual([]);
  });

  it('counts nothing of an update of a row a tied org does not hold', async () => {
    const org = tiedTargetOrg(USER);
    org.shape('Task', {});

    const answers = await org.conn
      .sobject('Task')
      .update([{ Id: '00T000000000009AAA', Name: 'Call back' }]);

    expect(answers).toEqual([{ id: '00T000000000009AAA', success: false, errors: [] }]);
    expect(surveyed()).toEqual([]);
  });

  it("counts a file org's link writes the org would refuse, as the memory org's", async () => {
    const org = new MemoryFileOrg();
    org.add('Account', { Id: ACCOUNT });
    org.addFile({ documentId: FILE, title: 'Plan', links: [{ id: LINK, entityId: ACCOUNT }] });

    await org.update('ContentDocumentLink', [{ Id: LINK, ContentDocumentId: FILE }]);

    expect(
      surveyed().map(({ fake, object, fields, meets }) => [fake, object, fields, meets]),
    ).toEqual([['memory', 'ContentDocumentLink', ['ContentDocumentId'], 'update']]);
  });

  it('counts the reads and the updates of a tied org, which answers them all', async () => {
    const org = tiedTargetOrg(USER);
    org.shape('Task', {});
    org.add('Task', { Id: '00T000000000001AAA', Name: 'Call' });

    await org.conn.query('SELECT Id, Name FROM Task');
    await org.conn.sobject('Task').update([{ Id: '00T000000000001AAA', Name: 'Call back' }]);

    expect(
      surveyed().map(({ fake, object, fields, meets, byDefault }) => [
        fake,
        object,
        fields,
        meets,
        byDefault,
      ]),
    ).toEqual([
      ['tied', 'Task', ['Name'], 'select', true],
      ['tied', 'Task', ['Name'], 'update', undefined],
    ]);
    expect(org.row('Task', '00T000000000001AAA')?.Name).toBe('Call back');
  });

  it("marks a tied org's read of a column it gave the object by default, which its describe offered and a real one would not", async () => {
    const org = tiedTargetOrg(USER);
    org.shape('Task', {});
    org.shape('Event', { fields: ['Id', 'Name'] });

    await org.conn.query('SELECT Id, Name FROM Task');
    await org.conn.query('SELECT Id, Name FROM Event');

    expect(surveyed().map(({ object, byDefault }) => [object, byDefault])).toEqual([
      ['Task', true],
      ['Event', undefined],
    ]);
  });

  it('writes each refusal it counts as a line of the file its variable names, for a run of many test files', async () => {
    const file = join(dir, 'survey.jsonl');
    process.env[SURVEY_FILE_VARIABLE] = file;
    const org = new MemoryRemovalOrg();
    org.add('FeedItem', { Id: FEED_ITEM });

    await org.query(`SELECT LastModifiedById FROM FeedItem WHERE Id = '${FEED_ITEM}'`);
    await org.query(`SELECT LastModifiedById FROM FeedItem WHERE Id = '${FEED_ITEM}'`);

    const lines = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual({
      testFile: THIS_FILE,
      fake: 'memory',
      object: 'FeedItem',
      fields: ['LastModifiedById'],
      meets: 'select',
      errorCode: 'INVALID_FIELD',
    });
  });

  it("names a clause's fields as the memory SOQL reads them", () => {
    expect(
      parseSoql(
        "SELECT Id FROM Account WHERE (Name = 'a' OR Site != null) AND Id IN ('001000000000001AAA') ORDER BY CreatedDate DESC",
      ).filters,
    ).toEqual(['Name', 'Site', 'Id']);
  });
});

/**
 * The fakes of an org the modules send no statement to, whose reads have
 * nothing to ask of the catalogue: `sampleSource.ts` stands for the reader a
 * sample is drawn through (`SampleReader`), above the statements; those are
 * read by `sampleSourceOrg.ts`, which asks. Any other fake org asks.
 */
const READS_NO_STATEMENT = ['sampleSource.ts'];

/** Paths named for a write that no module sends: a test's own row, added as another session adds one. */
const NOT_A_MODULE_WRITE: ReadonlySet<string> = new Set(['slicedOrg.ts: SlicedOrg.insert']);

/** The writes that carry fields, as a write path is named for one. */
const WRITE_NAMES: ReadonlySet<string> = new Set(['create', 'update', 'upsert', 'insert']);

/** A call that asks the catalogue of a read. */
const READ_CONSULTATION = /\b(?:readAsTheOrg|asTheOrg)\(/;

/** A call that asks the catalogue of a write. */
const WRITE_CONSULTATION = /\b(?:realWriteRefusal|writeAsTheOrg)\(/;

/** A write path as the gate reads it. */
interface WritePath {
  readonly file: string;
  /** The class it is a method of, or whose method hands out the object it is a property of. */
  readonly owner: string | undefined;
  /** Whether it is a method of its class, rather than a property. */
  readonly method: boolean;
  readonly name: string;
  readonly body: string;
}

describe('the fake orgs, and the catalogue', () => {
  const folder = __dirname;
  const source = (name: string): string => readFileSync(join(folder, name), 'utf8');
  /**
   * The fake orgs of this folder: a file named for one, or one whose first
   * comment calls it an org in miniature (`fakeSoql.ts`, `sampleSource.ts`).
   */
  const fakes = readdirSync(folder).filter(
    (name) =>
      name.endsWith('.ts') &&
      !name.endsWith('.test.ts') &&
      (/Orgs?\.ts$/.test(name) ||
        /\borg in miniature\b/i.test(/\/\*\*[\s\S]*?\*\//.exec(source(name))?.[0] ?? '')),
  );
  /** Whether each fake consults the catalogue, as worked out once. */
  const known = new Map<string, boolean>();
  /**
   * Whether a fake consults the catalogue: it imports it, or the reader of
   * the fields a statement names (`realReads.ts`), or it extends or holds a
   * fake org that does — a class it extends or makes, or a fake org
   * its factory function makes.
   */
  const consults = (name: string): boolean => {
    const held = known.get(name);
    if (held !== undefined) return held;
    known.set(name, false);
    const text = source(name);
    const answer =
      /from '\.\/real(?:Describes|Reads)(?:\.js)?'/.test(text) ||
      fakes.some((other) => {
        if (other === name) return false;
        const base = other.replace(/\.ts$/, '');
        if (!new RegExp(`from '\\./${base}\\.js'`).test(text) || !consults(other)) return false;
        const exported = [...source(other).matchAll(/export (?:class|function) (\w*Org)\b/g)];
        return exported.some(
          ([, symbol]) =>
            new RegExp(`extends ${symbol}\\b`).test(text) ||
            new RegExp(`new ${symbol}\\(`).test(text) ||
            new RegExp(`(?<![\\w.])${symbol}\\(`).test(text),
        );
      });
    known.set(name, answer);
    return answer;
  };

  /** The write paths of each fake, read once from its syntax tree. */
  const pathsByFile = new Map<string, WritePath[]>();
  const writePaths = (file: string): WritePath[] => {
    const held = pathsByFile.get(file);
    if (held) return held;
    const tree = ts.createSourceFile(file, source(file), ts.ScriptTarget.Latest, true);
    const paths: WritePath[] = [];
    const visit = (node: ts.Node, owner: string | undefined): void => {
      const within = ts.isClassDeclaration(node) && node.name ? node.name.text : owner;
      if (
        (ts.isMethodDeclaration(node) || ts.isPropertyAssignment(node)) &&
        ts.isIdentifier(node.name) &&
        WRITE_NAMES.has(node.name.text)
      ) {
        const name = node.name.text;
        if (ts.isMethodDeclaration(node) && node.body) {
          const method = ts.isClassDeclaration(node.parent);
          paths.push({ file, owner: within, method, name, body: node.body.getText(tree) });
        } else if (
          ts.isPropertyAssignment(node) &&
          (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
        ) {
          const body = node.initializer.body.getText(tree);
          paths.push({ file, owner: within, method: false, name, body });
        }
      }
      ts.forEachChild(node, (child) => visit(child, within));
    };
    visit(tree, undefined);
    pathsByFile.set(file, paths);
    return paths;
  };
  /** Each class of the fakes: its file, and the class it extends. */
  const classes = new Map<string, { file: string; parent: string | undefined }>();
  for (const file of fakes) {
    for (const [, name, parent] of source(file).matchAll(/\bclass (\w+)(?: extends (\w+))?/g)) {
      classes.set(name, { file, parent });
    }
  }
  /** The methods named `name` of a class: its own, or those of the nearest class it extends. */
  const methodsOf = (owner: string | undefined, name: string): WritePath[] => {
    for (let at = owner; at !== undefined; at = classes.get(at)?.parent) {
      const held = classes.get(at);
      if (!held) return [];
      const own = writePaths(held.file).filter(
        (path) => path.method && path.owner === at && path.name === name,
      );
      if (own.length > 0) return own;
    }
    return [];
  };
  /**
   * Whether a write path consults the catalogue: it asks it itself, or it
   * answers no record of its own (no `success: true`) and hands every write
   * to a path that does — its parent class's (`super.update(`), another of
   * its class's (`this.create(`), or that of the org it holds
   * (`this.org.create(`, the class its `org` is declared as). A path that
   * asks is taken to ask on each of its branches, and to do what it is
   * answered: {@link WRITES_NOBODY_MAY} sends each a record to refuse.
   */
  const consultsWrite = (path: WritePath, seen: ReadonlySet<WritePath> = new Set()): boolean => {
    if (WRITE_CONSULTATION.test(path.body)) return true;
    if (/\bsuccess: true\b/.test(path.body) || seen.has(path)) return false;
    const writes = (pattern: RegExp): string[][] =>
      [...path.body.matchAll(pattern)]
        .map((found) => found.slice(1))
        .filter((names) => WRITE_NAMES.has(names[names.length - 1]));
    const heldAs = (field: string): string | undefined =>
      new RegExp(`\\b${field}: (\\w+)`).exec(source(path.file))?.[1];
    const targets = [
      ...writes(/\bsuper\.(\w+)\(/g).flatMap(([name]) =>
        methodsOf(classes.get(path.owner ?? '')?.parent, name),
      ),
      ...writes(/\bthis\.(\w+)\(/g).flatMap(([name]) =>
        methodsOf(path.owner, name).filter((target) => target !== path),
      ),
      ...writes(/\bthis\.(\w+)\.(\w+)\(/g).flatMap(([field, name]) =>
        methodsOf(heldAs(field), name),
      ),
    ];
    const along = new Set([...seen, path]);
    return targets.length > 0 && targets.every((target) => consultsWrite(target, along));
  };

  it('every fake org that reads a statement asks it whether the org would', () => {
    const consulting = fakes.filter((name) => consults(name));

    expect(fakes.filter((name) => !consults(name)).sort()).toEqual(READS_NO_STATEMENT);
    // The folder was read, and each fake told apart.
    expect(consulting.length).toBeGreaterThan(20);
  });

  it('every fake org that asks it is sent a read and a record to refuse, and none is told to survey by its own code', () => {
    const sent = (table: Readonly<Record<string, unknown>>): ReadonlySet<string> =>
      new Set(Object.keys(table).map((label) => label.split(/[:,]/)[0]));
    const unsent = (asks: RegExp, table: Readonly<Record<string, unknown>>): string[] =>
      fakes.filter((name) => asks.test(source(name)) && !sent(table).has(name));

    expect(unsent(READ_CONSULTATION, READS_OF_NO_COLUMN)).toEqual([]);
    expect(unsent(WRITE_CONSULTATION, WRITES_NOBODY_MAY)).toEqual([]);
    expect(fakes.filter((name) => /\bmode: 'survey'/.test(source(name)))).toEqual([]);
  });

  it('every write path asks it of each record, judged path by path: a fake that reads through the catalogue may write past it', () => {
    const judged = new Map<string, boolean>();
    for (const path of fakes.flatMap(writePaths)) {
      const label = `${path.file}: ${path.method ? `${path.owner}.` : ''}${path.name}`;
      if (NOT_A_MODULE_WRITE.has(label)) continue;
      judged.set(label, (judged.get(label) ?? true) && consultsWrite(path));
    }
    const labels = (asks: boolean): string[] =>
      [...judged]
        .filter(([, held]) => held === asks)
        .map(([label]) => label)
        .sort();

    expect(labels(false)).toEqual([]);
    // Those of a class, and those of an object a connection hands out.
    expect(labels(true)).toEqual(
      expect.arrayContaining([
        'lockedParentOrg.ts: upsert',
        'memoryKnowledgeOrg.ts: create',
        'memoryRestoreOrg.ts: MemoryRestoreOrg.create',
        'slicedOrg.ts: update',
        'teamSellingOrg.ts: TeamSellingOrg.insert',
      ]),
    );
  });
});
