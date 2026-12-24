#!/usr/bin/env node
/**
 * Capture the describes of the standard objects SandForge's modules read and
 * write, from a test org, into the catalogue the fake orgs of the extension's
 * tests consult (`packages/extension/src/test/realDescribes.ts`).
 *
 * The fake orgs were each written by hand, and each knew its part of
 * Salesforce: one knew a file link keeps no creator, another did not, and a
 * read that asked for one passed its tests and failed on every real org. The
 * catalogue is what a real org answered, kept once for all of them.
 *
 *   node scripts/capture-describes.mjs --org <alias> [--api-version 68.0]
 *   node scripts/capture-describes.mjs --org <alias> --write
 *   node scripts/capture-describes.mjs --survey <file>
 *
 * Without `--write` it compares what the org answers with the catalogue and
 * prints the difference, field names and flags only, exiting 1 when there is
 * one: what a second org is read against. An object of the list the
 * catalogue holds neither captured nor absent, added since, is said apart and
 * is no difference. With `--write` it replaces the
 * catalogue, every object or none: an error other than an object the org
 * does not have stops it before it writes a file.
 *
 * It only reads: `sf sobject describe`, one object at a time. Of each describe
 * it keeps the object's name, what the org lets a user do with its records,
 * and its standard fields — a name without `__` — each with its type and five
 * flags (`createable`, `updateable`, `filterable`, `groupable`, `sortable`).
 * Labels, picklist values, defaults, urls, record types and every custom
 * field or object are left out: nothing of the org's configuration or data,
 * and no alias, goes into the catalogue or onto the console.
 *
 * `--survey` asks no org: it sums up the file a run of the tests wrote with
 * `SANDFORGE_DESCRIBES_SURVEY` set to it, a line for each read or write a
 * fake org answered that the catalogue says the org would refuse. It prints
 * the refusals by test file, most first, and by field, with the files each
 * was met in: how far the fake orgs are from refusing as the org does.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Where the catalogue lives, from the repository's root. */
export const CATALOGUE_DIR = 'packages/extension/src/test/describes';

/** The API version a capture asks for unless told: the latest a scratch org answered on 05/12. */
const API_VERSION = '68.0';

/**
 * The standard objects the modules read or write, and those the fake orgs of
 * the tests are asked about: the records a run clones, seeds, syncs or
 * removes, what hangs from them, the side objects a sweep looks at, and the
 * setup and log objects the reads of an org's state query — the users'
 * logins, licences and permission set groups, the audit trail, the active
 * flows, the Apex logs. An object added here is captured by the next
 * `--write`; until then a compare says it apart.
 */
export const CATALOGUE_OBJECTS = Object.freeze([
  'Account',
  'AccountContactRelation',
  'AccountContactRole',
  'AccountHistory',
  'AccountPartner',
  'AccountShare',
  'AccountTeamMember',
  'ApexClass',
  'ApexLog',
  'ApexTrigger',
  'Asset',
  'AsyncApexJob',
  'Attachment',
  'BusinessHours',
  'Campaign',
  'CampaignMember',
  'Case',
  'CaseComment',
  'CaseContactRole',
  'CaseHistory',
  'CaseStatus',
  'CaseTeamMember',
  'Contact',
  'ContactHistory',
  'ContentDocument',
  'ContentDocumentLink',
  'ContentVersion',
  'Contract',
  'ContractStatus',
  'CronTrigger',
  'CurrencyType',
  'CustomPermission',
  'DatedConversionRate',
  'DuplicateRecordItem',
  'DuplicateRecordSet',
  'DuplicateRule',
  'EmailMessage',
  'EmailMessageRelation',
  'Entitlement',
  'Event',
  'EventRelation',
  'FeedComment',
  'FeedItem',
  'FlowDefinitionView',
  'Group',
  'GroupMember',
  'Lead',
  'Note',
  'ObjectPermissions',
  'Opportunity',
  'OpportunityContactRole',
  'OpportunityFieldHistory',
  'OpportunityLineItem',
  'OpportunitySplit',
  'OpportunityTeamMember',
  'Order',
  'OrderItem',
  'OrderStatus',
  'Organization',
  'Partner',
  'PermissionSet',
  'PermissionSetAssignment',
  'PermissionSetGroup',
  'PermissionSetLicenseAssign',
  'Pricebook2',
  'PricebookEntry',
  'Product2',
  'Profile',
  'QueueSobject',
  'Quote',
  'QuoteLineItem',
  'RecordType',
  'ServiceContract',
  'SetupAuditTrail',
  'SetupEntityAccess',
  'Task',
  'TaskRelation',
  'User',
  'UserLicense',
  'UserLogin',
  'UserPermissionAccess',
  'WorkOrder',
]);

/** What a user may do with an object's records, as the catalogue words it after the describe's key. */
const OBJECT_FLAGS = [
  ['queryable', 'query'],
  ['createable', 'create'],
  ['updateable', 'update'],
  ['deletable', 'delete'],
  ['undeletable', 'undelete'],
];

/** The flags of a field a statement or a write meets, as the catalogue words them. */
const FIELD_FLAGS = [
  ['createable', 'create'],
  ['updateable', 'update'],
  ['filterable', 'filter'],
  ['groupable', 'group'],
  ['sortable', 'sort'],
];

/** Whether an API name is a standard one: no custom field, object or namespace has none of `__`. */
const isStandard = (name) => typeof name === 'string' && !name.includes('__');

/**
 * What the catalogue keeps of a describe: the object's name, what a user may
 * do with its records, and its standard fields by name, in order, each as its
 * type followed by the flags it holds.
 */
export function reduceDescribe(describe) {
  const fields = (describe.fields ?? [])
    .filter((field) => isStandard(field.name))
    .map((field) => [
      field.name,
      [field.type, ...FIELD_FLAGS.filter(([key]) => field[key] === true).map(([, word]) => word)],
    ])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    name: describe.name,
    can: OBJECT_FLAGS.filter(([key]) => describe[key] === true).map(([, word]) => word),
    fields: Object.fromEntries(fields),
  };
}

/** The catalogue in `dir`, by object: every file the index names. */
export function readCatalogue(dir) {
  const index = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
  return Object.fromEntries(
    index.objects.map((name) => [
      name,
      JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')),
    ]),
  );
}

/**
 * How `captured` differs from `held`, by object: the fields only one holds,
 * and those both hold with other flags. `(object)` stands for an object only
 * one holds. Nothing for two that agree.
 */
export function compareCatalogue(held, captured) {
  const names = [...new Set([...Object.keys(held), ...Object.keys(captured)])].sort();
  return names.flatMap((object) => {
    const before = held[object];
    const after = captured[object];
    if (!after) return [{ object, onlyHeld: ['(object)'] }];
    if (!before) return [{ object, onlyCaptured: ['(object)'] }];
    const onlyHeld = Object.keys(before.fields).filter((name) => !(name in after.fields));
    const onlyCaptured = Object.keys(after.fields).filter((name) => !(name in before.fields));
    const changed = Object.keys(before.fields)
      .filter((name) => name in after.fields)
      .filter((name) => before.fields[name].join(' ') !== after.fields[name].join(' '))
      .map((name) => ({ field: name, held: before.fields[name], captured: after.fields[name] }));
    if (onlyHeld.length + onlyCaptured.length + changed.length === 0) return [];
    return [
      {
        object,
        ...(onlyHeld.length > 0 ? { onlyHeld } : {}),
        ...(onlyCaptured.length > 0 ? { onlyCaptured } : {}),
        ...(changed.length > 0 ? { changed } : {}),
      },
    ];
  });
}

/** The lines that say a difference, names and flags only. */
function differenceLines(differences) {
  return differences.flatMap(({ object, onlyHeld, onlyCaptured, changed }) => [
    ...(onlyHeld ? [`${object}: only in the catalogue: ${onlyHeld.join(', ')}`] : []),
    ...(onlyCaptured ? [`${object}: only in the org: ${onlyCaptured.join(', ')}`] : []),
    ...(changed ?? []).map(
      ({ field, held, captured }) =>
        `${object}.${field}: catalogue ${held.join(' ')}, org ${captured.join(' ')}`,
    ),
  ]);
}

/** A refused field of a survey's line, as the sum-up names it: `FeedItem.LastModifiedById (select)`. */
const fieldWords = (object, field, meets) => `${object}.${field} (${meets})`;

/**
 * A survey summed up: its refusals, those of a column a tied org gave the
 * object by default, and the count of each fake org; by test file, most
 * first, each with the fields it met; and by field, most first, with how many
 * files met it.
 */
export function summarizeSurvey(lines) {
  const files = new Map();
  const fields = new Map();
  const fakes = {};
  let byDefault = 0;
  for (const { testFile, fake, object, fields: names, meets, byDefault: offered } of lines) {
    const fromDefault = offered === true ? 1 : 0;
    byDefault += fromDefault;
    fakes[fake] = (fakes[fake] ?? 0) + 1;
    const file = files.get(testFile) ?? { testFile, count: 0, byDefault: 0, fields: new Set() };
    file.count++;
    file.byDefault += fromDefault;
    files.set(testFile, file);
    for (const name of names.length > 0 ? names : ['(object)']) {
      const words = fieldWords(object, name, meets);
      file.fields.add(words);
      const field = fields.get(words) ?? { field: words, count: 0, byDefault: 0, files: new Set() };
      field.count++;
      field.byDefault += fromDefault;
      field.files.add(testFile);
      fields.set(words, field);
    }
  }
  const byCount = (a, b, key) => b.count - a.count || (a[key] < b[key] ? -1 : 1);
  return {
    total: lines.length,
    byDefault,
    fakes,
    files: [...files.values()]
      .map((file) => ({ ...file, fields: [...file.fields].sort() }))
      .sort((a, b) => byCount(a, b, 'testFile')),
    fields: [...fields.values()]
      .map((field) => ({ ...field, files: field.files.size }))
      .sort((a, b) => byCount(a, b, 'field')),
  };
}

/** `count` and its noun, `1 file` or `2 files`. */
const counted = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** The lines that print a survey's sum-up. */
function surveyLines(summary) {
  const pad = (count) => String(count).padStart(8);
  const fakes = Object.entries(summary.fakes)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([fake, count]) => `${fake} ${count}`)
    .join(', ');
  return [
    `${counted(summary.total, 'refusal')} the fake orgs let pass, in ` +
      `${counted(summary.files.length, 'test file')}, of ${counted(summary.fields.length, 'field')}`,
    `${summary.byDefault} of them of a column a tied org gave the object by default; ` +
      `by fake org: ${fakes}`,
    'by test file (refusals, of them by default):',
    ...summary.files.map(
      ({ testFile, count, byDefault, fields }) =>
        `${pad(count)}${pad(byDefault)}  ${testFile}  ${fields.join(', ')}`,
    ),
    'by field (refusals, of them by default):',
    ...summary.fields.map(
      ({ field, count, byDefault, files }) =>
        `${pad(count)}${pad(byDefault)}  ${field}, in ${counted(files, 'file')}`,
    ),
  ];
}

/** `sf` run with `args`, quietly: its status and its standard output. */
function runSf(args) {
  const result = spawnSync('sf', args, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { status: result.status ?? 1, stdout: result.stdout ?? '' };
}

/**
 * The describe of `object` as `run` answers `sf sobject describe --json`:
 * `{ describe }`, `{ absent: true }` for an object the org does not have, or
 * `{ error }` in the CLI's words.
 */
function describeOne(run, org, object, apiVersion) {
  const answer = run([
    'sobject',
    'describe',
    '-o',
    org,
    '-s',
    object,
    '--api-version',
    apiVersion,
    '--json',
  ]);
  let parsed;
  try {
    parsed = JSON.parse(answer.stdout);
  } catch {
    return { error: 'sf answered no JSON' };
  }
  if (answer.status === 0 && parsed?.result) return { describe: parsed.result };
  const code = parsed?.data?.errorCode ?? parsed?.name;
  if (code === 'NOT_FOUND' || code === 'INVALID_TYPE') return { absent: true };
  return { error: `sf answered ${code ?? 'an error'}: ${parsed?.message ?? ''}`.trim() };
}

/** Write a JSON file as the repository's Oxfmt writes it. */
async function writeJson(file, value) {
  const { format } = await import('oxfmt');
  const config = new URL('../.oxfmtrc.json', import.meta.url);
  const { code, errors } = await format(
    file,
    JSON.stringify(value),
    JSON.parse(readFileSync(config, 'utf8')),
  );
  if (errors.length > 0) throw new Error(`${file}: ${errors[0].message}`);
  writeFileSync(file, code);
}

/** The value of `--name` in `argv`, or undefined. */
function option(argv, name) {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
}

/**
 * Capture, then write or compare: see the module's comment. `deps` stands in
 * for `sf`, the object list, the console and the clock in the tests.
 */
export async function main(argv, deps = {}) {
  const run = deps.run ?? runSf;
  const objects = deps.objects ?? CATALOGUE_OBJECTS;
  const log = deps.log ?? ((line) => console.log(line));
  const error = deps.error ?? ((line) => console.error(line));
  const now = deps.now ?? Date.now;
  const surveyFile = option(argv, '--survey');
  if (surveyFile) {
    const lines = readFileSync(surveyFile, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
    for (const line of surveyLines(summarizeSurvey(lines))) log(line);
    return 0;
  }
  const org = option(argv, '--org');
  if (!org || org.startsWith('--')) {
    error(
      'usage: node scripts/capture-describes.mjs --org <alias> [--api-version <v>] [--write]' +
        ' | --survey <file>',
    );
    return 2;
  }
  const apiVersion = option(argv, '--api-version') ?? API_VERSION;
  const out = resolve(option(argv, '--out') ?? join(root, CATALOGUE_DIR));
  const captured = {};
  const absent = [];
  for (const object of objects) {
    const answer = describeOne(run, org, object, apiVersion);
    if (answer.error) {
      error(`${object}: ${answer.error}; nothing written`);
      return 1;
    }
    if (answer.absent) {
      absent.push(object);
      log(`${object}: not in this org`);
      continue;
    }
    captured[object] = reduceDescribe(answer.describe);
  }
  if (!argv.includes('--write')) {
    // An object added to the list since the capture has nothing to compare
    // with: said apart, it is no difference between the two orgs.
    const index = JSON.parse(readFileSync(join(out, 'index.json'), 'utf8'));
    const held = new Set([...index.objects, ...(index.absent ?? [])]);
    const pending = objects.filter((name) => !held.has(name));
    for (const name of pending) delete captured[name];
    if (pending.length > 0) {
      log(
        `${pending.join(', ')}: not in the catalogue yet, the next --write captures ` +
          (pending.length === 1 ? 'it' : 'them'),
      );
    }
    const differences = compareCatalogue(readCatalogue(out), captured);
    if (differences.length === 0) {
      const count = Object.keys(captured).length;
      log(
        `the org answers the catalogue: ${count} object${count === 1 ? '' : 's'}, same standard fields`,
      );
      return 0;
    }
    for (const line of differenceLines(differences)) log(line);
    return 1;
  }
  mkdirSync(out, { recursive: true });
  for (const name of readdirSync(out)) {
    if (name.endsWith('.json') && name !== 'index.json' && !(name.slice(0, -5) in captured)) {
      log(`${name.slice(0, -5)}: no longer captured, its file left for you to remove`);
    }
  }
  for (const [name, reduced] of Object.entries(captured)) {
    await writeJson(join(out, `${name}.json`), reduced);
  }
  await writeJson(join(out, 'index.json'), {
    apiVersion,
    capturedOn: new Date(now()).toISOString().slice(0, 10),
    objects: Object.keys(captured),
    absent,
  });
  log(`${Object.keys(captured).length} objects written, ${absent.length} not in this org`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
