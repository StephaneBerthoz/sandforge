import { describe, it, expect, vi } from 'vitest';
import type { SeedTemplate } from '@sandforge/shared';
import { SeedOrchestrator } from './SeedOrchestrator';
import type { SeedOrchestratorDependencies } from './SeedOrchestrator';
import { SeedGrappeAdapter } from './SeedGrappeAdapter';
import { FieldMapper } from './FieldMapper';
import type { FieldMapperDependencies } from './FieldMapper';
import { FakerFallback } from './FakerFallback';
import { seedInsert, type SeedInsertConnection } from './seedInsert';
import { BulkApiManager } from '../../core/engine/BulkApiManager';
import { RetryableOperation } from '../../core/engine/RetryableOperation';

/*
 * What an object's result says of the calls the target's automation refused
 * for a Salesforce limit, read through the orchestrator as a run reads it: the
 * cost of the whole object once, its slices and the rows it sent again without
 * a field included.
 */

/** What the org answers each record of a call its trigger refused for the limit. */
const LIMIT_REFUSAL = {
  statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
  message: 'Ledger_Trigger: System.LimitException: Too many SOQL queries: 101',
  fields: [],
};

/** What a validation rule of the org answers a contact whose title it refuses. */
const TITLE_REFUSAL = {
  statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
  message: 'Title is not one we use.',
  fields: ['Title'],
};

/** The number of a contact the seed named `C-<n>`. */
function numberOf(record: Record<string, unknown>): number {
  return Number(String(record['LastName']).slice(2));
}

/**
 * An org whose contacts go through a validation rule, then a trigger that runs
 * a query per record, once for the whole call: the rule refuses a title on a
 * contact past the `titledUpTo`-th, and the trigger, past `above` records the
 * rule let through in one call, refuses all of them for the limit, nothing of
 * them written. An active duplicate rule watches contacts, so that however
 * many they are they go through REST.
 */
function ruleAndTriggerOrg({ above = 100, titledUpTo = Infinity } = {}) {
  const calls: number[] = [];
  let written = 0;
  const conn: SeedInsertConnection = {
    sobject: () => ({
      create: async (sent) => {
        calls.push(sent.length);
        const refusedByRule = (record: Record<string, unknown>): boolean =>
          'Title' in record && numberOf(record) > titledUpTo;
        const through = sent.filter((record) => !refusedByRule(record)).length;
        return sent.map((record) => {
          if (refusedByRule(record)) return { success: false, errors: [TITLE_REFUSAL] };
          if (through > above) return { success: false, errors: [LIMIT_REFUSAL] };
          written++;
          return { success: true, id: `003${String(written).padStart(12, '0')}AAA` };
        });
      },
    }),
    query: async () => ({ records: [{ SobjectType: 'Contact' }] }),
    bulk2: {
      createJob: () => {
        throw new Error('contacts a duplicate rule watches open no job');
      },
    },
  };
  return { conn, calls, written: () => written };
}

/** A record of a job's chunk the trigger refused, in `sf__Error` as a real target's job wrote it. */
const JOB_LIMIT_REFUSAL =
  'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY:Ledger_Trigger: System.LimitException: Too many SOQL queries: 201:--';

/** The validation rule's refusal of a title, in `sf__Error` as a job writes one: code, message, field. */
const JOB_TITLE_REFUSAL = `${TITLE_REFUSAL.statusCode}:${TITLE_REFUSAL.message}:Title --`;

/** The line an object's result opens with once records a job was refused for a limit went again. */
function jobLine(what: string): string {
  return (
    "Contact: records a Bulk API job was refused for a Salesforce limit of the target's " +
    'automation, 200 at a time as a job hands them to a trigger, go again through REST in ' +
    `smaller calls: ${what}.`
  );
}

/** The lines of an object's result that say what became of the records a job was refused for a limit. */
function jobLines(errors: readonly string[]): string[] {
  return errors.filter((line) => line.includes('a Bulk API job was refused'));
}

/** The rows of a Bulk API CSV upload, by its header's columns: no comma or quote in a cell. */
function rowsOfCsv(csv: string): Array<Record<string, string>> {
  const [header = '', ...lines] = csv.trim().split('\n');
  const columns = header.split(',').map((cell) => cell.replace(/^"|"$/g, ''));
  return lines.map((line) => {
    const cells = line.split(',').map((cell) => cell.replace(/^"|"$/g, ''));
    return Object.fromEntries(columns.map((column, i) => [column, cells[i] ?? '']));
  });
}

/**
 * An org whose contacts go through a trigger that runs two queries per
 * record, once for each transaction, as a real target's did: a Bulk API job
 * hands it its records 200 at a time and refuses a chunk of more than
 * `jobAbove` record by record, nothing of it written; a REST call of more
 * than `restAbove` is refused so too. No duplicate rule watches contacts, so
 * that past the threshold they go as a job. A trigger before the insert runs
 * before the validation rules: in a chunk or a call the trigger takes, a
 * validation rule refuses a title on a contact past the `titledUpTo`-th, as
 * its own record's refusal. Every record written is kept with its last name,
 * so a record written twice shows.
 */
function jobAndTriggerOrg({ jobAbove = 100, restAbove = 50, titledUpTo = Infinity } = {}) {
  const refusedByRule = (record: Record<string, unknown>): boolean =>
    typeof record['Title'] === 'string' && record['Title'] !== '' && numberOf(record) > titledUpTo;
  const rest: number[] = [];
  const jobs: number[] = [];
  const written: string[] = [];
  const save = (record: Record<string, unknown>): string => {
    written.push(String(record['LastName']));
    return `003${String(written.length).padStart(12, '0')}AAA`;
  };
  const conn: SeedInsertConnection = {
    sobject: () => ({
      create: async (sent) => {
        rest.push(sent.length);
        if (sent.length > restAbove) {
          return sent.map(() => ({ success: false, errors: [LIMIT_REFUSAL] }));
        }
        return sent.map((record) =>
          refusedByRule(record)
            ? { success: false, errors: [TITLE_REFUSAL] }
            : { success: true, id: save(record) },
        );
      },
    }),
    query: async () => ({ records: [] }),
    bulk2: {
      createJob: () => {
        let uploaded: Array<Record<string, string>> = [];
        const answer = {
          successfulResults: [] as Array<Record<string, unknown>>,
          failedResults: [] as Array<Record<string, unknown>>,
        };
        return {
          id: `750${String(jobs.length + 1).padStart(12, '0')}AAA`,
          open: async () => {},
          uploadData: async (csv: string) => {
            uploaded = rowsOfCsv(csv);
            jobs.push(uploaded.length);
          },
          close: async () => {
            for (let at = 0; at < uploaded.length; at += 200) {
              const chunk = uploaded.slice(at, at + 200);
              for (const cells of chunk) {
                const error =
                  chunk.length > jobAbove
                    ? JOB_LIMIT_REFUSAL
                    : refusedByRule(cells)
                      ? JOB_TITLE_REFUSAL
                      : undefined;
                if (error !== undefined) {
                  answer.failedResults.push({ sf__Id: '', sf__Error: error, ...cells });
                } else {
                  answer.successfulResults.push({
                    sf__Id: save(cells),
                    sf__Created: 'true',
                    ...cells,
                  });
                }
              }
            }
          },
          abort: async () => {},
          check: async () => ({ state: 'JobComplete', numberRecordsProcessed: uploaded.length }),
          getAllResults: async () => answer,
        };
      },
    },
  };
  return { conn, rest, jobs, written };
}

/**
 * The deps of a run that writes through the seed's own write path into `conn`,
 * making as many smaller calls as `splitAllowance` when given.
 */
function depsOver(
  conn: SeedInsertConnection,
  extra: Partial<SeedOrchestratorDependencies> = {},
  splitAllowance?: number,
): SeedOrchestratorDependencies {
  const signal = new AbortController().signal;
  return {
    validator: {
      validate: vi.fn().mockReturnValue({ valid: true, errors: [], warnings: [] }),
    } as unknown as SeedOrchestratorDependencies['validator'],
    planBuilder: { build: vi.fn() } as unknown as SeedOrchestratorDependencies['planBuilder'],
    fieldMapper: new FieldMapper({
      aiGenerator: { generate: vi.fn() } as unknown as FieldMapperDependencies['aiGenerator'],
      fakerFallback: new FakerFallback(),
    }),
    referenceLinker: {
      resolveInsertOrder: vi.fn((objects: SeedTemplate['objects']) => objects),
    } as unknown as SeedOrchestratorDependencies['referenceLinker'],
    insert: seedInsert({
      conn,
      bulkThreshold: 200,
      bulkManager: new BulkApiManager(5),
      retry: new RetryableOperation({ retryConfig: { maxRetries: 0 }, signal }),
      signal,
      label: 'seed:execute op-1',
      log: () => {},
      onProgress: () => {},
      ...(splitAllowance !== undefined ? { splitAllowance } : {}),
    }),
    generateId: vi.fn().mockReturnValue('op-1'),
    now: vi.fn().mockReturnValue('2026-12-05T10:00:00Z'),
    ...extra,
  };
}

/** A template of `count` contacts named `C-1`…, with a title when `titled`. */
function contacts(count: number, titled = false): SeedTemplate {
  return {
    id: 'tpl',
    name: 'Contacts',
    description: '',
    version: 1,
    strategy: 'faker',
    objects: [
      {
        objectApiName: 'Contact',
        recordCount: count,
        fieldRules: [
          {
            fieldApiName: 'LastName',
            ruleType: 'sequence',
            config: { sequencePrefix: 'C-', sequenceStart: 1 },
          },
          ...(titled
            ? [{ fieldApiName: 'Title', ruleType: 'static' as const, config: { staticValue: 'X' } }]
            : []),
        ],
        excludedFields: [],
        insertOrder: 0,
        batchSize: 200,
      },
    ],
    tags: [],
    createdAt: '2026-12-05T00:00:00Z',
    updatedAt: '2026-12-05T00:00:00Z',
  };
}

/** The lines of an object's result that say what a limit cost. */
function limitLines(errors: readonly string[]): string[] {
  return errors.filter((line) => line.includes('hit Too many SOQL queries'));
}

describe('an object whose calls a limit of the target refused, as its result says it', () => {
  it('says the cost of the rows sent again without a field, which only then met the limit', async () => {
    // 150 of 200 refused on their title; sent again without it, the 150 are
    // more than the trigger takes in one call.
    const org = ruleAndTriggerOrg({ titledUpTo: 50 });

    const result = await new SeedOrchestrator(depsOver(org.conn)).execute(
      contacts(200, true),
      'org',
    );

    expect(org.calls).toEqual([200, 150, 1, 75, 74]);
    const [contact] = result.objectResults;
    expect(contact.recordsCreated).toBe(200);
    expect(contact.recordsFailed).toBe(0);
    // Every record written: how a limit cut the calls is a note, and no
    // error. Among the errors, an agent counting them saw one. The fields
    // the rows went in without are said there still.
    expect(result.status).toBe('success');
    expect(limitLines(contact.errors)).toEqual([]);
    expect(limitLines(contact.notes ?? [])).toEqual([
      'Contact: Ledger_Trigger hit Too many SOQL queries on a call of 150: sent 75 at a time, ' +
        '3 calls more.',
    ]);
  });

  it('gives the cost in figures too, and leaves its English out for the panel, which words the figures', async () => {
    const seeded = async (extra: Partial<SeedOrchestratorDependencies> = {}) => {
      const org = ruleAndTriggerOrg({ titledUpTo: 50 });
      const result = await new SeedOrchestrator(depsOver(org.conn, extra)).execute(
        contacts(200, true),
        'org',
      );
      return result.objectResults[0];
    };
    const cost = {
      automation: 'Ledger_Trigger',
      limit: 'Too many SOQL queries',
      from: 150,
      size: 75,
      extraCalls: 3,
      refusedAlone: 0,
      notTried: 0,
    };

    const said = await seeded();
    expect(said?.limitCost).toMatchObject(cost);
    expect(limitLines(said?.notes ?? [])).toHaveLength(1);

    const drawn = await seeded({ drawsFigures: true });
    expect(drawn?.limitCost).toEqual(said?.limitCost);
    expect(limitLines(drawn?.notes ?? [])).toEqual([]);
    // What the figures do not hold stays said: the fields left out.
    expect(drawn?.notes).toHaveLength(1);
  });

  it('gives in figures what became of the records a job was refused for the limit, with no line of it left for the panel', async () => {
    const org = jobAndTriggerOrg();
    const result = await new SeedOrchestrator(depsOver(org.conn, { drawsFigures: true })).execute(
      contacts(250),
      'org',
    );

    const [contact] = result.objectResults;
    expect(contact?.limitCost?.jobRowsAgain).toEqual({ written: 200, mayHaveWritten: 0, left: 0 });
    expect(contact?.notes).toBeUndefined();
  });

  it('says the cost of an object written in three partitions once, for all of them', async () => {
    const org = ruleAndTriggerOrg();
    const deps = depsOver(org.conn, {
      grappeAdapter: new SeedGrappeAdapter(() => 'gid', 400),
      grappeConfig: {
        enabled: true,
        autoActivateThreshold: 1,
        grappeSize: 400,
      } as SeedOrchestratorDependencies['grappeConfig'],
    });

    const result = await new SeedOrchestrator(deps).execute(contacts(1_200), 'org');

    expect(org.written()).toBe(1_200);
    const [contact] = result.objectResults;
    expect(contact.recordsCreated).toBe(1_200);
    expect(limitLines(contact.notes ?? [])).toEqual([
      'Contact: Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 100 at a time, ' +
        '8 calls more.',
    ]);
  });

  it('says once what became of the records a job of an object was refused for the limit, those of its next group sent through REST at the size learnt', async () => {
    const org = jobAndTriggerOrg();
    const deps = depsOver(org.conn, {
      grappeAdapter: new SeedGrappeAdapter(() => 'gid', 250),
      grappeConfig: {
        enabled: true,
        autoActivateThreshold: 1,
        grappeSize: 250,
      } as SeedOrchestratorDependencies['grappeConfig'],
    });

    const result = await new SeedOrchestrator(deps).execute(contacts(500), 'org');

    // The job's 200 go on their own, then in halves, the second at the size
    // the first one's refusal called for; the next group's 250 at once so,
    // and no job of it.
    expect(org.jobs).toEqual([250]);
    expect(org.rest).toEqual([1, 100, 50, 50, 50, 49, 50, 50, 50, 50, 50]);
    expect(org.written).toHaveLength(500);
    expect(new Set(org.written).size).toBe(500);
    const [contact] = result.objectResults;
    expect(result.status).toBe('success');
    expect(contact.recordsCreated).toBe(500);
    expect(contact.recordsFailed).toBe(0);
    expect(contact.errors).toEqual([]);
    expect(jobLines(contact.notes ?? [])).toEqual([jobLine('200 written')]);
    expect(limitLines(contact.notes ?? [])).toEqual([
      'Contact: Ledger_Trigger hit Too many SOQL queries on a call of 200: sent 50 at a time, ' +
        '11 calls more.',
    ]);
  });

  it('counts as written by REST only what went so, when a validation rule refused there records the pass without the field then wrote', async () => {
    // Contacts past the 50th are refused their title once the trigger takes the call.
    const org = jobAndTriggerOrg({ titledUpTo: 50 });
    const deps = depsOver(org.conn);

    const result = await new SeedOrchestrator(deps).execute(contacts(250, true), 'org');

    expect(org.jobs).toEqual([250]);
    // The job's 200 again, 50 written, 150 refused their title; then the 150
    // and the 50 of the job's last chunk the rule refused, without it, at
    // the size learnt.
    expect(org.rest).toEqual([1, 100, 50, 50, 50, 49, 50, 50, 50, 50]);
    expect(org.written).toHaveLength(250);
    expect(new Set(org.written).size).toBe(250);
    const [contact] = result.objectResults;
    expect(contact.recordsCreated).toBe(250);
    expect(contact.recordsFailed).toBe(0);
    expect(jobLines(contact.notes ?? [])).toEqual([jobLine('50 written')]);
  });

  it('counts each record once when the pass without the field sends again as a job what the first job and its calls refused', async () => {
    // Every titled contact is refused its title once the trigger takes the
    // call. Ten smaller calls for the first pass, and eight for the second:
    // one too few to send its 450 by REST, so it goes as a job again.
    const org = jobAndTriggerOrg({ titledUpTo: 0 });
    const deps = depsOver(org.conn, {}, 18);

    const result = await new SeedOrchestrator(deps).execute(contacts(450, true), 'org');

    expect(org.jobs).toEqual([450, 450]);
    expect(org.written).toHaveLength(450);
    expect(new Set(org.written).size).toBe(450);
    const [contact] = result.objectResults;
    expect(contact.recordsCreated).toBe(450);
    expect(contact.recordsFailed).toBe(0);
    // The 400 the second job was refused for the limit, written by REST; the
    // first job's, refused their title there, counted no more.
    expect(jobLines(contact.notes ?? [])).toEqual([jobLine('400 written')]);
  });
});
