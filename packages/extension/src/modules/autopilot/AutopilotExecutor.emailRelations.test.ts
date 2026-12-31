import { describe, it, expect, vi } from 'vitest';
import type {
  ApiName,
  AutopilotAnonymizationRule,
  AutopilotEdge,
  ExecutionPlan,
} from '@sandforge/shared';
import {
  AutopilotExecutor,
  type AutopilotExecutorDeps,
  type AutopilotRunOptions,
  type ExecutionResult,
  type InsertFn,
  type QueryFn,
} from './AutopilotExecutor.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import { SmartAnonymizer } from './SmartAnonymizer.js';
import { autopilotRunStatus, recordsOfRun } from './autopilotRunStatus.js';
import { leftToThePlatformNote } from '../../core/common/platformRecords.js';
import type { FakeRow } from '../../test/fakeSoql.js';
import { EmailTarget, OWN_SENDER } from '../../test/emailTarget.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * An email of the source tied to its contacts: its relations left out whole,
 * the copy's contacts did not show it.
 */

const KIM = '003SRC000000001AAA';
const GONE = '003SRC000000009AAA';
const EMAIL = '02sSRC000000001AAA';

const relation = (n: number, type: string, to: string | null, address: string) => ({
  Id: `0CZSRC00000000${n}AAA`,
  EmailMessageId: EMAIL,
  RelationId: to,
  RelationType: type,
  RelationAddress: address,
});

const ROWS: Record<string, Record<string, unknown>[]> = {
  Contact: [{ Id: KIM, LastName: 'Kim', Email: 'kim@example.com' }],
  EmailMessage: [
    {
      Id: EMAIL,
      Subject: 'Re',
      FromAddress: OWN_SENDER,
      ValidatedFromAddress: OWN_SENDER,
      ToAddress: 'kim@example.com',
      CcAddress: 'gone@example.com',
    },
  ],
  EmailMessageRelation: [
    relation(1, 'FromAddress', null, 'help@example.com'),
    relation(2, 'ToAddress', KIM, 'kim@example.com'),
    relation(3, 'CcAddress', GONE, 'gone@example.com'),
  ],
};

const edge = (from: string, to: string, field: string, required = false): AutopilotEdge => ({
  from: from as ApiName,
  to: to as ApiName,
  fieldApiName: field,
  relationshipType: 'lookup',
  required,
});

function planOf(objects: string[]): ExecutionPlan {
  return {
    waves: objects.map((name, order) => ({ order, objects: [name as ApiName], dependsOn: [] })),
    totalRecords: 5,
    estimatedDurationSec: 1,
    estimatedApiCalls: 2,
    complianceFramework: 'none',
    anonymizationSummary: {
      totalPiiFields: 0,
      totalFieldsToAnonymize: 0,
      methodBreakdown: {
        fake: 0,
        mask: 0,
        hash: 0,
        nullify: 0,
        redact: 0,
        shuffle: 0,
        truncate: 0,
        preserve_format: 0,
        age_band: 0,
        generalize: 0,
        constant: 0,
      },
      objectsWithPii: [],
    },
    cycleResolutions: [],
  };
}

/** The copy of `objects` into `target`, and what it says of the relations. */
async function copy(
  objects: string[],
  target = new EmailTarget(),
  rules: AutopilotAnonymizationRule[] = [],
  rows = ROWS,
  /** How the run goes: what each read of an object meets, records a call, objects skipped, its options. */
  run: {
    beforeRead?: (objectApiName: string, afterId: string | undefined) => void;
    batchSize?: number;
    signal?: AbortSignal;
    skip?: string;
    options?: AutopilotRunOptions;
  } = {},
) {
  const query: QueryFn = async (objectApiName, afterId, limit) => {
    run.beforeRead?.(objectApiName, afterId);
    const list = rows[objectApiName] ?? [];
    const start = afterId === undefined ? 0 : list.findIndex((row) => row['Id'] === afterId) + 1;
    return list.slice(start, start + limit).map((row) => ({ ...row }));
  };
  const insert: InsertFn = async (objectApiName, records) =>
    target.insert(
      objectApiName,
      records.map((record) =>
        Object.fromEntries(
          Object.entries(record).filter(([field, value]) => field !== 'Id' && value !== null),
        ),
      ),
    );
  const deps: AutopilotExecutorDeps = {
    query,
    insert,
    update: vi.fn(async () => []),
    queryTarget: async (soql) => target.query(soql),
    anonymizer: new SmartAnonymizer(),
    remapper: new RecordIdRemapper(),
    batchSize: run.batchSize ?? 200,
  };
  const edges = [
    edge('EmailMessage', 'EmailMessageRelation', 'EmailMessageId', true),
    ...(objects.includes('Contact') ? [edge('Contact', 'EmailMessageRelation', 'RelationId')] : []),
  ];
  const executor = new AutopilotExecutor(deps);
  if (run.skip !== undefined) executor.skip(run.skip);
  const result = await executor.execute(
    planOf(objects),
    edges,
    rules,
    new Map(objects.map((name) => [name, rows[name].length])),
    run.signal,
    undefined,
    run.options,
  );
  return { target, result, said: saidOf(result) };
}

const saidOf = (result: ExecutionResult): string[] =>
  (result.objectOutcomes?.['EmailMessageRelation']?.leftToThePlatform ?? []).map((left) =>
    leftToThePlatformNote(left.count, left.why),
  );

const TIED_TO_NOBODY =
  '1 email relation tied to nobody: no match was found in the target for the contact, lead or user named, ' +
  "and the platform writes it, from the email's addresses";
const BY_ADDRESS =
  "1 email relation left out: the platform writes them itself, from the email's addresses";

describe('AutopilotExecutor — the relations of an email', () => {
  it('ties the email to the contact it copied, and says the one it cannot tie', async () => {
    const { target, result, said } = await copy([
      'Contact',
      'EmailMessage',
      'EmailMessageRelation',
    ]);

    expect(target.tied()).toEqual([`ToAddress ${String(target.tables['Contact'][0]['Id'])}`]);
    expect(target.tables['EmailMessageRelation']).toHaveLength(3);
    expect(said).toEqual([BY_ADDRESS, TIED_TO_NOBODY]);
    expect(result.objectOutcomes?.['EmailMessageRelation']).toMatchObject({
      written: 1,
      failed: 0,
    });
    expect(result.lookups?.['EmailMessageRelation']).toBeUndefined();
    expect(autopilotRunStatus(result)).toBe('success');
  });

  it('ties the email to a contact outside the plan the target holds under the same id', async () => {
    for (const objects of [
      ['EmailMessage', 'EmailMessageRelation'],
      ['Contact', 'EmailMessage', 'EmailMessageRelation'],
    ]) {
      const target = new EmailTarget();
      target.tables['Contact'].push({
        Id: GONE,
        LastName: 'Gone',
      } satisfies FakeRow);

      const { result } = await copy(objects, target);

      expect(target.tied()).toContain(`CcAddress ${GONE}`);
      expect(result.objectOutcomes?.['EmailMessageRelation']?.failed).toBe(0);
      expect(result.lookups?.['EmailMessageRelation']).toBeUndefined();
    }
  });

  describe('of an address the email in the target does not hold', () => {
    const ALL = ['Contact', 'EmailMessage', 'EmailMessageRelation'];
    /** The source as it answers a user who is not shown whom the email was copied to. */
    const withoutCc = {
      ...ROWS,
      EmailMessage: ROWS['EmailMessage'].map(({ CcAddress: _hidden, ...email }) => email),
    };

    it.each([
      ['has one', 'gone@example.com'],
      ['has none', null],
    ])(
      'is not sent, whether its contact %s, is said, and costs the others nothing',
      async (_, Email) => {
        const target = new EmailTarget();
        target.tables['Contact'].push({ Id: GONE, LastName: 'Gone', Email } satisfies FakeRow);

        const { result, said } = await copy(ALL, target, [], withoutCc);

        expect(target.tied()).toEqual([`ToAddress ${String(target.tables['Contact'][1]['Id'])}`]);
        expect(target.sent['EmailMessageRelation']).toHaveLength(1);
        expect(said).toEqual([
          BY_ADDRESS,
          '1 email relation not written: its email in the target does not hold its address, and ' +
            'Salesforce takes no new one on an email already saved — the address was left out of the run ' +
            "or of the dataset, the run's user may not read or write it, or the target held that email " +
            'before; put that right, delete that email from the target, then run again',
        ]);
        expect(result.objectOutcomes?.['EmailMessageRelation']).toMatchObject({
          written: 1,
          failed: 0,
        });
        expect(autopilotRunStatus(result)).toBe('success');
      },
    );
  });

  it('ties two contacts of one address, each by a relation of its own', async () => {
    const LEE = '003000000000003AAA';
    const [from, to] = ROWS['EmailMessageRelation'];
    const rows = {
      ...ROWS,
      Contact: [...ROWS['Contact'], { Id: LEE, LastName: 'Lee' }],
      EmailMessageRelation: [
        from,
        to,
        { ...to, Id: '0CZ000000000009AAA', RelationId: LEE } satisfies Record<string, unknown>,
      ],
    };

    const { target, result } = await copy(
      ['Contact', 'EmailMessage', 'EmailMessageRelation'],
      new EmailTarget(),
      [],
      rows,
    );

    const [kim, lee] = target.tables['Contact'].map(({ Id: id }) => String(id));
    expect(target.tied()).toEqual([`ToAddress ${kim}`, `ToAddress ${lee}`]);
    expect(result.objectOutcomes?.['EmailMessageRelation']).toMatchObject({
      written: 2,
      failed: 0,
    });
  });

  it('writes the email of a copy that anonymizes, an address for each recipient, and ties it', async () => {
    const rule = (
      objectApiName: string,
      fieldApiName: string,
      fieldType: string,
    ): AutopilotAnonymizationRule => ({
      objectApiName: objectApiName as ApiName,
      fieldApiName,
      fieldType,
      method: 'fake',
      piiCategory: 'PII',
      aiConfidence: 1,
      userOverridden: false,
    });

    const { target, result } = await copy(
      ['Contact', 'EmailMessage', 'EmailMessageRelation'],
      new EmailTarget(),
      [
        rule('Contact', 'Email', 'email'),
        rule('EmailMessage', 'FromAddress', 'email'),
        rule('EmailMessage', 'ToAddress', 'textarea'),
        rule('EmailMessageRelation', 'RelationAddress', 'string'),
      ],
    );

    const [contact] = target.tables['Contact'];
    const [email] = target.tables['EmailMessage'];
    expect(email['ToAddress']).toBe(contact['Email']);
    expect(contact['Email']).not.toContain('kim');
    expect(target.tied()).toEqual([`ToAddress ${String(contact['Id'])}`]);
    expect(result.objectOutcomes?.['EmailMessage']).toMatchObject({ written: 1, failed: 0 });
    // The copy of its sender is the platform's to write: the source's, sent
    // beside the made-up one, had the email refused for two senders.
    expect(target.sent['EmailMessage'][0]).not.toHaveProperty('ValidatedFromAddress');
    expect(email['ValidatedFromAddress']).toBe(email['FromAddress']);
    expect(email['FromAddress']).not.toBe(OWN_SENDER);
    expect(JSON.stringify(result)).not.toContain('ValidatedFromAddress');
  });

  it('sends no relation of a contact neither copied nor held by the target', async () => {
    const { target, result, said } = await copy(['EmailMessage', 'EmailMessageRelation']);

    expect(target.sent['EmailMessageRelation']).toBeUndefined();
    expect(said[1]).toMatch(/^2 email relations tied to nobody/);
    expect(autopilotRunStatus(result)).toBe('success');
  });

  /*
   * The plan counts apart the relations of a list of addresses that stays out
   * of the emails: one contact, one email, two of its three relations. A run
   * that ends short counts out of those four, where it counted five.
   */
  describe('of a list the plan counts apart, in a run that ends short', () => {
    const ALL = ['Contact', 'EmailMessage', 'EmailMessageRelation'];
    const options: AutopilotRunOptions = {
      leftOutOfThePlan: {
        ...{ count: 1, lists: ['CcAddress'], tiedToNobody: new Set() },
        ofThePlatform: [],
      },
    };
    const withoutCc = {
      ...ROWS,
      EmailMessage: ROWS['EmailMessage'].map(({ CcAddress: _hidden, ...email }) => email),
    };
    const RELATION = 'EmailMessageRelation';
    const LIMIT = 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.';

    it('gives none of them as kept from the target by a stop that came before them', async () => {
      const stop = new AbortController();
      const { result } = await copy(ALL, new EmailTarget(), [], withoutCc, {
        beforeRead: (name) => name === 'EmailMessage' && stop.abort(),
        signal: stop.signal,
        options,
      });

      expect(result.stopped).toBe(true);
      expect(result.objectOutcomes?.[RELATION]).toMatchObject({ written: 0, notSent: 2 });
      expect(result.totalNotSent).toBe(2);
      expect(recordsOfRun(result)).toBe(4);
    });

    it('takes off no second time the one the run had read when it stopped', async () => {
      const [from, to, cc] = ROWS[RELATION];
      const stop = new AbortController();
      const target = new EmailTarget();
      target.tables['Contact'].push({ Id: GONE, LastName: 'Gone' } satisfies FakeRow);
      const { result, said } = await copy(
        ALL,
        target,
        [],
        { ...withoutCc, [RELATION]: [cc, from, to] },
        {
          beforeRead: (name) => name === RELATION && stop.abort(),
          batchSize: 1,
          signal: stop.signal,
          options,
        },
      );

      expect(said).toEqual([expect.stringMatching(/^1 email relation not written/)]);
      expect(result.objectOutcomes?.[RELATION]).toMatchObject({ written: 0, notSent: 2 });
    });

    it('gives none of those tied to nobody as kept from the target either, read by then or not', async () => {
      const [from, to, cc] = ROWS[RELATION];
      const ofNobody: AutopilotRunOptions = {
        leftOutOfThePlan: {
          ...{ count: 0, lists: [], tiedToNobody: new Set([String(cc['Id'])]) },
          ofThePlatform: [],
        },
      };
      const stoppedAt = async (at: string) => {
        const stop = new AbortController();
        const { result } = await copy(
          ALL,
          new EmailTarget(),
          [],
          { ...ROWS, [RELATION]: [cc, from, to] },
          {
            beforeRead: (name) => name === at && stop.abort(),
            batchSize: 1,
            signal: stop.signal,
            options: ofNobody,
          },
        );
        return result.objectOutcomes?.[RELATION];
      };

      // Two of the three were to be written, whichever read the stop came at.
      expect(await stoppedAt('EmailMessage')).toMatchObject({ written: 0, notSent: 2 });
      expect(await stoppedAt(RELATION)).toMatchObject({ written: 0, notSent: 2 });
    });

    it('gives none of those it leaves to the platform as kept from the target either', async () => {
      const [from, to, cc] = ROWS[RELATION];
      const ofThePlatform = [
        { objectApiName: RELATION, why: { rows: { noun: 'email relation' } }, count: 1 },
      ];
      const stoppedAt = async (at: string) => {
        const stop = new AbortController();
        const { result } = await copy(
          ALL,
          new EmailTarget(),
          [],
          { ...ROWS, [RELATION]: [from, to, cc] },
          {
            beforeRead: (name) => name === at && stop.abort(),
            batchSize: 1,
            signal: stop.signal,
            options: {
              leftOutOfThePlan: { count: 0, lists: [], tiedToNobody: new Set(), ofThePlatform },
            },
          },
        );
        return result.objectOutcomes?.[RELATION];
      };

      // The first is by address alone: two of the three were to be written.
      expect(await stoppedAt('EmailMessage')).toMatchObject({ written: 0, notSent: 2 });
      expect(await stoppedAt(RELATION)).toMatchObject({ written: 0, notSent: 2 });
    });

    it.each([
      ['the first read of them', undefined, 2],
      ['a read after the first', '0CZSRC000000001AAA', 1],
    ])('gives none of them as kept from it by %s that threw', async (_, after, notSent) => {
      const { result } = await copy(ALL, new EmailTarget(), [], withoutCc, {
        beforeRead: (name, afterId) => {
          if (name === RELATION && afterId === after) throw new Error(LIMIT);
        },
        batchSize: 1,
        options,
      });

      expect(result.objectOutcomes?.[RELATION]).toMatchObject({ notSent, threw: LIMIT });
    });

    it('counts none of them skipped with their object', async () => {
      const { result } = await copy(ALL, new EmailTarget(), [], withoutCc, {
        skip: RELATION,
        options,
      });

      expect(result.totalSkipped).toBe(2);
      expect(recordsOfRun(result)).toBe(4);
    });
  });
});
