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
  type ExecutionResult,
  type InsertFn,
  type QueryFn,
} from './AutopilotExecutor.js';
import { RecordIdRemapper } from './RecordIdRemapper.js';
import { SmartAnonymizer } from './SmartAnonymizer.js';
import { autopilotRunStatus } from './autopilotRunStatus.js';
import { leftToThePlatformNote } from '../../core/common/platformRecords.js';
import type { FakeRow } from '../../test/fakeSoql.js';
import { AddressesUnread, EmailTarget } from '../../test/emailTarget.js';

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
    { Id: EMAIL, Subject: 'Re', FromAddress: 'help@example.com', ToAddress: 'kim@example.com' },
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
) {
  const query: QueryFn = async (objectApiName, afterId, limit) => {
    const list = ROWS[objectApiName] ?? [];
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
    batchSize: 200,
  };
  const edges = [
    edge('EmailMessage', 'EmailMessageRelation', 'EmailMessageId', true),
    ...(objects.includes('Contact') ? [edge('Contact', 'EmailMessageRelation', 'RelationId')] : []),
  ];
  const result = await new AutopilotExecutor(deps).execute(
    planOf(objects),
    edges,
    rules,
    new Map(objects.map((name) => [name, ROWS[name].length])),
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
    expect(target.tables['EmailMessageRelation']).toHaveLength(2);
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
        Email: 'elsewhere@example.com',
      } satisfies FakeRow);

      const { result } = await copy(objects, target);

      expect(target.tied()).toContain(`CcAddress ${GONE}`);
      expect(result.objectOutcomes?.['EmailMessageRelation']?.failed).toBe(0);
      expect(result.lookups?.['EmailMessageRelation']).toBeUndefined();
    }
  });

  describe('one of whose contacts has no address, and the email holds none for it', () => {
    const ALL = ['Contact', 'EmailMessage', 'EmailMessageRelation'];
    const holdingGone = <T extends EmailTarget>(target: T): T => {
      target.tables['Contact'].push({ Id: GONE, LastName: 'Gone' } satisfies FakeRow);
      return target;
    };

    it('does not send that one for want of an address, says how to get it, and ties the others', async () => {
      const { target, result, said } = await copy(ALL, holdingGone(new EmailTarget()));

      expect(target.tied()).toEqual([`ToAddress ${String(target.tables['Contact'][1]['Id'])}`]);
      expect(said).toEqual([
        BY_ADDRESS,
        '1 email relation not written: in the target, neither the email nor the contact, lead or ' +
          'user named holds an address for it — give that record an email address, in the source ' +
          'when the run copies it, then run again',
      ]);
      expect(result.objectOutcomes?.['EmailMessageRelation']).toMatchObject({
        written: 1,
        failed: 0,
      });
      expect(autopilotRunStatus(result)).toBe('success');
    });

    it('has that one alone refused when the target does not say who has one', async () => {
      const { target, result } = await copy(ALL, holdingGone(new AddressesUnread()));

      expect(target.tied()).toEqual([`ToAddress ${String(target.tables['Contact'][1]['Id'])}`]);
      expect(result.objectOutcomes?.['EmailMessageRelation']).toMatchObject({
        written: 1,
        failed: 1,
      });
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
  });

  it('sends no relation of a contact neither copied nor held by the target', async () => {
    const { target, result, said } = await copy(['EmailMessage', 'EmailMessageRelation']);

    expect(target.sent['EmailMessageRelation']).toBeUndefined();
    expect(said[1]).toMatch(/^2 email relations tied to nobody/);
    expect(autopilotRunStatus(result)).toBe('success');
  });
});
