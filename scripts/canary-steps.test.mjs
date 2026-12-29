import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  autopilotCreated,
  changedRows,
  cloneDryRunReading,
  COMPARE_TYPES,
  compareArgs,
  compareReading,
  envPlanned,
  environmentSteps,
  fieldsChecksum,
  frozenCreated,
  frozenLoadCounts,
  frozenPreviewCounts,
  idCount,
  postedError,
  postedOf,
  seedCreated,
  seedPlanned,
  seedWrittenAgain,
  soqlDate,
  stillHeld,
  stillMasked,
  windowAround,
} from './canary-steps.mjs';

const ACCOUNT_1 = '001000000000001AAA';
const CONTACT_1 = '003000000000001AAA';
const CONTACT_2 = '003000000000002AAA';
const CONTACT_3 = '003000000000003AAA';

test('reads the last message of a type among the ones a command posted', () => {
  const doc = {
    posted: [
      { type: 'frozen:select:progress', payload: { phase: 'axis' } },
      { type: 'frozen:select:response', payload: { selection: { combinations: [] } } },
      { type: 'frozen:select:response', payload: { selection: { combinations: [{}] } } },
    ],
  };
  assert.equal(postedOf(doc, 'frozen:select:response').payload.selection.combinations.length, 1);
  assert.equal(postedOf(doc, 'frozen:load:response'), undefined);
  assert.equal(postedOf(undefined, 'frozen:load:response'), undefined);
});

test('says the first error a command posted, with its code', () => {
  const doc = {
    posted: [
      { type: 'frozen:config:save:response', payload: {} },
      { type: 'frozen:load:error', payload: { message: 'The target refused it', code: 'GUARD' } },
      { type: 'dataops:error', payload: { message: 'later' } },
    ],
  };
  assert.equal(postedError(doc), 'frozen:load:error: The target refused it [GUARD]');
  assert.equal(postedError({ posted: [{ type: 'frozen:load:response' }] }), undefined);
});

test("maps a Frozen load's created records to their target ids, per object, in write order", () => {
  const created = frozenCreated({
    mapping: { 'acc-1': ACCOUNT_1, 'con-1': CONTACT_1, 'con-2': CONTACT_2, 'con-3': CONTACT_3 },
    created: [
      { objectApiName: 'Account', referenceIds: ['acc-1'] },
      { objectApiName: 'Contact', referenceIds: ['con-1', 'con-unmapped'] },
      { objectApiName: 'Contact', referenceIds: ['con-2'] },
      { objectApiName: 'Case', referenceIds: [] },
    ],
  });
  assert.deepEqual(
    [...created],
    [
      ['Account', [ACCOUNT_1]],
      ['Contact', [CONTACT_1, CONTACT_2]],
    ],
  );
  // con-3 was linked, not created: the removal leaves it, and so does the count.
  assert.equal(idCount(created), 3);
  assert.equal(frozenCreated(undefined).size, 0);
});

test('adds up what a Frozen dry run would insert, link and leave unsent', () => {
  assert.deepEqual(
    frozenPreviewCounts({
      perObject: [
        { fromFiles: 1, toInsert: 1, reusedByKeys: 0, reusedFromCatalog: 0, notSent: 0 },
        { fromFiles: 40, toInsert: 36, reusedByKeys: 2, reusedFromCatalog: 1, notSent: 1 },
      ],
    }),
    { fromFiles: 41, toInsert: 37, toLink: 3, notSent: 1 },
  );
});

test('tells a record a Frozen load held back for a refused parent from one the target refused', () => {
  const counts = frozenLoadCounts({
    perObject: [
      {
        objectApiName: 'Account',
        fromFiles: 2,
        inserted: 1,
        reused: 0,
        failed: [{ referenceId: 'acc-2', errors: ['REQUIRED_FIELD_MISSING: Name'] }],
      },
      {
        objectApiName: 'Contact',
        fromFiles: 5,
        inserted: 3,
        reused: 1,
        writtenWithoutFields: { rows: 2, fields: [] },
        failed: [
          {
            referenceId: 'con-5',
            errors: ['PARENT_REFUSED: the Account record its AccountId names was refused'],
          },
        ],
      },
      {
        objectApiName: 'Case',
        fromFiles: 1,
        inserted: 0,
        reused: 0,
        // Refused for itself as well: not held back.
        failed: [
          { referenceId: 'case-1', errors: ['PARENT_REFUSED: …', 'FIELD_CUSTOM_VALIDATION'] },
        ],
      },
    ],
  });
  assert.deepEqual(counts, {
    fromFiles: 8,
    inserted: 4,
    withoutFields: 2,
    linked: 1,
    refused: 2,
    heldBack: 1,
  });
});

test('counts what a Seed run planned per object, written and refused alike', () => {
  const result = {
    objectResults: [
      { objectApiName: 'Account', recordsCreated: 2, recordsFailed: 0, createdIds: [ACCOUNT_1] },
      {
        objectApiName: 'Contact',
        recordsCreated: 2,
        recordsFailed: 1,
        createdIds: [CONTACT_1, CONTACT_2],
      },
      { objectApiName: 'Case', recordsCreated: 0, recordsFailed: 0, createdIds: [] },
    ],
  };
  assert.deepEqual(seedPlanned(result), { Account: 2, Contact: 3, Case: 0 });
  assert.deepEqual(
    [...seedCreated(result)],
    [
      ['Account', [ACCOUNT_1]],
      ['Contact', [CONTACT_1, CONTACT_2]],
    ],
  );
});

test('reads the rows a Seed run wrote again without a refused field from its notes, not its refusals', () => {
  assert.equal(
    seedWrittenAgain({
      objectResults: [
        {
          objectApiName: 'Contact',
          errors: ['FIELD_CUSTOM_VALIDATION_EXCEPTION: Phone must be written +33 X XX XX XX XX.'],
          notes: [
            '3 record(s) written again without the fields the target refused them on: Phone.',
          ],
        },
        {
          objectApiName: 'Account',
          notes: ['1 record(s) written again without the fields the target refused them on: Fax.'],
        },
      ],
    }),
    4,
  );
  assert.equal(seedWrittenAgain({ objectResults: [{ notes: ['A relation was stopped'] }] }), 0);
});

test('reads the ids an Autopilot run printed, and leaves out an object it created nothing of', () => {
  const created = autopilotCreated({
    created: { Lead: [CONTACT_1, CONTACT_2], Account: [], Case: 'none' },
  });
  assert.deepEqual([...created], [['Lead', [CONTACT_1, CONTACT_2]]]);
  assert.equal(autopilotCreated({}).size, 0);
});

test('says how many of its records an org still holds, asked two hundred at a time, and nothing once one count went unanswered', () => {
  const contacts = Array.from({ length: 201 }, (_, i) => `003${String(i).padStart(12, '0')}AAA`);
  const created = new Map([
    ['Contact', contacts],
    ['Account', [ACCOUNT_1]],
  ]);
  const asked = [];
  const left = stillHeld(created, (object, ids) => {
    asked.push([object, ids.length]);
    return object === 'Account' ? 1 : 0;
  });
  assert.equal(left, 1);
  assert.deepEqual(asked, [
    ['Contact', 200],
    ['Contact', 1],
    ['Account', 1],
  ]);

  // A count that failed is not a zero: the step that reads it says "unknown".
  assert.equal(
    stillHeld(created, (object) => (object === 'Account' ? undefined : 0)),
    undefined,
  );
  assert.equal(stillHeld(new Map(), assert.fail), 0);
});

const FIELDS = ['FirstName', 'Email', 'Phone'];

test('gives the same checksum for the same values whatever order the rows come back in', () => {
  const rows = [
    { Id: CONTACT_2, FirstName: 'Ada', Email: 'ada@example.invalid', Phone: null },
    { Id: CONTACT_1, FirstName: 'Lin', Email: 'lin@example.invalid', Phone: '+33 6 39 98 00 01' },
  ];
  assert.equal(fieldsChecksum(rows, FIELDS), fieldsChecksum([...rows].reverse(), FIELDS));
  // An empty field reads as an absent one: a restore that writes back null is not a change.
  assert.equal(
    fieldsChecksum(rows, FIELDS),
    fieldsChecksum([{ ...rows[0], Phone: '' }, rows[1]], FIELDS),
  );
});

test('gives another checksum once a single value differs', () => {
  const rows = [{ Id: CONTACT_1, FirstName: 'Lin', Email: 'lin@example.invalid', Phone: null }];
  assert.notEqual(
    fieldsChecksum(rows, FIELDS),
    fieldsChecksum([{ ...rows[0], Email: 'masked@example.invalid' }], FIELDS),
  );
});

test('counts the rows whose values changed, by Id, on the named fields only', () => {
  const before = [
    { Id: CONTACT_1, FirstName: 'Lin', Email: 'lin@example.invalid', Department: 'tag' },
    { Id: CONTACT_2, FirstName: 'Ada', Email: 'ada@example.invalid', Department: 'tag' },
    { Id: CONTACT_3, FirstName: 'Eve', Email: 'eve@example.invalid', Department: 'tag' },
  ];
  const after = [
    { Id: CONTACT_1, FirstName: 'Nova', Email: 'lin@example.invalid', Department: 'tag' },
    { Id: CONTACT_2, FirstName: 'Ada', Email: 'ada@example.invalid', Department: 'other' },
    { Id: ACCOUNT_1, FirstName: 'Unknown', Email: 'x@example.invalid' },
  ];
  assert.equal(changedRows(before, after, FIELDS), 1);
});

test('counts the contacts a restore left masked, and says nothing of them once one was not read back', () => {
  const before = [
    { Id: CONTACT_1, FirstName: 'Lin', Email: 'lin@example.invalid' },
    { Id: CONTACT_2, FirstName: 'Ada', Email: 'ada@example.invalid' },
  ];
  const masked = { ...before[1], FirstName: 'Nova' };

  assert.equal(stillMasked(before, [before[1], before[0]], FIELDS), 0);
  assert.equal(stillMasked(before, [before[0], masked], FIELDS), 1);
  assert.equal(stillMasked(before, [before[0]], FIELDS), undefined);
  // A read that failed gives no row, whether before the masking or after its restore.
  assert.equal(stillMasked(before, undefined, FIELDS), undefined);
  assert.equal(stillMasked([], before, FIELDS), undefined);
});

test("adds up what an environment's plan would write, per object over its resources", () => {
  assert.deepEqual(
    envPlanned({
      actions: [
        { action: 'create', objects: [{ object: 'Account', wouldCreate: 3 }] },
        { action: 'keep', objects: [{ object: 'Account', present: 5 }] },
        {
          action: 'create',
          objects: [
            { object: 'Account', wouldCreate: 1 },
            { object: 'Contact', wouldCreate: 2, atMost: true },
          ],
        },
        { action: 'blocked' },
      ],
    }),
    { Account: 4, Contact: 2 },
  );
  // A refusal's answer holds no plan: nothing planned, never a crash of the run.
  assert.deepEqual(envPlanned({ refusal: { code: 'NO_STATE' } }), {});
  assert.deepEqual(envPlanned(undefined), {});
});

/**
 * An org that holds one account of an earlier run, and a SandForge that plans
 * three, writes `applies` of them and takes back all but `leaves`.
 */
function environmentOf({ plans = 3, applies = 3, leaves = 0, read = true } = {}) {
  const org = ['old'];
  const calls = [];
  const recorded = [];
  return {
    org,
    calls,
    recorded,
    ran: (names = { plan: 'plan', apply: 'apply', destroy: 'destroy' }) =>
      environmentSteps(
        { names, records: 3, object: 'Account', by: 'a build (1.2.3)' },
        {
          env: (verb, ...flags) => {
            calls.push([verb, ...flags].join(' '));
            if (verb === 'plan') {
              const objects = [{ object: 'Account', wouldCreate: plans }];
              return { status: 0, doc: { actions: [{ objects }] }, stderr: '' };
            }
            if (verb === 'apply') {
              for (let i = 0; i < applies; i += 1) org.push(`new ${i}`);
              const status = applies === 3 ? 'success' : 'partial';
              return { status: applies === 3 ? 0 : 3, doc: { status }, stderr: '' };
            }
            org.splice(1 + leaves);
            return { status: 0, doc: { status: 'success' }, stderr: '' };
          },
          held: () => (read ? org.map((Id) => ({ Id })) : undefined),
          destroy: (ids) => calls.push(`delete ${ids.join(' ')}`),
          record: (name, ok, detail, counts) => recorded.push({ name, ok, detail, counts }),
          why: (stderr) => stderr,
        },
      ),
  };
}

test('plans an environment, applies it and takes it back, each step under the name it is given', () => {
  const run = environmentOf();
  const names = { plan: 'env plan, x', apply: 'env apply, x', destroy: 'env destroy, x' };
  assert.equal(run.ran(names), true);
  assert.deepEqual(run.calls.slice(0, 3), [
    'plan --accept-no-state',
    'apply --accept-no-state --yes',
    'destroy --accept-automation --yes',
  ]);
  assert.deepEqual(
    run.recorded.map(({ name, ok, counts }) => [name, ok, counts]),
    [
      ['env plan, x', true, { toWrite: 3 }],
      ['env apply, x', true, { written: 3 }],
      // The account of the earlier run is no record of this one.
      ['env destroy, x', true, { left: 0 }],
    ],
  );
  assert.match(run.recorded[0].detail, /planned by a build \(1\.2\.3\)/);
});

test('applies nothing of an environment planned otherwise than its file asks, or in an org that did not answer', () => {
  for (const wrong of [{ plans: 2 }, { read: false }]) {
    const run = environmentOf(wrong);
    assert.equal(run.ran(), false);
    assert.deepEqual(run.calls, ['plan --accept-no-state']);
    assert.deepEqual(
      run.recorded.map(({ name, ok }) => [name, ok]),
      [['plan', false]],
    );
  }
});

test('takes an environment back when its apply came short, and says what the destroy left', () => {
  const run = environmentOf({ applies: 2, leaves: 1 });
  run.ran();
  assert.deepEqual(
    run.recorded.map(({ name, ok, counts }) => [name, ok, counts]),
    [
      ['plan', true, { toWrite: 3 }],
      ['apply', false, { written: 2 }],
      ['destroy', false, { left: 1 }],
    ],
  );
  // What was left goes all the same, for the run that follows on the same org.
  assert.match(run.calls.at(-1), /^delete .*new 0/);
});

test('the canary plays the environment with the package npm serves, then with the one its checkout builds, from the work folder both', () => {
  const canary = readFileSync(new URL('./canary.mjs', import.meta.url), 'utf8');
  const body = (name) => canary.split(name)[1]?.split('\n}\n')[0] ?? '';
  assert.match(
    body('function environmentBy('),
    /\[\.\.\.words, 'env', verb, [^\]]+\],\n[^\n]+\n\s+work,/,
  );
  const own = body('function envFromThisCode(');
  assert.match(own, /\['scripts\/npm-package\.mjs', 'build', folder\]/);
  assert.match(own, /command: \['node', join\(folder, 'bin', 'sandforge\.mjs'\)\]/);
  // One after the other: both count the accounts that carry the same value.
  assert.match(
    canary,
    /guarded\('env', envFromNpm\);\n[^\n]*\n\s+guarded\('env, this code', envFromThisCode\);/,
  );
});

test('widens a window around dates to whole seconds, as SOQL takes them', () => {
  assert.deepEqual(
    windowAround(
      ['2026-10-17T09:20:36.742Z', '2026-10-17T09:20:31.000Z', 'not a date'],
      1_000,
      1_000,
    ),
    { from: '2026-10-17T09:20:30Z', to: '2026-10-17T09:20:38Z' },
  );
  assert.equal(windowAround([], 1_000, 1_000), undefined);
  assert.equal(windowAround([undefined, 'never'], 1_000, 1_000), undefined);
  assert.equal(soqlDate(Date.parse('2026-10-17T09:20:36.742Z')), '2026-10-17T09:20:36Z');
});

/** What `sandforge compare --json` prints: `diffs` as `[type, name, status]`, a request per `outcomes`. */
const compared = (diffs, content = {}, outcomes = {}) => ({
  tool: 'sandforge-compare',
  results: ['execute', 'permissions', 'snapshots', 'drift'].map((op) => {
    const outcome = outcomes[op] ?? 'answered';
    return {
      op,
      answer: {
        outcome,
        elapsedMs: 24_300,
        ...(op === 'execute' && outcome === 'answered'
          ? {
              message: {
                payload: {
                  diffs: diffs.map(([componentType, fullName, status]) => ({
                    componentType,
                    fullName,
                    status,
                  })),
                  content: {
                    compared: 292,
                    notCompared: { over_budget: 0, unreadable: 0, read_failed: 13 },
                    ...content,
                  },
                },
              },
            }
          : { message: { payload: { message: 'Trap_Item__c: org words' } } }),
      },
    };
  }),
});

/** The trap pair in small: each kind of difference its fixture holds, among standard components. */
const TRAP_DIFFS = [
  ['CustomField', 'Case.Trap_Record_Type_Label__c', 'removed'],
  ['CustomField', 'Account.Trap_Target_Only__c', 'added'],
  ['Flow', 'Trap_Contact_Welcome_Email', 'added'],
  ['CustomField', 'Account.Trap_Ext_Id__c', 'modified'],
  ['CustomField', 'Trap_Item__c.Trap_Account__c', 'unchanged'],
  // A release brings and changes these: none is the pair's own.
  ['CustomObject', 'ContractLineItem', 'not_compared'],
  ['CustomObject', 'WorkOrder', 'modified'],
  ['CustomObject', 'NewInThisRelease', 'added'],
];

test("reads a comparison by its verdicts on the pair's own components, and names none", () => {
  const { ok, detail, counts } = compareReading(compared(TRAP_DIFFS), 0);

  assert.equal(ok, true);
  assert.deepEqual(counts, {
    answered: 4,
    onlyInSource: 1,
    onlyInTarget: 2,
    modified: 1,
    unchanged: 1,
    notCompared: 0,
    mostCompared: true,
  });
  assert.match(detail, /292 of 305 components both orgs hold compared by content/);
  assert.match(detail, /13 read failed, 0 over the budget/);
  assert.match(detail, /in 24 s/);
  assert.doesNotMatch(detail, /Trap_|ContractLineItem|WorkOrder|NewInThisRelease/);
});

test('fails a comparison that left unread one of the components of the pair, or more than one in ten of all', () => {
  const unread = TRAP_DIFFS.map(([type, name, status]) => [
    type,
    name,
    name === 'Account.Trap_Ext_Id__c' ? 'not_compared' : status,
  ]);
  const own = compareReading(
    compared([...unread, ['RecordType', 'Case.Trap_Main', 'modified']]),
    0,
  );
  assert.equal(own.ok, false);
  assert.equal(own.counts.notCompared, 1);

  for (const notCompared of [
    { over_budget: 0, unreadable: 0, read_failed: 60 },
    { over_budget: 60, unreadable: 0, read_failed: 0 },
  ]) {
    const most = compareReading(compared(TRAP_DIFFS, { compared: 245, notCompared }), 0);
    assert.equal(most.ok, false);
    assert.equal(most.counts.mostCompared, false);
  }
  const nothing = { over_budget: 0, unreadable: 0, read_failed: 0 };
  const none = compareReading(compared([], { compared: 0, notCompared: nothing }), 0);
  assert.equal(none.ok, false);
  assert.equal(none.counts.mostCompared, false);
});

test('fails a comparison that lost a difference the pair is built with', () => {
  for (const lost of ['removed', 'added', 'modified']) {
    // Read as the same in both orgs, as a comparison that reads nothing of them would.
    const diffs = TRAP_DIFFS.map(([type, name, status]) => [
      type,
      name,
      status === lost ? 'unchanged' : status,
    ]);
    assert.equal(compareReading(compared(diffs), 0).ok, false, lost);
  }
});

test("says which request of a comparison was not answered, never in the org's words", () => {
  const drift = compareReading(compared(TRAP_DIFFS, {}, { drift: 'failed' }), 1);
  assert.equal(drift.ok, false);
  assert.equal(drift.counts.answered, 3);
  assert.match(drift.detail, /drift failed/);

  const diff = compareReading(compared([], {}, { execute: 'unanswered' }), 1);
  assert.equal(diff.ok, false);
  assert.match(diff.detail, /execute unanswered/);
  assert.doesNotMatch(`${drift.detail} ${diff.detail}`, /Trap_|org words/);

  // It broke before it printed its answer: its lines name components, so none is quoted.
  const broke = compareReading(undefined, 1);
  assert.equal(broke.ok, false);
  assert.equal(broke.counts, undefined);
  assert.match(broke.detail, /exit 1/);
});

test('fails a comparison whose command did not exit 0', () => {
  assert.equal(compareReading(compared(TRAP_DIFFS), 3).ok, false);
});

test('compares with a line that only reads, on types the command takes', () => {
  const line = compareArgs('SRC', 'TGT', '/tmp/store');
  assert.deepEqual([...new Set(line.filter((arg) => arg.startsWith('--')))].sort(), [
    '--json',
    '--source',
    '--store',
    '--target',
    '--type',
  ]);
  const cli = readFileSync(
    new URL('../packages/extension/cli/sandforge-compare.ts', import.meta.url),
    'utf8',
  );
  const offered = /PAGE_COMPONENT_TYPES[^=]*= \[([^\]]+)\]/.exec(cli)?.[1] ?? '';
  for (const type of COMPARE_TYPES) assert.ok(offered.includes(`'${type}'`), type);
  assert.equal(line.filter((arg) => arg === '--type').length, COMPARE_TYPES.length);
});

test('the canary compares its two orgs, and prints none of what the command says of them', () => {
  const canary = readFileSync(new URL('./canary.mjs', import.meta.url), 'utf8');
  const step = /\nfunction compareOrgs\(\) \{\n([\s\S]+?)\n\}\n/.exec(canary)?.[1] ?? '';
  assert.match(step, /compareArgs\(SOURCE, TARGET, join\(work, /);
  assert.match(step, /record\(\s*'compare'/);
  assert.doesNotMatch(step, /why\(|stderr/);
  assert.match(canary, /\n {2}guarded\('compare', compareOrgs\);\n/);
});

/** What the dry run of the clone prints, its run refused for `codes`. */
const dryClone = (codes, over = {}) => ({
  graph: { nodes: 71 },
  targetAutomation: {
    bypassGrants: [
      { permission: 'Trap_Bypass_Flow', permissionSets: [{ name: 'Trap_Bypass' }] },
      { permission: 'Other_Bypass', permissionSets: [] },
    ],
  },
  wouldBeRefused: codes.map(() => 'words of the org'),
  wouldBeRefusedCodes: codes,
  ...over,
});
/** What the trap org's flows refuse a clone for that neither accepts them nor holds the bypass. */
const WITHOUT_BYPASS = ['AUTOMATION_NOT_ACCEPTED', 'EMAILS_NOT_ACCEPTED', 'EMAILS_EXCEEDED'];
const BYPASS = { permission: 'Trap_Bypass_Flow', set: 'Trap_Bypass' };

test('holds a dry run of the clone that names the bypass, refused on exit 1 for what the clone after it answers', () => {
  const reading = cloneDryRunReading(dryClone(WITHOUT_BYPASS), 1, BYPASS);

  assert.equal(reading.ok, true);
  assert.deepEqual(reading.counts, { nodes: 71 });
  assert.equal(
    reading.detail,
    '71 object(s) reached, names the Trap_Bypass bypass; as it stands a run would be refused: ' +
      'AUTOMATION_NOT_ACCEPTED, EMAILS_NOT_ACCEPTED, EMAILS_EXCEEDED',
  );
  // An org that delivers no email refuses for the automation alone.
  assert.equal(cloneDryRunReading(dryClone(['AUTOMATION_NOT_ACCEPTED']), 1, BYPASS).ok, true);
});

test('fails a dry run of the clone refused for anything the clone after it does not answer', () => {
  const reading = cloneDryRunReading(dryClone([...WITHOUT_BYPASS, 'STORAGE_EXCEEDED']), 1, BYPASS);

  assert.equal(reading.ok, false);
  assert.match(reading.detail, /; the clone would be too: STORAGE_EXCEEDED$/);
});

test('fails a dry run of the clone whose exit does not say its run would be refused, or that names no refusal, no bypass or no object', () => {
  for (const [doc, status] of [
    [dryClone(WITHOUT_BYPASS), 0],
    [dryClone([]), 0],
    [dryClone([]), 1],
    [dryClone(['EMAILS_EXCEEDED']), 1],
    [dryClone(WITHOUT_BYPASS, { graph: { nodes: 0 } }), 1],
    [dryClone(WITHOUT_BYPASS, { targetAutomation: { bypassGrants: [] } }), 1],
  ]) {
    assert.equal(cloneDryRunReading(doc, status, BYPASS).ok, false, `${status} ${doc.graph.nodes}`);
  }
  assert.match(cloneDryRunReading(dryClone(WITHOUT_BYPASS), 0, BYPASS).detail, /; exit 0, not 1$/);
  assert.match(
    cloneDryRunReading(
      dryClone(WITHOUT_BYPASS, { targetAutomation: { bypassGrants: [] } }),
      1,
      BYPASS,
    ).detail,
    /does NOT name the Trap_Bypass bypass/,
  );
});

test('says nothing of a dry run of the clone that printed no answer, or was refused before it read the clone', () => {
  assert.deepEqual(cloneDryRunReading(undefined, 1, BYPASS), { ok: false });
  assert.deepEqual(
    cloneDryRunReading({ refused: { code: 'ORG_UNKNOWN', message: 'words' } }, 1, BYPASS),
    { ok: false },
  );
});

test('the canary plays the dry run of its clone out of the bypass it is there to name, given no flag that lifts a refusal', () => {
  const canary = readFileSync(new URL('./canary.mjs', import.meta.url), 'utf8');
  const step = /\nfunction forge\(\) \{\n([\s\S]+?)\n\}\n/.exec(canary)?.[1] ?? '';
  assert.match(step, /tsx\('forge-dry', CLONE_CLI, \[\.\.\.cloneBase\(root\), '--dry-run'\]\)/);
  assert.match(step, /cloneDryRunReading\(/);
  assert.ok(step.indexOf("'forge-dry'") < step.indexOf('withBypass('));
});
