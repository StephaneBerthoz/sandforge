import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryRemovalOrg } from './memoryRemovalOrg.js';
import { MemoryRestoreOrg } from './memoryRestoreOrg.js';
import { parseSoql } from './memorySoql.js';
import {
  REAL_DESCRIBES_MODE,
  SURVEY_FILE_VARIABLE,
  forgetSurvey,
  readRefusal,
  realDescribe,
  surveyed,
  writeRefusal,
} from './realDescribes.js';
import { tiedTargetOrg } from './tiedTargetOrg.js';

const FEED_ITEM = '0D5000000000001AAA';
const LINK = '06A000000000001AAA';
const ACCOUNT = '001000000000001AAA';
const USER = '005000000000001AAA';
const THIS_FILE = 'src/test/realDescribes.test.ts';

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

  it('starts as a survey: the fake orgs count what the org would refuse and refuse nothing more', () => {
    expect(REAL_DESCRIBES_MODE).toBe('survey');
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

  it('refuses a field the org will not filter, sort or group by in that clause only', () => {
    expect(readRefusal({ object: 'Account', select: ['Description'] })).toBeUndefined();
    expect(
      readRefusal({ object: 'Account', select: ['Id'], where: ['Description'] }),
    ).toMatchObject({
      fields: ['Description'],
      meets: 'where',
      errorCode: 'INVALID_FIELD',
      message: "field 'Description' can not be filtered in query call",
    });
    expect(
      readRefusal({ object: 'Account', select: ['Id'], orderBy: ['Description'] }),
    ).toMatchObject({
      meets: 'orderBy',
      message: "field 'Description' can not be sorted in a query call",
    });
    expect(
      readRefusal({ object: 'Account', select: ['Id'], groupBy: ['CreatedDate'] }),
    ).toMatchObject({
      meets: 'groupBy',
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

  it('a restore org left to survey writes what the org would refuse, and counts it', async () => {
    const org = new MemoryRestoreOrg();

    await org.create('Account', [{ Name: 'Made', CreatedDate: '2026-01-01T00:00:00Z' }]);

    expect(org.all('Account')).toHaveLength(1);
    expect(
      surveyed().map(({ fake, object, fields, meets }) => [fake, object, fields, meets]),
    ).toEqual([['memory', 'Account', ['CreatedDate'], 'create']]);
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

  it('a tied org left to survey keeps describing every object with its defaults', async () => {
    const org = tiedTargetOrg(USER);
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
  let held: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'describes-survey-'));
    held = process.env[SURVEY_FILE_VARIABLE];
  });

  afterEach(() => {
    if (held === undefined) delete process.env[SURVEY_FILE_VARIABLE];
    else process.env[SURVEY_FILE_VARIABLE] = held;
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
 * The fake orgs of this folder that answer reads, and whether each consults
 * the catalogue: itself, through the memory org it extends, or through one it
 * holds and answers with. Those that do not yet are listed, until there are
 * none; the switch from survey to refusal goes through each.
 */
const NOT_YET_CONSULTING = [
  'compositeOrg.ts',
  'deliverabilityOrg.ts',
  'duplicateRuleOrg.ts',
  'emptyFixtureOrg.ts',
  'fitOrg.ts',
  'largeOrg.ts',
  'lockedParentOrg.ts',
  'memoryPermissionOrg.ts',
  'queryRootsOrg.ts',
  'sampleSourceOrg.ts',
  'slicedOrg.ts',
  'teamSellingOrg.ts',
];

describe('the fake orgs that do not consult the catalogue yet', () => {
  const folder = __dirname;
  const fakes = readdirSync(folder).filter(
    (name) => /Orgs?\.ts$/.test(name) && !name.endsWith('.test.ts'),
  );
  const source = (name: string): string => readFileSync(join(folder, name), 'utf8');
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

  it('lists them, so that the list shrinks to none as each starts to', () => {
    const consulting = fakes.filter((name) => consults(name));

    expect(fakes.filter((name) => !consults(name)).sort()).toEqual(NOT_YET_CONSULTING);
    expect([...consulting].sort()).toEqual([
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
});
