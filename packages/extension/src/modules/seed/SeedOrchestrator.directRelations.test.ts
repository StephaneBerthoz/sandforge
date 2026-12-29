import { describe, it, expect, vi } from 'vitest';
import {
  runNoteWords,
  type FieldRule,
  type SeedObjectConfig,
  type SeedTemplate,
} from '@sandforge/shared';
import { SeedOrchestrator } from './SeedOrchestrator';
import type {
  InsertFn,
  InsertResult,
  InsertedRow,
  SeedOrchestratorDependencies,
  UpdateFn,
} from './SeedOrchestrator';
import { SeedValidator } from './SeedValidator';
import { DataPlanBuilder } from './DataPlanBuilder';
import { FieldMapper } from './FieldMapper';
import { FakerFallback } from './FakerFallback';
import { AIDataGenerator } from './AIDataGenerator';
import { ReferenceLinker } from './ReferenceLinker';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';

/*
 * A seed of accounts, contacts, then relations of the contacts with accounts,
 * in an org with Contacts to Multiple Accounts. The platform makes the
 * relation of a contact with its own account as it takes the contact: a
 * relation the seed generated for the same two was refused as a duplicate,
 * counted as failed, and the role generated for it was lost.
 */

const RELATION = 'AccountContactRelation';
const DUPLICATE =
  'DUPLICATE_VALUE: This contact already has a relationship with this account. [AccountId]';
const PREFIX: Record<string, string> = { Account: '001', Contact: '003', [RELATION]: '07k' };

type Row = Record<string, unknown> & { Id: string };

/** A target that makes the relation of each contact with its account, and refuses a second one. */
function relatingTarget(options: { refuses?: (update: Record<string, unknown>) => string } = {}) {
  const held: Record<string, Row[]> = { Account: [], Contact: [], [RELATION]: [] };
  const sent: Array<{ objectApiName: string; record: Record<string, unknown> }> = [];
  let next = 0;
  const make = (objectApiName: string, record: Record<string, unknown>): Row => {
    const row = { ...record, Id: `${PREFIX[objectApiName]}${String(++next).padStart(12, '0')}AAA` };
    (held[objectApiName] ??= []).push(row);
    return row;
  };
  const relate = (AccountId: unknown, ContactId: unknown, IsDirect: boolean, more = {}): Row =>
    make(RELATION, { AccountId, ContactId, IsDirect, IsActive: true, Roles: null, ...more });

  const insert = vi.fn<InsertFn>(async (_orgId, objectApiName, records): Promise<InsertResult> => {
    const rows = records.map((record): InsertedRow => {
      sent.push({ objectApiName, record: { ...record } });
      if (objectApiName === RELATION) {
        const twice = held[RELATION].some(
          (r) => r.AccountId === record.AccountId && r.ContactId === record.ContactId,
        );
        if (twice) return { error: DUPLICATE };
        return { id: relate(record.AccountId, record.ContactId, false, record).Id };
      }
      const row = make(objectApiName, record);
      if (objectApiName === 'Contact' && record.AccountId) relate(record.AccountId, row.Id, true);
      return { id: row.Id };
    });
    return {
      successIds: rows.flatMap((r) => (r.id ? [r.id] : [])),
      errors: rows.flatMap((r) => (r.error ? [r.error] : [])),
      rows,
    };
  });
  const readTarget = vi.fn(async (soql: string) => {
    const asked = parseSoql(soql);
    return selectFrom(held[asked.object] ?? [], asked);
  });
  const update = vi.fn<UpdateFn>(async (_orgId, objectApiName, records) =>
    records.map((record) => {
      const refused = options.refuses?.(record);
      if (refused) return { success: false, error: refused };
      const row = held[objectApiName].find((r) => r.Id === record.Id);
      Object.assign(row!, record);
      return { success: true };
    }),
  );
  return { held, sent, insert, readTarget, update, make, relate };
}

function deps(
  target: ReturnType<typeof relatingTarget>,
  extra: Partial<SeedOrchestratorDependencies> = {},
): SeedOrchestratorDependencies {
  return {
    validator: new SeedValidator(),
    planBuilder: new DataPlanBuilder(),
    fieldMapper: new FieldMapper({
      aiGenerator: new AIDataGenerator(() => {
        throw new Error('no AI here');
      }),
      fakerFallback: new FakerFallback('en_US'),
      // A reference rule takes the first record it can: every contact is of
      // the first account, and every relation of the first contact.
      random: () => 0,
    }),
    referenceLinker: new ReferenceLinker(),
    insert: target.insert,
    readTarget: target.readTarget,
    update: target.update,
    generateId: () => 'op-1',
    now: () => '2026-11-05T00:00:00.000Z',
    ...extra,
  };
}

const rule = (fieldApiName: string, config: FieldRule['config'], ruleType: FieldRule['ruleType']) =>
  ({ fieldApiName, ruleType, config }) as FieldRule;

const object = (
  objectApiName: string,
  recordCount: number,
  insertOrder: number,
  fieldRules: FieldRule[],
): SeedObjectConfig => ({
  objectApiName,
  recordCount,
  fieldRules,
  excludedFields: [],
  insertOrder,
  batchSize: 200,
});

/** Two accounts, a contact of the first, then its relation with each account, Decision Maker. */
const relationsTemplate = (parents?: string[]): SeedTemplate => ({
  id: 'tpl',
  name: 'contacts and their relations',
  description: '',
  version: 1,
  strategy: 'template',
  objects: [
    object('Account', 2, 0, [
      rule('Name', { sequencePrefix: 'Acme ', sequenceStart: 1 }, 'sequence'),
    ]),
    ...(parents
      ? []
      : [
          object('Contact', 1, 1, [
            rule('LastName', { staticValue: 'Doe' }, 'static'),
            rule('AccountId', { referenceObject: 'Account' }, 'reference'),
          ]),
        ]),
    object(RELATION, 2, 2, [
      ...(parents
        ? [rule('ContactId', { staticValue: parents[0] }, 'static')]
        : [rule('ContactId', { referenceObject: 'Contact' }, 'reference')]),
      rule('Roles', { staticValue: 'Decision Maker' }, 'static'),
    ]),
  ],
  relations: [
    {
      childObject: RELATION,
      lookupField: 'AccountId',
      parentObject: 'Account',
      parents: { kind: 'generated' },
      distribution: { mode: 'perParent', count: 1 },
    },
  ],
  tags: [],
  createdAt: '2026-11-05T00:00:00.000Z',
  updatedAt: '2026-11-05T00:00:00.000Z',
});

describe('SeedOrchestrator — the relation the platform makes of a contact with its account', () => {
  it('links the relation generated for the same two to it, gives it the role generated, and sends the others', async () => {
    const target = relatingTarget();
    const result = await new SeedOrchestrator(deps(target)).execute(relationsTemplate(), 'org');

    const [first, second] = target.held.Account;
    const [contact] = target.held.Contact;
    expect(target.sent.filter((s) => s.objectApiName === RELATION).map((s) => s.record)).toEqual([
      { AccountId: second.Id, ContactId: contact.Id, Roles: 'Decision Maker' },
    ]);
    expect(target.held[RELATION]).toEqual([
      expect.objectContaining({ AccountId: first.Id, IsDirect: true, Roles: 'Decision Maker' }),
      expect.objectContaining({ AccountId: second.Id, IsDirect: false, Roles: 'Decision Maker' }),
    ]);

    const relations = result.objectResults.find((r) => r.objectApiName === RELATION);
    expect(relations).toMatchObject({
      recordsCreated: 1,
      recordsFailed: 0,
      errors: [],
      writtenByThePlatform: { records: 1, given: 1 },
    });
    expect(result.status).toBe('success');
  });

  it('counts together the relations of an object given twice, those linked with those written', async () => {
    const target = relatingTarget();
    const template = relationsTemplate();
    const relation = template.objects[2];
    const result = await new SeedOrchestrator(deps(target)).execute(
      {
        ...template,
        objects: [
          ...template.objects.slice(0, 2),
          { ...relation, recordCount: 1 },
          {
            ...relation,
            recordCount: 1,
            fieldRules: [
              relation.fieldRules[0],
              rule('Roles', { staticValue: 'Evaluator' }, 'static'),
            ],
          },
        ],
      },
      'org',
    );

    expect(target.held[RELATION].map((r) => [r.IsDirect, r.Roles])).toEqual([
      [true, 'Decision Maker'],
      [false, 'Evaluator'],
    ]);
    const relations = result.objectResults.filter((r) => r.objectApiName === RELATION);
    expect(relations).toEqual([
      expect.objectContaining({
        recordsCreated: 1,
        recordsFailed: 0,
        errors: [],
        writtenByThePlatform: { records: 1, given: 1 },
      }),
    ]);
    expect(result.status).toBe('success');
  });

  it('leaves as it is a relation the org held of a contact it did not create, and says so', async () => {
    const target = relatingTarget();
    const contact = target.make('Contact', { LastName: 'Before', AccountId: null });
    const run = new SeedOrchestrator(deps(target));
    // The accounts are written first; the org relates the contact with the first of them.
    target.insert.mockImplementationOnce(async (_orgId, objectApiName, records) => {
      const rows = records.map((record) => ({ id: target.make(objectApiName, record).Id }));
      target.relate(rows[0].id, contact.Id, false, { Roles: 'Evaluator' });
      return { successIds: rows.map((r) => r.id), errors: [], rows };
    });
    const result = await run.execute(relationsTemplate([contact.Id]), 'org');

    expect(target.update).not.toHaveBeenCalled();
    expect(target.held[RELATION].map((r) => r.Roles)).toEqual(['Evaluator', 'Decision Maker']);
    const relations = result.objectResults.find((r) => r.objectApiName === RELATION);
    expect(relations).toMatchObject({
      recordsCreated: 1,
      recordsFailed: 0,
      writtenByThePlatform: { records: 1, given: 0 },
      notes: ['1 of them left as it is: the org held its contact before the run.'],
    });
  });

  it('keeps linked a relation the org refuses the role of, with the org’s words', async () => {
    const target = relatingTarget({
      refuses: () => 'FIELD_CUSTOM_VALIDATION_EXCEPTION: No role here.',
    });
    const result = await new SeedOrchestrator(deps(target)).execute(relationsTemplate(), 'org');

    const relations = result.objectResults.find((r) => r.objectApiName === RELATION);
    expect(relations).toMatchObject({ recordsCreated: 1, recordsFailed: 0 });
    expect(relations?.writtenByThePlatform).toEqual({
      records: 1,
      given: 0,
      refusal: expect.stringContaining('FIELD_CUSTOM_VALIDATION_EXCEPTION: No role here.'),
    });
  });

  /** Relations of the first contact with one account, each entry of `rules` a set of them. */
  const joining = (AccountId: string, entries: Array<[count: number, roles: FieldRule]>) => {
    const template = relationsTemplate();
    return {
      ...template,
      relations: [],
      objects: [
        ...template.objects.slice(0, 2),
        ...entries.map(([count, roles]) =>
          object(RELATION, count, 2, [
            rule('ContactId', { referenceObject: 'Contact' }, 'reference'),
            rule('AccountId', { staticValue: AccountId }, 'static'),
            roles,
          ]),
        ),
      ],
    };
  };
  const FIRST_ACCOUNT = '001000000000001AAA';
  const SECOND_ACCOUNT = '001000000000002AAA';
  const roles = (staticValue: string) => rule('Roles', { staticValue }, 'static');
  /** R1, R2… */
  const numbered = rule('Roles', { sequencePrefix: 'R', sequenceStart: 1 }, 'sequence');
  const relationsSent = (target: ReturnType<typeof relatingTarget>) =>
    target.sent.filter((s) => s.objectApiName === RELATION).map((s) => s.record.Roles);

  it('writes once two relations generated for one contact and one account, and links the second to it', async () => {
    const target = relatingTarget();
    const result = await new SeedOrchestrator(deps(target)).execute(
      joining(SECOND_ACCOUNT, [[3, numbered]]),
      'org',
    );

    expect(relationsSent(target)).toEqual(['R1']);
    expect(target.update).not.toHaveBeenCalled();
    const relations = result.objectResults.find((r) => r.objectApiName === RELATION);
    expect(relations).toMatchObject({
      recordsCreated: 1,
      recordsFailed: 0,
      errors: [],
      writtenByThePlatform: { records: 2, given: 0, toAnotherOfTheRun: 2 },
      notes: [
        '2 relation(s) generated for a contact and an account another one joins already, linked ' +
          'to that one and not written: an org keeps one relation of the two, and the fields ' +
          'generated for them go nowhere.',
      ],
    });
    // The page of the results says it in its own language.
    expect(relations?.notes?.map((note) => runNoteWords(note)?.words)).toEqual([
      [{ key: 'runNotes.seed.relationsJoinedAlready', params: { count: 2 } }],
    ]);
    expect(result.status).toBe('success');
  });

  it('links to the relation one entry of the template wrote the one another entry generates for the same two', async () => {
    const target = relatingTarget();
    const result = await new SeedOrchestrator(deps(target)).execute(
      joining(SECOND_ACCOUNT, [
        [1, roles('Decision Maker')],
        [1, roles('Evaluator')],
      ]),
      'org',
    );

    expect(relationsSent(target)).toEqual(['Decision Maker']);
    expect(target.held[RELATION].map((r) => [r.IsDirect, r.Roles])).toEqual([
      [true, null],
      [false, 'Decision Maker'],
    ]);
    const relations = result.objectResults.find((r) => r.objectApiName === RELATION);
    expect(relations).toMatchObject({
      recordsCreated: 1,
      recordsFailed: 0,
      errors: [],
      writtenByThePlatform: { records: 1, given: 0 },
    });
    expect(result.status).toBe('success');
  });

  it('gives the relation of a contact with its own account the fields of the first one generated for the two', async () => {
    const target = relatingTarget();
    const result = await new SeedOrchestrator(deps(target)).execute(
      joining(FIRST_ACCOUNT, [
        [2, numbered],
        [1, roles('Evaluator')],
      ]),
      'org',
    );

    expect(relationsSent(target)).toEqual([]);
    expect(target.update.mock.calls.map(([, , records]) => records)).toEqual([
      [{ Id: target.held[RELATION][0].Id, Roles: 'R1' }],
    ]);
    const relations = result.objectResults.find((r) => r.objectApiName === RELATION);
    expect(relations).toMatchObject({
      recordsCreated: 0,
      recordsFailed: 0,
      writtenByThePlatform: { records: 3, given: 1, toAnotherOfTheRun: 2 },
    });
    expect(result.status).toBe('success');
  });

  it('sends the second of two generated for one contact and one account when the org refuses the first', async () => {
    const target = relatingTarget();
    const insert = target.insert.getMockImplementation()!;
    target.insert.mockImplementation(async (orgId, objectApiName, records, size) => {
      if (records[0]?.Roles !== 'R1') return insert(orgId, objectApiName, records, size);
      return { successIds: [], errors: ['No R1 here.'], rows: [{ error: 'No R1 here.' }] };
    });
    const result = await new SeedOrchestrator(deps(target)).execute(
      joining(SECOND_ACCOUNT, [[3, numbered]]),
      'org',
    );

    expect(relationsSent(target)).toEqual(['R2']);
    const relations = result.objectResults.find((r) => r.objectApiName === RELATION);
    expect(relations).toMatchObject({
      recordsCreated: 1,
      recordsFailed: 1,
      errors: ['No R1 here.'],
      writtenByThePlatform: { records: 1, given: 0 },
    });
  });

  it('writes in four calls, with a read each, the relations of one contact and one account the org refuses all of', async () => {
    const target = relatingTarget();
    const insert = target.insert.getMockImplementation()!;
    target.insert.mockImplementation(async (orgId, objectApiName, records, size) => {
      if (objectApiName !== RELATION) return insert(orgId, objectApiName, records, size);
      const errors = records.map(() => 'FIELD_CUSTOM_VALIDATION_EXCEPTION: Role required.');
      return { successIds: [], errors, rows: errors.map((error) => ({ error })) };
    });
    const result = await new SeedOrchestrator(deps(target)).execute(
      joining(SECOND_ACCOUNT, [[200, numbered]]),
      'org',
    );

    const calls = target.insert.mock.calls.filter(
      ([, objectApiName]) => objectApiName === RELATION,
    );
    expect(calls).toHaveLength(4);
    expect(calls.reduce((sum, [, , records]) => sum + records.length, 0)).toBe(200);
    const reads = target.readTarget.mock.calls.filter(([soql]) => soql.includes(RELATION));
    expect(reads.length).toBeLessThanOrEqual(4);
    expect(result.objectResults.find((r) => r.objectApiName === RELATION)).toMatchObject({
      recordsCreated: 0,
      recordsFailed: 200,
    });
  });
});
