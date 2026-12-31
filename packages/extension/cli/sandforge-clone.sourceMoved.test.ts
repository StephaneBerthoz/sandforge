import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DescribeSObjectResult } from 'jsforce';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import type { SampleSourceOrg } from '../src/test/sampleSourceOrg.js';
import { main } from './sandforge-clone';
import { loadOrg, makeConn } from './sfSession.js';
import {
  DESCRIBES,
  ROWS,
  rootsSource,
  sentNames,
  sourceConn,
  sourceId,
  targetConn,
  type Describes,
} from './testing/cloneRootsWorld.js';

/*
 * `--resume` of a clone while its source lives: between the stop and the
 * line that takes it up, tables were emptied or filled, an object was made or
 * deleted, a field was added, a permission given. Nothing of the line
 * differs: the run is taken up, and says what moved and what it does of it.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const FIELD = {
  type: 'string',
  createable: true,
  updateable: true,
  nillable: true,
  referenceTo: [],
  relationshipName: null,
  cascadeDelete: false,
  groupable: true,
  sortable: true,
  aggregatable: true,
};

/** An object of the source's own: its name, and the lookups it holds. */
function custom(name: string, keyPrefix: string, lookups: Record<string, string>) {
  return {
    name,
    keyPrefix,
    createable: true,
    recordTypeInfos: [],
    childRelationships: [],
    fields: [
      { name: 'Id', type: 'id', createable: false, updateable: false, nillable: false },
      { name: 'CreatedDate', type: 'datetime', createable: false, updateable: false },
      { name: 'IsDeleted', type: 'boolean', createable: false, updateable: false },
      { name: 'Name' },
      ...Object.entries(lookups).map(([field, to]) => ({
        name: field,
        type: 'reference',
        referenceTo: [to],
        relationshipName: to,
      })),
    ].map((field) => ({ ...FIELD, ...field })),
  } as unknown as DescribeSObjectResult;
}

/** `describe` with children the parent lists, each by the field that names it; `relationshipName` as the org gives it, or none. */
function withChildren(
  describe: DescribeSObjectResult,
  children: Array<[childSObject: string, field: string, relationshipName: string | null]>,
): DescribeSObjectResult {
  return {
    ...describe,
    childRelationships: [
      ...describe.childRelationships,
      ...children.map(([childSObject, field, relationshipName]) => ({
        childSObject,
        field,
        relationshipName,
        cascadeDelete: false,
      })),
    ],
  } as DescribeSObjectResult;
}

/** `describe` with a field more. */
function withField(describe: DescribeSObjectResult, field: Record<string, unknown>) {
  return {
    ...describe,
    fields: [...describe.fields, { ...FIELD, ...field }],
  } as unknown as DescribeSObjectResult;
}

/**
 * The world of the clone's tests with visits under the contacts, notes under
 * the visits, and the places a visit is at: what a visits' table emptied takes
 * off what discovery walks.
 */
const WORLD: Record<string, DescribeSObjectResult> = {
  ...DESCRIBES,
  Contact: withChildren(DESCRIBES['Contact']!, [['Visit__c', 'Contact__c', 'Visits__r']]),
  Visit__c: withChildren(
    custom('Visit__c', 'a01', { Contact__c: 'Contact', Place__c: 'Place__c' }),
    [['VisitNote__c', 'Visit__c', null]],
  ),
  VisitNote__c: custom('VisitNote__c', 'a02', { Visit__c: 'Visit__c' }),
  Place__c: custom('Place__c', 'a03', {}),
};

/** The same, its visits and their notes deleted from the source. */
const WITHOUT_VISITS = Object.fromEntries(
  Object.entries(WORLD).filter(([name]) => !name.startsWith('Visit')),
);

const ROW = { CreatedDate: '2026-01-02T00:00:00.000Z', IsDeleted: false };
const VISIT = sourceId('a01', 1);
const PLACE = sourceId('a03', 1);

/** The source, its visits under a contact outside the account cloned, or under one of its own. */
function world(
  rows: { visits?: string[]; notes?: boolean; places?: boolean } = {},
  describes: Describes = WORLD,
): SampleSourceOrg {
  const org = rootsSource();
  for (const [name, describe] of Object.entries(describes)) {
    org.columns.set(
      name,
      describe.fields.map((field) => field.name),
    );
  }
  for (const name of ['Visit__c', 'VisitNote__c', 'Place__c']) {
    if (describes[name]) org.add(name);
  }
  if (rows.places !== false && describes['Place__c']) {
    org.add('Place__c', { ...ROW, Id: PLACE, Name: 'Hall' });
  }
  (rows.visits ?? []).forEach((contact, i) =>
    org.add('Visit__c', {
      ...ROW,
      Id: sourceId('a01', i + 1),
      Name: `Visit ${i + 1}`,
      Contact__c: contact,
      Place__c: PLACE,
    }),
  );
  if (rows.notes) {
    org.add('VisitNote__c', {
      ...ROW,
      Id: sourceId('a02', 1),
      Name: 'Note 1',
      Visit__c: VISIT,
    });
  }
  return org;
}

let said: string[];
let printed: string;
let journalDir: string;

beforeEach(() => {
  said = [];
  printed = '';
  journalDir = mkdtempSync(join(tmpdir(), 'sandforge-clone-source-moved-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', journalDir);
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(typeof code === 'number' ? code : undefined);
  });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    printed += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    said.push(String(chunk));
    return true;
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    said.push(`${String(line)}\n`);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(journalDir, { recursive: true, force: true });
});

const RECORD = ['--record', ROWS.energyOne, '--depth', 'full'];

/** Run `words` over `source`, `stopAt` the object whose first call interrupts it. */
async function run(
  words: string[],
  source: SampleSourceOrg,
  { stopAt, describes = WORLD }: { stopAt?: string; describes?: Describes } = {},
) {
  let interrupted = false;
  const org = sourceConn(source, describes);
  const target = targetConn(
    (call) => {
      said.push(`<call ${call.name}>\n`);
      if (call.name !== stopAt || interrupted) return;
      interrupted = true;
      process.emit('SIGINT', 'SIGINT');
    },
    { describes: WORLD },
  );
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: '',
    instanceUrl: `https://${alias.toLowerCase()}.example.com`,
    accessToken: 'token',
  }));
  vi.mocked(makeConn).mockImplementation((one) => (one.alias === 'SRC' ? org : target.conn));
  said = [];
  printed = '';
  let code: number | undefined;
  const line = ['--source', 'SRC', '--target', 'TGT', ...words, '--skip-preflight', '--json'];
  try {
    await main(['node', 'sandforge-clone.ts', ...line]);
  } catch (err: unknown) {
    if (!(err instanceof ExitCalled)) throw err;
    code = err.code;
  }
  return { code, creates: target.creates, said: said.join('') };
}

/** The journal of the run just stopped. */
function journalOfTheRun(): string {
  const dir = join(journalDir, 'forge-runs');
  const [journal] = readdirSync(dir).filter((name) => name.endsWith('.ndjson'));
  if (journal === undefined) throw new Error('the run kept no journal');
  return join(dir, journal);
}

describe('clone --resume once the source moved', () => {
  it('takes the run up though a table with nothing to do with its record was emptied since', async () => {
    const begun = await run(RECORD, world({ visits: [ROWS.contactOfRetail], notes: true }), {
      stopAt: 'Account',
    });
    expect(begun.code).toBe(130);

    const taken = await run([...RECORD, '--resume', journalOfTheRun()], world());

    expect(taken.said).not.toContain('RESUME_CHANGED');
    expect(taken.code).toBeUndefined();
    expect(sentNames(taken.creates)).toEqual({
      Contact: ['One', 'One bis'],
      Opportunity: ['Deal 1'],
    });
  });

  it('reads and writes a table filled since, and says so first', async () => {
    expect((await run(RECORD, world(), { stopAt: 'Account' })).code).toBe(130);

    const taken = await run(
      [...RECORD, '--resume', journalOfTheRun()],
      world({ visits: [ROWS.contactOfEnergyOne] }),
    );

    expect(taken.code).toBeUndefined();
    expect(sentNames(taken.creates)).toEqual({
      Contact: ['One', 'One bis'],
      Opportunity: ['Deal 1'],
      Visit__c: ['Visit 1'],
    });
    const words = 'hold records now, and held none; the run reads them too: Visit__c (1)';
    expect(taken.said).toContain(words);
    expect(taken.said.indexOf(words)).toBeLessThan(taken.said.indexOf('<call Contact>'));
    expect(JSON.parse(printed)).toMatchObject({
      sourceSince: [
        { objectApiName: 'Visit__c', change: 'filled', recordsThen: 0, recordsNow: 1, read: true },
        { objectApiName: 'Place__c', change: 'reached', recordsNow: 1, read: false },
      ],
    });
  });

  it('leaves out an object made since, and says so', async () => {
    expect((await run(RECORD, world(), { stopAt: 'Account' })).code).toBe(130);
    const describes = {
      ...WORLD,
      Contact: withChildren(WORLD['Contact']!, [['Badge__c', 'Contact__c', 'Badges__r']]),
      Badge__c: custom('Badge__c', 'a04', { Contact__c: 'Contact' }),
    };
    const source = world({}, describes);
    source.add('Badge__c', {
      ...ROW,
      Id: sourceId('a04', 1),
      Name: 'Badge 1',
      Contact__c: ROWS.contactOfEnergyOne,
    });

    const taken = await run([...RECORD, '--resume', journalOfTheRun()], source, { describes });

    expect(taken.code).toBeUndefined();
    expect(sentNames(taken.creates)).not.toHaveProperty('Badge__c');
    expect(taken.said).toContain('the run leaves them out, as it began: Badge__c (1)');
  });

  it('goes on without an object deleted since', async () => {
    const begun = await run(RECORD, world({ visits: [ROWS.contactOfEnergyOne] }), {
      stopAt: 'Account',
    });
    expect(begun.code).toBe(130);
    const describes = { ...WITHOUT_VISITS, Contact: DESCRIBES['Contact']! };

    const taken = await run([...RECORD, '--resume', journalOfTheRun()], world({}, describes), {
      describes,
    });

    // The visit it was still to write went with its object: named, and not copied.
    expect(taken.code).toBe(3);
    expect(sentNames(taken.creates)).toMatchObject({ Contact: ['One', 'One bis'] });
    expect(taken.said).toContain('  Visit__c: 1 gone from the source org before they were copied');
  });

  it('takes up one that left out an object and a field its source no longer has', async () => {
    const words = [...RECORD, '--exclude-object', 'visit__c', '--exclude', 'Contact.department'];
    const begun = await run(words, world({ visits: [ROWS.contactOfEnergyOne] }), {
      stopAt: 'Account',
    });
    expect(begun.code).toBe(130);
    const describes = {
      ...WITHOUT_VISITS,
      Contact: {
        ...DESCRIBES['Contact']!,
        fields: DESCRIBES['Contact']!.fields.filter(({ name }) => name !== 'Department'),
      },
    };

    const taken = await run([...words, '--resume', journalOfTheRun()], world({}, describes), {
      describes,
    });

    expect(taken.said).not.toContain('refused');
    expect(taken.code).toBeUndefined();
    expect(sentNames(taken.creates)).toMatchObject({ Contact: ['One', 'One bis'] });
  });

  it('refuses another option by its name alone, whatever moved in the source', async () => {
    const begun = await run(RECORD, world({ visits: [ROWS.contactOfRetail], notes: true }), {
      stopAt: 'Account',
    });
    expect(begun.code).toBe(130);

    const taken = await run([...RECORD, '--resume', journalOfTheRun(), '--upsert'], world());

    expect(taken.code).toBe(1);
    expect(taken.creates).toEqual([]);
    expect(taken.said).toContain(
      'refused (RESUME_CHANGED): The clone is set up otherwise than the run to take up: --upsert ' +
        'differs. Give the same',
    );
  });

  it('anonymizes a personal field added since, and says what was written may hold it', async () => {
    expect((await run([...RECORD, '--anonymize'], world(), { stopAt: 'Account' })).code).toBe(130);
    const describes = {
      ...WORLD,
      Account: withField(WORLD['Account']!, { name: 'BillingStreet', type: 'textarea' }),
      Contact: withField(WORLD['Contact']!, { name: 'Email', type: 'email' }),
    };
    const source = world({}, describes);
    const contacts = source.rows.get('Contact') ?? [];
    source.rows.set(
      'Contact',
      contacts.map((row) => ({ ...row, Email: 'someone@example.com' })),
    );

    const taken = await run([...RECORD, '--anonymize', '--resume', journalOfTheRun()], source, {
      describes,
    });

    expect(taken.code).toBeUndefined();
    const sent = taken.creates.filter(({ name }) => name === 'Contact').flatMap((c) => c.rows);
    expect(sent).toHaveLength(2);
    expect(sent.map((row) => row['Email'])).not.toContain('someone@example.com');
    expect(taken.said).toContain('may hold these personal fields as SRC holds them');
  });

  it('says nothing of the tables a clone of tables does not read, whether they moved or not', async () => {
    const words = ['--object', 'Contact'];
    const begun = await run(words, world({ visits: [ROWS.contactOfRetail] }), {
      stopAt: 'Contact',
    });
    expect(begun.code).toBe(130);

    const still = world({ visits: [ROWS.contactOfRetail] });
    const taken = await run([...words, '--resume', journalOfTheRun()], still);
    expect(taken.code).toBeUndefined();
    expect(taken.said).not.toContain('what changed in SRC');
    expect(JSON.parse(printed)).not.toHaveProperty('sourceSince');
  });

  it('says nothing of a table filled since that a clone of tables does not name', async () => {
    const words = ['--object', 'Contact'];
    expect((await run(words, world(), { stopAt: 'Contact' })).code).toBe(130);

    const moved = world({ visits: [ROWS.contactOfRetail] });
    const taken = await run([...words, '--resume', journalOfTheRun()], moved);

    expect(taken.code).toBeUndefined();
    expect(taken.said).not.toContain('what changed in SRC');
    expect(sentNames(taken.creates)).not.toHaveProperty('Visit__c');
  });

  it.each([
    ['a record', RECORD],
    ['the whole org', ['--depth', 'all', '--yes']],
  ])(
    'says nothing of an object a clone of %s was told to leave out, whatever became of it',
    async (_, what) => {
      const words = [...what, '--exclude-object', 'opportunity', '--exclude-object', 'visit__c'];
      expect((await run(words, world(), { stopAt: 'Account' })).code).toBe(130);

      const moved = world({ visits: [ROWS.contactOfEnergyOne] });
      const taken = await run([...words, '--resume', journalOfTheRun()], moved);

      expect(taken.code).toBeUndefined();
      expect(taken.said).not.toMatch(/run reads them too: .*(Opportunity|Visit__c)/);
      expect(sentNames(taken.creates)).not.toHaveProperty('Visit__c');
      const { sourceSince = [] } = JSON.parse(printed) as {
        sourceSince?: Array<{ objectApiName: string }>;
      };
      const named = sourceSince.map(({ objectApiName }) => objectApiName);
      expect(named).not.toContain('Opportunity');
      expect(named).not.toContain('Visit__c');
    },
  );

  it('takes up a clone of tables though one between them was emptied since', async () => {
    const words = ['--object', 'Account', '--object', 'Contact', '--object', 'Visit__c'];
    const begun = await run(words, world({ visits: [ROWS.contactOfRetail] }), {
      stopAt: 'Account',
    });
    expect(begun.code).toBe(130);

    const taken = await run([...words, '--resume', journalOfTheRun()], world());

    expect(taken.code).toBeUndefined();
    expect(taken.said).toContain('there is nothing left to read of them: Visit__c (1)');
    expect(sentNames(taken.creates)['Contact']).toHaveLength(4);
  });

  it('takes up a clone of the whole org one of whose tables was emptied since, and another filled', async () => {
    const words = ['--depth', 'all', '--yes'];
    const begun = await run(words, world({ visits: [ROWS.contactOfRetail] }), {
      stopAt: 'Account',
    });
    expect(begun.code).toBe(130);

    const taken = await run([...words, '--resume', journalOfTheRun()], world({ notes: true }));

    expect(taken.code).toBeUndefined();
    expect(taken.said).toContain('there is nothing left to read of them: Visit__c (1)');
    expect(taken.said).toContain('the run reads them too: VisitNote__c (1)');
    expect(sentNames(taken.creates)).toMatchObject({ VisitNote__c: ['Note 1'] });
  });
});
