/**
 * What an insert of a Sync run does of a row a blocking duplicate rule of the
 * target refuses: sent again on its own, the only call whose refusal names the
 * record the rule matched, and linked to it when the rule matched the row on
 * what the source holds. Through the real writer, over an org that answers as
 * Salesforce does (`duplicateRuleOrg`).
 */
import { describe, expect, it } from 'vitest';
import type { Connection } from 'jsforce';
import type { SyncObjectConfig } from '@sandforge/shared';
import { ROWS_SENT_ALONE } from '../../core/common/rowsSentAlone.js';
import { BulkApiExecutor } from '../../core/engine/BulkApiExecutor.js';
import { BulkApiManager } from '../../core/engine/BulkApiManager.js';
import { mayHaveBeenWrittenWords } from '../../core/engine/brokenCall.js';
import { duplicateRuleOrg, type DuplicateRuleOrg } from '../../test/duplicateRuleOrg.js';
import { ContactPointNeutralizer } from '../forge/stages/ContactPointNeutralizer.js';
import { BulkDataWriter, syncWriterCalls } from './BulkDataWriter.js';
import { DataSync, type OperationOutcome } from './DataSync.js';
import { SyncRunLinks, type SyncWriteRun } from './syncRowPreparation.js';
import { targetWriteFieldsOf } from './targetWriteFields.js';

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

/** The record the target holds, which its rule matches every twin to. */
const HELD = fakeId('003', 7);

/** A run's write of contacts into `org`, and what it told as it went. */
function syncInto(
  org: DuplicateRuleOrg,
  options: { bulkThreshold?: number; signal?: AbortSignal; retries?: number } = {},
) {
  const created: string[] = [];
  const logged: string[] = [];
  const told: Array<{ place: number; outcome: OperationOutcome }> = [];
  const writer = new BulkDataWriter({
    connection: org.connection as unknown as Connection,
    bulkExecutor: new BulkApiExecutor(options.bulkThreshold ?? 200),
    bulkManager: new BulkApiManager(5),
    retryConfig: { maxRetries: options.retries ?? 0, initialDelay: 0, jitter: false },
    ...(options.signal ? { signal: options.signal } : {}),
    onProgress: () => {},
    log: (line) => logged.push(line),
    splitOnLimits: true,
    calls: syncWriterCalls({
      sending: () => {},
      answered: (_object, ids) => created.push(...ids),
      writing: () => {},
    }),
  });
  const dataSync = new DataSync({
    insert: (name, records, size, calls) => writer.insert(name, records, size, calls),
    upsert: (name, key, records, size, calls) => writer.upsert(name, key, records, size, calls),
    update: (name, records, size) => writer.update(name, records, size),
    delete: (name, ids, size) => writer.delete(name, ids, size),
    describeTargetFields: async (name) =>
      targetWriteFieldsOf({
        name,
        createable: true,
        updateable: true,
        fields: [
          { name: 'Id', type: 'id', createable: false, updateable: false, filterable: true },
          { name: 'LastName', type: 'string', createable: true, updateable: true },
          { name: 'Phone', type: 'phone', createable: true, updateable: true },
          { name: 'Department', type: 'string', createable: true, updateable: true },
          { name: 'Key__c', type: 'string', createable: true, updateable: true, externalId: true },
          { name: 'Email', type: 'email', createable: true, updateable: true },
          {
            name: 'AccountId',
            type: 'reference',
            referenceTo: ['Account'],
            createable: true,
            updateable: true,
          },
        ],
      }),
  });
  const write = (
    sources: Array<Record<string, unknown>>,
    over: {
      config?: Partial<SyncObjectConfig>;
      run?: Partial<SyncWriteRun>;
      /** The rows as the run made them; the source's by default. */
      made?: Array<Record<string, unknown>>;
    } = {},
  ) =>
    dataSync.write(
      {
        objectApiName: 'Contact',
        operation: 'insert',
        fieldMappings: [],
        transformRules: [],
        excludedFields: [],
        addOnFields: [],
        batchSize: 200,
        insertOrder: 0,
        ...over.config,
      },
      over.made ?? sources,
      {
        links: new SyncRunLinks(),
        sources,
        answered: (places, outcomes) =>
          places.forEach((place, k) => told.push({ place, outcome: outcomes[k] })),
        ...over.run,
      },
    );
  return { writer, write, created, logged, told };
}

/** `count` contacts of the source, those of `twins` ones the target's rule matches. */
const contacts = (count: number, twins: readonly number[], over: Record<string, unknown> = {}) =>
  Array.from({ length: count }, (_, n) => ({
    Id: fakeId('003', 900 + n),
    LastName: twins.includes(n) ? `Twin ${n}` : `Person ${n}`,
    ...over,
  }));

/** `org`, each record created on its own answered by `answers`: thrown or returned as jsforce does, or `undefined` for the org's own answer. */
function answeringAlone(
  org: DuplicateRuleOrg,
  answers: (row: Record<string, unknown>) => { threw: unknown } | undefined,
): DuplicateRuleOrg {
  const sobject = org.connection.sobject;
  org.connection.sobject = (name) => {
    const calls = sobject(name);
    return {
      ...calls,
      create: ((rows: Record<string, unknown>, options?: { headers?: Record<string, string> }) => {
        const answer = Array.isArray(rows) ? undefined : answers(rows);
        if (!answer) return calls.create(rows, options);
        org.rest.push({ object: name, rows: [rows], headers: options?.headers, alone: true });
        return Promise.reject(answer.threw as Error);
      }) as typeof calls.create,
    };
  };
  return org;
}

/** What jsforce throws of an API error: its code on the error, its message alone. */
const apiError = (errorCode: string, message: string, data?: unknown): Error =>
  Object.assign(new Error(message), {
    name: errorCode,
    errorCode,
    ...(data !== undefined ? { data } : {}),
  });

const alone = (org: DuplicateRuleOrg) => org.rest.filter((call) => call.alone === true);

describe('a row of an insert a blocking duplicate rule refuses', () => {
  it('is sent again on its own and linked to the record the rule matched, its children following it there', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: HELD });
    const sync = syncInto(org);
    const links = new SyncRunLinks();
    const sources = contacts(5, [1, 3]);

    const { outcomes } = await sync.write(sources, { run: { links } });

    expect(outcomes.map((o) => o.success)).toEqual([true, false, true, false, true]);
    expect([outcomes[1].existingId, outcomes[3].existingId]).toEqual([HELD, HELD]);
    expect(links.targetOf(sources[1].Id)).toBe(HELD);
    // One call for the five, then one for each of the two refused in it.
    expect(org.rest.map((call) => call.rows.length)).toEqual([5, 1, 1]);
    expect(alone(org).map((call) => call.rows[0].LastName)).toEqual(['Twin 1', 'Twin 3']);
    expect(alone(org)[0].headers).toMatchObject({
      'Sforce-Duplicate-Rule-Header': 'allowSave=true; includeRecordDetails=true',
      'Sforce-Auto-Assign': 'FALSE',
    });
    // The run is told the pair as the call answers, and no record of it as created.
    expect(
      sync.told.filter(({ outcome }) => outcome.existingId === HELD).map((t) => t.place),
    ).toEqual([1, 3]);
    expect(sync.created).toHaveLength(3);
    expect(sync.logged.join('\n')).toContain('2 row(s) a duplicate rule refused went again');
  });

  it('is sent again on its own past a Bulk API job and the call that sent its refusals again', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: HELD });
    const sync = syncInto(org);

    const { outcomes } = await sync.write(contacts(250, [40, 210]));

    expect(org.jobs).toHaveLength(1);
    expect(org.rest.map((call) => [call.rows.length, call.alone === true])).toEqual([
      [2, false],
      [1, true],
      [1, true],
    ]);
    expect([outcomes[40].existingId, outcomes[210].existingId]).toEqual([HELD, HELD]);
  });

  it('stays refused when the rule matched it on a value the run anonymized, and says so and what to do', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: HELD });
    const sync = syncInto(org);
    const links = new SyncRunLinks();
    const sources = contacts(2, []);
    const made = [{ ...sources[0], LastName: 'Twin drawn by the run' }, sources[1]];

    const { outcomes } = await sync.write(sources, { made, run: { links } });

    expect(outcomes[0].success).toBe(false);
    expect(outcomes[0].existingId).toBeUndefined();
    expect(links.targetOf(sources[0].Id)).toBeUndefined();
    expect(links.refusedObjectOf(sources[0].Id)).toBe('Contact');
    expect(sync.told.every(({ outcome }) => outcome.existingId === undefined)).toBe(true);
    expect(outcomes[0].errors).toHaveLength(1);
    expect(outcomes[0].errors[0]).toMatch(/^DUPLICATES_DETECTED: .* matched this one on LastName/);
    expect(outcomes[0].errors[0]).toContain(
      "To have it written as a new record, turn the target's duplicate rule off",
    );
    // No value of either record is said.
    expect(outcomes[0].errors[0]).not.toContain('drawn by the run');
    expect(outcomes[0].errors[0]).not.toContain('Twin of another person');

    // The way out it names: the rule off, the record is written as its own.
    const off = syncInto(duplicateRuleOrg());
    const again = await off.write(sources, { made });
    expect(again.outcomes.map((o) => o.success)).toEqual([true, true]);
  });

  it('is linked by a fictional number its source held only to the record that carries its name', async () => {
    const phones = { Phone: '+33 6 39 98 12 34' };
    const intoOneNamed = async (LastName: string) => {
      const org = duplicateRuleOrg({ blocks: true, twinOf: HELD, compares: ['Phone'] });
      const asked: string[] = [];
      const query = async (soql: string) => {
        asked.push(soql);
        return { records: [{ Id: HELD, FirstName: null, LastName }] };
      };
      const sync = syncInto({ ...org, connection: { ...org.connection, query } } as typeof org);
      const run = { contactPoints: new ContactPointNeutralizer() };
      const { outcomes } = await sync.write(contacts(2, [0], phones), { run });
      const told = sync.told.filter(({ outcome }) => outcome.existingId === HELD).length;
      return { asked, outcome: outcomes[0], told };
    };

    const itsOwn = await intoOneNamed('Twin 0');
    const anothers = await intoOneNamed('Doe');

    expect(itsOwn.outcome.existingId).toBe(HELD);
    expect(itsOwn.told).toBe(1);
    expect(itsOwn.asked).toEqual([
      `SELECT Id, FirstName, LastName FROM Contact WHERE Id IN ('${HELD}')`,
    ]);
    expect(anothers.outcome.existingId).toBeUndefined();
    expect(anothers.told).toBe(0);
    expect(anothers.outcome.errors[0]).toContain("does not carry this one's name");
  });

  it('stays refused when, sent again without an account the target lacks, the rule matched it on that and an empty email', async () => {
    const sources = contacts(1, [0], { AccountId: fakeId('001', 5), Email: null });
    const into = async (compares: string[]) => {
      const org = duplicateRuleOrg({ blocks: true, twinOf: HELD, compares });
      const { sobject } = org.connection;
      org.connection.sobject = (name) => {
        const calls = sobject(name);
        return {
          ...calls,
          // An account the target does not hold: the row is refused for it first.
          create: ((rows: Record<string, unknown>[], options?: never) =>
            Array.isArray(rows) && rows.some((row) => row['AccountId'] !== undefined)
              ? Promise.resolve(
                  rows.map(() => ({
                    success: false,
                    errors: [
                      {
                        statusCode: 'INVALID_CROSS_REFERENCE_KEY',
                        message: 'invalid cross reference id',
                        fields: ['AccountId'],
                      },
                    ],
                  })),
                )
              : calls.create(rows, options)) as typeof calls.create,
        };
      };
      const { outcomes } = await syncInto(org).write(sources);
      return { outcome: outcomes[0], sent: alone(org).map((call) => call.rows[0]) };
    };

    const onNothing = await into(['AccountId', 'Email']);
    const onItsName = await into(['AccountId', 'LastName']);

    expect(onNothing.sent).toHaveLength(1);
    expect(onNothing.sent[0]).not.toHaveProperty('AccountId');
    expect(onNothing.outcome.existingId).toBeUndefined();
    expect(onNothing.outcome.errors[0]).toContain('AccountId, Email, which it holds no value in');
    expect(onItsName.outcome.existingId).toBe(HELD);
  });

  it('is linked whatever number the run drew it, unless the rule matched it on that number', async () => {
    const phones = { Phone: '+33 1 23 45 67 89' };
    const onName = duplicateRuleOrg({
      blocks: true,
      twinOf: HELD,
      compares: ['LastName', 'Phone'],
      differs: ['Phone'],
    });
    const onPhone = duplicateRuleOrg({ blocks: true, twinOf: HELD, compares: ['Phone'] });
    const run = { contactPoints: new ContactPointNeutralizer() };

    const byName = await syncInto(onName).write(contacts(2, [0], phones), { run });
    const byPhone = await syncInto(onPhone).write(contacts(2, [0], phones), { run });

    expect(onName.rest[0].rows[0].Phone).not.toBe(phones.Phone);
    expect(byName.outcomes[0].existingId).toBe(HELD);
    expect(byPhone.outcomes[0].existingId).toBeUndefined();
    expect(byPhone.outcomes[0].errors[0]).toContain('Phone');
    // The way out it names first: the numbers kept as read, the row is linked
    // to the record the rule then matches, or written when it matches none.
    expect(byPhone.outcomes[0].errors[0]).toContain('--keep-contact-points');
    const kept = await syncInto(
      duplicateRuleOrg({ blocks: true, twinOf: HELD, compares: ['Phone'] }),
    ).write(contacts(2, [0], phones));
    expect(kept.outcomes[0].existingId).toBe(HELD);
    const unmatched = await syncInto(duplicateRuleOrg({ blocks: true, matchesItsOwn: true })).write(
      contacts(2, [0], phones),
    );
    expect(unmatched.outcomes[0].success).toBe(true);
  });

  it('is linked to none of several records the rule matched, and says so, then to the one a merge leaves', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: [HELD, HELD.replace('7AAA', '8AAA')] });
    const links = new SyncRunLinks();

    const { outcomes } = await syncInto(org).write(contacts(1, [0]), { run: { links } });

    expect(outcomes[0].existingId).toBeUndefined();
    expect(outcomes[0].errors[0]).toContain('the rule matched 2 records of the target');
    expect(outcomes[0].errors[0]).toContain('leave one of them in the target');
    const merged = await syncInto(duplicateRuleOrg({ blocks: true, twinOf: HELD })).write(
      contacts(1, [0]),
    );
    expect(merged.outcomes[0].existingId).toBe(HELD);
  });

  it('is linked by a field a mapping renames, and not by one a constant writes', async () => {
    const compares = ['LastName', 'Department'];
    const sources = contacts(1, [0], { Team__c: 'Sales' });
    const made = [{ Id: sources[0].Id, LastName: 'Twin 0', Department: 'Sales' }];
    const target = () => duplicateRuleOrg({ blocks: true, twinOf: HELD, compares });
    const mapping = (type: 'rename' | 'constant', sourceField: string) => [
      { sourceField, targetField: 'Department', type },
    ];

    const renamed = await syncInto(target()).write(sources, {
      made,
      run: { mappings: mapping('rename', 'Team__c') },
    });
    const constant = await syncInto(target()).write(sources, {
      made,
      run: { mappings: mapping('constant', 'Sales') },
    });

    expect(renamed.outcomes[0].existingId).toBe(HELD);
    expect(constant.outcomes[0].existingId).toBeUndefined();
    expect(constant.outcomes[0].errors[0]).toContain('Department');
  });

  it('is not sent on its own by an upsert, whose key says it is another record', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: HELD });

    const { outcomes } = await syncInto(org).write(
      contacts(2, [0]).map((row, n) => ({ ...row, Key__c: `key ${n}` })),
      { config: { operation: 'upsert', externalIdField: 'Key__c' } },
    );

    expect(outcomes[0].existingId).toBeUndefined();
    expect(alone(org)).toEqual([]);
  });

  it('is sent on its own for 200 records of an object at most, each of the others saying so', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: HELD });
    const count = ROWS_SENT_ALONE + 3;
    const sync = syncInto(org);
    // The requests the run's gate counted for them.
    sync.writer.limitSmallerCallsBy({
      estimate: ROWS_SENT_ALONE,
      remaining: ROWS_SENT_ALONE,
      parts: { duplicates: ROWS_SENT_ALONE },
    });

    const { outcomes } = await sync.write(contacts(count, [...Array(count).keys()]));

    expect(alone(org)).toHaveLength(ROWS_SENT_ALONE);
    expect(outcomes.filter((o) => o.existingId === HELD)).toHaveLength(ROWS_SENT_ALONE);
    expect(outcomes.at(-1)?.errors[0]).toContain('Not sent again on its own');
  });

  it('keeps the refusal it had when the run is cancelled before it is sent on its own', async () => {
    const org = duplicateRuleOrg({ blocks: true, twinOf: HELD });
    const cancel = new AbortController();
    const create = org.connection.sobject;
    org.connection.sobject = (name) => {
      const calls = create(name);
      return {
        ...calls,
        create: ((rows: never, options: never) => {
          if (Array.isArray(rows)) cancel.abort();
          return calls.create(rows, options);
        }) as typeof calls.create,
      };
    };

    const { outcomes } = await syncInto(org, { signal: cancel.signal }).write(contacts(3, [1]));

    expect(alone(org)).toEqual([]);
    expect(outcomes.map((o) => o.success)).toEqual([true, false, true]);
    expect(outcomes[1].errors[0]).toMatch(/^DUPLICATES_DETECTED/);
  });
});

describe('the rows sent again on their own once the target answers nothing of them', () => {
  const twins = (count: number) => contacts(count, [...Array(count).keys()]);
  const HELD_BACK = 'DUPLICATES_DETECTED: Another record already has this name.';

  it.each([
    ['its request limit', 'REQUEST_LIMIT_EXCEEDED', 'TotalRequests Limit exceeded.'],
    ['its session', 'INVALID_SESSION_ID', 'Session expired or invalid'],
  ])(
    'stops at the first call refused for %s, no retry, each row keeping its refusal and saying why',
    async (_what, code, message) => {
      const org = answeringAlone(duplicateRuleOrg({ blocks: true, twinOf: HELD }), (row) =>
        row['LastName'] === 'Twin 0' ? undefined : { threw: apiError(code, message) },
      );
      const sync = syncInto(org, { retries: 3 });

      const { outcomes } = await sync.write(twins(20));

      // The first row linked, the second refused so, and no call after it.
      expect(alone(org).map((call) => call.rows[0]['LastName'])).toEqual(['Twin 0', 'Twin 1']);
      expect(outcomes[0].existingId).toBe(HELD);
      for (const outcome of outcomes.slice(1)) {
        expect(outcome.success).toBe(false);
        expect(outcome.errors).toHaveLength(1);
        expect(outcome.errors[0].startsWith(HELD_BACK)).toBe(true);
        expect(outcome.errors[0]).toContain(`${code}: ${message}`);
      }
      expect(outcomes[1].errors[0]).toContain('Sent again on its own');
      expect(outcomes[2].errors[0]).toContain('Not sent again on its own');
      expect(sync.logged.join('\n')).toContain(`stopped by ${code}`);
    },
  );

  it('stops once the tries of a call are spent on a target that is unavailable', async () => {
    const org = answeringAlone(duplicateRuleOrg({ blocks: true, twinOf: HELD }), () => ({
      threw: apiError('SERVER_UNAVAILABLE', 'The server is busy.'),
    }));

    const { outcomes } = await syncInto(org, { retries: 3 }).write(twins(5));

    expect(alone(org).map((call) => call.rows[0]['LastName'])).toEqual(Array(4).fill('Twin 0'));
    expect(outcomes.every((o) => o.errors[0].startsWith(HELD_BACK))).toBe(true);
  });

  it('says of a row whose answer was lost that the target may hold it, sends it no more, and none after it', async () => {
    const org = answeringAlone(duplicateRuleOrg({ blocks: true, twinOf: HELD }), () => ({
      threw: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
    }));

    const { outcomes } = await syncInto(org, { retries: 3 }).write(twins(3));

    expect(alone(org)).toHaveLength(1);
    expect(outcomes[0].errors).toEqual([mayHaveBeenWrittenWords('socket hang up')]);
    for (const outcome of outcomes.slice(1)) {
      expect(outcome.errors[0].startsWith(HELD_BACK)).toBe(true);
      expect(outcome.errors[0]).toContain('Not sent again on its own');
    }
  });

  it.each([
    ['thrown', undefined, 4],
    [
      'an answer about the row',
      [
        {
          errorCode: 'UNABLE_TO_LOCK_ROW',
          message: 'unable to obtain exclusive access',
          fields: [],
        },
      ],
      1,
    ],
  ])(
    'keeps the refusal of a row a lock held, the lock said beside it (%s), and goes on with those after it',
    async (_how, data, calls) => {
      const org = answeringAlone(duplicateRuleOrg({ blocks: true, twinOf: HELD }), (row) =>
        row['LastName'] === 'Twin 1'
          ? { threw: apiError('UNABLE_TO_LOCK_ROW', 'unable to obtain exclusive access', data) }
          : undefined,
      );

      const { outcomes } = await syncInto(org, { retries: 3 }).write(twins(3));

      expect(alone(org).filter((call) => call.rows[0]['LastName'] === 'Twin 1')).toHaveLength(
        calls,
      );
      expect([outcomes[0].existingId, outcomes[2].existingId]).toEqual([HELD, HELD]);
      expect(outcomes[1].existingId).toBeUndefined();
      expect(outcomes[1].errors[0].startsWith(HELD_BACK)).toBe(true);
      expect(outcomes[1].errors[0]).toContain(
        'UNABLE_TO_LOCK_ROW: unable to obtain exclusive access',
      );
    },
  );
});
