/**
 * Gate and tests of `scripts/capture-describes.mjs`: what it keeps of a
 * describe, what it compares, and the catalogue it wrote.
 *
 * The script is run by hand against a test org; nothing here runs `sf`. Its
 * calls go to a fake runner that answers as `sf sobject describe --json` does.
 *
 * Run: node --test scripts/capture-describes.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  CATALOGUE_DIR,
  CATALOGUE_OBJECTS,
  compareCatalogue,
  main,
  readCatalogue,
  reduceDescribe,
  summarizeSurvey,
} from './capture-describes.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** A field as `sf sobject describe --json` lists it, with the keys the script drops. */
function field(name, type, flags = {}) {
  return {
    name,
    type,
    label: `Label of ${name}`,
    createable: false,
    updateable: false,
    filterable: true,
    groupable: false,
    sortable: true,
    picklistValues: [{ value: 'Kept nowhere', label: 'Kept nowhere', active: true }],
    defaultValue: 'nothing kept',
    referenceTo: [],
    ...flags,
  };
}

/** A describe as `sf sobject describe --json` answers it. */
function described(name, fields) {
  return {
    name,
    label: name,
    keyPrefix: '001',
    queryable: true,
    createable: true,
    updateable: true,
    deletable: true,
    undeletable: true,
    urls: { sobject: `/services/data/v68.0/sobjects/${name}` },
    recordTypeInfos: [{ recordTypeId: '012000000000000AAA', name: 'Master' }],
    childRelationships: [],
    fields,
  };
}

const ACCOUNT = described('Account', [
  field('Id', 'id', { groupable: true }),
  field('Name', 'string', { createable: true, updateable: true, groupable: true }),
  field('CreatedDate', 'datetime'),
  field('Description', 'textarea', {
    createable: true,
    updateable: true,
    filterable: false,
    sortable: false,
  }),
  field('Region__c', 'picklist', { createable: true, updateable: true, custom: true }),
  field('ns__Score__c', 'double', { createable: true, updateable: true, custom: true }),
  field('OwnerId', 'reference', {
    createable: true,
    updateable: true,
    groupable: true,
    referenceTo: ['User', 'Thing__c'],
    relationshipName: 'Owner',
  }),
]);

/**
 * A runner that answers as `sf sobject describe --json`: a describe for the
 * objects it holds, NOT_FOUND for the others, and what it was asked.
 */
function fakeSf(objects, { fail } = {}) {
  const asked = [];
  const run = (args) => {
    asked.push(args);
    const name = args[args.indexOf('-s') + 1];
    if (fail === name) {
      return {
        status: 1,
        stdout: JSON.stringify({ name: 'INVALID_SESSION_ID', message: 'Session expired' }),
      };
    }
    const held = objects[name];
    if (!held) {
      return {
        status: 1,
        stdout: JSON.stringify({
          name: 'NOT_FOUND',
          message: 'The requested resource does not exist',
          data: { errorCode: 'NOT_FOUND' },
        }),
      };
    }
    return { status: 0, stdout: JSON.stringify({ status: 0, result: held, warnings: [] }) };
  };
  return { run, asked };
}

test('a describe keeps its standard fields only, with their type and the five flags a query or a write meets', () => {
  const reduced = reduceDescribe(ACCOUNT);

  assert.deepEqual(reduced, {
    name: 'Account',
    can: ['query', 'create', 'update', 'delete', 'undelete'],
    fields: {
      CreatedDate: ['datetime', 'filter', 'sort'],
      Description: ['textarea', 'create', 'update'],
      Id: ['id', 'filter', 'group', 'sort'],
      Name: ['string', 'create', 'update', 'filter', 'group', 'sort'],
      OwnerId: ['reference', 'create', 'update', 'filter', 'group', 'sort'],
    },
  });
});

test('what the catalogue keeps carries no label, no picklist value, no default, no url and no record type', () => {
  const text = JSON.stringify(reduceDescribe(ACCOUNT));

  for (const dropped of ['Label of', 'Kept nowhere', 'nothing kept', '/services/', '012000']) {
    assert.ok(!text.includes(dropped), `the reduced describe still carries "${dropped}"`);
  }
  assert.ok(!text.includes('__'), 'the reduced describe still names a custom field or object');
});

test('two catalogues compare by the fields each holds and the flags of those both hold', () => {
  const held = { Account: reduceDescribe(ACCOUNT) };
  const other = reduceDescribe(
    described('Account', [
      ...ACCOUNT.fields.filter((one) => one.name !== 'Description'),
      field('Name', 'string', { createable: true, updateable: false, groupable: true }),
      field('Site', 'string', { createable: true, updateable: true }),
    ]),
  );

  assert.deepEqual(compareCatalogue(held, { Account: other }), [
    {
      object: 'Account',
      onlyHeld: ['Description'],
      onlyCaptured: ['Site'],
      changed: [
        {
          field: 'Name',
          held: ['string', 'create', 'update', 'filter', 'group', 'sort'],
          captured: ['string', 'create', 'filter', 'group', 'sort'],
        },
      ],
    },
  ]);
  assert.deepEqual(compareCatalogue(held, { Account: reduceDescribe(ACCOUNT) }), []);
});

test('an object one side has and the other lacks is said whole', () => {
  const held = { Account: reduceDescribe(ACCOUNT) };

  assert.deepEqual(compareCatalogue(held, {}), [{ object: 'Account', onlyHeld: ['(object)'] }]);
  assert.deepEqual(compareCatalogue({}, held), [{ object: 'Account', onlyCaptured: ['(object)'] }]);
});

test('a capture asks sf for each object of the list, read only, at the API version given', async () => {
  const out = mkdtempSync(join(tmpdir(), 'describes-'));
  try {
    const sf = fakeSf({ Account: ACCOUNT });
    const lines = [];
    const code = await main(
      ['--org', 'TEST-ORG', '--api-version', '68.0', '--write', '--out', out],
      {
        run: sf.run,
        objects: ['Account', 'NoSuchThing'],
        log: (line) => lines.push(line),
        now: () => Date.parse('2026-12-05T10:00:00Z'),
      },
    );

    assert.equal(code, 0);
    assert.deepEqual(sf.asked, [
      ['sobject', 'describe', '-o', 'TEST-ORG', '-s', 'Account', '--api-version', '68.0', '--json'],
      [
        'sobject',
        'describe',
        '-o',
        'TEST-ORG',
        '-s',
        'NoSuchThing',
        '--api-version',
        '68.0',
        '--json',
      ],
    ]);
    assert.deepEqual(readdirSync(out).sort(), ['Account.json', 'index.json']);
    const index = JSON.parse(readFileSync(join(out, 'index.json'), 'utf8'));
    assert.deepEqual(index, {
      apiVersion: '68.0',
      capturedOn: '2026-12-05',
      objects: ['Account'],
      absent: ['NoSuchThing'],
    });
    assert.deepEqual(
      JSON.parse(readFileSync(join(out, 'Account.json'), 'utf8')),
      reduceDescribe(ACCOUNT),
    );
    assert.ok(
      lines.some((line) => line === 'NoSuchThing: not in this org'),
      `no line said the absent object: ${lines.join(' / ')}`,
    );
    assert.ok(!lines.join('\n').includes('TEST-ORG'), 'a printed line names the org');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('a capture that meets an error other than an absent object writes nothing and says which object', async () => {
  const out = mkdtempSync(join(tmpdir(), 'describes-'));
  try {
    const sf = fakeSf({ Account: ACCOUNT, Contact: described('Contact', []) }, { fail: 'Contact' });
    const errors = [];
    const code = await main(['--org', 'TEST-ORG', '--write', '--out', out], {
      run: sf.run,
      objects: ['Account', 'Contact'],
      log: () => {},
      error: (line) => errors.push(line),
    });

    assert.equal(code, 1);
    assert.deepEqual(readdirSync(out), []);
    assert.deepEqual(errors, [
      'Contact: sf answered INVALID_SESSION_ID: Session expired; nothing written',
    ]);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('without --write, a capture compares with the catalogue and fails on a difference, writing nothing', async () => {
  const out = mkdtempSync(join(tmpdir(), 'describes-'));
  try {
    const sf = fakeSf({ Account: ACCOUNT });
    await main(['--org', 'TEST-ORG', '--write', '--out', out], {
      run: sf.run,
      objects: ['Account'],
      log: () => {},
    });
    const lines = [];

    const same = await main(['--org', 'OTHER-ORG', '--out', out], {
      run: sf.run,
      objects: ['Account'],
      log: (line) => lines.push(line),
    });
    const changed = fakeSf({
      Account: described(
        'Account',
        ACCOUNT.fields.filter((one) => one.name !== 'Name'),
      ),
    });
    const differs = await main(['--org', 'OTHER-ORG', '--out', out], {
      run: changed.run,
      objects: ['Account'],
      log: (line) => lines.push(line),
    });

    assert.equal(same, 0);
    assert.equal(differs, 1);
    assert.ok(lines.includes('the org answers the catalogue: 1 object, same standard fields'));
    assert.ok(lines.includes('Account: only in the catalogue: Name'), lines.join(' / '));
    assert.deepEqual(readdirSync(out).sort(), ['Account.json', 'index.json']);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('a compare says apart an object of the list the catalogue holds neither captured nor absent, and fails on no such object alone', async () => {
  const out = mkdtempSync(join(tmpdir(), 'describes-'));
  try {
    const sf = fakeSf({ Account: ACCOUNT, UserLogin: described('UserLogin', []) });
    await main(['--org', 'TEST-ORG', '--write', '--out', out], {
      run: sf.run,
      objects: ['Account'],
      log: () => {},
    });
    const lines = [];

    const code = await main(['--org', 'OTHER-ORG', '--out', out], {
      run: sf.run,
      objects: ['Account', 'UserLogin', 'NoSuchThing'],
      log: (line) => lines.push(line),
    });

    assert.equal(code, 0, lines.join(' / '));
    assert.deepEqual(lines, [
      'NoSuchThing: not in this org',
      'UserLogin, NoSuchThing: not in the catalogue yet, the next --write captures them',
      'the org answers the catalogue: 1 object, same standard fields',
    ]);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('the list holds the setup and log objects the users, monitor and automation reads query', () => {
  for (const object of [
    'ApexLog',
    'FlowDefinitionView',
    'PermissionSetGroup',
    'PermissionSetLicenseAssign',
    'SetupAuditTrail',
    'UserLicense',
    'UserLogin',
  ]) {
    assert.ok(CATALOGUE_OBJECTS.includes(object), `${object} is not in the list`);
  }
});

test('a capture without an org is refused before any call', async () => {
  const sf = fakeSf({});
  const errors = [];

  const code = await main(['--write'], {
    run: sf.run,
    log: () => {},
    error: (l) => errors.push(l),
  });

  assert.equal(code, 2);
  assert.deepEqual(sf.asked, []);
  assert.match(errors[0], /--org <alias>/);
});

test('the catalogue in the repository holds objects of the list only, captured or said absent, a file each captured', () => {
  const dir = join(root, CATALOGUE_DIR);
  assert.ok(existsSync(dir), `no catalogue at ${CATALOGUE_DIR}`);
  const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
  const listed = new Set(CATALOGUE_OBJECTS);

  // An object added to the list since the capture is taken by the next one.
  assert.deepEqual(
    [...index.objects, ...index.absent].filter((name) => !listed.has(name)),
    [],
  );
  assert.equal(
    new Set([...index.objects, ...index.absent]).size,
    index.objects.length + index.absent.length,
  );
  assert.deepEqual(
    readdirSync(dir)
      .filter((name) => name !== 'index.json')
      .sort(),
    index.objects.map((name) => `${name}.json`).sort(),
  );
  assert.match(index.apiVersion, /^\d{2,3}\.0$/);
  assert.match(index.capturedOn, /^\d{4}-\d{2}-\d{2}$/);
});

test('each object of the catalogue is a reduced describe: standard fields, a type and known flags', () => {
  const catalogue = readCatalogue(join(root, CATALOGUE_DIR));
  const flags = new Set(['create', 'update', 'filter', 'group', 'sort']);
  const can = new Set(['query', 'create', 'update', 'delete', 'undelete']);

  assert.ok(Object.keys(catalogue).length > 0);
  for (const [name, object] of Object.entries(catalogue)) {
    assert.deepEqual(Object.keys(object), ['name', 'can', 'fields'], name);
    assert.equal(object.name, name);
    assert.ok(
      object.can.every((word) => can.has(word)),
      `${name}: ${object.can}`,
    );
    const names = Object.keys(object.fields);
    assert.deepEqual(names, [...names].sort(), `${name}: fields not in order`);
    for (const [fieldName, [type, ...rest]] of Object.entries(object.fields)) {
      assert.ok(!fieldName.includes('__'), `${name}.${fieldName} is not a standard field`);
      assert.match(type, /^[a-z][A-Za-z0-9]*$/, `${name}.${fieldName}`);
      assert.ok(
        rest.every((flag) => flags.has(flag)),
        `${name}.${fieldName}: ${rest}`,
      );
    }
  }
});

test('the catalogue holds the facts the fake orgs missed: no audit columns on a file link, no last modifier on a feed item, an account creation date nobody writes', () => {
  const catalogue = readCatalogue(join(root, CATALOGUE_DIR));

  assert.equal(catalogue.ContentDocumentLink.fields.CreatedById, undefined);
  assert.equal(catalogue.ContentDocumentLink.fields.CreatedDate, undefined);
  assert.equal(catalogue.FeedItem.fields.LastModifiedById, undefined);
  assert.ok(catalogue.FeedItem.fields.CreatedById);
  assert.ok(!catalogue.Account.fields.CreatedDate.includes('create'));
  assert.ok(!catalogue.Account.fields.CreatedDate.includes('update'));
});

/** A line of a survey, as the fake orgs write it. */
const surveyLine = (
  testFile,
  object,
  fields,
  { meets = 'select', errorCode = 'INVALID_FIELD', fake = 'memory', byDefault } = {},
) => ({
  testFile,
  fake,
  object,
  fields,
  meets,
  errorCode,
  ...(byDefault ? { byDefault } : {}),
});

test('a survey sums up by test file, most refusals first, and by field, with the files each was met in', () => {
  const summary = summarizeSurvey([
    surveyLine('src/a.test.ts', 'FeedItem', ['LastModifiedById']),
    surveyLine('src/b.test.ts', 'FeedItem', ['LastModifiedById']),
    surveyLine('src/b.test.ts', 'FeedItem', ['LastModifiedById']),
    surveyLine('src/b.test.ts', 'Task', ['Name'], { meets: 'update', fake: 'tied' }),
    surveyLine('src/b.test.ts', 'Task', ['Name'], { fake: 'tied', byDefault: true }),
    surveyLine('src/b.test.ts', 'Account', ['CreatedDate', 'CreatedById'], {
      meets: 'create',
      errorCode: 'INVALID_FIELD_FOR_INSERT_UPDATE',
    }),
  ]);

  assert.equal(summary.total, 6);
  assert.equal(summary.byDefault, 1);
  assert.deepEqual(summary.fakes, { memory: 4, tied: 2 });
  assert.deepEqual(summary.files, [
    {
      testFile: 'src/b.test.ts',
      count: 5,
      byDefault: 1,
      fields: [
        'Account.CreatedById (create)',
        'Account.CreatedDate (create)',
        'FeedItem.LastModifiedById (select)',
        'Task.Name (select)',
        'Task.Name (update)',
      ],
    },
    {
      testFile: 'src/a.test.ts',
      count: 1,
      byDefault: 0,
      fields: ['FeedItem.LastModifiedById (select)'],
    },
  ]);
  assert.deepEqual(summary.fields[0], {
    field: 'FeedItem.LastModifiedById (select)',
    count: 3,
    byDefault: 0,
    files: 2,
  });
  assert.deepEqual(
    summary.fields.find(({ field }) => field === 'Task.Name (select)'),
    { field: 'Task.Name (select)', count: 1, byDefault: 1, files: 1 },
  );
});

test('--survey prints the sum-up of a survey file and asks no org', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'survey-'));
  try {
    const file = join(dir, 'survey.jsonl');
    writeFileSync(
      file,
      `${JSON.stringify(surveyLine('src/a.test.ts', 'FeedItem', ['LastModifiedById']))}\n`,
    );
    const sf = fakeSf({});
    const lines = [];

    const code = await main(['--survey', file], { run: sf.run, log: (line) => lines.push(line) });

    assert.equal(code, 0);
    assert.deepEqual(sf.asked, []);
    assert.deepEqual(lines, [
      '1 refusal the fake orgs let pass, in 1 test file, of 1 field',
      '0 of them of a column a tied org gave the object by default; by fake org: memory 1',
      'by test file (refusals, of them by default):',
      '       1       0  src/a.test.ts  FeedItem.LastModifiedById (select)',
      'by field (refusals, of them by default):',
      '       1       0  FeedItem.LastModifiedById (select), in 1 file',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
