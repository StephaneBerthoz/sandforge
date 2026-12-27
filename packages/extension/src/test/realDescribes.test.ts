import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryFileOrg } from './memoryFileOrg.js';
import { MemoryRemovalOrg } from './memoryRemovalOrg.js';
import { MemoryRestoreOrg } from './memoryRestoreOrg.js';
import { parseSoql } from './memorySoql.js';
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
import { tiedTargetOrg } from './tiedTargetOrg.js';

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
 * The fake orgs whose reads do not consult the catalogue yet. What this
 * measures is the read: a fake that imports the catalogue, or extends or
 * holds a fake org that does, reads through it. Whether each of its writes
 * does is the next list's. Those that do not yet are listed, until there are
 * none; the switch from survey to refusal goes through each.
 */
const READS_NOT_YET_CONSULTING = [
  'compositeOrg.ts',
  'deliverabilityOrg.ts',
  'duplicateRuleOrg.ts',
  'emptyFixtureOrg.ts',
  'fakeSoql.ts',
  'fitOrg.ts',
  'largeOrg.ts',
  'lockedParentOrg.ts',
  'memoryPermissionOrg.ts',
  'queryRootsOrg.ts',
  'sampleSource.ts',
  'sampleSourceOrg.ts',
  'slicedOrg.ts',
  'teamSellingOrg.ts',
];

/**
 * The write paths of the fake orgs that do not consult the catalogue yet,
 * judged path by path rather than by import: a fake that reads through the
 * catalogue may still write past it. A write path is a method, or a property
 * of an object a connection hands out, named for a write that carries fields
 * (`create`, `update`, `upsert`, `insert`): `file: Class.method` for a
 * method of a class, `file: name` for the property.
 */
const WRITES_NOT_YET_CONSULTING = [
  'duplicateRuleOrg.ts: create',
  'duplicateRuleOrg.ts: update',
  'duplicateRuleOrg.ts: upsert',
  'lockedParentOrg.ts: create',
  'lockedParentOrg.ts: update',
  'lockedParentOrg.ts: upsert',
  'memoryKnowledgeOrg.ts: MemoryKnowledgeOrg.create',
  'memoryKnowledgeOrg.ts: create',
  'memoryPermissionOrg.ts: create',
  'slicedOrg.ts: update',
  'slicedOrg.ts: upsert',
  'teamSellingOrg.ts: TeamSellingOrg.insert',
];

/** Paths named for a write that no module sends: a test's own row, added as another session adds one. */
const NOT_A_MODULE_WRITE: ReadonlySet<string> = new Set(['slicedOrg.ts: SlicedOrg.insert']);

/** The writes that carry fields, as a write path is named for one. */
const WRITE_NAMES: ReadonlySet<string> = new Set(['create', 'update', 'upsert', 'insert']);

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

describe('the fake orgs that do not consult the catalogue yet', () => {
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
   * Whether a fake consults the catalogue: it imports it, or it extends or
   * holds a fake org that does — a class it extends or makes, or a fake org
   * its factory function makes.
   */
  const consults = (name: string): boolean => {
    const held = known.get(name);
    if (held !== undefined) return held;
    known.set(name, false);
    const text = source(name);
    const answer =
      /from '\.\/realDescribes\.js'/.test(text) ||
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
   * asks is taken to ask on each of its branches: the tests of the fake orgs
   * told to refuse prove those that matter.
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

  it('lists those whose reads do not, so that the list shrinks to none as each starts to', () => {
    const consulting = fakes.filter((name) => consults(name));

    expect(fakes.filter((name) => !consults(name)).sort()).toEqual(READS_NOT_YET_CONSULTING);
    expect([...consulting].sort()).toEqual([
      'caseOrg.ts',
      'keptTargetOrg.ts',
      'limitTriggerOrg.ts',
      'memoryEmptyOrg.ts',
      'memoryFileOrg.ts',
      'memoryKnowledgeOrg.ts',
      'memoryRemovalOrg.ts',
      'memoryRestoreOrg.ts',
      'replayOrgs.ts',
      'rewindTestOrg.ts',
      'tiedTargetOrg.ts',
    ]);
  });

  it('lists the write paths that do not, path by path: a fake that reads through the catalogue may write past it', () => {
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

    expect(labels(false)).toEqual(WRITES_NOT_YET_CONSULTING);
    expect(labels(true)).toEqual([
      'limitTriggerOrg.ts: create',
      'limitTriggerOrg.ts: update',
      'limitTriggerOrg.ts: upsert',
      'memoryEmptyOrg.ts: MemoryEmptyOrg.update',
      'memoryFileOrg.ts: MemoryFileOrg.create',
      'memoryFileOrg.ts: MemoryFileOrg.update',
      'memoryRemovalOrg.ts: MemoryRemovalOrg.update',
      'memoryRestoreOrg.ts: MemoryRestoreOrg.create',
      'memoryRestoreOrg.ts: MemoryRestoreOrg.update',
      'replayOrgs.ts: insert',
      'replayOrgs.ts: update',
      'rewindTestOrg.ts: PersonAccountTestOrg.update',
      'rewindTestOrg.ts: RewindTestOrg.update',
      'tiedTargetOrg.ts: update',
    ]);
  });
});
