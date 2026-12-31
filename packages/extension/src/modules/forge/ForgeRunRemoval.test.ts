import { describe, expect, it, vi } from 'vitest';
import type { ForgeRunObjectRecords, ForgeUndoObjectResult } from '@sandforge/shared';

import {
  objectsRemovedOf,
  removeRunRecords,
  runSpanOf,
  setBackToDraftOf,
  takenAlong,
  type RemovalOrg,
  type RunRemovalOptions,
} from './ForgeRunRemoval.js';
import { removalAuditObjects, removalMark, removalStatus } from './removalOutcome.js';
import {
  GOVERNOR_LIMIT_ALONE,
  GOVERNOR_LIMIT_KEPT_WHOLE,
  limitSplitting,
} from '../../core/common/governorLimit.js';

/** A fake record id: the object's prefix, then a counter. */
const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const RUN_STARTED = '2026-09-20T10:00:00.000Z';
const DURING_RUN = '2026-09-20T10:02:00.000+0000';
const RUN_ENDED = '2026-09-20T10:05:00.000Z';
const AFTER_RUN = '2026-09-20T11:00:00.000+0000';
const BEFORE_RUN = '2026-09-19T09:00:00.000+0000';

/** The user the removal runs as, and so writes as. */
const USER = id('005', 1);
/** Someone else working in the org. */
const COLLEAGUE = id('005', 2);

type Row = Record<string, unknown> & { Id: string };
interface Relationship {
  childSObject: string;
  field: string;
  cascadeDelete: boolean;
  /** The org refuses the parent's delete while such a child points at it. */
  restrictedDelete?: boolean;
}

/**
 * An org in memory: rows per object, the relationships each object's describe
 * lists, and a delete that takes what cascades along — as the org does.
 */
class FakeOrg implements RemovalOrg {
  readonly rows = new Map<string, Row[]>();
  readonly relationships = new Map<string, Relationship[]>();
  /** The fields an object's describe lists, where a test needs them. */
  readonly fields = new Map<string, string[]>();
  /** Objects a person works with: every object holding rows, unless removed. */
  readonly notWorked = new Set<string>();
  /** Objects whose describe says the user may not delete their records. */
  readonly undeletable = new Set<string>();
  /** Ids the org refuses to delete, with the error it answers. */
  readonly refusals = new Map<string, { statusCode: string; message: string }>();
  /** A refusal that depends on what the org holds at the time of the delete. */
  refuse?: (object: string, row: Row) => { statusCode: string; message: string } | undefined;
  /** Queries that fail, by a pattern of their text. */
  readonly failingQueries: RegExp[] = [];
  /** The columns an object keeps, where it keeps fewer than every column asked for. */
  readonly columns = new Map<string, string[]>();
  /** What a delete of a record does to others: a roll-up restamping its parent. */
  onDelete?: (object: string, row: Row) => void;
  /** An update the org refuses, by what it would write. */
  refuseUpdate?: (
    object: string,
    record: Record<string, unknown>,
  ) => { statusCode: string; message: string } | undefined;
  /** Told of every query before it is answered. */
  onQuery?: (soql: string) => void;
  readonly queries: string[] = [];
  readonly deletes: Array<{ object: string; ids: string[] }> = [];
  /** How far the org's clock runs ahead of this machine's; behind when negative. */
  clockAheadMs = 0;
  /** The ids of the deleted records the recycle bin holds: every record a delete took. */
  readonly bin = new Set<string>();
  /** Why a read of the recycle bin fails, when it does. */
  binFailure?: string;
  readonly deletedQueries: string[] = [];

  /** The org's clock now, as it dates what it writes. */
  now(): string {
    return new Date(Date.now() + this.clockAheadMs).toISOString();
  }

  async queryDeleted(soql: string): Promise<{ records: unknown[] }> {
    this.deletedQueries.push(soql);
    if (this.binFailure) throw new Error(this.binFailure);
    const match = /^SELECT Id FROM (\w+) WHERE Id IN \((.*)\) AND IsDeleted = true$/.exec(soql);
    if (!match) throw new Error(`unexpected query of the recycle bin: ${soql}`);
    const wanted = match[2].split(', ').map((quoted) => quoted.slice(1, -1));
    return { records: wanted.filter((recordId) => this.bin.has(recordId)).map((Id) => ({ Id })) };
  }

  async serverTime(): Promise<string> {
    return this.now();
  }

  async userId(): Promise<string> {
    return USER;
  }

  add(object: string, ...rows: Row[]): void {
    this.rows.set(object, [...(this.rows.get(object) ?? []), ...rows]);
  }

  has(object: string, recordId: string): boolean {
    return (this.rows.get(object) ?? []).some((r) => r.Id === recordId);
  }

  async describe(objectApiName: string): Promise<unknown> {
    return {
      name: objectApiName,
      label: objectApiName,
      ...(this.undeletable.has(objectApiName) ? { deletable: false } : {}),
      fields: (this.fields.get(objectApiName) ?? []).map((name) => ({
        name,
        label: name,
        type: 'string',
      })),
      childRelationships: this.relationships.get(objectApiName) ?? [],
    };
  }

  async describeGlobal(): Promise<unknown> {
    const names = new Set([
      ...this.rows.keys(),
      ...[...this.relationships.values()].flat().map((r) => r.childSObject),
    ]);
    return {
      sobjects: [...names].map((name) => ({
        name,
        label: name,
        queryable: true,
        createable: true,
        layoutable: !this.notWorked.has(name),
      })),
    };
  }

  readonly updates: Array<{ object: string; records: Array<Record<string, unknown>> }> = [];

  async update(objectApiName: string, records: Array<Record<string, unknown>>): Promise<unknown> {
    this.updates.push({ object: objectApiName, records: records.map((r) => ({ ...r })) });
    return records.map((record) => {
      const refusal = this.refuseUpdate?.(objectApiName, record);
      if (refusal) return { id: record.Id, success: false, errors: [{ ...refusal, fields: [] }] };
      const row = (this.rows.get(objectApiName) ?? []).find((r) => r.Id === record.Id);
      // Stamped by the org's clock, as written by the user the session runs as.
      if (row) Object.assign(row, record, { LastModifiedDate: this.now(), LastModifiedById: USER });
      return { id: record.Id, success: row !== undefined, errors: [] };
    });
  }

  async query(soql: string): Promise<{ totalSize: number; records: unknown[] }> {
    this.queries.push(soql);
    this.onQuery?.(soql);
    if (this.failingQueries.some((pattern) => pattern.test(soql))) {
      throw new Error('INVALID_FIELD: No such column on entity');
    }
    // The statuses of a lifecycle object, each with its category.
    const statuses = /^SELECT ApiName, StatusCode FROM (\w+)$/.exec(soql);
    if (statuses) {
      const records = this.rows.get(statuses[1]) ?? [];
      return { totalSize: records.length, records };
    }
    // The standard prices among some price book entries.
    const standard =
      /^SELECT Id FROM PricebookEntry WHERE Id IN \((.*)\) AND Pricebook2\.IsStandard = true$/.exec(
        soql,
      );
    if (standard) {
      const wanted = new Set(standard[1].split(', ').map((quoted) => quoted.slice(1, -1)));
      const records = (this.rows.get('PricebookEntry') ?? [])
        .filter((row) => wanted.has(row.Id) && row.IsStandardPrice === true)
        .map((row) => ({ Id: row.Id }));
      return { totalSize: records.length, records };
    }
    // The sets the duplicate rules made in a window, of one creator when a
    // read names one, as a removal asks them.
    const sets =
      /^SELECT (.+) FROM DuplicateRecordSet WHERE (?:CreatedById = '(\w+)' AND )?CreatedDate >= (\S+) AND CreatedDate <= (\S+) LIMIT \d+$/.exec(
        soql,
      );
    if (sets) {
      const [, columns, by, from, to] = sets;
      const records = (this.rows.get('DuplicateRecordSet') ?? [])
        .filter(
          (row) =>
            (by === undefined || row.CreatedById === by) &&
            Date.parse(String(row.CreatedDate)) >= Date.parse(from) &&
            Date.parse(String(row.CreatedDate)) <= Date.parse(to),
        )
        .map((row) => Object.fromEntries(columns.split(', ').map((c) => [c, row[c]])));
      return { totalSize: records.length, records };
    }
    const match = /^SELECT (.+) FROM (\w+) WHERE (\w+) IN \((.*)\)(?: LIMIT \d+)?$/.exec(soql);
    if (!match) throw new Error(`unexpected query: ${soql}`);
    const [, columns, object, field, list] = match;
    // The org refuses a read that names a column twice.
    const twice = columns.split(', ').find((c, at, all) => all.indexOf(c) !== at);
    if (twice) throw new Error(`INVALID_FIELD: duplicate field selected: ${twice}`);
    const kept = this.columns.get(object);
    const missing = kept && columns.split(', ').find((c) => !kept.includes(c));
    if (missing)
      throw new Error(`INVALID_FIELD: No such column '${missing}' on entity '${object}'`);
    const wanted = new Set(list.split(', ').map((quoted) => quoted.slice(1, -1)));
    const records = (this.rows.get(object) ?? [])
      .filter((row) => wanted.has(String(row[field])))
      // A column of the account a contact names comes under it, as its row holds it.
      .map((row) =>
        Object.fromEntries(
          columns
            .split(', ')
            .map((c) => c.split('.')[0])
            .map((c) => [c, row[c]]),
        ),
      );
    return { totalSize: records.length, records };
  }

  async destroy(objectApiName: string, ids: string[]): Promise<unknown> {
    this.deletes.push({ object: objectApiName, ids: [...ids] });
    return ids.map((recordId) => {
      const row = (this.rows.get(objectApiName) ?? []).find((r) => r.Id === recordId);
      const refusal = this.refusals.get(recordId) ?? (row && this.refuse?.(objectApiName, row));
      if (refusal) return { id: recordId, success: false, errors: [{ ...refusal, fields: [] }] };
      if (!this.has(objectApiName, recordId)) {
        return {
          id: recordId,
          success: false,
          errors: [{ statusCode: 'ENTITY_IS_DELETED', message: 'entity is deleted', fields: [] }],
        };
      }
      this.remove(objectApiName, recordId);
      return { id: recordId, success: true, errors: [] };
    });
  }

  private remove(object: string, recordId: string): void {
    const row = (this.rows.get(object) ?? []).find((r) => r.Id === recordId);
    if (!row) return;
    this.rows.set(
      object,
      (this.rows.get(object) ?? []).filter((r) => r.Id !== recordId),
    );
    this.bin.add(recordId);
    this.onDelete?.(object, row);
    for (const relationship of this.relationships.get(object) ?? []) {
      if (!relationship.cascadeDelete) continue;
      for (const child of this.rows.get(relationship.childSObject) ?? []) {
        if (child[relationship.field] === recordId)
          this.remove(relationship.childSObject, child.Id);
      }
    }
  }
}

/** A record the run created, as its user: written during it, not touched since. */
function runRow(recordId: string, fields: Record<string, unknown> = {}): Row {
  return {
    Id: recordId,
    CreatedById: USER,
    CreatedDate: DURING_RUN,
    LastModifiedDate: DURING_RUN,
    ...fields,
  };
}

const ACCOUNT_CHILDREN: Relationship[] = [
  { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
  { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
  { childSObject: 'Case', field: 'AccountId', cascadeDelete: false },
];

/** An org holding what a run created: one account and two contacts under it. */
function accountWithContacts(): { org: FakeOrg; plan: ForgeRunObjectRecords[] } {
  const org = new FakeOrg();
  org.relationships.set('Account', ACCOUNT_CHILDREN);
  org.add('Account', runRow(id('001', 1)));
  org.add(
    'Contact',
    runRow(id('003', 1), { AccountId: id('001', 1) }),
    runRow(id('003', 2), { AccountId: id('001', 1) }),
  );
  const plan = [
    { objectApiName: 'Contact', ids: [id('003', 2), id('003', 1)] },
    { objectApiName: 'Account', ids: [id('001', 1)] },
  ];
  return { org, plan };
}

function options(overrides: Partial<RunRemovalOptions> = {}): RunRemovalOptions {
  return {
    runStartedAt: new Date(RUN_STARTED),
    runEndedAt: new Date(RUN_ENDED),
    includeChanged: false,
    ...overrides,
  };
}

describe('removeRunRecords — an object the user may not delete', () => {
  it('sends none of its records, says why before and after, and removes the rest', async () => {
    // Nothing read the describe's `deletable`: the contacts were deleted,
    // then every account refused, and the result said only what the org said.
    const { org, plan } = accountWithContacts();
    org.undeletable.add('Account');
    const onUndeletable = vi.fn(async () => true);

    const outcome = await removeRunRecords(org, plan, options({ onUndeletable }));

    // With what goes, by object: the question says both.
    expect(onUndeletable).toHaveBeenCalledWith(
      [{ objectApiName: 'Account', records: 1 }],
      [{ objectApiName: 'Contact', records: 2 }],
    );
    expect(org.deletes.map((d) => d.object)).toEqual(['Contact']);
    expect(outcome.undeletable).toEqual([{ objectApiName: 'Account', records: 1 }]);
    const accounts = outcome.objects.find((o) => o.objectApiName === 'Account');
    expect(accounts).toMatchObject({ planned: 1, deleted: 0, refused: 1 });
    expect(accounts?.reasons).toEqual([
      'The user SandForge connects as may not delete Account records in this org: the 1 ' +
        'record(s) of the run stay, and were not sent.',
    ]);
  });

  it('calls what goes before its first write once the question is answered, and never once it is answered no', async () => {
    const { org, plan } = accountWithContacts();
    org.undeletable.add('Account');
    const order: string[] = [];
    const onUndeletable = vi.fn(async () => {
      order.push('asked');
      return order.length > 1;
    });
    const beforeFirstWrite = vi.fn(async () => {
      order.push(`before ${org.deletes.length} delete(s)`);
    });

    await removeRunRecords(org, plan, options({ onUndeletable, beforeFirstWrite }));
    expect(order).toEqual(['asked']);
    expect(org.deletes).toEqual([]);

    order.push('again');
    await removeRunRecords(org, plan, options({ onUndeletable, beforeFirstWrite }));
    expect(order).toEqual(['asked', 'again', 'asked', 'before 0 delete(s)']);
    expect(org.deletes.map((d) => d.object)).toEqual(['Contact']);
  });

  it('counts a record of it already deleted as gone, and only the ones still in the org as refused', async () => {
    // Every record of the object was counted refused, the one in the recycle
    // bin too: the removal said it had left in the org what was gone.
    const { org, plan } = accountWithContacts();
    org.undeletable.add('Account');
    org.bin.add(id('001', 2));
    const withGone = plan.map((object) =>
      object.objectApiName === 'Account'
        ? { ...object, ids: [id('001', 1), id('001', 2)] }
        : object,
    );
    const onUndeletable = vi.fn(async () => true);

    const outcome = await removeRunRecords(org, withGone, options({ onUndeletable }));

    // With what goes, by object: the question says both.
    expect(onUndeletable).toHaveBeenCalledWith(
      [{ objectApiName: 'Account', records: 1 }],
      [{ objectApiName: 'Contact', records: 2 }],
    );
    const accounts = outcome.objects.find((o) => o.objectApiName === 'Account');
    expect(accounts).toMatchObject({ planned: 2, deleted: 0, alreadyGone: 1, refused: 1 });
    expect(accounts?.reasons).toEqual([
      'The user SandForge connects as may not delete Account records in this org: the 1 ' +
        'record(s) of the run stay, and were not sent.',
    ]);
    expect(org.deletes.map((d) => d.object)).toEqual(['Contact']);
    expect(removalMark({ ...outcome, status: 'partial', finishedAt: RUN_ENDED }, 4)).toMatchObject({
      deleted: 2,
      alreadyGone: 1,
      refused: 1,
    });
  });

  it('asks nothing of an object whose every record is already gone, and counts them gone', async () => {
    const { org, plan } = accountWithContacts();
    org.undeletable.add('Account');
    org.rows.set('Account', []);
    org.bin.add(id('001', 1));
    const onUndeletable = vi.fn(async () => true);

    const outcome = await removeRunRecords(org, plan, options({ onUndeletable }));

    expect(onUndeletable).not.toHaveBeenCalled();
    expect(outcome.undeletable).toBeUndefined();
    expect(outcome.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
      planned: 1,
      alreadyGone: 1,
      refused: 0,
      reasons: [],
    });
    expect(removalStatus(outcome.objects, outcome.cancelled)).toBe('success');
  });

  it('stops with nothing removed when the user, asked, chooses not to remove the rest', async () => {
    const { org, plan } = accountWithContacts();
    org.undeletable.add('Account');

    const outcome = await removeRunRecords(
      org,
      plan,
      options({ onUndeletable: async () => false }),
    );

    expect(org.deletes).toEqual([]);
    expect(outcome).toMatchObject({
      cancelled: true,
      stoppedForUndeletable: true,
      undeletable: [{ objectApiName: 'Account', records: 1 }],
      objects: [],
    });
  });

  it('keeps the parent of records the user may not delete, which stay', async () => {
    const { org, plan } = accountWithContacts();
    org.undeletable.add('Contact');

    const outcome = await removeRunRecords(org, plan, options());

    expect(org.deletes).toEqual([]);
    expect(outcome.objects.find((o) => o.objectApiName === 'Contact')).toMatchObject({
      refused: 2,
    });
    expect(outcome.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
      deleted: 0,
      keptDependents: 1,
    });
  });
});

describe('removeRunRecords', () => {
  it('deletes the children before their parents, two hundred at a time', async () => {
    const org = new FakeOrg();
    const contacts = Array.from({ length: 250 }, (_, i) => id('003', i + 1));
    org.add('Account', runRow(id('001', 1)));
    org.add('Contact', ...contacts.map((c) => runRow(c)));

    const outcome = await removeRunRecords(
      org,
      [
        { objectApiName: 'Contact', ids: contacts },
        { objectApiName: 'Account', ids: [id('001', 1)] },
      ],
      options(),
    );

    expect(org.deletes.map((d) => [d.object, d.ids.length])).toEqual([
      ['Contact', 200],
      ['Contact', 50],
      ['Account', 1],
    ]);
    expect(outcome.cancelled).toBe(false);
    expect(outcome.objects.map((o) => [o.objectApiName, o.planned, o.deleted])).toEqual([
      ['Contact', 250, 250],
      ['Account', 1, 1],
    ]);
  });

  it('counts a record no longer in the org as already gone once its recycle bin holds it, and never sends it', async () => {
    const { org, plan } = accountWithContacts();
    org.rows.set(
      'Contact',
      (org.rows.get('Contact') ?? []).filter((r) => r.Id !== id('003', 2)),
    );
    org.bin.add(id('003', 2));

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[0]).toMatchObject({ planned: 2, deleted: 1, alreadyGone: 1 });
    expect(outcome.objects[0].notVisible).toBeUndefined();
    expect(org.deletes[0].ids).toEqual([id('003', 1)]);
  });

  it('counts a record found neither in the org nor in its recycle bin as not visible, never as removed', async () => {
    const { org, plan } = accountWithContacts();
    // Out of the session's sight: no query finds it, and it was never deleted.
    org.rows.set(
      'Contact',
      (org.rows.get('Contact') ?? []).filter((r) => r.Id !== id('003', 2)),
    );

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[0]).toMatchObject({
      planned: 2,
      deleted: 1,
      alreadyGone: 0,
      notVisible: 1,
    });
    expect(outcome.objects[0].reasons.join(' ')).toMatch(/Not visible: 1 record/);
    expect(outcome.objects[0]).not.toHaveProperty('binUnread');
    expect(outcome.gone).not.toContain(id('003', 2));
    expect(org.deletes.flatMap((d) => d.ids)).not.toContain(id('003', 2));
    expect(removalStatus(outcome.objects, outcome.cancelled)).toBe('partial');
    expect(org.deletedQueries).toEqual([
      `SELECT Id FROM Contact WHERE Id IN ('${id('003', 2)}') AND IsDeleted = true`,
    ]);
  });

  it('takes no record it did not find for gone when the recycle bin cannot be read', async () => {
    const { org, plan } = accountWithContacts();
    org.rows.set('Contact', []);
    org.bin.add(id('003', 1));
    org.binFailure = 'INVALID_TYPE: queryAll is not supported';

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[0]).toMatchObject({ alreadyGone: 0, notVisible: 2, binUnread: true });
    expect(outcome.objects[0].reasons).toEqual([
      'Not visible: 2 record(s) not found in the org, as the user the removal runs as sees them — ' +
        "out of that user's sight, in the recycle bin, or deleted for good — are not counted as " +
        'deleted (the recycle bin could not be read: INVALID_TYPE: queryAll is not supported)',
    ]);
  });

  it('reads the recycle bin only for the records the read did not find', async () => {
    const { org, plan } = accountWithContacts();

    await removeRunRecords(org, plan, options());

    expect(org.deletedQueries).toEqual([]);
  });

  it('counts a record deleted between its read and its delete as already gone', async () => {
    const { org, plan } = accountWithContacts();
    org.refusals.set(id('003', 2), {
      statusCode: 'ENTITY_IS_DELETED',
      message: 'entity is deleted',
    });

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[0]).toMatchObject({ deleted: 1, alreadyGone: 1, refused: 0 });
  });

  it('keeps a record modified since the run ended, and its parent with it', async () => {
    const { org, plan } = accountWithContacts();
    org.add('Contact', runRow(id('003', 3)));
    (org.rows.get('Contact') ?? [])[0].LastModifiedDate = AFTER_RUN;

    const outcome = await removeRunRecords(
      org,
      [{ objectApiName: 'Contact', ids: [...plan[0].ids, id('003', 3)] }, plan[1]],
      options(),
    );

    expect(outcome.objects[0]).toMatchObject({ deleted: 2, keptChanged: 1 });
    // The account would take the kept contact with it.
    expect(outcome.objects[1]).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Contact'],
    });
    expect(org.has('Contact', id('003', 1))).toBe(true);
    expect(org.has('Account', id('001', 1))).toBe(true);
  });

  it('names the records that went, deleted or found gone, and none of those it kept', async () => {
    const { org, plan } = accountWithContacts();
    org.add('Contact', runRow(id('003', 3)));
    (org.rows.get('Contact') ?? [])[0].LastModifiedDate = AFTER_RUN;
    org.rows.set(
      'Contact',
      (org.rows.get('Contact') ?? []).filter((r) => r.Id !== id('003', 2)),
    );
    org.bin.add(id('003', 2));

    const outcome = await removeRunRecords(
      org,
      [{ objectApiName: 'Contact', ids: [...plan[0].ids, id('003', 3)] }, plan[1]],
      options(),
    );

    // 003-2 was gone already, 003-3 deleted; 003-1 changed since, and the
    // account it hangs from, stay.
    expect(outcome.gone).toEqual([id('003', 2), id('003', 3)]);
  });

  it('removes records modified since the run too when asked to', async () => {
    const { org, plan } = accountWithContacts();
    (org.rows.get('Contact') ?? [])[0].LastModifiedDate = AFTER_RUN;

    const outcome = await removeRunRecords(org, plan, options({ includeChanged: true }));

    expect(outcome.objects.map((o) => o.deleted)).toEqual([2, 1]);
    expect(outcome.objects[0].keptChanged).toBe(0);
    expect(org.rows.get('Account')).toEqual([]);
  });

  it('reads every object before it deletes anything: a parent its children restamp is not changed', async () => {
    // Deleting a child recalculates a roll-up on its parent, which the org
    // records as a modification of the parent.
    const { org, plan } = accountWithContacts();
    org.onDelete = (object, row) => {
      if (object !== 'Contact') return;
      const parent = (org.rows.get('Account') ?? []).find((a) => a.Id === row.AccountId);
      if (parent) Object.assign(parent, { LastModifiedDate: org.now(), LastModifiedById: USER });
    };

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[1]).toMatchObject({
      objectApiName: 'Account',
      deleted: 1,
      keptChanged: 0,
    });
  });

  describe('the sweep it is handed', () => {
    /** A child the target's automation hung under the run's account, which a roll-up counts. */
    const SWEPT = id('a0X', 1);

    /**
     * The run's account and contacts, and a child of the account its
     * automation created during the run; deleting that child restamps the
     * account, as modified now by the session's user.
     */
    function withSweptChild(): { org: FakeOrg; plan: ForgeRunObjectRecords[] } {
      const { org, plan } = accountWithContacts();
      org.add('Risk__c', runRow(SWEPT, { Account__c: id('001', 1) }));
      org.onDelete = (object, row) => {
        if (object !== 'Risk__c') return;
        const parent = (org.rows.get('Account') ?? []).find((a) => a.Id === row.Account__c);
        if (parent) Object.assign(parent, { LastModifiedDate: org.now(), LastModifiedById: USER });
      };
      return { org, plan };
    }

    /** A sweep that deletes the automation's child, as `sweepRunRecords` does. */
    const sweepOf = (org: FakeOrg) => async (): Promise<boolean> => {
      await org.destroy('Risk__c', [SWEPT]);
      return true;
    };

    it('reads what changed since the run before the sweep deletes: a parent its roll-up restamps goes', async () => {
      const { org, plan } = withSweptChild();

      const outcome = await removeRunRecords(org, plan, options({ sweep: sweepOf(org) }));

      expect(org.deletes.map((d) => d.object)).toEqual(['Risk__c', 'Contact', 'Account']);
      expect(outcome.objects[1]).toMatchObject({
        objectApiName: 'Account',
        deleted: 1,
        keptChanged: 0,
      });
      expect(org.has('Account', id('001', 1))).toBe(false);
    });

    it('kept the parent as changed since the run when the sweep came before the removal read it', async () => {
      // What the order the sweep had before did: swept first, then removed.
      const { org, plan } = withSweptChild();
      await sweepOf(org)();

      const outcome = await removeRunRecords(org, plan, options());

      expect(outcome.objects[1]).toMatchObject({ objectApiName: 'Account', keptChanged: 1 });
    });

    it('keeps a parent someone changed after the run, before the sweep restamped it', async () => {
      const { org, plan } = withSweptChild();
      Object.assign((org.rows.get('Account') ?? [])[0], {
        LastModifiedDate: AFTER_RUN,
        LastModifiedById: COLLEAGUE,
      });

      const outcome = await removeRunRecords(org, plan, options({ sweep: sweepOf(org) }));

      expect(outcome.objects[1]).toMatchObject({ objectApiName: 'Account', keptChanged: 1 });
      expect(org.has('Account', id('001', 1))).toBe(true);
    });

    it('deletes none of the run’s records once a stop came during the sweep, and says what the sweep left on them', async () => {
      const { org, plan } = withSweptChild();
      const stop = new AbortController();

      const outcome = await removeRunRecords(
        org,
        plan,
        options({
          signal: stop.signal,
          sweep: async () => {
            await sweepOf(org)();
            stop.abort();
            return true;
          },
        }),
      );

      expect(outcome.cancelled).toBe(true);
      expect(org.deletes.map((d) => d.object)).toEqual(['Risk__c']);
      expect(org.has('Account', id('001', 1))).toBe(true);
      // The next removal reads the account's new date as the sweep's doing.
      const restamped = String((org.rows.get('Account') ?? [])[0].LastModifiedDate);
      expect(outcome.stamps).toEqual({ [id('001', 1)]: restamped });
      expect(outcome.span?.userId).toBe(USER.slice(0, 15));
      const next = await removeRunRecords(
        org,
        plan,
        options({ removalStamps: outcome.stamps, removalSpans: [outcome.span!] }),
      );
      expect(next.objects[1]).toMatchObject({
        objectApiName: 'Account',
        deleted: 1,
        keptChanged: 0,
      });
    });

    it('says nothing was written when a stop came during a sweep that deleted nothing', async () => {
      const { org, plan } = withSweptChild();
      const stop = new AbortController();

      const outcome = await removeRunRecords(
        org,
        plan,
        options({
          signal: stop.signal,
          sweep: async () => {
            stop.abort();
            return false;
          },
        }),
      );

      expect(outcome.cancelled).toBe(true);
      expect(org.deletes).toEqual([]);
      expect(outcome.stamps).toEqual({});
      expect(outcome.span).toBeUndefined();
    });
  });

  it('keeps a parent that a record created since the run depends on', async () => {
    const { org, plan } = accountWithContacts();
    org.add('Task', {
      Id: id('00T', 1),
      WhatId: id('001', 1),
      CreatedDate: AFTER_RUN,
      LastModifiedDate: AFTER_RUN,
    });

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[1]).toMatchObject({ deleted: 0, keptDependents: 1, heldBy: ['Task'] });
    expect(org.has('Task', id('00T', 1))).toBe(true);
  });

  it('keeps a parent that a record older than the run was moved under, whatever the request', async () => {
    const { org, plan } = accountWithContacts();
    org.add('Task', {
      Id: id('00T', 1),
      WhatId: id('001', 1),
      CreatedDate: BEFORE_RUN,
      LastModifiedDate: AFTER_RUN,
    });

    const kept = await removeRunRecords(org, plan, options());
    const stillKept = await removeRunRecords(org, plan, options({ includeChanged: true }));

    expect(kept.objects[1]).toMatchObject({ deleted: 0, keptDependents: 1 });
    // The run never made it: asking for what changed since the run does not reach it.
    expect(stillKept.objects[1]).toMatchObject({ deleted: 0, keptDependents: 1 });
    expect(org.has('Task', id('00T', 1))).toBe(true);
  });

  it('lets a record older than the run go with its parent when the caller says it goes with it, and keeps the parent for one the caller does not name', async () => {
    // An undo of a rewind names what came back with a record the rewind
    // brought back: older than the rewind, it would hold that record.
    const { org, plan } = accountWithContacts();
    const along = id('00T', 1);
    org.add('Task', {
      Id: along,
      WhatId: id('001', 1),
      CreatedDate: BEFORE_RUN,
      LastModifiedDate: BEFORE_RUN,
    });
    const told: number[] = [];

    const outcome = await removeRunRecords(
      org,
      plan,
      options({
        goesWithParent: (row, runEnd) => {
          told.push(runEnd);
          return row.Id === along;
        },
      }),
    );

    expect(outcome.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0 });
    expect(org.has('Task', along)).toBe(false);
    expect(told.every((runEnd) => Number.isFinite(runEnd))).toBe(true);

    const other = accountWithContacts();
    other.org.add('Task', {
      Id: along,
      WhatId: id('001', 1),
      CreatedDate: BEFORE_RUN,
      LastModifiedDate: BEFORE_RUN,
    });
    const kept = await removeRunRecords(
      other.org,
      other.plan,
      options({ goesWithParent: () => false }),
    );
    expect(kept.objects[1]).toMatchObject({ deleted: 0, keptDependents: 1 });
  });

  it('lets what was added to a record since the run go with it when changes are included', async () => {
    // Editing a cloned record adds records of its own: a tracked change in its
    // feed.
    const { org, plan } = accountWithContacts();
    org.add('Task', {
      Id: id('00T', 1),
      WhatId: id('001', 1),
      CreatedDate: AFTER_RUN,
      LastModifiedDate: AFTER_RUN,
    });

    const outcome = await removeRunRecords(org, plan, options({ includeChanged: true }));

    expect(outcome.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0 });
    expect(org.has('Task', id('00T', 1))).toBe(false);
  });

  it('says what it took along that was not the run’s, added since the run under a record it deleted, as changes are included', async () => {
    // Run for real, a removal including changes took a contact made by hand
    // under an account of a Frozen load along with the account, and said
    // "Contact: 4 deleted of 4", the load's four, keptDependents 0.
    const { org, plan } = accountWithContacts();
    const byHand = id('003', 3);
    org.add('Contact', {
      Id: byHand,
      AccountId: id('001', 1),
      CreatedDate: AFTER_RUN,
      LastModifiedDate: AFTER_RUN,
    });

    const outcome = await removeRunRecords(org, plan, options({ includeChanged: true }));

    expect(outcome.objects[0]).toMatchObject({ objectApiName: 'Contact', deleted: 2, planned: 2 });
    expect(outcome.objects[0]).not.toHaveProperty('tookAlong');
    expect(outcome.objects[1]).toMatchObject({
      objectApiName: 'Account',
      deleted: 1,
      keptDependents: 0,
      tookAlong: { count: 1, objects: ['Contact'] },
    });
    expect(org.has('Contact', byHand)).toBe(false);
  });

  it('takes along nothing it does not say: what came with the run, and what changes left out keep their parent', async () => {
    const withTheRun = accountWithContacts();
    withTheRun.org.add('Task', runRow(id('00T', 1), { WhatId: id('001', 1) }));
    const kept = accountWithContacts();
    kept.org.add('Task', {
      Id: id('00T', 2),
      WhatId: id('001', 1),
      CreatedDate: AFTER_RUN,
      LastModifiedDate: AFTER_RUN,
    });

    const came = await removeRunRecords(
      withTheRun.org,
      withTheRun.plan,
      options({ includeChanged: true }),
    );
    const held = await removeRunRecords(kept.org, kept.plan, options());

    expect(came.objects[1]).toMatchObject({ deleted: 1 });
    expect(came.objects[1]).not.toHaveProperty('tookAlong');
    expect(held.objects[1]).toMatchObject({ deleted: 0, keptDependents: 1 });
    expect(held.objects[1]).not.toHaveProperty('tookAlong');
  });

  it('deletes a parent with what came with the run: created while it went, untouched since', async () => {
    // A task a flow opened when the account was inserted.
    const { org, plan } = accountWithContacts();
    org.add('Task', runRow(id('00T', 1), { WhatId: id('001', 1) }));

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0 });
    expect(org.has('Task', id('00T', 1))).toBe(false);
  });

  it('lets a person account of the run go with its own contact, however old, unless the contact changed since the run; a business contact older than the run keeps its account', async () => {
    // Person accounts a rewind brought back from the recycle bin: the contact
    // the org made with each is as old as its account.
    const org = new FakeOrg();
    org.relationships.set('Account', ACCOUNT_CHILDREN);
    org.fields.set('Account', ['Id', 'Name', 'IsPersonAccount']);
    org.add(
      'Account',
      runRow(id('001', 1), { IsPersonAccount: true }),
      runRow(id('001', 2), { IsPersonAccount: true }),
      runRow(id('001', 3), { IsPersonAccount: false }),
    );
    org.add(
      'Contact',
      {
        Id: id('003', 1),
        AccountId: id('001', 1),
        IsPersonAccount: true,
        CreatedDate: BEFORE_RUN,
        LastModifiedDate: DURING_RUN,
      },
      {
        Id: id('003', 2),
        AccountId: id('001', 2),
        IsPersonAccount: true,
        CreatedDate: BEFORE_RUN,
        LastModifiedDate: AFTER_RUN,
      },
      {
        Id: id('003', 3),
        AccountId: id('001', 3),
        IsPersonAccount: false,
        CreatedDate: BEFORE_RUN,
        LastModifiedDate: BEFORE_RUN,
      },
    );

    const outcome = await removeRunRecords(
      org,
      [{ objectApiName: 'Account', ids: [id('001', 1), id('001', 2), id('001', 3)] }],
      options(),
    );

    // The person's contact is their account itself: changed since the run, so
    // was the account. The business contact is a record that holds its own.
    expect(outcome.objects[0]).toMatchObject({
      deleted: 1,
      keptChanged: 1,
      keptDependents: 1,
      heldBy: ['Contact'],
    });
    expect(org.has('Account', id('001', 1))).toBe(false);
    expect(org.has('Contact', id('003', 1))).toBe(false);
    expect(org.has('Account', id('001', 2))).toBe(true);
    expect(org.has('Account', id('001', 3))).toBe(true);
  });

  it.each([
    ['an earlier removal of the run', 'told'],
    ['a rewind that gave records of the run back', 'org'],
  ])(
    'lets a person account go whose contact %s had the org date anew, and keeps the one someone changed',
    async (_, saidBy) => {
      // Deleting the records under a person account recalculates it, and dates
      // its contact, the other half of it, by the user the removal ran as.
      const [earlier, now] = ['2026-09-21T08:00', '2026-09-21T09:00'];
      const contact = (n: number, by: string, at: string) => ({
        Id: id('003', n),
        AccountId: id('001', n),
        IsPersonAccount: true,
        CreatedDate: DURING_RUN,
        LastModifiedDate: `${at}:30.000+0000`,
        CreatedById: USER,
        LastModifiedById: by,
      });
      const org = new FakeOrg();
      org.relationships.set('Account', ACCOUNT_CHILDREN);
      org.fields.set('Account', ['Id', 'Name', 'IsPersonAccount']);
      for (const n of [1, 2, 3])
        org.add('Account', runRow(id('001', n), { IsPersonAccount: true }));
      org.add(
        'Contact',
        contact(1, USER, earlier),
        contact(2, COLLEAGUE, earlier),
        // The run's user too, once that removal was over.
        contact(3, USER, now),
      );
      const spans = [{ first: `${earlier}:00.000Z`, last: `${earlier}:59.000Z`, userId: USER }];

      const outcome = await removeRunRecords(
        saidBy === 'org' ? Object.assign(org, { givenBackSpans: async () => spans }) : org,
        [{ objectApiName: 'Account', ids: [1, 2, 3].map((n) => id('001', n)) }],
        options(saidBy === 'told' ? { removalSpans: spans } : {}),
      );

      expect(outcome.objects[0]).toMatchObject({
        deleted: 1,
        keptChanged: 2,
        keptDependents: 0,
        heldBy: [],
      });
      expect(org.has('Account', id('001', 1))).toBe(false);
      expect(org.has('Contact', id('003', 1))).toBe(false);
      expect(org.has('Account', id('001', 2))).toBe(true);
      expect(org.has('Account', id('001', 3))).toBe(true);
    },
  );

  it('lets a person account go whose contact a reload deactivated, dated with it, and keeps the one changed later than the date it left', async () => {
    const left = '2026-09-21T08:00:30.000+0000';
    const org = new FakeOrg();
    org.relationships.set('Account', ACCOUNT_CHILDREN);
    org.fields.set('Account', ['Id', 'Name', 'IsPersonAccount']);
    for (const [n, changed] of [
      [1, left],
      [2, '2026-09-21T09:00:30.000+0000'],
    ] as const) {
      const both = { IsPersonAccount: true, LastModifiedById: USER };
      org.add('Account', runRow(id('001', n), { ...both, LastModifiedDate: left }));
      org.add(
        'Contact',
        runRow(id('003', n), { ...both, AccountId: id('001', n), LastModifiedDate: changed }),
      );
    }

    const outcome = await removeRunRecords(
      org,
      [{ objectApiName: 'Account', ids: [id('001', 1), id('001', 2)] }],
      options({ removalStamps: { [id('001', 1)]: left, [id('001', 2)]: left } }),
    );

    expect(outcome.objects[0]).toMatchObject({ deleted: 1, keptChanged: 1, keptDependents: 0 });
    expect(org.has('Account', id('001', 1))).toBe(false);
    expect(org.has('Contact', id('003', 2))).toBe(true);
  });

  it('keeps what a removal was told someone changed, and takes it again once a later one was asked to give it back', async () => {
    const [theirs, givenBack] = [id('001', 1), id('001', 2)];
    const later = '2026-09-21T10:00:30.000+0000';
    const org = new FakeOrg();
    const during = '2026-09-21T08:00:20.000+0000';
    org.add('Account', runRow(theirs, { LastModifiedDate: during, LastModifiedById: USER }));
    org.add('Account', runRow(givenBack, { LastModifiedDate: later, LastModifiedById: USER }));

    const outcome = await removeRunRecords(
      org,
      [{ objectApiName: 'Account', ids: [theirs, givenBack] }],
      options({
        // Stamped by the removal's last calls, after the one it told them of.
        removalStamps: { [theirs]: during, [givenBack]: later },
        removalSpans: [
          {
            first: '2026-09-21T08:00:00.000Z',
            last: '2026-09-21T08:01:00.000Z',
            userId: USER,
            changedAsItWrote: [theirs, givenBack],
          },
        ],
      }),
    );

    expect(outcome.objects[0]).toMatchObject({ deleted: 1, keptChanged: 1 });
    expect(org.has('Account', theirs)).toBe(true);
    expect(org.has('Account', givenBack)).toBe(false);
  });

  it.each([
    ['as its account was, by a later run', AFTER_RUN, 1, 0],
    ['after its account', '2026-09-20T12:00:00.000+0000', 0, 1],
  ])(
    'judges the contact of a person account changed since %s, by what that account says, and says the same before it goes',
    async (_, contactAt, deleted, keptChanged) => {
      const org = new FakeOrg();
      org.relationships.set('Account', ACCOUNT_CHILDREN);
      org.fields.set('Account', ['Id', 'Name', 'IsPersonAccount']);
      // Read by the date it had before the later run, as what keeps those dates has it read.
      org.add('Account', runRow(id('001', 1), { IsPersonAccount: true }));
      org.add('Contact', {
        Id: id('003', 1),
        AccountId: id('001', 1),
        Account: { LastModifiedDate: AFTER_RUN },
        IsPersonAccount: true,
        CreatedDate: DURING_RUN,
        LastModifiedDate: contactAt,
      });
      const plan = [{ objectApiName: 'Account', ids: [id('001', 1)] }];

      const { preview } = await removeRunRecords(org, plan, {
        ...options(),
        previewOnly: true,
        previewHeld: true,
      });
      expect(preview?.objects[0]).toMatchObject({
        toDelete: deleted,
        changedSince: keptChanged,
        keptChanged,
      });
      expect(preview?.objects[0]).not.toHaveProperty('keptDependents');
      const outcome = await removeRunRecords(org, plan, options());
      expect(outcome.objects[0]).toMatchObject({ deleted, keptChanged, keptDependents: 0 });
      expect(org.has('Contact', id('003', 1))).toBe(deleted === 0);
    },
  );

  it('judges that contact by its own date where its read is refused the date of its account', async () => {
    const org = new FakeOrg();
    org.relationships.set('Account', ACCOUNT_CHILDREN);
    org.fields.set('Account', ['Id', 'Name', 'IsPersonAccount']);
    org.failingQueries.push(/Account\.LastModifiedDate/);
    org.add('Account', runRow(id('001', 1), { IsPersonAccount: true }));
    const [mine, plan] = [
      { Id: id('003', 1), AccountId: id('001', 1), IsPersonAccount: true },
      [{ objectApiName: 'Account', ids: [id('001', 1)] }],
    ];
    org.add('Contact', { ...mine, CreatedDate: BEFORE_RUN, LastModifiedDate: AFTER_RUN });

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[0]).toMatchObject({ deleted: 0, keptChanged: 1, unchecked: [] });
  });

  it('asks no person flag of the contacts of an org without person accounts', async () => {
    const org = new FakeOrg();
    org.relationships.set('Account', ACCOUNT_CHILDREN);
    // The org refuses a column it does not have: a contact has no person flag here.
    org.columns.set('Contact', [
      'Id',
      'AccountId',
      'CreatedDate',
      'LastModifiedDate',
      'CreatedById',
      'LastModifiedById',
    ]);
    org.add('Account', runRow(id('001', 1)));
    org.add('Contact', {
      Id: id('003', 1),
      AccountId: id('001', 1),
      CreatedDate: BEFORE_RUN,
      LastModifiedDate: BEFORE_RUN,
    });

    const outcome = await removeRunRecords(
      org,
      [{ objectApiName: 'Account', ids: [id('001', 1)] }],
      options(),
    );

    expect(outcome.objects[0]).toMatchObject({ deleted: 0, keptDependents: 1, unchecked: [] });
    expect(org.queries.filter((soql) => soql.includes('IsPersonAccount'))).toEqual([]);
  });

  it('reads only the relationships the org deletes along, to objects a person works with', async () => {
    const { org, plan } = accountWithContacts();
    org.relationships.set('Account', [
      ...ACCOUNT_CHILDREN,
      { childSObject: 'AccountShare', field: 'AccountId', cascadeDelete: true },
    ]);
    org.notWorked.add('AccountShare');

    await removeRunRecords(org, plan, options());

    const read = org.queries.map((q) => /FROM (\w+) WHERE (\w+)/.exec(q)?.slice(1).join('.'));
    expect(read).toContain('Task.WhatId');
    expect(read).not.toContain('Case.AccountId');
    expect(read).not.toContain('AccountShare.AccountId');
  });

  it('names a relationship the org does not let be read as not checked, and removes all the same', async () => {
    // A member of a sales engagement list can only be read by its list, never
    // by the record it points at: holding every account for it would leave
    // every run's accounts behind.
    const { org, plan } = accountWithContacts();
    org.failingQueries.push(/FROM Task WHERE/);

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[1]).toMatchObject({
      deleted: 1,
      keptDependents: 0,
      unchecked: ['Task'],
    });
    // Asked with each set of dates in turn, down to none.
    expect(org.queries.filter((q) => q.includes('FROM Task WHERE'))).toHaveLength(4);
  });

  it('keeps the records whose relationship the network cut the read of: what hangs from them is not known', async () => {
    const { org, plan } = accountWithContacts();
    const query = org.query.bind(org);
    const asked: string[] = [];
    org.query = async (soql) => {
      if (soql.includes('FROM Task WHERE')) {
        asked.push(soql);
        throw new Error('request to https://org.invalid/ failed, reason: socket hang up');
      }
      return query(soql);
    };

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[1]).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldUnread: 1,
      unchecked: [],
      reasons: [expect.stringMatching(/^Kept: the org did not give all the Task records/)],
    });
    expect(org.has('Account', id('001', 1))).toBe(true);
    // Asked once more after the rest, as it was: the network lost, fewer
    // columns would tell nothing.
    expect(asked).toHaveLength(2);
    expect(new Set(asked).size).toBe(1);
  });

  it('reads a relationship without the usual dates by its system stamp', async () => {
    // A file's link to a record keeps no CreatedDate and no LastModifiedDate.
    const { org, plan } = accountWithContacts();
    org.relationships.set('Account', [
      ...ACCOUNT_CHILDREN,
      { childSObject: 'ContentDocumentLink', field: 'LinkedEntityId', cascadeDelete: true },
    ]);
    org.columns.set('ContentDocumentLink', [
      'Id',
      'ContentDocumentId',
      'LinkedEntityId',
      'SystemModstamp',
    ]);
    org.add('ContentDocumentLink', {
      Id: id('06A', 1),
      LinkedEntityId: id('001', 1),
      SystemModstamp: AFTER_RUN,
    });

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[1]).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['ContentDocumentLink'],
      unchecked: [],
    });
  });

  it('lets a link stamped while the run went go with its record', async () => {
    const { org, plan } = accountWithContacts();
    org.relationships.set('Account', [
      { childSObject: 'ContentDocumentLink', field: 'LinkedEntityId', cascadeDelete: true },
    ]);
    org.columns.set('ContentDocumentLink', [
      'Id',
      'ContentDocumentId',
      'LinkedEntityId',
      'SystemModstamp',
    ]);
    org.add('ContentDocumentLink', {
      Id: id('06A', 1),
      LinkedEntityId: id('001', 1),
      SystemModstamp: DURING_RUN,
    });

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0 });
  });

  it('takes a dependent read without any date as one that stays', async () => {
    const { org, plan } = accountWithContacts();
    org.relationships.set('Account', [
      { childSObject: 'Undated__c', field: 'Account__c', cascadeDelete: true },
    ]);
    org.columns.set('Undated__c', ['Id', 'Account__c']);
    org.add('Undated__c', { Id: id('a00', 1), Account__c: id('001', 1) });

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[1]).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Undated__c'],
    });
  });

  it('keeps every record of an object it cannot describe, with the reason', async () => {
    const { org, plan } = accountWithContacts();
    org.describe = async () => {
      throw new Error('INVALID_TYPE: sObject type is not supported');
    };

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[0]).toMatchObject({
      deleted: 0,
      keptDependents: 2,
      heldBy: [],
      heldUnread: 2,
      reasons: ['INVALID_TYPE: sObject type is not supported'],
    });
  });

  it('reports what the org refused, per object with its reason, and goes on', async () => {
    const org = new FakeOrg();
    org.add('Case', runRow(id('500', 1)), runRow(id('500', 2)));
    org.add('Account', runRow(id('001', 1)));
    const reason = 'Your attempt to delete this case could not be completed.';
    org.refusals.set(id('500', 1), { statusCode: 'DELETE_FAILED', message: reason });

    const outcome = await removeRunRecords(
      org,
      [
        { objectApiName: 'Case', ids: [id('500', 2), id('500', 1)] },
        { objectApiName: 'Account', ids: [id('001', 1)] },
      ],
      options(),
    );

    expect(outcome.objects[0]).toMatchObject({
      deleted: 1,
      refused: 1,
      reasons: [
        'Refused at first, sent again once the rest had gone: 1 refused again.',
        `DELETE_FAILED: ${reason}`,
      ],
    });
    expect(outcome.objects[1]).toMatchObject({ deleted: 1 });
  });

  it('refuses a whole object it cannot read, and goes on with the next', async () => {
    const { org, plan } = accountWithContacts();
    org.failingQueries.push(
      /^SELECT Id, (CreatedDate, )?(LastModifiedDate|SystemModstamp) FROM Contact /,
    );
    org.add('Opportunity', runRow(id('006', 1)));

    const outcome = await removeRunRecords(
      org,
      [plan[0], { objectApiName: 'Opportunity', ids: [id('006', 1)] }],
      options(),
    );

    expect(outcome.objects[0]).toMatchObject({
      planned: 2,
      deleted: 0,
      refused: 2,
      reasons: ['INVALID_FIELD: No such column on entity'],
    });
    expect(outcome.objects[1]).toMatchObject({ deleted: 1 });
  });

  it('stops before its next delete once cancelled, saying what it did by then', async () => {
    const org = new FakeOrg();
    const contacts = Array.from({ length: 250 }, (_, i) => id('003', i + 1));
    org.add('Contact', ...contacts.map((c) => runRow(c)));
    org.add('Account', runRow(id('001', 1)));
    const stop = new AbortController();

    const outcome = await removeRunRecords(
      org,
      [
        { objectApiName: 'Contact', ids: contacts },
        { objectApiName: 'Account', ids: [id('001', 1)] },
      ],
      options({
        signal: stop.signal,
        onProgress: (settled) => {
          if (settled >= 200) stop.abort();
        },
      }),
    );

    expect(outcome.cancelled).toBe(true);
    expect(org.deletes.map((d) => d.ids.length)).toEqual([200]);
    // What the stop kept it from reaching is named, the account it never got to too.
    expect(outcome.objects).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', deleted: 200, notReached: 50 }),
      expect.objectContaining({ objectApiName: 'Account', planned: 1, deleted: 0, notReached: 1 }),
    ]);
  });

  it.each([
    ['took every record: it is a removal done', [], false],
    ['left one the org refused, its second try not made: it is one stopped', [id('003', 2)], true],
  ])('stopped as its last delete was under way, %s', async (_what, refused, cancelled) => {
    const org = new FakeOrg();
    const contacts = [id('003', 1), id('003', 2)];
    org.add('Contact', ...contacts.map((c) => runRow(c)));
    for (const contact of refused) {
      org.refusals.set(contact, { statusCode: 'DELETE_FAILED', message: 'Not today.' });
    }
    const stop = new AbortController();
    org.onDelete = () => stop.abort();

    const outcome = await removeRunRecords(
      org,
      [{ objectApiName: 'Contact', ids: contacts }],
      options({ signal: stop.signal }),
    );

    expect(outcome.cancelled).toBe(cancelled);
    expect(removalStatus(outcome.objects, outcome.cancelled)).toBe(
      cancelled ? 'cancelled' : 'success',
    );
    expect(outcome.objects).toEqual([
      expect.objectContaining({ deleted: 2 - refused.length, refused: refused.length }),
    ]);
  });

  describe('a clone whose root the run wrote first', () => {
    const ACCOUNT = id('001', 1);
    const BOOK = id('01s', 1);
    const OPPORTUNITY = id('006', 1);

    /**
     * What a clone of a closed-won opportunity leaves: the opportunity, its
     * account, its contact and its price book. The run wrote the opportunity
     * first and its parents after, so reversed, the plan names it last. The
     * org refuses an account while a closed-won opportunity hangs from it,
     * and a price book while an opportunity is priced from it.
     */
    function closedWonClone(): { org: FakeOrg; plan: ForgeRunObjectRecords[] } {
      const org = new FakeOrg();
      org.add('Account', runRow(ACCOUNT));
      org.add('Pricebook2', runRow(BOOK));
      org.add('Contact', runRow(id('003', 1), { AccountId: ACCOUNT }));
      org.add(
        'Opportunity',
        runRow(OPPORTUNITY, { AccountId: ACCOUNT, Pricebook2Id: BOOK, StageName: 'Closed Won' }),
      );
      org.relationships.set('Account', [
        { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
        { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
      ]);
      org.relationships.set('Pricebook2', [
        { childSObject: 'Opportunity', field: 'Pricebook2Id', cascadeDelete: false },
      ]);
      org.refuse = (object, row) => {
        const opportunities = org.rows.get('Opportunity') ?? [];
        if (object === 'Account' && opportunities.some((o) => o.AccountId === row.Id)) {
          return {
            statusCode: 'DELETE_FAILED',
            message: 'some opportunities of this account were closed won',
          };
        }
        if (object === 'Pricebook2' && opportunities.some((o) => o.Pricebook2Id === row.Id)) {
          return {
            statusCode: 'DELETE_FAILED',
            message: 'this price book is associated with the following opportunities',
          };
        }
        return undefined;
      };
      const plan = [
        { objectApiName: 'Contact', ids: [id('003', 1)] },
        { objectApiName: 'Pricebook2', ids: [BOOK] },
        { objectApiName: 'Account', ids: [ACCOUNT] },
        { objectApiName: 'Opportunity', ids: [OPPORTUNITY] },
      ];
      return { org, plan };
    }

    it('removes the root before the account and the price book it points at, in one pass', async () => {
      const { org, plan } = closedWonClone();

      const outcome = await removeRunRecords(org, plan, options());

      expect(outcome.objects.map((o) => [o.objectApiName, o.deleted, o.refused])).toEqual([
        ['Contact', 1, 0],
        ['Opportunity', 1, 0],
        ['Pricebook2', 1, 0],
        ['Account', 1, 0],
      ]);
      expect([...org.rows.values()].flat()).toEqual([]);
      // Each record asked for once: nothing was refused on the way.
      expect(org.deletes.map((d) => d.object)).toEqual([
        'Contact',
        'Opportunity',
        'Pricebook2',
        'Account',
      ]);
    });

    it('tries a record refused for what hung from it again once the rest is gone', async () => {
      // An org that cannot say which objects point at the account: the plan's
      // order stands, and the account's turn comes before the opportunity's.
      const { org, plan } = closedWonClone();
      org.relationships.delete('Account');
      org.relationships.delete('Pricebook2');

      const outcome = await removeRunRecords(org, plan, options());

      expect(outcome.objects.map((o) => [o.objectApiName, o.deleted, o.refused])).toEqual([
        ['Contact', 1, 0],
        ['Pricebook2', 1, 0],
        ['Account', 1, 0],
        ['Opportunity', 1, 0],
      ]);
      expect(outcome.objects.flatMap((o) => [o.objectApiName, ...o.reasons])).toEqual([
        'Contact',
        'Pricebook2',
        'Refused at first, sent again once the rest had gone: 1 deleted.',
        'Account',
        'Refused at first, sent again once the rest had gone: 1 deleted.',
        'Opportunity',
      ]);
      expect([...org.rows.values()].flat()).toEqual([]);
    });

    it('does not read the stamp its own refused delete left as a change made since the run', async () => {
      const { org, plan } = closedWonClone();
      org.relationships.delete('Account');
      org.relationships.delete('Pricebook2');
      const refuse = org.refuse;
      org.refuse = (object, row) => {
        const refusal = refuse?.(object, row);
        // A refused delete still leaves the record modified at that moment.
        if (refusal) {
          Object.assign(row, { LastModifiedDate: org.now(), LastModifiedById: USER });
        }
        return refusal;
      };

      const outcome = await removeRunRecords(org, plan, options());

      expect(outcome.objects.map((o) => o.keptChanged)).toEqual([0, 0, 0, 0]);
      expect([...org.rows.values()].flat()).toEqual([]);
    });

    it('stops trying once a round deletes nothing more, and says why', async () => {
      const { org, plan } = closedWonClone();
      // Another opportunity, from before the run, hangs from the account.
      org.add('Opportunity', {
        Id: id('006', 9),
        AccountId: ACCOUNT,
        CreatedDate: BEFORE_RUN,
        LastModifiedDate: BEFORE_RUN,
      });
      org.relationships.set('Account', []);

      const outcome = await removeRunRecords(org, plan, options());

      expect(outcome.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
        deleted: 0,
        refused: 1,
        reasons: [
          'Refused at first, sent again once the rest had gone: 1 refused again.',
          'DELETE_FAILED: some opportunities of this account were closed won',
        ],
      });
      expect(org.deletes.filter((d) => d.object === 'Account')).toHaveLength(2);
    });
  });

  describe('a second try, once the rest of the plan has gone', () => {
    const CLASSIFICATION = id('11B', 1);
    const BOOK = id('01s', 1);
    const STANDARD_BOOK = id('01s', 9);
    const MODEL = id('0jP', 1);
    const PRODUCTS = [id('01t', 1), id('01t', 2)];
    const OPTIONS = [id('0iO', 1), id('0iO', 2)];
    const CUSTOM = [id('01u', 1), id('01u', 2)];
    const STANDARD = [id('01u', 3), id('01u', 4)];
    /**
     * The reverse of a run that wrote the options after the prices: the
     * options' turn comes first, as no lookup ties them to the prices.
     */
    const PLAN = [
      { objectApiName: 'ProductSellingModelOption', ids: OPTIONS },
      { objectApiName: 'PricebookEntry', ids: [...CUSTOM, ...STANDARD] },
      { objectApiName: 'Pricebook2', ids: [BOOK] },
      { objectApiName: 'Product2', ids: PRODUCTS },
      { objectApiName: 'ProductClassification', ids: [CLASSIFICATION] },
    ];

    /**
     * A catalog a clone wrote, as a sandbox held it: two products based on a
     * classification, each with a selling model option and an active price in
     * the standard book and in a book of the run's. The org refuses what the
     * sandbox refused: an option an active price is sold under, in its words
     * ("Impossible de retirer l'option de modèle de vente de produit …
     * associée à une entrée au catalogue de prix active"); a standard price
     * while a custom price of its product is left; a classification a product
     * is based on.
     */
    function catalogClone(): FakeOrg {
      const org = new FakeOrg();
      org.add('ProductClassification', runRow(CLASSIFICATION));
      org.add('Pricebook2', runRow(BOOK));
      org.add('Product2', ...PRODUCTS.map((p) => runRow(p, { BasedOnId: CLASSIFICATION })));
      org.add(
        'ProductSellingModelOption',
        ...OPTIONS.map((o, i) =>
          runRow(o, { Product2Id: PRODUCTS[i], ProductSellingModelId: MODEL }),
        ),
      );
      const price = (priceId: string, product: string, standard: boolean): Row =>
        runRow(priceId, {
          Product2Id: product,
          Pricebook2Id: standard ? STANDARD_BOOK : BOOK,
          ProductSellingModelId: MODEL,
          IsActive: true,
          IsStandardPrice: standard,
        });
      org.add(
        'PricebookEntry',
        ...CUSTOM.map((p, i) => price(p, PRODUCTS[i], false)),
        ...STANDARD.map((p, i) => price(p, PRODUCTS[i], true)),
      );
      org.relationships.set('ProductClassification', [
        {
          childSObject: 'Product2',
          field: 'BasedOnId',
          cascadeDelete: false,
          restrictedDelete: true,
        },
      ]);
      org.relationships.set('Product2', [
        {
          childSObject: 'PricebookEntry',
          field: 'Product2Id',
          cascadeDelete: true,
          restrictedDelete: true,
        },
        { childSObject: 'ProductSellingModelOption', field: 'Product2Id', cascadeDelete: true },
      ]);
      org.relationships.set('Pricebook2', [
        { childSObject: 'PricebookEntry', field: 'Pricebook2Id', cascadeDelete: true },
      ]);
      org.refuse = (object, row) => {
        const prices = org.rows.get('PricebookEntry') ?? [];
        const sameProduct = (p: Row): boolean =>
          p.Product2Id === row.Product2Id && p.ProductSellingModelId === row.ProductSellingModelId;
        if (
          object === 'ProductSellingModelOption' &&
          prices.some((p) => p.IsActive && sameProduct(p))
        ) {
          return {
            statusCode: 'UNKNOWN_EXCEPTION',
            message:
              "Impossible de retirer l'option de modèle de vente de produit. Cette combinaison " +
              'de produit et de modèle de vente de produit est associée à une entrée au ' +
              'catalogue de prix active.',
          };
        }
        if (
          object === 'PricebookEntry' &&
          row.IsStandardPrice === true &&
          prices.some((p) => p.IsStandardPrice === false && sameProduct(p))
        ) {
          return { statusCode: 'UNKNOWN_EXCEPTION', message: 'An unexpected error occurred.' };
        }
        if (
          object === 'ProductClassification' &&
          (org.rows.get('Product2') ?? []).some((p) => p.BasedOnId === row.Id)
        ) {
          return { statusCode: 'DELETE_FAILED', message: 'products are based on it' };
        }
        return undefined;
      };
      return org;
    }

    it('sends again what the org refused while a record removed after it stood, and takes the catalog in one removal', async () => {
      // Run for real on a sandbox, the options were refused while their
      // prices stood, the prices went next, and the options stayed, with the
      // products kept for them and the classification kept for the products,
      // until a second removal took them.
      const org = catalogClone();

      const outcome = await removeRunRecords(org, PLAN, options());

      expect(
        outcome.objects.map((o) => [o.objectApiName, o.deleted, o.keptDependents, o.refused]),
      ).toEqual([
        ['ProductSellingModelOption', 2, 0, 0],
        ['PricebookEntry', 4, 0, 0],
        ['Pricebook2', 1, 0, 0],
        ['Product2', 2, 0, 0],
        ['ProductClassification', 1, 0, 0],
      ]);
      expect(outcome.objects[0].reasons).toEqual([
        'Refused at first, sent again once the rest had gone: 2 deleted.',
      ]);
      expect([...org.rows.values()].flat()).toEqual([]);
      // Every option asked for twice, and nothing else more than its own call.
      expect(org.deletes.map((d) => [d.object, d.ids.length])).toEqual([
        ['ProductSellingModelOption', 2],
        ['PricebookEntry', 2],
        ['PricebookEntry', 2],
        ['Pricebook2', 1],
        ['ProductSellingModelOption', 2],
        ['Product2', 2],
        ['ProductClassification', 1],
      ]);
      // The run's line, its audit entry and what is left of it say the same.
      expect(outcome.gone).toEqual(PLAN.flatMap((object) => object.ids));
      const finishedAt = '2026-09-20T12:00:00.000Z';
      const status = removalStatus(outcome.objects, outcome.cancelled);
      expect(status).toBe('success');
      expect(removalMark({ status, objects: outcome.objects, finishedAt }, 10)).toEqual({
        removedAt: finishedAt,
        deleted: 10,
        alreadyGone: 0,
        kept: 0,
        refused: 0,
      });
      expect(removalAuditObjects(outcome.objects).map((o) => [o.objectApiName, o.failed])).toEqual([
        ['ProductSellingModelOption', 0],
        ['PricebookEntry', 0],
        ['Pricebook2', 0],
        ['Product2', 0],
        ['ProductClassification', 0],
      ]);
    });

    it('sends a record the org refuses for another reason than records hanging from it once more, never a third time', async () => {
      // A round that deleted something is followed by another, for what is
      // refused for records hanging from it: a case a flow refuses is not in it.
      const org = new FakeOrg();
      const CASE = id('500', 1);
      const ACCOUNT = id('001', 1);
      const OPPORTUNITY = id('006', 1);
      org.add('Case', runRow(CASE));
      org.add('Account', runRow(ACCOUNT));
      org.add('Opportunity', runRow(OPPORTUNITY, { AccountId: ACCOUNT }));
      let caseTries = 0;
      org.refuse = (object, row) => {
        if (object === 'Case') {
          caseTries++;
          return {
            statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            message: caseTries === 1 ? 'A flow refused it.' : 'A flow refused it again.',
          };
        }
        if (
          object === 'Account' &&
          (org.rows.get('Opportunity') ?? []).some((o) => o.AccountId === row.Id)
        ) {
          return { statusCode: 'DELETE_FAILED', message: 'some opportunities were closed won' };
        }
        return undefined;
      };

      const outcome = await removeRunRecords(
        org,
        [
          { objectApiName: 'Case', ids: [CASE] },
          { objectApiName: 'Account', ids: [ACCOUNT] },
          { objectApiName: 'Opportunity', ids: [OPPORTUNITY] },
        ],
        options(),
      );

      expect(org.deletes.filter((d) => d.object === 'Case')).toHaveLength(2);
      expect(outcome.objects).toEqual([
        expect.objectContaining({
          objectApiName: 'Case',
          deleted: 0,
          refused: 1,
          reasons: [
            'Refused at first, sent again once the rest had gone: 1 refused again.',
            'FIELD_CUSTOM_VALIDATION_EXCEPTION: A flow refused it again.',
          ],
        }),
        expect.objectContaining({ objectApiName: 'Account', deleted: 1, refused: 0 }),
        expect.objectContaining({ objectApiName: 'Opportunity', deleted: 1 }),
      ]);
    });

    it('counts a record its second try finds deleted as already gone, not refused', async () => {
      // The org answers ENTITY_IS_DELETED for a record deleted since: here a
      // contact the org deleted with its account through a relationship the
      // removal does not read.
      const org = new FakeOrg();
      const CONTACT = id('003', 1);
      const ACCOUNT = id('001', 1);
      org.add('Contact', runRow(CONTACT, { AccountId: ACCOUNT }));
      org.add('Account', runRow(ACCOUNT));
      org.refusals.set(CONTACT, {
        statusCode: 'UNKNOWN_EXCEPTION',
        message: 'An unexpected error occurred.',
      });
      org.onDelete = (object, row) => {
        if (object !== 'Account') return;
        org.refusals.delete(CONTACT);
        org.rows.set(
          'Contact',
          (org.rows.get('Contact') ?? []).filter((c) => c.AccountId !== row.Id),
        );
      };

      const outcome = await removeRunRecords(
        org,
        [
          { objectApiName: 'Contact', ids: [CONTACT] },
          { objectApiName: 'Account', ids: [ACCOUNT] },
        ],
        options(),
      );

      expect(org.deletes.filter((d) => d.object === 'Contact')).toHaveLength(2);
      expect(outcome.objects[0]).toMatchObject({
        deleted: 0,
        alreadyGone: 1,
        refused: 0,
        reasons: ['Refused at first, sent again once the rest had gone: 1 already gone.'],
      });
      expect(outcome.gone).toEqual([CONTACT, ACCOUNT]);
    });

    it('never sends, nor takes for gone, a record of an object it could not read', async () => {
      // Unread when the removal began, the contacts are counted refused with
      // why. Read back by their ids alone once the rest had gone, a query that
      // missed them — out of the session's sight — counted them already gone.
      const org = new FakeOrg();
      const contacts = [id('003', 1), id('003', 2)];
      org.failingQueries.push(
        /^SELECT Id, (CreatedDate, )?(LastModifiedDate|SystemModstamp) FROM Contact /,
      );
      org.add('Account', runRow(id('001', 1)));

      const outcome = await removeRunRecords(
        org,
        [
          { objectApiName: 'Contact', ids: contacts },
          { objectApiName: 'Account', ids: [id('001', 1)] },
        ],
        options(),
      );

      expect(outcome.objects[0]).toMatchObject({
        objectApiName: 'Contact',
        alreadyGone: 0,
        refused: 2,
        reasons: ['INVALID_FIELD: No such column on entity'],
      });
      expect(org.deletes.filter((d) => d.object === 'Contact')).toEqual([]);
      expect(outcome.gone).toEqual([id('001', 1)]);
    });

    it('says a refused record it could not read back was not checked, and leaves it refused', async () => {
      const org = new FakeOrg();
      const CASE = id('500', 1);
      org.add('Case', runRow(CASE));
      org.refusals.set(CASE, { statusCode: 'DELETE_FAILED', message: 'A flow refused it.' });
      org.failingQueries.push(/^SELECT Id FROM Case WHERE/);

      const outcome = await removeRunRecords(
        org,
        [{ objectApiName: 'Case', ids: [CASE] }],
        options(),
      );

      expect(outcome.objects[0]).toMatchObject({
        refused: 1,
        alreadyGone: 0,
        reasons: [
          'Not checked: 1 refused record(s) could not be read back once the rest had gone, to ' +
            'tell whether deleting a parent after them deleted them too — INVALID_FIELD: No such ' +
            'column on entity',
          'Refused at first, sent again once the rest had gone: 1 refused again.',
          'DELETE_FAILED: A flow refused it.',
        ],
      });
      expect(outcome.gone).toEqual([]);
    });
  });

  describe('what a clone with its orders and prices leaves', () => {
    it('reads an object that keeps no modified date by its system stamp', async () => {
      // An email message's relations keep a CreatedDate and a SystemModstamp,
      // and no LastModifiedDate: read by it, the object was refused whole.
      const org = new FakeOrg();
      org.columns.set('EmailMessageRelation', ['Id', 'SystemModstamp', 'CreatedDate']);
      org.add('EmailMessageRelation', {
        Id: id('0ER', 1),
        CreatedDate: DURING_RUN,
        SystemModstamp: DURING_RUN,
      });

      const outcome = await removeRunRecords(
        org,
        [{ objectApiName: 'EmailMessageRelation', ids: [id('0ER', 1)] }],
        options(),
      );

      expect(outcome.objects[0]).toMatchObject({ deleted: 1, refused: 0, reasons: [] });
    });

    it('lets go of what the org records about the removal while it runs', async () => {
      // Deleting an opportunity's line items changes its amount, and feed
      // tracking records the change on the opportunity: a feed item created
      // after the run, which held the opportunity as something added since.
      const org = new FakeOrg();
      const opportunity = id('006', 1);
      org.relationships.set('Opportunity', [
        { childSObject: 'OpportunityLineItem', field: 'OpportunityId', cascadeDelete: true },
        { childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true },
      ]);
      org.add('Opportunity', runRow(opportunity));
      org.add('OpportunityLineItem', runRow(id('00k', 1), { OpportunityId: opportunity }));
      org.onDelete = (object) => {
        if (object !== 'OpportunityLineItem') return;
        const now = new Date().toISOString();
        org.add('FeedItem', {
          Id: id('0D5', 1),
          ParentId: opportunity,
          CreatedDate: now,
          LastModifiedDate: now,
          CreatedById: USER,
        });
      };

      const outcome = await removeRunRecords(
        org,
        [
          { objectApiName: 'OpportunityLineItem', ids: [id('00k', 1)] },
          { objectApiName: 'Opportunity', ids: [opportunity] },
        ],
        options(),
      );

      expect(outcome.objects.map((o) => [o.objectApiName, o.deleted, o.keptDependents])).toEqual([
        ['OpportunityLineItem', 1, 0],
        ['Opportunity', 1, 0],
      ]);
      expect(org.has('Opportunity', opportunity)).toBe(false);
    });

    it('deletes the custom prices of a run before its standard ones, in calls of their own', async () => {
      // Asked for both in one call, the org refuses a standard price while a
      // custom price of its product is still there — UNKNOWN_EXCEPTION.
      const org = new FakeOrg();
      const standard = [1, 2].map((n) => id('01u', n));
      const custom = [3, 4].map((n) => id('01u', n));
      org.add(
        'PricebookEntry',
        ...standard.map((price, n) =>
          runRow(price, { Product2Id: `product${n}`, IsStandardPrice: true }),
        ),
        ...custom.map((price, n) =>
          runRow(price, { Product2Id: `product${n}`, IsStandardPrice: false }),
        ),
      );
      const call: string[] = [];
      org.refuse = (object, row) => {
        if (object !== 'PricebookEntry' || row.IsStandardPrice !== true) return undefined;
        const customLeft = (org.rows.get('PricebookEntry') ?? []).some(
          (price) =>
            price.IsStandardPrice === false &&
            price.Product2Id === row.Product2Id &&
            !call.includes(price.Id),
        );
        return customLeft
          ? { statusCode: 'UNKNOWN_EXCEPTION', message: 'An unexpected error occurred.' }
          : undefined;
      };
      const destroy = org.destroy.bind(org);
      org.destroy = async (object, ids) => {
        call.length = 0;
        return destroy(object, ids);
      };

      // Written standard first, so the plan names the custom ones first.
      const outcome = await removeRunRecords(
        org,
        [{ objectApiName: 'PricebookEntry', ids: [...custom, ...standard] }],
        options(),
      );

      expect(outcome.objects[0]).toMatchObject({ deleted: 4, refused: 0 });
      expect(org.deletes.map((d) => d.ids)).toEqual([custom, standard]);
    });

    it('returns an activated order to a draft before deleting its items and itself', async () => {
      // An activated order keeps its products and itself from being deleted.
      const org = new FakeOrg();
      const order = id('801', 1);
      org.add('OrderStatus', { Id: 'status-open', ApiName: 'Open', StatusCode: 'Draft' });
      org.add('OrderStatus', { Id: 'status-live', ApiName: 'Live', StatusCode: 'Activated' });
      org.add('Order', runRow(order, { Status: 'Live' }));
      org.add('OrderItem', runRow(id('802', 1), { OrderId: order }));
      org.relationships.set('Order', [
        { childSObject: 'OrderItem', field: 'OrderId', cascadeDelete: true },
      ]);
      org.refuse = (object, row) => {
        const orderOf =
          object === 'Order'
            ? row
            : (org.rows.get('Order') ?? []).find((o) => o.Id === row.OrderId);
        return orderOf?.Status === 'Live'
          ? { statusCode: 'FIELD_INTEGRITY_EXCEPTION', message: 'unable to modify activated order' }
          : undefined;
      };

      const outcome = await removeRunRecords(
        org,
        [
          { objectApiName: 'OrderItem', ids: [id('802', 1)] },
          { objectApiName: 'Order', ids: [order] },
        ],
        options(),
      );

      expect(org.updates).toEqual([{ object: 'Order', records: [{ Id: order, Status: 'Open' }] }]);
      expect(outcome.objects.map((o) => [o.objectApiName, o.deleted, o.refused])).toEqual([
        ['OrderItem', 1, 0],
        ['Order', 1, 0],
      ]);
    });

    it('counts as gone, not refused, the relations an email message took along', async () => {
      // The org deletes an email message's relations only with their message.
      const org = new FakeOrg();
      const message = id('02s', 1);
      const relations = [1, 2, 3].map((n) => id('0ER', n));
      org.relationships.set('EmailMessage', [
        { childSObject: 'EmailMessageRelation', field: 'EmailMessageId', cascadeDelete: true },
      ]);
      org.notWorked.add('EmailMessageRelation');
      org.add('EmailMessage', runRow(message));
      org.add(
        'EmailMessageRelation',
        ...relations.map((relation) => runRow(relation, { EmailMessageId: message })),
      );
      org.refuse = (object) =>
        object === 'EmailMessageRelation'
          ? {
              statusCode: 'INSUFFICIENT_ACCESS_OR_READONLY',
              message: 'can be updated only in a draft state',
            }
          : undefined;

      const outcome = await removeRunRecords(
        org,
        [
          { objectApiName: 'EmailMessageRelation', ids: relations },
          { objectApiName: 'EmailMessage', ids: [message] },
        ],
        options(),
      );

      // Sent again once their message has gone, the org answers they are gone.
      expect(outcome.objects).toEqual([
        expect.objectContaining({
          objectApiName: 'EmailMessageRelation',
          deleted: 0,
          alreadyGone: 3,
          refused: 0,
          reasons: ['Refused at first, sent again once the rest had gone: 3 already gone.'],
        }),
        expect.objectContaining({ objectApiName: 'EmailMessage', deleted: 1 }),
      ]);
    });

    it('leaves an activated order it keeps as it was', async () => {
      const org = new FakeOrg();
      const order = id('801', 1);
      org.add('OrderStatus', { Id: 'status-open', ApiName: 'Open', StatusCode: 'Draft' });
      org.add('OrderStatus', { Id: 'status-live', ApiName: 'Live', StatusCode: 'Activated' });
      org.add('Order', { ...runRow(order, { Status: 'Live' }), LastModifiedDate: AFTER_RUN });

      const outcome = await removeRunRecords(
        org,
        [{ objectApiName: 'Order', ids: [order] }],
        options(),
      );

      expect(org.updates).toEqual([]);
      expect(outcome.objects[0]).toMatchObject({ keptChanged: 1, deleted: 0 });
    });
  });

  describe('an activated order the removal sets to Draft, then leaves in the org', () => {
    const ORDER = id('801', 1);
    const ITEM = id('802', 1);
    const PLAN = [
      { objectApiName: 'OrderItem', ids: [ITEM] },
      { objectApiName: 'Order', ids: [ORDER] },
    ];

    /**
     * An activated order and its item, as a clone writes them back: the org
     * refuses to delete either while the order is activated.
     */
    function activatedOrder(): FakeOrg {
      const org = new FakeOrg();
      org.add('OrderStatus', { Id: 'status-open', ApiName: 'Open', StatusCode: 'Draft' });
      org.add('OrderStatus', { Id: 'status-live', ApiName: 'Live', StatusCode: 'Activated' });
      org.add('Order', runRow(ORDER, { Status: 'Live' }));
      org.add('OrderItem', runRow(ITEM, { OrderId: ORDER }));
      org.relationships.set('Order', [
        { childSObject: 'OrderItem', field: 'OrderId', cascadeDelete: true },
      ]);
      org.refuse = (object, row) => {
        const orderOf =
          object === 'Order'
            ? row
            : (org.rows.get('Order') ?? []).find((o) => o.Id === row.OrderId);
        return orderOf?.Status === 'Live'
          ? { statusCode: 'FIELD_INTEGRITY_EXCEPTION', message: 'unable to modify activated order' }
          : undefined;
      };
      return org;
    }

    const statusOf = (org: FakeOrg): unknown =>
      (org.rows.get('Order') ?? []).find((o) => o.Id === ORDER)?.Status;
    const REFUSED = {
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message: 'A validation rule refused it.',
    };

    it('gives an order its status back when the org refuses one of its items, which holds it', async () => {
      // Set to Draft before any delete, the order was then held by the item
      // the org refused, and stayed in the org deactivated without a word.
      const org = activatedOrder();
      org.refusals.set(ITEM, REFUSED);

      const outcome = await removeRunRecords(org, PLAN, options());

      expect(outcome.objects).toEqual([
        expect.objectContaining({ objectApiName: 'OrderItem', deleted: 0, refused: 1 }),
        expect.objectContaining({
          objectApiName: 'Order',
          deleted: 0,
          keptDependents: 1,
          heldBy: ['OrderItem'],
          reasons: ['Status set to Open for the delete, then back to Live.'],
        }),
      ]);
      expect(statusOf(org)).toBe('Live');
    });

    it('holds the status given back to the read right before it', async () => {
      const org = activatedOrder();
      org.refusals.set(ITEM, REFUSED);
      const update = vi.spyOn(org, 'update');

      await removeRunRecords(org, PLAN, options());

      expect(update.mock.calls).toEqual([
        ['Order', [{ Id: ORDER, Status: 'Open' }], undefined],
        ['Order', [{ Id: ORDER, Status: 'Live' }], { unmodifiedSince: expect.any(Number) }],
      ]);
    });

    it('gives an order the org refuses to delete its status back', async () => {
      const org = activatedOrder();
      org.refusals.set(ORDER, REFUSED);

      const outcome = await removeRunRecords(org, PLAN, options());

      expect(outcome.objects).toEqual([
        expect.objectContaining({ objectApiName: 'OrderItem', deleted: 1 }),
        expect.objectContaining({
          objectApiName: 'Order',
          refused: 1,
          reasons: [
            'Status set to Open for the delete, then back to Live.',
            'Refused at first, sent again once the rest had gone: 1 refused again.',
            'FIELD_CUSTOM_VALIDATION_EXCEPTION: A validation rule refused it.',
          ],
        }),
      ]);
      expect(statusOf(org)).toBe('Live');
    });

    it('says why an order the org would not set to Draft stays activated, which its refusal never does', async () => {
      const org = activatedOrder();
      org.refuseUpdate = (_object, record) => (record.Status === 'Open' ? REFUSED : undefined);

      const outcome = await removeRunRecords(org, PLAN, options());

      const order = outcome.objects.find((object) => object.objectApiName === 'Order');
      expect(order).toMatchObject({ deleted: 0 });
      expect(order?.reasons).toContain(
        'Not set back to Open for the delete, and still Live: the org refused it — ' +
          'FIELD_CUSTOM_VALIDATION_EXCEPTION: A validation rule refused it.',
      );
      expect(statusOf(org)).toBe('Live');
    });

    it('sets no status once cancelled, even while it reads the statuses', async () => {
      const org = activatedOrder();
      const stop = new AbortController();
      org.onQuery = (soql) => {
        if (soql.includes('FROM OrderStatus')) stop.abort();
      };

      const outcome = await removeRunRecords(org, PLAN, options({ signal: stop.signal }));

      expect(outcome).toMatchObject({
        cancelled: true,
        objects: [
          { objectApiName: 'OrderItem', planned: 1, deleted: 0, notReached: 1 },
          { objectApiName: 'Order', planned: 1, deleted: 0, notReached: 1 },
        ],
      });
      expect(org.updates).toEqual([]);
      expect(statusOf(org)).toBe('Live');
    });

    it("gives back the status it set when it is cancelled before the order's turn", async () => {
      const org = activatedOrder();
      const stop = new AbortController();

      const outcome = await removeRunRecords(
        org,
        PLAN,
        options({
          signal: stop.signal,
          onProgress: (settled) => {
            if (settled >= 1) stop.abort();
          },
        }),
      );

      expect(outcome.cancelled).toBe(true);
      // Back as it was, the order not reached is named as such, and only so.
      expect(outcome.objects).toEqual([
        expect.objectContaining({ objectApiName: 'OrderItem', deleted: 1 }),
        expect.objectContaining({ objectApiName: 'Order', notReached: 1, reasons: [] }),
      ]);
      expect(outcome.objects[0].notReached).toBeUndefined();
      expect(statusOf(org)).toBe('Live');
    });

    it('says an order stays in Draft when the org refuses its status back, reached or not', async () => {
      const org = activatedOrder();
      org.refuseUpdate = (_object, record) => (record.Status === 'Live' ? REFUSED : undefined);
      const stop = new AbortController();

      const outcome = await removeRunRecords(
        org,
        PLAN,
        options({
          signal: stop.signal,
          onProgress: (settled) => {
            if (settled >= 1) stop.abort();
          },
        }),
      );

      expect(outcome.objects).toEqual([
        expect.objectContaining({ objectApiName: 'OrderItem', deleted: 1 }),
        expect.objectContaining({
          objectApiName: 'Order',
          planned: 1,
          deleted: 0,
          reasons: [
            'Status set to Open for the delete, and left there: the org refused Live back — FIELD_CUSTOM_VALIDATION_EXCEPTION: A validation rule refused it.',
          ],
        }),
      ]);
      expect(statusOf(org)).toBe('Open');
    });

    it('does not read what an earlier removal wrote to an order it left as a change since the run', async () => {
      // The first removal set the order to Draft and gave its status back: the
      // order's last stamp is that removal's, not anyone's since the run.
      const org = activatedOrder();
      org.refusals.set(ITEM, REFUSED);
      const first = await removeRunRecords(org, PLAN, options());
      org.refusals.delete(ITEM);

      const second = await removeRunRecords(org, PLAN, options({ removalStamps: first.stamps }));

      expect(first.stamps).toEqual({ [ORDER]: expect.any(String) });
      expect(second.objects.map((o) => [o.objectApiName, o.deleted, o.keptChanged])).toEqual([
        ['OrderItem', 1, 0],
        ['Order', 1, 0],
      ]);
      expect(org.rows.get('Order')).toEqual([]);
    });

    it('names no stamp for an order someone changed since the run, which the request included', async () => {
      const org = activatedOrder();
      (org.rows.get('Order') ?? [])[0].LastModifiedDate = AFTER_RUN;
      org.refusals.set(ITEM, REFUSED);

      const outcome = await removeRunRecords(org, PLAN, options({ includeChanged: true }));

      expect(statusOf(org)).toBe('Live');
      expect(outcome.stamps).toEqual({});
    });
  });

  describe('an activated order the removal keeps, and what the platform locks under it', () => {
    const ACCOUNT = id('001', 1);
    const BOOK = id('01s', 1);
    const STANDARD_BOOK = id('01s', 9);
    const MODEL = id('0jP', 1);
    const KEPT = id('801', 1);
    const DRAFTED = id('801', 2);
    const KEPT_ITEMS = [id('802', 1), id('802', 2)];
    const DRAFTED_ITEM = id('802', 3);
    const KEPT_ACTION = id('0YN', 1);
    const DRAFTED_ACTION = id('0YN', 2);
    const KEPT_PRODUCT = id('01t', 1);
    const DRAFTED_PRODUCT = id('01t', 2);
    const KEPT_STANDARD = id('01u', 1);
    const KEPT_CUSTOM = id('01u', 2);
    const DRAFTED_STANDARD = id('01u', 3);
    const DRAFTED_CUSTOM = id('01u', 4);
    const KEPT_OPTION = id('0iO', 1);
    const DRAFTED_OPTION = id('0iO', 2);
    const PDF = id('069', 1);
    const PDF_TITLE = 'OrderConfirmation-0001.pdf';
    /** In the order a load writes them, reversed. */
    const PLAN = [
      { objectApiName: 'OrderItem', ids: [...KEPT_ITEMS, DRAFTED_ITEM] },
      { objectApiName: 'OrderAction', ids: [KEPT_ACTION, DRAFTED_ACTION] },
      {
        objectApiName: 'PricebookEntry',
        ids: [KEPT_CUSTOM, DRAFTED_CUSTOM, KEPT_STANDARD, DRAFTED_STANDARD],
      },
      { objectApiName: 'Order', ids: [KEPT, DRAFTED] },
      { objectApiName: 'ProductSellingModelOption', ids: [KEPT_OPTION, DRAFTED_OPTION] },
      { objectApiName: 'Product2', ids: [KEPT_PRODUCT, DRAFTED_PRODUCT] },
      { objectApiName: 'Pricebook2', ids: [BOOK] },
      { objectApiName: 'Account', ids: [ACCOUNT] },
    ];
    const refusal = (statusCode: string, message: string) => ({ statusCode, message });

    /**
     * A load's two activated orders, as a client sandbox held them: on the
     * activation of one, the org generated a confirmation PDF and linked it to
     * the order after the load's last write. Each order has an action and
     * items; each item is priced from a custom price of its product, which
     * needs the product's standard price, and both sell under the product's
     * selling model option. The org refuses what a real one refused: an
     * activated order, and its items and action; a price an item uses; a
     * standard price while a custom price of its product under its selling
     * model is left; an option an active price sells under; a product an item
     * names.
     */
    function activatedOrders(): FakeOrg {
      const org = new FakeOrg();
      org.add('OrderStatus', { Id: 'status-open', ApiName: 'Open', StatusCode: 'Draft' });
      org.add('OrderStatus', { Id: 'status-live', ApiName: 'Live', StatusCode: 'Activated' });
      org.add('Account', runRow(ACCOUNT));
      org.add('Pricebook2', runRow(BOOK));
      org.add('Product2', runRow(KEPT_PRODUCT), runRow(DRAFTED_PRODUCT));
      const price = (priceId: string, product: string, standard: boolean): Row =>
        runRow(priceId, {
          Product2Id: product,
          Pricebook2Id: standard ? STANDARD_BOOK : BOOK,
          ProductSellingModelId: MODEL,
          IsActive: true,
          IsStandardPrice: standard,
        });
      org.add(
        'PricebookEntry',
        price(KEPT_STANDARD, KEPT_PRODUCT, true),
        price(KEPT_CUSTOM, KEPT_PRODUCT, false),
        price(DRAFTED_STANDARD, DRAFTED_PRODUCT, true),
        price(DRAFTED_CUSTOM, DRAFTED_PRODUCT, false),
      );
      org.add(
        'ProductSellingModelOption',
        runRow(KEPT_OPTION, { Product2Id: KEPT_PRODUCT, ProductSellingModelId: MODEL }),
        runRow(DRAFTED_OPTION, { Product2Id: DRAFTED_PRODUCT, ProductSellingModelId: MODEL }),
      );
      org.add(
        'Order',
        runRow(KEPT, { AccountId: ACCOUNT, Status: 'Live' }),
        runRow(DRAFTED, { AccountId: ACCOUNT, Status: 'Live' }),
      );
      org.add(
        'OrderAction',
        runRow(KEPT_ACTION, { OrderId: KEPT }),
        runRow(DRAFTED_ACTION, { OrderId: DRAFTED }),
      );
      org.add(
        'OrderItem',
        ...KEPT_ITEMS.map((item) =>
          runRow(item, { OrderId: KEPT, PricebookEntryId: KEPT_CUSTOM, Product2Id: KEPT_PRODUCT }),
        ),
        runRow(DRAFTED_ITEM, {
          OrderId: DRAFTED,
          PricebookEntryId: DRAFTED_CUSTOM,
          Product2Id: DRAFTED_PRODUCT,
        }),
      );
      org.add('ContentDocument', {
        Id: PDF,
        Title: PDF_TITLE,
        CreatedDate: AFTER_RUN,
        LastModifiedDate: AFTER_RUN,
      });
      org.columns.set('ContentDocumentLink', [
        'Id',
        'ContentDocumentId',
        'LinkedEntityId',
        'SystemModstamp',
      ]);
      org.add(
        'ContentDocumentLink',
        {
          Id: id('06A', 1),
          ContentDocumentId: PDF,
          LinkedEntityId: KEPT,
          SystemModstamp: AFTER_RUN,
        },
        {
          Id: id('06A', 2),
          ContentDocumentId: PDF,
          LinkedEntityId: COLLEAGUE,
          SystemModstamp: AFTER_RUN,
        },
      );
      org.relationships.set('Account', [
        { childSObject: 'Order', field: 'AccountId', cascadeDelete: true },
      ]);
      org.relationships.set('Order', [
        { childSObject: 'OrderItem', field: 'OrderId', cascadeDelete: true },
        { childSObject: 'OrderAction', field: 'OrderId', cascadeDelete: true },
        { childSObject: 'ContentDocumentLink', field: 'LinkedEntityId', cascadeDelete: true },
      ]);
      org.relationships.set('PricebookEntry', [
        {
          childSObject: 'OrderItem',
          field: 'PricebookEntryId',
          cascadeDelete: false,
          restrictedDelete: true,
        },
      ]);
      org.relationships.set('Product2', [
        {
          childSObject: 'PricebookEntry',
          field: 'Product2Id',
          cascadeDelete: true,
          restrictedDelete: true,
        },
        { childSObject: 'ProductSellingModelOption', field: 'Product2Id', cascadeDelete: true },
        {
          childSObject: 'OrderItem',
          field: 'Product2Id',
          cascadeDelete: false,
          restrictedDelete: true,
        },
      ]);
      org.relationships.set('Pricebook2', [
        { childSObject: 'PricebookEntry', field: 'Pricebook2Id', cascadeDelete: true },
      ]);
      org.refuse = (object, row) => {
        const live = (orderId: unknown): boolean =>
          (org.rows.get('Order') ?? []).some((o) => o.Id === orderId && o.Status === 'Live');
        const items = org.rows.get('OrderItem') ?? [];
        const prices = org.rows.get('PricebookEntry') ?? [];
        if (object === 'Order' && row.Status === 'Live') {
          return refusal('DELETE_FAILED', 'cannot delete an activated order');
        }
        if (object === 'OrderItem' && live(row.OrderId)) {
          return refusal('DELETE_FAILED', 'unable to modify activated or superseded order');
        }
        if (object === 'OrderAction' && live(row.OrderId)) {
          return refusal('ENTITY_IS_LOCKED', 'not on an activated or superseded order');
        }
        if (object === 'PricebookEntry' && items.some((i) => i.PricebookEntryId === row.Id)) {
          return refusal('DELETE_FAILED', 'the products will not be removed from these orders');
        }
        const customLeft = prices.some(
          (p) =>
            p.IsStandardPrice === false &&
            p.Product2Id === row.Product2Id &&
            p.ProductSellingModelId === row.ProductSellingModelId,
        );
        if (object === 'PricebookEntry' && row.IsStandardPrice === true && customLeft) {
          return refusal('UNKNOWN_EXCEPTION', 'An unexpected error occurred.');
        }
        const sold = prices.some(
          (p) =>
            p.IsActive === true &&
            p.Product2Id === row.Product2Id &&
            p.ProductSellingModelId === row.ProductSellingModelId,
        );
        if (object === 'ProductSellingModelOption' && sold) {
          return refusal('UNKNOWN_EXCEPTION', 'associated with an active price book entry');
        }
        if (object === 'Product2' && items.some((i) => i.Product2Id === row.Id)) {
          return refusal('DELETE_FAILED', 'this product is on order products');
        }
        return undefined;
      };
      return org;
    }

    const byObject = (outcome: { objects: ForgeUndoObjectResult[] }): unknown[] =>
      outcome.objects.map((o) => [
        o.objectApiName,
        o.deleted,
        o.keptDependents,
        o.refused,
        o.heldBy,
      ]);
    const statusOf = (org: FakeOrg): unknown =>
      (org.rows.get('Order') ?? []).find((o) => o.Id === KEPT)?.Status;

    it('keeps with an order it keeps activated the items and action the platform locks under it, for the order', async () => {
      const org = activatedOrders();

      const outcome = await removeRunRecords(org, PLAN, options());

      expect(outcome.objects.slice(0, 2)).toEqual([
        expect.objectContaining({
          objectApiName: 'OrderItem',
          deleted: 1,
          keptDependents: 2,
          refused: 0,
          heldBy: ['Order'],
          reasons: [],
        }),
        expect.objectContaining({
          objectApiName: 'OrderAction',
          deleted: 1,
          keptDependents: 1,
          refused: 0,
          heldBy: ['Order'],
          reasons: [],
        }),
      ]);
      // Held by the file the org attached to it, not by what it locks itself.
      expect(outcome.objects.find((o) => o.objectApiName === 'Order')).toMatchObject({
        deleted: 1,
        keptDependents: 1,
        heldBy: ['ContentDocumentLink'],
      });
      const sent = org.deletes.flatMap((d) => d.ids);
      for (const locked of [...KEPT_ITEMS, KEPT_ACTION]) expect(sent).not.toContain(locked);
      expect(statusOf(org)).toBe('Live');
    });

    it('keeps what those hold in turn — their price, its standard price, their option — sending no delete the org refuses', async () => {
      const org = activatedOrders();

      const outcome = await removeRunRecords(org, PLAN, options());

      expect(byObject(outcome)).toEqual([
        ['OrderItem', 1, 2, 0, ['Order']],
        ['OrderAction', 1, 1, 0, ['Order']],
        ['PricebookEntry', 2, 2, 0, ['OrderItem', 'PricebookEntry']],
        ['Order', 1, 1, 0, ['ContentDocumentLink']],
        ['ProductSellingModelOption', 1, 1, 0, ['PricebookEntry']],
        ['Product2', 1, 1, 0, ['PricebookEntry', 'ProductSellingModelOption', 'OrderItem']],
        ['Pricebook2', 0, 1, 0, ['PricebookEntry']],
        ['Account', 0, 1, 0, ['Order']],
      ]);
      expect(outcome.objects.flatMap((o) => o.reasons)).toEqual([]);
      expect(org.deletes.flatMap((d) => d.ids).sort()).toEqual(
        [
          DRAFTED_ITEM,
          DRAFTED_ACTION,
          DRAFTED_CUSTOM,
          DRAFTED_STANDARD,
          DRAFTED,
          DRAFTED_OPTION,
          DRAFTED_PRODUCT,
        ].sort(),
      );
    });

    it.each<[string, (org: FakeOrg) => void, Partial<ForgeUndoObjectResult>]>([
      [
        'kept for a file the org attached since the run',
        () => undefined,
        { keptDependents: 1, heldBy: ['ContentDocumentLink'] },
      ],
      [
        'changed since the run',
        (org) => {
          const order = (org.rows.get('Order') ?? []).find((o) => o.Id === KEPT);
          if (order) order.LastModifiedDate = AFTER_RUN;
          org.rows.set(
            'ContentDocumentLink',
            (org.rows.get('ContentDocumentLink') ?? []).filter((l) => l.LinkedEntityId !== KEPT),
          );
        },
        { keptChanged: 1 },
      ],
    ])('keeps the items of an activated order it keeps: %s', async (_why, arrange, orderLine) => {
      const org = activatedOrders();
      arrange(org);

      const outcome = await removeRunRecords(org, PLAN, options());

      expect(outcome.objects.find((o) => o.objectApiName === 'OrderItem')).toMatchObject({
        keptDependents: 2,
        refused: 0,
        heldBy: ['Order'],
      });
      expect(outcome.objects.find((o) => o.objectApiName === 'Order')).toMatchObject(orderLine);
      const sent = org.deletes.flatMap((d) => d.ids);
      for (const item of KEPT_ITEMS) expect(sent).not.toContain(item);
    });

    it('tells the records an order the org would not set to Draft keeps with it from those kept for what was added since', async () => {
      const org = activatedOrders();
      org.rows.set(
        'ContentDocumentLink',
        (org.rows.get('ContentDocumentLink') ?? []).filter((l) => l.LinkedEntityId !== KEPT),
      );
      org.refuseUpdate = (_object, record) =>
        record.Id === KEPT && record.Status === 'Open'
          ? refusal('FIELD_CUSTOM_VALIDATION_EXCEPTION', 'No order goes back.')
          : undefined;

      const { objects } = await removeRunRecords(org, PLAN, options());

      const byRefusal = ({ objectApiName, keptDependents, refused, ...o }: ForgeUndoObjectResult) =>
        [objectApiName, keptDependents, refused, o.heldByRefused, o.refusedHolders] as const;
      expect(objects.map(byRefusal)).toEqual([
        ['OrderItem', 2, 0, 2, ['Order']],
        ['OrderAction', 1, 0, 1, ['Order']],
        ['PricebookEntry', 2, 0, 2, ['Order']],
        ['Order', 0, 1, undefined, undefined],
        ['ProductSellingModelOption', 1, 0, 1, ['Order']],
        ['Product2', 1, 0, 1, ['Order']],
        ['Pricebook2', 1, 0, 1, ['Order']],
        ['Account', 1, 0, 1, ['Order']],
      ]);

      // Including what changed since takes none of them, as the line now says.
      const again = await removeRunRecords(org, PLAN, options({ includeChanged: true }));
      expect(again.objects.reduce((sum, o) => sum + o.deleted, 0)).toBe(0);
      expect(again.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
        heldByRefused: 1,
        refusedHolders: ['Order'],
      });
    });

    it('names no refusal where a file added since keeps the order, and all under it', async () => {
      const { objects } = await removeRunRecords(activatedOrders(), PLAN, options());

      expect(objects.some((o) => o.keptDependents > 0)).toBe(true);
      expect(objects.filter((o) => o.heldByRefused !== undefined)).toEqual([]);
    });

    it('says so in a preview too, of an order the user may not delete', async () => {
      const org = activatedOrders();
      org.undeletable.add('Order');

      const { preview } = await removeRunRecords(
        org,
        PLAN,
        options({ previewOnly: true, previewHeld: true }),
      );

      expect(preview?.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
        keptDependents: 1,
        heldByRefused: 1,
        refusedHolders: ['Order'],
      });
      // The items of both orders: neither goes back to a draft.
      expect(preview?.objects.find((o) => o.objectApiName === 'OrderItem')).toMatchObject({
        heldByRefused: 3,
      });
    });

    it('says so at the end of a removal too, of an order the user may not delete, whose records it leaves', async () => {
      const org = activatedOrders();
      org.undeletable.add('Order');

      const { objects } = await removeRunRecords(
        org,
        PLAN,
        options({ onUndeletable: async () => true }),
      );

      expect(objects.find((o) => o.objectApiName === 'Order')).toMatchObject({
        deleted: 0,
        refused: 2,
      });
      expect(objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
        keptDependents: 1,
        heldByRefused: 1,
        refusedHolders: ['Order'],
      });
      // The items of both orders: neither goes back to a draft.
      expect(objects.find((o) => o.objectApiName === 'OrderItem')).toMatchObject({
        heldByRefused: 3,
        refusedHolders: ['Order'],
      });
    });

    it('keeps an item the run added to an activated order it did not create', async () => {
      const org = activatedOrders();

      const outcome = await removeRunRecords(
        org,
        [{ objectApiName: 'OrderItem', ids: KEPT_ITEMS }],
        options(),
      );

      expect(outcome.objects).toEqual([
        expect.objectContaining({ keptDependents: 2, refused: 0, heldBy: ['Order'] }),
      ]);
      expect(org.deletes).toEqual([]);
    });

    it('lets the items of an order it set to Draft go', async () => {
      const org = activatedOrders();

      await removeRunRecords(org, PLAN, options());

      expect(org.has('OrderItem', DRAFTED_ITEM)).toBe(false);
      expect(org.has('OrderAction', DRAFTED_ACTION)).toBe(false);
    });

    it('names the file the org attached to an order it deletes, and leaves it in the org', async () => {
      // With the records changed since the run, what was added to them since
      // goes too: the order goes, and its link to the PDF with it.
      const org = activatedOrders();

      const outcome = await removeRunRecords(org, PLAN, options({ includeChanged: true }));

      expect(outcome.objects.find((o) => o.objectApiName === 'Order')).toMatchObject({
        deleted: 2,
        filesLeft: { count: 1, names: [PDF_TITLE] },
      });
      expect(
        outcome.objects.filter((o) => o.filesLeft !== undefined).map((o) => o.objectApiName),
      ).toEqual(['Order']);
      expect(PLAN.flatMap((p) => org.rows.get(p.objectApiName) ?? [])).toEqual([]);
      expect(org.has('ContentDocument', PDF)).toBe(true);
      expect(org.deletes.map((d) => d.object)).not.toContain('ContentDocument');
    });

    it('names a file by its id when its title cannot be read', async () => {
      const org = activatedOrders();
      org.failingQueries.push(/FROM ContentDocument WHERE/);

      const outcome = await removeRunRecords(org, PLAN, options({ includeChanged: true }));

      expect(outcome.objects.find((o) => o.objectApiName === 'Order')?.filesLeft).toEqual({
        count: 1,
        names: [PDF],
      });
    });

    it('names no file of an order it keeps: the file stays attached to it', async () => {
      const org = activatedOrders();

      const outcome = await removeRunRecords(org, PLAN, options());

      expect(outcome.objects.some((o) => o.filesLeft !== undefined)).toBe(false);
    });
  });

  describe('an activated contract, and the item prices the platform locks under it', () => {
    const CONTRACT = id('800', 1);
    const PRICES = [id('1Au', 1), id('1Au', 2)];

    /**
     * A contract activated in the target and item prices under it, as a real
     * sandbox answered: it refuses to delete an item price while its contract
     * is activated, and to set the contract back to Draft; it deletes the
     * activated contract, and its item prices with it.
     */
    function activatedContract(contract: Row): FakeOrg {
      const org = new FakeOrg();
      org.add('ContractStatus', { Id: 'status-draft', ApiName: 'Draft', StatusCode: 'Draft' });
      org.add('ContractStatus', {
        Id: 'status-activated',
        ApiName: 'Activated',
        StatusCode: 'Activated',
      });
      org.add('Contract', contract);
      org.add(
        'ContractItemPrice',
        ...PRICES.map((price) => runRow(price, { ContractId: CONTRACT })),
      );
      org.relationships.set('Contract', [
        { childSObject: 'ContractItemPrice', field: 'ContractId', cascadeDelete: true },
      ]);
      org.refuse = (object, row) => {
        const activated = (org.rows.get('Contract') ?? []).some(
          (c) => c.Id === row.ContractId && c.Status === 'Activated',
        );
        return object === 'ContractItemPrice' && activated
          ? {
              statusCode: 'INVALID_INPUT',
              message: 'cannot delete a contract item price in an active contract',
            }
          : undefined;
      };
      org.refuseUpdate = (object, record) =>
        object === 'Contract' && record.Status === 'Draft'
          ? { statusCode: 'FAILED_ACTIVATION', message: 'Choose a valid contract status.' }
          : undefined;
      return org;
    }

    it('keeps the item prices the run added to an activated contract it did not create, for the contract', async () => {
      const org = activatedContract({
        Id: CONTRACT,
        CreatedDate: BEFORE_RUN,
        LastModifiedDate: BEFORE_RUN,
        Status: 'Activated',
      });

      const outcome = await removeRunRecords(
        org,
        [{ objectApiName: 'ContractItemPrice', ids: PRICES }],
        options(),
      );

      expect(outcome.objects).toEqual([
        expect.objectContaining({
          objectApiName: 'ContractItemPrice',
          deleted: 0,
          keptDependents: 2,
          refused: 0,
          heldBy: ['Contract'],
          reasons: [],
        }),
      ]);
      expect(org.deletes).toEqual([]);
    });

    it("lets the item prices go with an activated contract of the run's, which the org will not set back to Draft", async () => {
      const org = activatedContract(runRow(CONTRACT, { Status: 'Activated' }));

      const outcome = await removeRunRecords(
        org,
        [
          { objectApiName: 'ContractItemPrice', ids: PRICES },
          { objectApiName: 'Contract', ids: [CONTRACT] },
        ],
        options(),
      );

      expect(outcome.objects).toEqual([
        expect.objectContaining({
          objectApiName: 'ContractItemPrice',
          deleted: 0,
          alreadyGone: 2,
          keptDependents: 0,
          refused: 0,
        }),
        expect.objectContaining({ objectApiName: 'Contract', deleted: 1, refused: 0 }),
      ]);
      // Sent first and refused, the item prices held their contract, and the
      // removal left both. Held for the contract, they no longer hold it: it
      // goes first, and takes them along.
      expect(org.deletes[0]).toEqual({ object: 'Contract', ids: [CONTRACT] });
      expect(org.rows.get('ContractItemPrice')).toEqual([]);
    });

    it("deletes an activated contract of the run's as it stands, sending no Draft update the org would refuse", async () => {
      const org = activatedContract(runRow(CONTRACT, { Status: 'Activated' }));

      const outcome = await removeRunRecords(
        org,
        [
          { objectApiName: 'ContractItemPrice', ids: PRICES },
          { objectApiName: 'Contract', ids: [CONTRACT] },
        ],
        options(),
      );

      expect(org.updates).toEqual([]);
      expect(outcome.objects.find((o) => o.objectApiName === 'Contract')).toMatchObject({
        deleted: 1,
        reasons: [],
      });
    });

    it('says nothing of a status to give back to an activated contract that stays: it never lost one', async () => {
      // Its delete refused, the contract stays; set to Draft first, its status
      // was then read back to be restored, and a read that failed was said to
      // have left it at Draft.
      const org = activatedContract(runRow(CONTRACT, { Status: 'Activated' }));
      org.rows.set('ContractItemPrice', []);
      org.refusals.set(CONTRACT, { statusCode: 'DELETE_FAILED', message: 'A flow refused it.' });
      let statusReads = 0;
      org.onQuery = (soql) => {
        if (soql.startsWith('SELECT Id, Status FROM Contract ') && ++statusReads > 1) {
          org.failingQueries.push(/^SELECT Id, Status FROM Contract /);
        }
      };

      const outcome = await removeRunRecords(
        org,
        [{ objectApiName: 'Contract', ids: [CONTRACT] }],
        options(),
      );

      expect(outcome.objects).toEqual([
        expect.objectContaining({
          objectApiName: 'Contract',
          deleted: 0,
          refused: 1,
          reasons: [
            'Refused at first, sent again once the rest had gone: 1 refused again.',
            'DELETE_FAILED: A flow refused it.',
          ],
        }),
      ]);
      expect(org.updates).toEqual([]);
      expect(org.rows.get('Contract')?.[0]?.Status).toBe('Activated');
    });
  });

  describe('a record that would have the org refuse the delete of the one it points at', () => {
    const PRICE = id('01u', 1);
    const LINE_ITEM = id('00k', 9);

    /**
     * A price of the run's, and a line item someone else priced from it while
     * the run went: the org takes no line item along with its price, it
     * refuses the price's delete.
     */
    function pricedFrom(): FakeOrg {
      const org = new FakeOrg();
      org.add(
        'PricebookEntry',
        runRow(PRICE, { Product2Id: id('01t', 1), IsStandardPrice: false }),
      );
      org.add('OpportunityLineItem', {
        Id: LINE_ITEM,
        PricebookEntryId: PRICE,
        CreatedDate: DURING_RUN,
        LastModifiedDate: DURING_RUN,
        CreatedById: COLLEAGUE,
      });
      org.relationships.set('PricebookEntry', [
        {
          childSObject: 'OpportunityLineItem',
          field: 'PricebookEntryId',
          cascadeDelete: false,
          restrictedDelete: true,
        },
      ]);
      org.refuse = (object, row) =>
        object === 'PricebookEntry' &&
        (org.rows.get('OpportunityLineItem') ?? []).some((i) => i.PricebookEntryId === row.Id)
          ? { statusCode: 'DELETE_FAILED', message: 'this price is used by opportunity products' }
          : undefined;
      return org;
    }

    it('keeps a price another record is priced from, whenever that record came, and sends no delete', async () => {
      const org = pricedFrom();

      const outcome = await removeRunRecords(
        org,
        [{ objectApiName: 'PricebookEntry', ids: [PRICE] }],
        options({ includeChanged: true }),
      );

      expect(outcome.objects[0]).toMatchObject({
        deleted: 0,
        keptDependents: 1,
        refused: 0,
        heldBy: ['OpportunityLineItem'],
        reasons: [],
      });
      expect(org.deletes).toEqual([]);
    });

    it('names no such relationship as not checked when it cannot read it: the org says what it holds', async () => {
      const org = pricedFrom();
      org.failingQueries.push(/FROM OpportunityLineItem WHERE/);

      const outcome = await removeRunRecords(
        org,
        [{ objectApiName: 'PricebookEntry', ids: [PRICE] }],
        options(),
      );

      expect(outcome.objects[0]).toMatchObject({
        refused: 1,
        unchecked: [],
        reasons: [
          'Refused at first, sent again once the rest had gone: 1 refused again.',
          'DELETE_FAILED: this price is used by opportunity products',
        ],
      });
    });
  });

  it('keeps a standard price only for a custom price that stays under its own selling model', async () => {
    // Where the org sells by selling models, a custom price needs the
    // standard price of its product under its own model.
    const org = new FakeOrg();
    const product = id('01t', 1);
    const [oneTime, term] = [id('0jP', 1), id('0jP', 2)];
    const custom = id('01u', 1);
    const [standardOneTime, standardTerm] = [id('01u', 2), id('01u', 3)];
    org.fields.set('PricebookEntry', ['Id', 'Product2Id', 'ProductSellingModelId']);
    org.add(
      'PricebookEntry',
      // Changed since the run: kept.
      runRow(custom, {
        Product2Id: product,
        ProductSellingModelId: oneTime,
        IsStandardPrice: false,
        LastModifiedDate: AFTER_RUN,
      }),
      runRow(standardOneTime, {
        Product2Id: product,
        ProductSellingModelId: oneTime,
        IsStandardPrice: true,
      }),
      runRow(standardTerm, {
        Product2Id: product,
        ProductSellingModelId: term,
        IsStandardPrice: true,
      }),
    );
    org.refuse = (object, row) =>
      object === 'PricebookEntry' &&
      row.IsStandardPrice === true &&
      (org.rows.get('PricebookEntry') ?? []).some(
        (p) =>
          p.IsStandardPrice === false &&
          p.Product2Id === row.Product2Id &&
          p.ProductSellingModelId === row.ProductSellingModelId,
      )
        ? { statusCode: 'UNKNOWN_EXCEPTION', message: 'An unexpected error occurred.' }
        : undefined;

    const outcome = await removeRunRecords(
      org,
      [{ objectApiName: 'PricebookEntry', ids: [custom, standardOneTime, standardTerm] }],
      options(),
    );

    expect(outcome.objects[0]).toMatchObject({
      deleted: 1,
      keptChanged: 1,
      keptDependents: 1,
      refused: 0,
      heldBy: ['PricebookEntry'],
    });
    expect(org.deletes.flatMap((d) => d.ids)).toEqual([standardTerm]);
  });

  it('keeps a standard price for a custom price past what one read of its product’s prices takes', async () => {
    const org = new FakeOrg();
    const product = id('01t', 1);
    const [custom, standard] = [id('01u', 9_000), id('01u', 9_001)];
    const others = Array.from({ length: 2_000 }, (_, n) => id('01u', n + 1));
    org.fields.set('PricebookEntry', ['Id', 'Product2Id']);
    const price = (recordId: string, more: Record<string, unknown> = {}) =>
      runRow(recordId, { Product2Id: product, IsStandardPrice: false, ...more });
    org.add(
      'PricebookEntry',
      ...others.map((recordId) => price(recordId)),
      // Changed since the run: kept.
      price(custom, { LastModifiedDate: AFTER_RUN }),
      price(standard, { IsStandardPrice: true }),
    );
    const query = org.query.bind(org);
    org.query = async (soql) => {
      const [, after] = /AND Id > '(\w+)'/.exec(soql) ?? [];
      const { records } = await query(
        soql.replace(/( AND Id > '\w+')? ORDER BY Id/, '').replace(/ LIMIT \d+$/, ''),
      );
      const rows = (records as Array<{ Id: string }>).filter(({ Id }) => !after || Id > after);
      return soql.includes('LIMIT')
        ? { totalSize: Math.min(rows.length, 2_000), records: rows.slice(0, 2_000) }
        : { totalSize: rows.length, records: rows };
    };

    const outcome = await removeRunRecords(
      org,
      [{ objectApiName: 'PricebookEntry', ids: [...others, custom, standard] }],
      options(),
    );

    expect(outcome.objects[0]).toMatchObject({
      deleted: 2_000,
      keptChanged: 1,
      keptDependents: 1,
      refused: 0,
      heldBy: ['PricebookEntry'],
    });
    expect(org.has('PricebookEntry', standard)).toBe(true);
  });

  describe('a record the org restamps as the removal deletes, and the removal leaves', () => {
    const ACCOUNT = id('001', 1);
    const BOOK = id('01s', 1);
    const OPPORTUNITY = id('006', 1);
    const LINE_ITEMS = [id('00k', 1), id('00k', 2)];
    const PLAN = [
      { objectApiName: 'OpportunityLineItem', ids: LINE_ITEMS },
      { objectApiName: 'Opportunity', ids: [OPPORTUNITY] },
      { objectApiName: 'Pricebook2', ids: [BOOK] },
      { objectApiName: 'Account', ids: [ACCOUNT] },
    ];

    /**
     * A cloned opportunity with its line items, its account and its price
     * book, written by the user the removal runs as. Deleting a line item
     * changes the opportunity's amount: the org dates the opportunity then,
     * as modified by the user who deleted the item, and feed tracking records
     * the change on it, as created by that user — as a sandbox did. A feed
     * item keeps no `LastModifiedById`, as the sandbox's describe says. It
     * refuses the price book while an opportunity is priced from it.
     */
    function opportunityWithLineItems(): FakeOrg {
      const org = new FakeOrg();
      org.columns.set('FeedItem', [
        'Id',
        'ParentId',
        'CreatedDate',
        'LastModifiedDate',
        'CreatedById',
        'SystemModstamp',
      ]);
      const written = (recordId: string, fields: Record<string, unknown> = {}): Row =>
        runRow(recordId, { ...fields, LastModifiedById: USER });
      org.add('Account', written(ACCOUNT));
      org.add('Pricebook2', written(BOOK));
      org.add('Opportunity', written(OPPORTUNITY, { AccountId: ACCOUNT, Pricebook2Id: BOOK }));
      org.add(
        'OpportunityLineItem',
        ...LINE_ITEMS.map((item) => written(item, { OpportunityId: OPPORTUNITY })),
      );
      org.relationships.set('Opportunity', [
        { childSObject: 'OpportunityLineItem', field: 'OpportunityId', cascadeDelete: true },
        { childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true },
      ]);
      org.relationships.set('Account', [
        { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
      ]);
      org.relationships.set('Pricebook2', [
        { childSObject: 'Opportunity', field: 'Pricebook2Id', cascadeDelete: false },
      ]);
      org.refuse = (object, row) =>
        object === 'Pricebook2' &&
        (org.rows.get('Opportunity') ?? []).some((o) => o.Pricebook2Id === row.Id)
          ? {
              statusCode: 'DELETE_FAILED',
              message: 'this price book is associated with the following opportunities',
            }
          : undefined;
      org.onDelete = (object, row) => {
        const opportunity = (org.rows.get('Opportunity') ?? []).find(
          (o) => o.Id === row.OpportunityId,
        );
        if (object !== 'OpportunityLineItem' || !opportunity) return;
        const now = org.now();
        Object.assign(opportunity, { LastModifiedDate: now, LastModifiedById: USER });
        org.add('FeedItem', {
          Id: id('0D5', (org.rows.get('FeedItem') ?? []).length + 1),
          ParentId: opportunity.Id,
          CreatedDate: now,
          LastModifiedDate: now,
          CreatedById: USER,
        });
      };
      return org;
    }

    /** Stops the removal once the line items are deleted, before the opportunity's turn. */
    function cancelledAfterLineItems(): Partial<RunRemovalOptions> {
      const stop = new AbortController();
      return {
        signal: stop.signal,
        onProgress: (settled, _total, objectApiName) => {
          if (objectApiName === 'OpportunityLineItem' && settled === LINE_ITEMS.length) {
            stop.abort();
          }
        },
      };
    }

    const counts = (outcome: { objects: ForgeUndoObjectResult[] }): unknown[] =>
      outcome.objects.map((o) => [
        o.objectApiName,
        o.deleted,
        o.alreadyGone,
        o.keptChanged,
        o.keptDependents,
        o.refused,
      ]);

    it('names the stamp its line items left on the opportunity when cancelled, and when it ran: the next removal takes the opportunity', async () => {
      // The next removal comes a minute later: what the org wrote in answer
      // to the first cannot pass for the next one's own doing.
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        const org = opportunityWithLineItems();
        const started = Math.floor(Date.now() / 1000) * 1000;

        const first = await removeRunRecords(org, PLAN, options(cancelledAfterLineItems()));
        const restamped = String((org.rows.get('Opportunity') ?? [])[0].LastModifiedDate);
        vi.setSystemTime(Date.now() + 60_000);
        const second = await removeRunRecords(
          org,
          PLAN,
          options({
            removalStamps: first.stamps,
            removalSpans: first.span ? [first.span] : [],
          }),
        );

        expect(first.cancelled).toBe(true);
        expect(counts(first)).toEqual([
          ['OpportunityLineItem', 2, 0, 0, 0, 0],
          ['Opportunity', 0, 0, 0, 0, 0],
          ['Pricebook2', 0, 0, 0, 0, 0],
          ['Account', 0, 0, 0, 0, 0],
        ]);
        expect(first.objects.map((o) => o.notReached)).toEqual([undefined, 1, 1, 1]);
        // Modified after the run ended, by the removal's doing.
        expect(Date.parse(restamped)).toBeGreaterThan(Date.parse(RUN_ENDED));
        expect(first.stamps).toEqual({ [OPPORTUNITY]: restamped });
        expect(first.span).toEqual({
          first: new Date(started).toISOString(),
          last: expect.any(String),
          userId: USER.slice(0, 15),
        });
        expect(Date.parse(first.span?.last ?? '')).toBeGreaterThan(Date.parse(restamped));
        // The tracked changes the first removal made the org write go with the opportunity.
        expect(counts(second)).toEqual([
          ['OpportunityLineItem', 0, 2, 0, 0, 0],
          ['Opportunity', 1, 0, 0, 0, 0],
          ['Pricebook2', 1, 0, 0, 0, 0],
          ['Account', 1, 0, 0, 0, 0],
        ]);
        expect([...org.rows.values()].flat()).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      ['by its user while it ran', USER, '2026-09-20T12:00:30.000Z', 1],
      ['by someone else while it ran', COLLEAGUE, '2026-09-20T12:00:30.000Z', 0],
      ['by its user once it was over', USER, '2026-09-20T12:05:00.000Z', 0],
      ['by its user before it started', USER, '2026-09-20T11:30:00.000Z', 0],
    ])(
      "takes a task created since the run for an earlier removal's doing only when created by its user while it ran: %s",
      async (_when, creator, createdAt, deleted) => {
        const { org, plan } = accountWithContacts();
        org.add('Task', {
          Id: id('00T', 1),
          WhatId: ACCOUNT,
          CreatedDate: createdAt,
          LastModifiedDate: createdAt,
          CreatedById: creator,
        });

        const outcome = await removeRunRecords(
          org,
          plan,
          options({
            removalSpans: [
              {
                first: '2026-09-20T12:00:00.000Z',
                last: '2026-09-20T12:01:00.000Z',
                userId: USER,
              },
            ],
          }),
        );

        expect(outcome.objects[1]).toMatchObject({
          objectApiName: 'Account',
          deleted,
          keptDependents: 1 - deleted,
        });
      },
    );

    it('names no stamp for a record someone else modified last, which the next removal keeps as changed', async () => {
      // A colleague edits the opportunity once its line items are gone.
      const org = opportunityWithLineItems();
      const rollUp = org.onDelete;
      org.onDelete = (object, row) => {
        rollUp?.(object, row);
        const opportunity = (org.rows.get('Opportunity') ?? [])[0];
        if (object === 'OpportunityLineItem' && opportunity) {
          Object.assign(opportunity, { LastModifiedDate: org.now(), LastModifiedById: COLLEAGUE });
        }
      };

      const first = await removeRunRecords(org, PLAN, options(cancelledAfterLineItems()));
      const second = await removeRunRecords(
        org,
        PLAN,
        options({
          removalStamps: first.stamps,
          removalSpans: first.span ? [first.span] : [],
        }),
      );

      expect(first.stamps).toEqual({});
      expect(counts(second)).toEqual([
        ['OpportunityLineItem', 0, 2, 0, 0, 0],
        ['Opportunity', 0, 0, 1, 0, 0],
        ['Pricebook2', 0, 0, 0, 0, 1],
        ['Account', 0, 0, 0, 1, 0],
      ]);
      expect(second.stamps).toEqual({});
      expect(org.has('Opportunity', OPPORTUNITY)).toBe(true);
    });

    it('names, as it ends, the stamp its deletes left on a record it keeps, which a later removal takes once nothing holds it', async () => {
      // A task logged on the account since the run holds it; deleting the
      // account's contacts restamps it, a roll-up counting them.
      const { org, plan } = accountWithContacts();
      org.add('Task', {
        Id: id('00T', 1),
        WhatId: ACCOUNT,
        CreatedDate: AFTER_RUN,
        LastModifiedDate: AFTER_RUN,
        CreatedById: COLLEAGUE,
      });
      org.onDelete = (object, row) => {
        const account = (org.rows.get('Account') ?? []).find((a) => a.Id === row.AccountId);
        if (object === 'Contact' && account) {
          Object.assign(account, { LastModifiedDate: org.now(), LastModifiedById: USER });
        }
      };

      const first = await removeRunRecords(org, plan, options());
      // The colleague deletes the task.
      org.rows.set('Task', []);
      const second = await removeRunRecords(org, plan, options({ removalStamps: first.stamps }));

      expect(first.objects[1]).toMatchObject({ keptDependents: 1, heldBy: ['Task'] });
      expect(first.stamps).toEqual({ [ACCOUNT]: expect.any(String) });
      expect(second.objects[1]).toMatchObject({ deleted: 1, keptChanged: 0 });
      expect(org.has('Account', ACCOUNT)).toBe(false);
    });

    it('leaves unstamped the records it cannot read back', async () => {
      const org = opportunityWithLineItems();
      org.failingQueries.push(/^SELECT Id, LastModifiedDate, LastModifiedById FROM Opportunity /);

      const outcome = await removeRunRecords(org, PLAN, options(cancelledAfterLineItems()));

      expect(outcome.cancelled).toBe(true);
      expect(counts(outcome)[0]).toEqual(['OpportunityLineItem', 2, 0, 0, 0, 0]);
      expect(outcome.stamps).toEqual({});
    });

    it('reads nothing back when it is cancelled before it wrote', async () => {
      const org = opportunityWithLineItems();
      const stop = new AbortController();

      const outcome = await removeRunRecords(
        org,
        PLAN,
        options({ signal: stop.signal, onProgress: () => stop.abort() }),
      );

      expect(outcome).toMatchObject({ cancelled: true, stamps: {} });
      expect(outcome.span).toBeUndefined();
      expect(org.deletes).toEqual([]);
      expect(org.queries.filter((q) => q.includes('LastModifiedById'))).toEqual([]);
    });

    it('reads nothing back once every record of the run went', async () => {
      const org = opportunityWithLineItems();

      const outcome = await removeRunRecords(org, PLAN, options());

      expect(outcome.stamps).toEqual({});
      expect([...org.rows.values()].flat()).toEqual([]);
      // What hangs from each record is read with who last modified it; what
      // each delete takes, right before it, and what the removal left, by that
      // alone.
      expect(
        org.queries.filter((q) => q.startsWith('SELECT Id, LastModifiedDate, LastModifiedById ')),
      ).toHaveLength(org.deletes.length);
    });

    it('reads back no object that keeps no modified date, and so no one who modified it', async () => {
      // An email message's relations keep a system stamp alone, and the org
      // deletes them only with their message: refused, then taken along.
      const org = new FakeOrg();
      const message = id('02s', 1);
      const relations = [1, 2].map((n) => id('0ER', n));
      org.columns.set('EmailMessageRelation', [
        'Id',
        'EmailMessageId',
        'CreatedDate',
        'SystemModstamp',
      ]);
      org.relationships.set('EmailMessage', [
        { childSObject: 'EmailMessageRelation', field: 'EmailMessageId', cascadeDelete: true },
      ]);
      org.notWorked.add('EmailMessageRelation');
      org.add('Account', runRow(ACCOUNT));
      org.add('EmailMessage', runRow(message));
      org.add(
        'EmailMessageRelation',
        ...relations.map((relation) => ({
          Id: relation,
          EmailMessageId: message,
          CreatedDate: DURING_RUN,
          SystemModstamp: DURING_RUN,
        })),
      );
      org.refuse = (object) =>
        object === 'EmailMessageRelation'
          ? {
              statusCode: 'INSUFFICIENT_ACCESS_OR_READONLY',
              message: 'can be updated only in a draft state',
            }
          : undefined;
      const stop = new AbortController();

      const outcome = await removeRunRecords(
        org,
        [
          { objectApiName: 'EmailMessageRelation', ids: relations },
          { objectApiName: 'EmailMessage', ids: [message] },
          { objectApiName: 'Account', ids: [ACCOUNT] },
        ],
        options({
          signal: stop.signal,
          onProgress: (settled, _total, objectApiName) => {
            if (objectApiName === 'EmailMessage' && settled === 3) stop.abort();
          },
        }),
      );

      expect(outcome.cancelled).toBe(true);
      expect(org.deletes.map((d) => d.object)).toEqual(['EmailMessageRelation', 'EmailMessage']);
      expect(org.queries.filter((q) => q.includes('LastModifiedById'))).toEqual([
        // Read before its delete; its relations, before theirs, by their stamp.
        `SELECT Id, LastModifiedDate, LastModifiedById FROM EmailMessage WHERE Id IN ('${message}')`,
        `SELECT Id, LastModifiedDate, LastModifiedById FROM Account WHERE Id IN ('${ACCOUNT}')`,
      ]);
    });
  });

  describe("a run removed part by part: what one part's deletes restamp of another's", () => {
    const CONTACT = id('003', 1);
    const OPPORTUNITY = id('006', 1);
    const ROLE = id('00K', 1);
    /** The part a kill stopped: the contact, and the opportunity outside the graph it wrote. */
    const KILLED = [
      { objectApiName: 'Opportunity', ids: [OPPORTUNITY] },
      { objectApiName: 'Contact', ids: [CONTACT] },
    ];
    /** The part its resume wrote: the contact role under both. */
    const RESUMED = [{ objectApiName: 'OpportunityContactRole', ids: [ROLE] }];
    const KILLED_SPAN = { runStartedAt: new Date(RUN_STARTED), runEndedAt: new Date(RUN_ENDED) };

    /**
     * The target once both parts ran: the role's delete dates its opportunity
     * anew, as modified by the user who deleted it, as a Developer Edition did.
     */
    function resumedClone(): FakeOrg {
      const org = new FakeOrg();
      org.add('Contact', runRow(CONTACT, { LastModifiedById: USER }));
      org.add('Opportunity', runRow(OPPORTUNITY, { LastModifiedById: USER }));
      org.add(
        'OpportunityContactRole',
        runRow(ROLE, { OpportunityId: OPPORTUNITY, ContactId: CONTACT, LastModifiedById: USER }),
      );
      org.relationships.set('Opportunity', [
        { childSObject: 'OpportunityContactRole', field: 'OpportunityId', cascadeDelete: true },
      ]);
      org.relationships.set('Contact', [
        { childSObject: 'OpportunityContactRole', field: 'ContactId', cascadeDelete: true },
      ]);
      org.onDelete = (object, row) => {
        if (object !== 'OpportunityContactRole') return;
        const opportunity = (org.rows.get('Opportunity') ?? []).find(
          (o) => o.Id === row.OpportunityId,
        );
        if (opportunity) {
          Object.assign(opportunity, { LastModifiedDate: org.now(), LastModifiedById: USER });
        }
      };
      return org;
    }

    const counts = (outcome: { objects: ForgeUndoObjectResult[] }): unknown[] =>
      outcome.objects.map((o) => [o.objectApiName, o.deleted, o.keptChanged]);

    it("names the stamp its deletes left on another part's record, which that part's removal then takes", async () => {
      const org = resumedClone();

      const resumed = await removeRunRecords(
        org,
        RESUMED,
        options({ otherParts: [{ plan: KILLED, span: KILLED_SPAN }] }),
      );
      const restamped = String((org.rows.get('Opportunity') ?? [])[0].LastModifiedDate);
      const killed = await removeRunRecords(
        org,
        KILLED,
        options({ removalStamps: resumed.otherPartStamps?.[0] }),
      );

      expect(counts(resumed)).toEqual([['OpportunityContactRole', 1, 0]]);
      expect(Date.parse(restamped)).toBeGreaterThan(Date.parse(RUN_ENDED));
      expect(resumed.otherPartStamps).toEqual([{ [OPPORTUNITY]: restamped }]);
      // Of the part removed, nothing is left to stamp.
      expect(resumed.stamps).toEqual({});
      expect(counts(killed)).toEqual([
        ['Opportunity', 1, 0],
        ['Contact', 1, 0],
      ]);
      expect([...org.rows.values()].flat()).toEqual([]);
    });

    it('without it, the other part kept the record its deletes restamped as changed since', async () => {
      // What the panel did before: each part's removal saw its own records alone.
      const org = resumedClone();

      const resumed = await removeRunRecords(org, RESUMED, options());
      const killed = await removeRunRecords(org, KILLED, options());

      expect(resumed.otherPartStamps).toBeUndefined();
      expect(counts(killed)).toEqual([
        ['Opportunity', 0, 1],
        ['Contact', 1, 0],
      ]);
    });

    it('names no stamp for a record of another part someone changed since that part, which stays a change', async () => {
      const org = resumedClone();
      // A colleague edits the opportunity after the killed part, before any removal.
      Object.assign((org.rows.get('Opportunity') ?? [])[0], {
        LastModifiedDate: AFTER_RUN,
        LastModifiedById: COLLEAGUE,
      });

      const resumed = await removeRunRecords(
        org,
        RESUMED,
        options({ otherParts: [{ plan: KILLED, span: KILLED_SPAN }] }),
      );
      const killed = await removeRunRecords(
        org,
        KILLED,
        options({ removalStamps: resumed.otherPartStamps?.[0] }),
      );

      expect(resumed.otherPartStamps).toEqual([{}]);
      expect(counts(killed)).toEqual([
        ['Opportunity', 0, 1],
        ['Contact', 1, 0],
      ]);
      expect(org.has('Opportunity', OPPORTUNITY)).toBe(true);
    });

    it('names no stamp either for one someone changed while that part was still writing, which its removal then keeps', async () => {
      const org = resumedClone();
      Object.assign((org.rows.get('Opportunity') ?? [])[0], {
        LastModifiedDate: new Date(Date.parse(RUN_ENDED) - 1_000).toISOString(),
        LastModifiedById: COLLEAGUE,
      });
      const asked = { runUserId: USER, readWhoChanged: true } as const;

      const resumed = await removeRunRecords(
        org,
        RESUMED,
        options({ ...asked, otherParts: [{ plan: KILLED, span: KILLED_SPAN }] }),
      );
      const killed = await removeRunRecords(
        org,
        KILLED,
        options({ ...asked, removalStamps: resumed.otherPartStamps?.[0] }),
      );

      expect(resumed.otherPartStamps).toEqual([{}]);
      expect(counts(killed)).toEqual([
        ['Opportunity', 0, 1],
        ['Contact', 1, 0],
      ]);
    });

    it.each([
      ['a colleague changed as the last call of that part was landing', COLLEAGUE],
      ['that call dated anew', USER],
    ])('reads the record of another part %s for whose it is', async (_what, by) => {
      const org = resumedClone();
      const opportunity = (org.rows.get('Opportunity') ?? [])[0];
      Object.assign(opportunity, { LastModifiedDate: DURING_RUN, LastModifiedById: by });
      const span = { ...KILLED_SPAN, runStoppedAt: new Date(Date.parse(DURING_RUN) - 1_000) };

      const resumed = await removeRunRecords(
        org,
        RESUMED,
        options({ runUserId: USER, otherParts: [{ plan: KILLED, span }] }),
      );

      const restamped = String(opportunity.LastModifiedDate);
      expect(Date.parse(restamped)).toBeGreaterThan(Date.parse(RUN_ENDED));
      expect(resumed.otherPartStamps).toEqual([by === USER ? { [OPPORTUNITY]: restamped } : {}]);
    });

    it.each([
      ['left as that call made it', 0, true],
      ['the run’s user changed seconds after', 5, false],
    ])(
      'reads the record a call of another part made late, %s, for whose it is',
      async (...made) => {
        const [, seconds, left] = made;
        const org = resumedClone();
        const opportunity = (org.rows.get('Opportunity') ?? [])[0];
        const landed = Date.parse(RUN_ENDED) + 60_000;
        Object.assign(opportunity, {
          CreatedDate: new Date(landed).toISOString(),
          LastModifiedDate: new Date(landed + seconds * 1_000).toISOString(),
        });
        const foundSince = [{ objectApiName: 'Opportunity', ids: [OPPORTUNITY] }];

        const resumed = await removeRunRecords(
          org,
          RESUMED,
          options({
            runUserId: USER,
            otherParts: [{ plan: KILLED, span: { ...KILLED_SPAN, foundSince } }],
          }),
        );

        const restamped = String(opportunity.LastModifiedDate);
        expect(Date.parse(restamped)).toBeGreaterThan(landed + 5_000);
        expect(resumed.otherPartStamps).toEqual([left ? { [OPPORTUNITY]: restamped } : {}]);
      },
    );

    it('takes a stamp an earlier removal left on the other part for its own, as that part reads it', async () => {
      const org = resumedClone();
      // An earlier removal of the killed part stamped the opportunity.
      const earlier = '2026-09-21T09:00:00.000+0000';
      Object.assign((org.rows.get('Opportunity') ?? [])[0], {
        LastModifiedDate: earlier,
        LastModifiedById: USER,
      });

      const resumed = await removeRunRecords(
        org,
        RESUMED,
        options({
          otherParts: [
            { plan: KILLED, span: KILLED_SPAN, removalStamps: { [OPPORTUNITY]: earlier } },
          ],
        }),
      );

      expect(resumed.otherPartStamps).toEqual([
        { [OPPORTUNITY]: String((org.rows.get('Opportunity') ?? [])[0].LastModifiedDate) },
      ]);
    });

    it('names no stamp on a record of another part a colleague modified last, after its deletes', async () => {
      const org = resumedClone();
      const rollUp = org.onDelete;
      org.onDelete = (object, row) => {
        rollUp?.(object, row);
        const opportunity = (org.rows.get('Opportunity') ?? [])[0];
        if (object === 'OpportunityContactRole' && opportunity) {
          Object.assign(opportunity, { LastModifiedDate: org.now(), LastModifiedById: COLLEAGUE });
        }
      };

      const resumed = await removeRunRecords(
        org,
        RESUMED,
        options({ otherParts: [{ plan: KILLED, span: KILLED_SPAN }] }),
      );

      expect(resumed.otherPartStamps).toEqual([{}]);
    });

    it('reads the other parts before its first delete', async () => {
      const org = resumedClone();
      /** How many deletes had gone each time the other part's opportunity was read. */
      const deletesBefore: number[] = [];
      org.onQuery = (soql) => {
        if (soql.startsWith('SELECT Id, LastModifiedDate FROM Opportunity ')) {
          deletesBefore.push(org.deletes.length);
        }
      };

      await removeRunRecords(
        org,
        RESUMED,
        options({ otherParts: [{ plan: KILLED, span: KILLED_SPAN }] }),
      );

      expect(deletesBefore).toEqual([0]);
    });

    it('leaves every record where it is when stopped while it reads the other parts, and stamps none', async () => {
      const org = resumedClone();
      const stop = new AbortController();
      org.onQuery = (soql) => {
        if (soql.startsWith('SELECT Id, LastModifiedDate FROM Opportunity ')) stop.abort();
      };

      const outcome = await removeRunRecords(
        org,
        RESUMED,
        options({ otherParts: [{ plan: KILLED, span: KILLED_SPAN }], signal: stop.signal }),
      );

      expect(outcome).toMatchObject({ cancelled: true, stamps: {} });
      expect(outcome.otherPartStamps).toBeUndefined();
      expect(org.deletes).toEqual([]);
    });

    it('stamps nothing of a part whose end cannot be read on the org’s clock', async () => {
      const org = resumedClone();

      const resumed = await removeRunRecords(
        org,
        RESUMED,
        options({ otherParts: [{ plan: KILLED, span: { runDurationMs: 60_000 } }] }),
      );

      expect(resumed.otherPartStamps).toEqual([{}]);
    });
  });

  describe("the org's clock, never this machine's", () => {
    /** A run's opportunity and line item, whose delete the org answers with a feed item. */
    function opportunityWithLineItem() {
      const org = new FakeOrg();
      const opportunity = id('006', 1);
      org.relationships.set('Opportunity', [
        { childSObject: 'OpportunityLineItem', field: 'OpportunityId', cascadeDelete: true },
        { childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true },
      ]);
      org.add('Opportunity', runRow(opportunity));
      org.add('OpportunityLineItem', runRow(id('00k', 1), { OpportunityId: opportunity }));
      // The amount the line item made changes, and feed tracking says so,
      // dated by the org.
      org.onDelete = (object) => {
        if (object !== 'OpportunityLineItem') return;
        const now = org.now();
        org.add('FeedItem', {
          Id: id('0D5', 1),
          ParentId: opportunity,
          CreatedDate: now,
          LastModifiedDate: now,
          CreatedById: USER,
        });
      };
      const plan = [
        { objectApiName: 'OpportunityLineItem', ids: [id('00k', 1)] },
        { objectApiName: 'Opportunity', ids: [opportunity] },
      ];
      return { org, opportunity, plan };
    }

    it('dates its own start by the org: what the org records about it goes, the org half a minute behind', async () => {
      const { org, opportunity, plan } = opportunityWithLineItem();
      org.clockAheadMs = -30_000;

      const outcome = await removeRunRecords(org, plan, options());

      expect(outcome.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0 });
      expect(org.has('Opportunity', opportunity)).toBe(false);
    });

    it('never takes for its own what someone added just before it started, the org half a minute ahead', async () => {
      const { org, plan } = accountWithContacts();
      org.clockAheadMs = 30_000;
      const tenSecondsAgo = new Date(Date.parse(org.now()) - 10_000).toISOString();
      org.add('Task', {
        Id: id('00T', 1),
        WhatId: id('001', 1),
        CreatedDate: tenSecondsAgo,
        LastModifiedDate: tenSecondsAgo,
      });

      const outcome = await removeRunRecords(org, plan, options());

      expect(outcome.objects[1]).toMatchObject({ deleted: 0, keptDependents: 1, heldBy: ['Task'] });
      expect(org.has('Task', id('00T', 1))).toBe(true);
    });

    it('takes nothing for its own when the org does not tell its clock', async () => {
      const { org, opportunity, plan } = opportunityWithLineItem();
      org.serverTime = async () => {
        throw new Error('INVALID_SESSION_ID: Session expired or invalid');
      };

      const outcome = await removeRunRecords(org, plan, options());

      expect(outcome.objects[1]).toMatchObject({
        deleted: 0,
        keptDependents: 1,
        heldBy: ['FeedItem'],
      });
      expect(org.has('Opportunity', opportunity)).toBe(true);
      // Nor for a later removal's.
      expect(outcome.span).toBeUndefined();
    });

    it("dates a run that kept no dates by its records': from the first created, for as long as it took", async () => {
      // Created on the org's clock at 10:00:02, whatever this machine's said;
      // one contact updated by the run three seconds in, one by someone a
      // minute later; a task a flow opened on the account as it went.
      const at = (seconds: number): string =>
        new Date(Date.parse('2026-09-20T10:00:00.000Z') + seconds * 1000).toISOString();
      const org = new FakeOrg();
      org.relationships.set('Account', ACCOUNT_CHILDREN);
      org.add('Account', { Id: id('001', 1), CreatedDate: at(2), LastModifiedDate: at(2) });
      org.add(
        'Contact',
        { Id: id('003', 1), AccountId: id('001', 1), CreatedDate: at(3), LastModifiedDate: at(5) },
        { Id: id('003', 2), AccountId: id('001', 1), CreatedDate: at(3), LastModifiedDate: at(62) },
      );
      org.add('Task', {
        Id: id('00T', 1),
        WhatId: id('001', 1),
        CreatedDate: at(4),
        LastModifiedDate: at(4),
      });
      const plan = [
        { objectApiName: 'Contact', ids: [id('003', 1), id('003', 2)] },
        { objectApiName: 'Account', ids: [id('001', 1)] },
      ];

      const outcome = await removeRunRecords(org, plan, {
        runDurationMs: 5_000,
        includeChanged: false,
      });

      expect(outcome.objects).toEqual([
        expect.objectContaining({ objectApiName: 'Contact', deleted: 1, keptChanged: 1 }),
        // Held by the contact changed since, and by nothing that came with the run.
        expect.objectContaining({
          objectApiName: 'Account',
          keptDependents: 1,
          heldBy: ['Contact'],
        }),
      ]);
      expect(org.has('Contact', id('003', 1))).toBe(false);
    });

    it('dates a run that kept no dates by when it was recorded: what changed after it ended stays, however long it read', async () => {
      // Four minutes of reading the source, one of writing, recorded as it
      // ended on a machine whose clock agrees with the org's. Two minutes
      // later a colleague edited a contact and logged a task on the account.
      const at = (minutes: number): string =>
        new Date(Date.parse('2026-09-20T10:00:00.000Z') + minutes * 60_000).toISOString();
      const org = new FakeOrg();
      org.relationships.set('Account', ACCOUNT_CHILDREN);
      org.add('Account', { Id: id('001', 1), CreatedDate: at(4), LastModifiedDate: at(4) });
      org.add(
        'Contact',
        {
          Id: id('003', 1),
          AccountId: id('001', 1),
          CreatedDate: at(4.5),
          LastModifiedDate: at(5),
        },
        {
          Id: id('003', 2),
          AccountId: id('001', 1),
          CreatedDate: at(4.5),
          LastModifiedDate: at(7),
        },
      );
      org.add('Task', {
        Id: id('00T', 1),
        WhatId: id('001', 1),
        CreatedDate: at(7),
        LastModifiedDate: at(7),
        CreatedById: COLLEAGUE,
      });
      const plan = [
        { objectApiName: 'Contact', ids: [id('003', 1), id('003', 2)] },
        { objectApiName: 'Account', ids: [id('001', 1)] },
      ];

      const outcome = await removeRunRecords(org, plan, {
        runDurationMs: 5 * 60_000,
        runRecordedAt: new Date(at(5)),
        includeChanged: false,
      });

      expect(outcome.objects).toEqual([
        expect.objectContaining({ objectApiName: 'Contact', deleted: 1, keptChanged: 1 }),
        expect.objectContaining({
          objectApiName: 'Account',
          deleted: 0,
          keptDependents: 1,
          heldBy: ['Contact', 'Task'],
        }),
      ]);
      expect(org.has('Task', id('00T', 1))).toBe(true);
    });

    describe('a part dated by the clock of the machine that ran it, asked to end with its last write', () => {
      // A part of a clone cut and taken up, as its journal dates it: begun at
      // 10:00:00 and ended at 10:00:05 on a machine whose clock agrees with
      // the org's, which dates its writes to the second.
      const at = (seconds: number): string =>
        new Date(Date.parse('2026-09-20T10:00:00.000Z') + seconds * 1000).toISOString();
      const part = (overrides: Partial<RunRemovalOptions> = {}): RunRemovalOptions => ({
        runRecordedAt: new Date(at(5)),
        runDurationMs: 5_000,
        endedByItsWrites: true,
        includeChanged: false,
        ...overrides,
      });
      /** The part's account and contact, created at 10:00:01 and 10:00:02, as the run's user. */
      function accountAndContact(contactModified = at(2)) {
        const org = new FakeOrg();
        org.relationships.set('Account', ACCOUNT_CHILDREN);
        org.add('Account', {
          Id: id('001', 1),
          CreatedDate: at(1),
          LastModifiedDate: at(1),
          CreatedById: USER,
        });
        org.add('Contact', {
          Id: id('003', 1),
          AccountId: id('001', 1),
          CreatedDate: at(2),
          LastModifiedDate: contactModified,
          CreatedById: USER,
        });
        const plan = [
          { objectApiName: 'Contact', ids: [id('003', 1)] },
          { objectApiName: 'Account', ids: [id('001', 1)] },
        ];
        return { org, plan };
      }
      /** A task under the account, made at `seconds` as the run's user. */
      const taskAt = (org: FakeOrg, seconds: number): void =>
        org.add('Task', {
          Id: id('00T', 1),
          WhatId: id('001', 1),
          CreatedDate: at(seconds),
          LastModifiedDate: at(seconds),
          CreatedById: USER,
        });

      it("keeps a task the run's user made by hand eight seconds after the part ended, and the account it hangs from", async () => {
        const { org, plan } = accountAndContact();
        taskAt(org, 13);

        const outcome = await removeRunRecords(org, plan, part());

        expect(outcome.objects).toEqual([
          expect.objectContaining({ objectApiName: 'Contact', deleted: 1 }),
          expect.objectContaining({
            objectApiName: 'Account',
            deleted: 0,
            keptDependents: 1,
            heldBy: ['Task'],
          }),
        ]);
        expect(org.has('Task', id('00T', 1))).toBe(true);
      });

      it('takes what the org made in the second of the last write the org dated', async () => {
        const { org, plan } = accountAndContact();
        taskAt(org, 2);

        const outcome = await removeRunRecords(org, plan, part());

        expect(outcome.objects.map((o) => [o.objectApiName, o.deleted, o.keptDependents])).toEqual([
          ['Contact', 1, 0],
          ['Account', 1, 0],
        ]);
        expect(org.has('Task', id('00T', 1))).toBe(false);
      });

      it('ends with its second pass on its own records: what the org made as it filled in a lookup goes', async () => {
        // The contact's lookup filled in at 10:00:04, after the part's last
        // insert; a flow opened a task on the account as the contact changed.
        const { org, plan } = accountAndContact(at(4));
        taskAt(org, 4);

        const outcome = await removeRunRecords(org, plan, part());

        expect(outcome.objects.map((o) => [o.objectApiName, o.deleted, o.keptChanged])).toEqual([
          ['Contact', 1, 0],
          ['Account', 1, 0],
        ]);
        expect(org.has('Task', id('00T', 1))).toBe(false);
      });

      it('keeps ten seconds of leeway after the part where the org dated none of its writes within it', async () => {
        // Audit fields copied from the source: the account says 2019.
        const org = new FakeOrg();
        org.relationships.set('Account', ACCOUNT_CHILDREN);
        org.add('Account', {
          Id: id('001', 1),
          CreatedDate: '2019-05-01T08:00:00.000+0000',
          LastModifiedDate: '2019-05-01T08:00:00.000+0000',
          CreatedById: USER,
        });
        taskAt(org, 13);

        const outcome = await removeRunRecords(
          org,
          [{ objectApiName: 'Account', ids: [id('001', 1)] }],
          part({ runUserId: USER }),
        );

        expect(outcome.objects[0]).toMatchObject({ deleted: 1, keptDependents: 0 });
        expect(org.has('Task', id('00T', 1))).toBe(false);
      });

      it('ends no earlier than the Bulk API job the part closed, as the org dated its end: the feed items made a second after its last batch go with their cases', async () => {
        // Run for real: a clone was killed as its job of cases closed; the job
        // wrote its last batch at 17:38:44 and ended at 17:38:47, and the
        // platform made a feed item under each of those cases at 17:38:45, as
        // the run's user. The part's journal ends with the job's end, read
        // back since, on the machine's clock (17:38:46.933). Ended with its
        // last write, the removal kept the 120 cases of that batch for them.
        const org = new FakeOrg();
        org.relationships.set('Case', [
          { childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true },
        ]);
        const dated = (time: string) => `2026-11-13T${time}.000+0000`;
        const cases = [
          ['17:38:34', 1],
          ['17:38:42', 2],
          ['17:38:44', 3],
          ['17:38:44', 4],
        ] as const;
        for (const [time, n] of cases) {
          org.add('Case', {
            Id: id('500', n),
            CreatedDate: dated(time),
            LastModifiedDate: dated(time),
            CreatedById: USER,
          });
          org.add('FeedItem', {
            Id: id('0D5', n),
            ParentId: id('500', n),
            CreatedDate: dated(time === '17:38:44' ? '17:38:45' : time),
            LastModifiedDate: dated(time === '17:38:44' ? '17:38:45' : time),
            CreatedById: USER,
          });
        }
        const plan = [{ objectApiName: 'Case', ids: cases.map(([, n]) => id('500', n)) }];
        const span = {
          runRecordedAt: new Date('2026-11-13T17:38:46.933Z'),
          runDurationMs: 2 * 60_000 + 11_653,
          endedByItsWrites: true,
          includeChanged: false,
        };

        const outcome = await removeRunRecords(org, plan, {
          ...span,
          writtenUntil: new Date('2026-11-13T17:38:47.000Z'),
        });

        expect(outcome.objects[0]).toMatchObject({ deleted: 4, keptChanged: 0, keptDependents: 0 });
        expect(org.has('FeedItem', id('0D5', 3))).toBe(false);
      });

      it.each([
        ['keeps the account a colleague changed', COLLEAGUE, false],
        ['takes the account the job dated anew', USER, true],
      ])('%s while the job of a part that had stopped went on', async (_what, by, goes) => {
        const { org, plan } = accountAndContact();
        const [account] = org.rows.get('Account') ?? [];
        const since = (seconds: number) => new Date(Date.parse(RUN_ENDED) + seconds * 1_000);
        Object.assign(account, {
          LastModifiedDate: since(20).toISOString(),
          LastModifiedById: by,
        });

        await removeRunRecords(
          org,
          plan,
          part({
            runUserId: USER,
            // When the job ended, on this machine's clock and as the org dated it.
            runRecordedAt: since(30),
            writtenUntil: since(30),
            runStoppedAt: since(0),
          }),
        );

        expect(org.has('Account', String(account.Id))).toBe(!goes);
      });

      it('unasked, a run dated by when it was recorded keeps its ten seconds of leeway', async () => {
        const { org, plan } = accountAndContact();
        taskAt(org, 13);

        const outcome = await removeRunRecords(org, plan, part({ endedByItsWrites: undefined }));

        expect(outcome.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0 });
        expect(org.has('Task', id('00T', 1))).toBe(false);
      });
    });

    it('starts a run that kept no dates when it began, not at the creation dates it copied from the source', async () => {
      // The run's user may set audit fields in both orgs, so its account
      // carries the source's creation date, years before the run. A contact
      // created two months before the run was moved under it since.
      const org = new FakeOrg();
      org.relationships.set('Account', ACCOUNT_CHILDREN);
      org.add('Account', {
        Id: id('001', 1),
        CreatedDate: '2019-05-01T08:00:00.000+0000',
        LastModifiedDate: '2019-06-01T08:00:00.000+0000',
      });
      org.add('Contact', {
        Id: id('003', 9),
        AccountId: id('001', 1),
        CreatedDate: '2026-07-20T09:00:00.000+0000',
        LastModifiedDate: AFTER_RUN,
        CreatedById: COLLEAGUE,
      });

      const outcome = await removeRunRecords(
        org,
        [{ objectApiName: 'Account', ids: [id('001', 1)] }],
        { runDurationMs: 5 * 60_000, runRecordedAt: new Date(RUN_ENDED), includeChanged: true },
      );

      // The run never made it: asking for what changed since the run does not reach it.
      expect(outcome.objects[0]).toMatchObject({
        deleted: 0,
        keptDependents: 1,
        heldBy: ['Contact'],
      });
      expect(org.has('Contact', id('003', 9))).toBe(true);
    });

    describe('with a task made under the account while the run wrote, by another user than the run’s', () => {
      const MADE = '2026-09-20T10:00:03.000+0000';

      /** The account of the run, and the task `UserType` made under it as the run wrote. */
      function taskBy(userType: string): { org: FakeOrg; plan: ForgeRunObjectRecords[] } {
        const { org, plan } = accountWithContacts();
        org.add('User', { Id: COLLEAGUE, UserType: userType });
        org.add('Task', {
          Id: id('00T', 1),
          WhatId: id('001', 1),
          CreatedDate: MADE,
          LastModifiedDate: MADE,
          CreatedById: COLLEAGUE,
          LastModifiedById: COLLEAGUE,
        });
        return { org, plan };
      }

      it('keeps a colleague’s, and the account it hangs from, unless told to include what changed', async () => {
        const { org, plan } = taskBy('Standard');

        const outcome = await removeRunRecords(org, plan, options({ runUserId: USER }));

        expect(outcome.objects[1]).toMatchObject({
          objectApiName: 'Account',
          deleted: 0,
          keptDependents: 1,
          heldBy: ['Task'],
        });
        expect(org.has('Task', id('00T', 1))).toBe(true);

        const asked = await removeRunRecords(
          org,
          [plan[1]],
          options({ runUserId: USER, includeChanged: true }),
        );
        expect(asked.objects[0]).toMatchObject({ deleted: 1 });
        expect(org.has('Task', id('00T', 1))).toBe(false);
      });

      it('lets go what the org’s own automation user made', async () => {
        const { org, plan } = taskBy('AutomatedProcess');

        const outcome = await removeRunRecords(org, plan, options({ runUserId: USER }));

        expect(outcome.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0 });
      });

      it('keeps it when the org does not say whose user that is', async () => {
        const { org, plan } = taskBy('AutomatedProcess');
        org.failingQueries.push(/ FROM User /);

        const outcome = await removeRunRecords(org, plan, options({ runUserId: USER }));

        expect(outcome.objects[1]).toMatchObject({ deleted: 0, keptDependents: 1 });
      });
    });

    it('keeps a parent someone else added a record under while the removal ran, and that record', async () => {
      // A colleague logs a task on the cloned account while the removal is
      // deleting its contacts: created once the removal started, and still
      // not the removal's doing.
      const { org, plan } = accountWithContacts();
      org.onDelete = (object) => {
        if (object !== 'Contact' || org.has('Task', id('00T', 1))) return;
        const now = org.now();
        org.add('Task', {
          Id: id('00T', 1),
          WhatId: id('001', 1),
          CreatedDate: now,
          LastModifiedDate: now,
          CreatedById: COLLEAGUE,
        });
      };

      const outcome = await removeRunRecords(org, plan, options());

      expect(outcome.objects[1]).toMatchObject({
        objectApiName: 'Account',
        deleted: 0,
        keptDependents: 1,
        heldBy: ['Task'],
      });
      expect(org.has('Task', id('00T', 1))).toBe(true);
    });

    it('takes nothing for its own when the org does not say who it runs as', async () => {
      const { org, opportunity, plan } = opportunityWithLineItem();
      org.userId = async () => {
        throw new Error('INVALID_SESSION_ID: Session expired or invalid');
      };

      const outcome = await removeRunRecords(org, plan, options());

      expect(outcome.objects[1]).toMatchObject({
        deleted: 0,
        keptDependents: 1,
        heldBy: ['FeedItem'],
      });
      expect(org.has('Opportunity', opportunity)).toBe(true);
    });
  });

  it.each(['DuplicateRecordSet', 'DuplicateRecordItem'])(
    'deletes nothing when the network cuts its read of %s: once the records are gone, nothing tells their sets',
    async (object) => {
      const { org, plan } = accountWithContacts();
      org.add('DuplicateRecordSet', {
        Id: id('0GK', 1),
        CreatedDate: DURING_RUN,
        LastModifiedDate: DURING_RUN,
        LastModifiedById: USER,
      });
      const query = org.query.bind(org);
      const cut = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      org.query = async (soql) => {
        if (soql.includes(`FROM ${object} `)) throw cut;
        return query(soql);
      };

      await expect(removeRunRecords(org, plan, options({ runUserId: USER }))).rejects.toThrow(
        /duplicate rules of the target reported .* \(socket hang up\): nothing was deleted\. Delete them again/,
      );
      expect(org.has('Account', id('001', 1))).toBe(true);
    },
  );

  it('lets a duplicate rule report on a run record go with it, whenever the platform wrote it', async () => {
    // The rule matched the cloned account with accounts the org held and
    // added it to their set a second after the run's last write.
    const { org, plan } = accountWithContacts();
    org.relationships.set('Account', [
      ...ACCOUNT_CHILDREN,
      { childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true },
    ]);
    const aSecondAfter = new Date(Date.parse(RUN_ENDED) + 1_000).toISOString();
    org.add('DuplicateRecordItem', {
      Id: id('0GL', 1),
      RecordId: id('001', 1),
      DuplicateRecordSetId: id('0GK', 1),
      CreatedDate: aSecondAfter,
      LastModifiedDate: aSecondAfter,
    });

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0, heldBy: [] });
    expect(org.has('Account', id('001', 1))).toBe(false);
    expect(org.has('DuplicateRecordItem', id('0GL', 1))).toBe(false);
  });

  describe('with the post of a change on the account, a second after the run’s last write', () => {
    /** The account of the run, a feed tracking it: one post on it, `after` ms past the run's end. */
    const tracked = (type: string, after: number, creator = USER) => {
      const { org, plan } = accountWithContacts();
      org.relationships.set('Account', [
        ...ACCOUNT_CHILDREN,
        { childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true },
      ]);
      const posted = new Date(Date.parse(RUN_ENDED) + after).toISOString();
      org.add('FeedItem', {
        Id: id('0D5', 1),
        ParentId: id('001', 1),
        Type: type,
        CommentCount: 0,
        LikeCount: 0,
        CreatedById: creator,
        CreatedDate: posted,
        LastModifiedDate: posted,
      });
      return { org, plan };
    };

    it.each(['TrackedChange', 'ChangeStatusPost'])(
      'takes the account with its %s, the platform’s word of the run’s own write',
      async (type) => {
        // The run gave the account a field back in its last write: the post the
        // platform wrote of it, a second later, held the account back as added
        // since the run.
        const { org, plan } = tracked(type, 1_000);

        const outcome = await removeRunRecords(org, plan, options({ runUserId: USER }));

        expect(outcome.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0, heldBy: [] });
        expect(outcome.objects[1].cameAlong).toBeUndefined();
        expect(org.has('Account', id('001', 1))).toBe(false);
        expect(org.has('FeedItem', id('0D5', 1))).toBe(false);
      },
    );

    it.each([
      ['a colleague', 1_000, COLLEAGUE],
      ['another run, an hour later', 3_600_000, USER],
    ])(
      'takes the account with the tracked change of a write by %s, which nobody answered',
      async (_, after, creator) => {
        const { org, plan } = tracked('TrackedChange', after, creator);

        const outcome = await removeRunRecords(org, plan, options({ runUserId: USER }));

        expect(outcome.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0, heldBy: [] });
        expect(outcome.objects[1].cameAlong).toBeUndefined();
        expect(org.has('Account', id('001', 1))).toBe(false);
      },
    );

    it.each([
      ['of a status changed by a colleague', 'ChangeStatusPost', 1_000, COLLEAGUE],
      ['of a status changed five seconds after', 'ChangeStatusPost', 5_000, USER],
      ['of text', 'TextPost', 1_000, USER],
    ])('keeps the account under a post %s', async (_, type, after, creator) => {
      const { org, plan } = tracked(type, after, creator);

      const outcome = await removeRunRecords(org, plan, options({ runUserId: USER }));

      expect(outcome.objects[1]).toMatchObject({ deleted: 0, keptDependents: 1 });
      expect(org.has('Account', id('001', 1))).toBe(true);
      expect(org.has('FeedItem', id('0D5', 1))).toBe(true);
    });
  });

  it('says how many of the run records are settled as it goes', async () => {
    const { org, plan } = accountWithContacts();
    const progress: Array<[number, number, string]> = [];

    await removeRunRecords(
      org,
      plan,
      options({ onProgress: (s, t, o) => progress.push([s, t, o]) }),
    );

    expect(progress.at(-1)).toEqual([3, 3, 'Account']);
    expect(progress.map(([settled]) => settled)).toEqual(
      [...progress.map(([s]) => s)].sort((a, b) => a - b),
    );
  });
});

describe('takenAlong', () => {
  const seenAll = (): boolean => true;

  it('names the refused records the org no longer holds, whichever length their id comes back in', async () => {
    const refused = [id('0ER', 1), id('0ER', 2), id('0ER', 3)];

    const readBack = await takenAlong(
      refused,
      async () => [{ Id: refused[1].slice(0, 15) }],
      seenAll,
    );

    expect(readBack).toEqual({ gone: [refused[0], refused[2]], unchecked: [] });
  });

  it('takes none for gone when they cannot be read, says so, and reads nothing for none', async () => {
    const failing = vi.fn(async (): Promise<Array<Record<string, unknown>>> => {
      throw new Error('REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.');
    });
    const idle = vi.fn(async (): Promise<Array<Record<string, unknown>>> => []);

    await expect(takenAlong([id('0ER', 1)], failing, seenAll)).resolves.toEqual({
      gone: [],
      unchecked: [id('0ER', 1)],
      failure: 'REQUEST_LIMIT_EXCEEDED: TotalRequests Limit exceeded.',
    });
    await expect(takenAlong([], idle, seenAll)).resolves.toEqual({ gone: [], unchecked: [] });
    expect(idle).not.toHaveBeenCalled();
  });

  it('never takes for gone a record the session did not read before: it may be out of its sight', async () => {
    // A query does not answer a record a sharing rule hides any more than a
    // deleted one: only a record the session read before its delete, and
    // misses now, went with a parent.
    const refused = [id('0ER', 1), id('0ER', 2)];

    const readBack = await takenAlong(
      refused,
      async () => [],
      (recordId) => recordId === refused[0],
    );

    expect(readBack).toEqual({ gone: [refused[0]], unchecked: [refused[1]] });
  });
});

describe('objectsRemovedOf', () => {
  it('adds the duplicate record sets a removal takes when the run kept its user, and none otherwise', () => {
    // Taken by the removal (`duplicateSetsOf`), the sets were read for
    // nothing the target runs as they go.
    expect(objectsRemovedOf(['Account', 'Contact'], [], { userKept: true })).toEqual([
      'Account',
      'Contact',
      'DuplicateRecordSet',
    ]);
    expect(objectsRemovedOf(['Account', 'Contact'])).toEqual(['Account', 'Contact']);
    // Nothing of the run left to remove, no set goes either.
    expect(objectsRemovedOf([], [], { userKept: true })).toEqual([]);
  });
});

describe('runSpanOf', () => {
  const run = {
    duration: 300_000,
    timestamp: RUN_ENDED,
    changedAsItWrote: [id('001', 2)],
  };

  it('is the one the target dated, with what someone changed meanwhile as it says it', () => {
    const [first, last] = [RUN_STARTED, RUN_ENDED];
    const changedAsItWrote = [id('001', 1)];
    expect(runSpanOf({ first, last, changedAsItWrote }, run)).toEqual({
      runStartedAt: new Date(first),
      runEndedAt: new Date(last),
      changedAsItWrote,
    });
  });

  it('is how long the run took and when it was recorded once the target dated nothing', () => {
    expect(runSpanOf(undefined, run)).toEqual({
      runDurationMs: 300_000,
      runRecordedAt: new Date(RUN_ENDED),
      changedAsItWrote: [id('001', 2)],
    });
  });
});

describe('setBackToDraftOf', () => {
  it('names the objects whose records past Draft a removal sets back to Draft, and not a contract, deleted as it stands', () => {
    expect(setBackToDraftOf(['Account', 'Order', 'Contract', 'OrderItem'])).toEqual(['Order']);
  });
});

describe('removeRunRecords — what the target automation made under the run records', () => {
  /** Late in the run: the account a record hangs from, written as the run's user. */
  const ACCOUNT_WRITTEN = '2026-09-20T10:04:30.000+0000';
  /** Ten seconds after the run's last write: what a save's automation writes once it is committed. */
  const JUST_AFTER_RUN = '2026-09-20T10:05:10.000+0000';
  /** Five minutes after: a sweep lists it as late. */
  const LONG_AFTER_RUN = '2026-09-20T10:10:00.000+0000';
  /** A user the run wrote as, other than the one the removal runs as. */
  const RUN_USER = id('005', 3);

  const TASK = id('00T', 1);
  const ACCOUNT = id('001', 1);
  const PLAN = [{ objectApiName: 'Account', ids: [ACCOUNT] }];

  /** An account the run created, and a task as `task` says hanging from it. */
  function accountWithTask(
    task: Record<string, unknown>,
    accountBy = USER,
    accountWritten = ACCOUNT_WRITTEN,
  ): FakeOrg {
    const org = new FakeOrg();
    org.relationships.set('Account', [
      { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
    ]);
    org.add(
      'Account',
      runRow(ACCOUNT, {
        CreatedDate: accountWritten,
        LastModifiedDate: accountWritten,
        CreatedById: accountBy,
      }),
    );
    org.add('Task', { Id: TASK, WhatId: ACCOUNT, ...task });
    return org;
  }

  const madeJustAfter = {
    CreatedDate: JUST_AFTER_RUN,
    LastModifiedDate: JUST_AFTER_RUN,
    CreatedById: USER,
    LastModifiedById: USER,
  };

  it('counts apart the records held only by what the run user created under them within a minute', async () => {
    const org = accountWithTask(madeJustAfter);

    const outcome = await removeRunRecords(org, PLAN, options());

    expect(outcome.objects[0]).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Task'],
      heldByAutomation: 1,
      automationHolders: ['Task'],
    });
    // The account read once for when, and by whom, it was created.
    const anchorRead = `SELECT Id, CreatedDate, CreatedById FROM Account WHERE Id IN ('${ACCOUNT}')`;
    expect(org.queries.filter((q) => q === anchorRead)).toHaveLength(1);
  });

  it('says apart those held by what was created after the run’s last write: the automation run late, or a person working as the run’s user', async () => {
    // Live, a contact role made by hand five seconds after a cut part's last
    // write held its contact back, and the removal said it was created
    // "during the run".
    const after = await removeRunRecords(accountWithTask(madeJustAfter), PLAN, options());
    // Ten seconds after the account, twenty before the run's last write, and
    // written again since as the run's user: left alone, it went with the run.
    const during = await removeRunRecords(
      accountWithTask({ ...madeJustAfter, CreatedDate: '2026-09-20T10:04:40.000+0000' }),
      PLAN,
      options(),
    );

    expect(after.objects[0]).toMatchObject({ heldByAutomation: 1, heldByAutomationAfterRun: 1 });
    expect(during.objects[0]).toMatchObject({ heldByAutomation: 1 });
    expect(during.objects[0].heldByAutomationAfterRun).toBeUndefined();
  });

  it('counts none for a record a colleague created, one a sweep lists as late, or one a colleague changed', async () => {
    const byColleague = await removeRunRecords(
      accountWithTask({ ...madeJustAfter, CreatedById: COLLEAGUE, LastModifiedById: COLLEAGUE }),
      PLAN,
      options(),
    );
    const late = await removeRunRecords(
      accountWithTask({
        ...madeJustAfter,
        CreatedDate: LONG_AFTER_RUN,
        LastModifiedDate: LONG_AFTER_RUN,
      }),
      PLAN,
      options(),
    );
    const changedByColleague = await removeRunRecords(
      accountWithTask({
        ...madeJustAfter,
        LastModifiedDate: AFTER_RUN,
        LastModifiedById: COLLEAGUE,
      }),
      PLAN,
      options(),
    );
    // Within the run, but minutes after the account it hangs from.
    const lateUnderIt = await removeRunRecords(
      accountWithTask(
        { ...madeJustAfter, CreatedDate: DURING_RUN, LastModifiedDate: AFTER_RUN },
        USER,
        RUN_STARTED,
      ),
      PLAN,
      options(),
    );

    for (const outcome of [byColleague, late, changedByColleague, lateUnderIt]) {
      expect(outcome.objects[0]).toMatchObject({ keptDependents: 1, heldBy: ['Task'] });
      expect(outcome.objects[0].heldByAutomation).toBeUndefined();
      expect(outcome.objects[0].automationHolders).toBeUndefined();
    }
  });

  it('counts none for a record held by what the automation made, when something added since hangs from that in turn: a sweep keeps it', async () => {
    // Said held by the automation, the removal answered that --sweep took
    // what held the account; the sweep, finding a colleague's note under the
    // task, kept it, and the account stayed for it again.
    const org = accountWithTask(madeJustAfter);
    org.relationships.set('Task', [
      { childSObject: 'Task_Note__c', field: 'Task__c', cascadeDelete: true },
    ]);
    org.add('Task_Note__c', {
      Id: id('a0N', 1),
      Task__c: TASK,
      CreatedById: COLLEAGUE,
      CreatedDate: LONG_AFTER_RUN,
      LastModifiedDate: LONG_AFTER_RUN,
    });

    const outcome = await removeRunRecords(org, PLAN, options());

    expect(outcome.objects[0]).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Task', 'Task_Note__c'],
    });
    expect(outcome.objects[0].heldByAutomation).toBeUndefined();
    expect(org.has('Task_Note__c', id('a0N', 1))).toBe(true);
  });

  it('counts none for a record held through a restricted lookup by what the automation made, when something added since hangs from that: a sweep keeps it', async () => {
    // The task points at the account by a lookup the org refuses the
    // account's delete for: a sweep would delete it first, but keeps it for
    // the colleague's note under it, and the account stays for it.
    const restricted = (): FakeOrg => {
      const org = accountWithTask(madeJustAfter);
      org.relationships.set('Account', [
        { childSObject: 'Task', field: 'WhatId', cascadeDelete: false, restrictedDelete: true },
      ]);
      return org;
    };
    const bare = await removeRunRecords(restricted(), PLAN, options());
    expect(bare.objects[0]).toMatchObject({ keptDependents: 1, heldByAutomation: 1 });

    const org = restricted();
    org.relationships.set('Task', [
      { childSObject: 'Task_Note__c', field: 'Task__c', cascadeDelete: true },
    ]);
    org.add('Task_Note__c', {
      Id: id('a0N', 1),
      Task__c: TASK,
      CreatedById: COLLEAGUE,
      CreatedDate: LONG_AFTER_RUN,
      LastModifiedDate: LONG_AFTER_RUN,
    });

    const outcome = await removeRunRecords(org, PLAN, options());

    expect(outcome.objects[0]).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Task', 'Task_Note__c'],
    });
    expect(outcome.objects[0].heldByAutomation).toBeUndefined();
    expect(outcome.objects[0].automationHolders).toBeUndefined();
  });

  it('counts none for a record held by what the automation made, when a colleague made a record under that within the minute and the run kept no user: it stays, named', async () => {
    // With no user kept, what was made under one of the run's records
    // within the minute is the automation's whoever made it, until that
    // record says who wrote it: the note a colleague made by hand under the
    // automation's task passed for more of its work, and the account was
    // said held by the automation alone, which --sweep would take.
    const org = accountWithTask(madeJustAfter);
    org.relationships.set('Task', [
      { childSObject: 'Task_Note__c', field: 'Task__c', cascadeDelete: true },
    ]);
    org.add('Task_Note__c', {
      Id: id('a0N', 1),
      Task__c: TASK,
      ...madeJustAfter,
      CreatedById: COLLEAGUE,
      LastModifiedById: COLLEAGUE,
    });

    const outcome = await removeRunRecords(org, PLAN, options());

    expect(outcome.objects[0]).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Task', 'Task_Note__c'],
    });
    expect(outcome.objects[0].heldByAutomation).toBeUndefined();
    expect(outcome.objects[0].automationHolders).toBeUndefined();
    expect(org.has('Task_Note__c', id('a0N', 1))).toBe(true);
  });

  it('still counts held by the automation what only more of the automation’s work hangs from', async () => {
    const org = accountWithTask(madeJustAfter);
    org.relationships.set('Task', [
      { childSObject: 'Task_Note__c', field: 'Task__c', cascadeDelete: true },
    ]);
    org.add('Task_Note__c', { Id: id('a0N', 1), Task__c: TASK, ...madeJustAfter });

    const outcome = await removeRunRecords(org, PLAN, options());

    expect(outcome.objects[0]).toMatchObject({ keptDependents: 1, heldByAutomation: 1 });
  });

  it('counts none for a record held by anything else as well', async () => {
    const org = accountWithTask(madeJustAfter);
    org.relationships.set('Account', [
      { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    ]);
    org.add('Contact', {
      Id: id('003', 1),
      AccountId: ACCOUNT,
      CreatedDate: BEFORE_RUN,
      LastModifiedDate: BEFORE_RUN,
    });

    const outcome = await removeRunRecords(org, PLAN, options());

    expect(outcome.objects[0]).toMatchObject({ keptDependents: 1, heldBy: ['Task', 'Contact'] });
    expect(outcome.objects[0].heldByAutomation).toBeUndefined();
  });

  it('holds the automation to the user the run kept, where it kept one', async () => {
    // The run wrote as one user and the removal runs as another: what the
    // run's user created under the account is the automation's, what the
    // removal's user created is not.
    const asRunUser = await removeRunRecords(
      accountWithTask({ ...madeJustAfter, CreatedById: RUN_USER, LastModifiedById: RUN_USER }),
      PLAN,
      options({ runUserId: RUN_USER }),
    );
    const removalUserOrg = accountWithTask(madeJustAfter, RUN_USER);
    const asRemovalUser = await removeRunRecords(
      removalUserOrg,
      PLAN,
      options({ runUserId: RUN_USER }),
    );

    expect(asRunUser.objects[0]).toMatchObject({ heldByAutomation: 1 });
    expect(asRemovalUser.objects[0].heldByAutomation).toBeUndefined();
    // Told by the task alone: the account is not read for who wrote it.
    expect(
      removalUserOrg.queries.filter((q) => q.includes('CreatedDate, CreatedById FROM Account')),
    ).toEqual([]);
  });

  it('lets what a granted sweep found made for the run go along with the record it hangs from', async () => {
    // The sweep names them as the org answered it, eighteen characters; a
    // read may answer fifteen: either way, the same record.
    for (const made of [TASK, TASK.slice(0, 15)]) {
      const org = accountWithTask(madeJustAfter);

      const outcome = await removeRunRecords(
        org,
        PLAN,
        options({ automationMade: new Set([made]) }),
      );

      expect(outcome.objects[0]).toMatchObject({ deleted: 1, keptDependents: 0 });
      expect(removalStatus(outcome.objects, outcome.cancelled)).toBe('success');
      expect(org.has('Task', TASK)).toBe(false);
    }
  });

  it('reads what a granted sweep found made once the sweep has run, as `sweepParts` fills it', async () => {
    const org = accountWithTask(madeJustAfter);
    const automationMade = new Set<string>();

    const outcome = await removeRunRecords(
      org,
      PLAN,
      options({
        automationMade,
        sweep: async () => {
          automationMade.add(TASK);
          return false;
        },
      }),
    );

    expect(outcome.objects[0]).toMatchObject({ deleted: 1, keptDependents: 0 });
    expect(org.has('Task', TASK)).toBe(false);
  });

  it('still keeps a record whose delete what a granted sweep found made restricts', async () => {
    const org = accountWithTask(madeJustAfter);
    org.relationships.set('Account', [
      { childSObject: 'Task', field: 'WhatId', cascadeDelete: false, restrictedDelete: true },
    ]);

    const outcome = await removeRunRecords(org, PLAN, options({ automationMade: new Set([TASK]) }));

    expect(outcome.objects[0]).toMatchObject({ deleted: 0, keptDependents: 1 });
  });
});

describe('removeRunRecords — what came with the run under its records, and what hangs from that', () => {
  const ACCOUNT = id('001', 1);
  /** A contact the target's automation made under the run's account as the run wrote it. */
  const CAME = id('003', 3);
  const MEMBER = id('00v', 1);

  /**
   * The run's account and contacts, a contact that came with the run under
   * the account, and a campaign member under that contact: the org deletes a
   * contact's members with it, as it deletes an account's contacts.
   */
  function withMember(member: Record<string, unknown>): {
    org: FakeOrg;
    plan: ForgeRunObjectRecords[];
  } {
    const { org, plan } = accountWithContacts();
    org.relationships.set('Contact', [
      { childSObject: 'CampaignMember', field: 'ContactId', cascadeDelete: true },
    ]);
    org.add('Contact', runRow(CAME, { AccountId: ACCOUNT }));
    org.add('CampaignMember', { Id: MEMBER, ContactId: CAME, ...member });
    return { org, plan };
  }

  /** Added by someone else, after the run. */
  const ADDED_SINCE = {
    CreatedById: COLLEAGUE,
    CreatedDate: AFTER_RUN,
    LastModifiedDate: AFTER_RUN,
  };

  it('keeps the parent when what came with the run under it holds a record added since, and names both', async () => {
    // Read one level down, the contact went with the account, and the org
    // took along with it the campaign member a colleague had added: a Frozen
    // reload's purge said success.
    const { org, plan } = withMember(ADDED_SINCE);

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[0]).toMatchObject({ objectApiName: 'Contact', deleted: 2 });
    expect(outcome.objects[1]).toMatchObject({
      objectApiName: 'Account',
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Contact', 'CampaignMember'],
    });
    expect(org.has('Contact', CAME)).toBe(true);
    expect(org.has('CampaignMember', MEMBER)).toBe(true);
  });

  it('counts it kept in a preview asked what hangs from the records, deleting nothing', async () => {
    const { org, plan } = withMember(ADDED_SINCE);

    const outcome = await removeRunRecords(
      org,
      plan,
      options({ previewOnly: true, previewHeld: true }),
    );

    expect(outcome.preview?.objects[1]).toMatchObject({
      objectApiName: 'Account',
      toDelete: 0,
      keptDependents: 1,
      heldBy: ['Contact', 'CampaignMember'],
    });
    expect(org.deletes).toEqual([]);
  });

  it('takes it along when changes are included, and says what it took', async () => {
    const { org, plan } = withMember(ADDED_SINCE);

    const outcome = await removeRunRecords(org, plan, options({ includeChanged: true }));

    expect(outcome.objects[1]).toMatchObject({
      objectApiName: 'Account',
      deleted: 1,
      keptDependents: 0,
      tookAlong: { count: 1, objects: ['CampaignMember'] },
    });
    expect(org.has('CampaignMember', MEMBER)).toBe(false);
  });

  it('deletes the parent when what hangs a level further down came with the run too', async () => {
    const { org, plan } = withMember({ CreatedDate: DURING_RUN, LastModifiedDate: DURING_RUN });

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0 });
    expect(outcome.objects[1]).not.toHaveProperty('tookAlong');
    expect(org.has('CampaignMember', MEMBER)).toBe(false);
  });

  it('leaves what the caller says goes with its parent as it is, unread further down', async () => {
    // A reload names so the records of the other loads it replaces, whose own
    // removal reads them by their own load's dates.
    const { org, plan } = withMember(ADDED_SINCE);

    const outcome = await removeRunRecords(
      org,
      plan,
      options({ goesWithParent: (row) => row.Id === CAME }),
    );

    expect(outcome.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0 });
    // Named where it is counted: the other load's own removal.
    expect(outcome.objects[1]).not.toHaveProperty('cameAlong');
  });

  it('reads below what it is told goes with its parent when asked, as the undo of a rewind asks, and keeps the parent for what was added since', async () => {
    // The undo sends back to the bin what the rewind brought back, and what
    // came back with it goes along: a member added since under such a
    // contact went with it, unread.
    const { org, plan } = withMember(ADDED_SINCE);

    const outcome = await removeRunRecords(
      org,
      plan,
      options({ goesWithParent: (row) => row.Id === CAME, goesWithParentReadBelow: true }),
    );

    expect(outcome.objects[1]).toMatchObject({
      objectApiName: 'Account',
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Contact', 'CampaignMember'],
    });
    expect(org.has('CampaignMember', MEMBER)).toBe(true);
  });

  it('names what came with the run that the org took along with a record it deleted, down to what came with that', async () => {
    // Live, the contact the target's automation made with an account of a
    // load went with the account unnamed: "Contact: 4 deleted of 4" counted
    // the load's four, and nothing said a fifth had gone.
    const { org, plan } = withMember({ CreatedDate: DURING_RUN, LastModifiedDate: DURING_RUN });

    const outcome = await removeRunRecords(org, plan, options());

    expect(outcome.objects[0]).toMatchObject({ objectApiName: 'Contact', deleted: 2 });
    expect(outcome.objects[0]).not.toHaveProperty('cameAlong');
    expect(outcome.objects[1]).toMatchObject({
      objectApiName: 'Account',
      deleted: 1,
      cameAlong: { count: 2, objects: ['Contact', 'CampaignMember'] },
    });
    expect(outcome.objects[1]).not.toHaveProperty('tookAlong');
  });

  it('names apart, changes included, what came with the run and what was added since, both taken along', async () => {
    const { org, plan } = withMember(ADDED_SINCE);

    const outcome = await removeRunRecords(org, plan, options({ includeChanged: true }));

    expect(outcome.objects[1]).toMatchObject({
      objectApiName: 'Account',
      deleted: 1,
      tookAlong: { count: 1, objects: ['CampaignMember'] },
      cameAlong: { count: 1, objects: ['Contact'] },
    });
  });

  it('names none of what the removal itself made under a record it deleted, nor what it kept', async () => {
    // Created as the removal's user once it was under way: its own doing.
    const { org, plan } = accountWithContacts();
    org.add('Task', {
      Id: id('00T', 1),
      WhatId: ACCOUNT,
      CreatedById: USER,
      CreatedDate: '2099-01-01T00:00:00.000+0000',
      LastModifiedDate: '2099-01-01T00:00:00.000+0000',
    });
    const kept = withMember(ADDED_SINCE);

    const outcome = await removeRunRecords(org, plan, options());
    const held = await removeRunRecords(kept.org, kept.plan, options());

    expect(outcome.objects[1]).toMatchObject({ objectApiName: 'Account', deleted: 1 });
    expect(outcome.objects[1]).not.toHaveProperty('cameAlong');
    expect(held.objects[1]).toMatchObject({ objectApiName: 'Account', keptDependents: 1 });
    expect(held.objects[1]).not.toHaveProperty('cameAlong');
  });

  it('names the contact role the platform made with an opportunity, which a later part linked to, gone with the part’s contact', async () => {
    // Live (GC15 C1), a resume linked the role the platform wrote with the
    // cut part's opportunity; the cut part's removal deleted its contact,
    // the org took the role along, and neither part's removal named it.
    const CONTACT = id('003', 1);
    const ROLE = id('00K', 1);
    const org = new FakeOrg();
    org.relationships.set('Contact', [
      { childSObject: 'OpportunityContactRole', field: 'ContactId', cascadeDelete: true },
    ]);
    org.add('Contact', runRow(CONTACT));
    org.add('OpportunityContactRole', {
      Id: ROLE,
      ContactId: CONTACT,
      CreatedById: USER,
      CreatedDate: DURING_RUN,
      // The resume gave it the source's fields as it linked it.
      LastModifiedDate: '2026-09-20T10:20:00.000+0000',
    });

    const outcome = await removeRunRecords(
      org,
      [{ objectApiName: 'Contact', ids: [CONTACT] }],
      options({
        laterParts: [
          {
            span: {
              runStartedAt: new Date('2026-09-20T10:15:00.000Z'),
              runEndedAt: new Date('2026-09-20T10:25:00.000Z'),
            },
            linked: [ROLE],
          },
        ],
      }),
    );

    expect(outcome.objects[0]).toMatchObject({
      objectApiName: 'Contact',
      deleted: 1,
      keptDependents: 0,
      cameAlong: { count: 1, objects: ['OpportunityContactRole'] },
    });
    expect(org.has('OpportunityContactRole', ROLE)).toBe(false);
  });

  it.each([
    ['the part it stopped in wrote', DURING_RUN],
    ['the resume wrote', '2026-09-20T10:17:00.000+0000'],
  ])(
    'keeps a contact a colleague made under the run’s account as %s, which the resume linked to as a duplicate, and that account',
    async (_when, made) => {
      // Sent again alone, the clone's contact is refused as a duplicate of the
      // colleague's, and linked to it: read as made with the run from its
      // dates, theirs went with the account.
      const THEIRS = id('003', 7);
      const org = new FakeOrg();
      org.relationships.set('Account', ACCOUNT_CHILDREN);
      org.add('Account', runRow(ACCOUNT));
      org.add('User', { Id: COLLEAGUE, UserType: 'Standard' });
      org.add('Contact', {
        Id: THEIRS,
        AccountId: ACCOUNT,
        CreatedById: COLLEAGUE,
        LastModifiedById: COLLEAGUE,
        CreatedDate: made,
        LastModifiedDate: made,
      });

      const outcome = await removeRunRecords(
        org,
        [{ objectApiName: 'Account', ids: [ACCOUNT] }],
        options({
          runUserId: USER,
          laterParts: [
            {
              span: {
                runStartedAt: new Date('2026-09-20T10:15:00.000Z'),
                runEndedAt: new Date('2026-09-20T10:25:00.000Z'),
              },
              linked: [THEIRS],
            },
          ],
        }),
      );

      expect(outcome.objects[0]).toMatchObject({
        objectApiName: 'Account',
        deleted: 0,
        keptDependents: 1,
        heldBy: ['Contact'],
      });
      expect(org.has('Contact', THEIRS)).toBe(true);
      expect(org.has('Account', ACCOUNT)).toBe(true);
    },
  );

  describe('of a run that did not keep the user it wrote as', () => {
    const FLOW_ACCOUNT = id('001', 8);
    const FLOW_TASK = id('00T', 8);
    const THEIRS = id('003', 7);
    /**
     * Two accounts of the run, created at `accountsMade`: a colleague made a
     * contact under one, at `contactMade`, and a flow of the target's opened
     * a task under the other, as the user the run wrote as.
     */
    const withTheirs = (contactMade: string, accountsMade = DURING_RUN) => {
      const org = new FakeOrg();
      org.relationships.set('Account', ACCOUNT_CHILDREN);
      org.add(
        'Account',
        runRow(ACCOUNT, { CreatedDate: accountsMade }),
        runRow(FLOW_ACCOUNT, { CreatedDate: accountsMade }),
      );
      org.add('User', { Id: USER, UserType: 'Standard' }, { Id: COLLEAGUE, UserType: 'Standard' });
      org.add('Contact', {
        Id: THEIRS,
        AccountId: ACCOUNT,
        CreatedById: COLLEAGUE,
        LastModifiedById: COLLEAGUE,
        CreatedDate: contactMade,
        LastModifiedDate: contactMade,
      });
      org.add('Task', runRow(FLOW_TASK, { WhatId: FLOW_ACCOUNT }));
      return { org, plan: [{ objectApiName: 'Account', ids: [ACCOUNT, FLOW_ACCOUNT] }] };
    };
    const linkedByTheResume: Partial<RunRemovalOptions> = {
      laterParts: [
        {
          span: {
            runStartedAt: new Date('2026-09-20T10:15:00.000Z'),
            runEndedAt: new Date('2026-09-20T10:25:00.000Z'),
          },
          linked: [THEIRS],
        },
      ],
    };

    it.each([
      ['as the part it stopped in wrote', DURING_RUN, linkedByTheResume],
      ['as the resume wrote', '2026-09-20T10:17:00.000+0000', linkedByTheResume],
      ['as a run never cut wrote', DURING_RUN, {}],
    ])(
      'reads it from the run’s records: a contact a colleague made %s stays with its account, and what a flow made as that user goes',
      async (_when, made, later) => {
        // The run's user untold, nobody was asked who made the contact: it
        // went with the account, and the removal said nothing of it.
        const { org, plan } = withTheirs(made);

        const outcome = await removeRunRecords(org, plan, options(later));

        expect(outcome.objects[0]).toMatchObject({
          objectApiName: 'Account',
          deleted: 1,
          keptDependents: 1,
          heldBy: ['Contact'],
        });
        expect(org.has('Contact', THEIRS)).toBe(true);
        expect(org.has('Account', ACCOUNT)).toBe(true);
        expect(org.has('Account', FLOW_ACCOUNT)).toBe(false);
        expect(org.has('Task', FLOW_TASK)).toBe(false);
      },
    );

    it('keeps whatever someone made under its records when these do not tell it either, says so, and takes it with what changed', async () => {
      // Dated from the source, as a run that sets audit fields writes them,
      // its records may be written as created by anyone.
      const { org, plan } = withTheirs(DURING_RUN, BEFORE_RUN);
      org.add('User', { Id: id('005', 9), UserType: 'AutomatedProcess' });
      const PLATFORM_ACCOUNT = id('001', 9);
      org.add('Account', runRow(PLATFORM_ACCOUNT, { CreatedDate: BEFORE_RUN }));
      org.add(
        'Task',
        runRow(id('00T', 9), { WhatId: PLATFORM_ACCOUNT, CreatedById: id('005', 9) }),
      );
      plan[0].ids.push(PLATFORM_ACCOUNT);

      const outcome = await removeRunRecords(org, plan, options());

      expect(outcome.objects[0]).toMatchObject({
        objectApiName: 'Account',
        deleted: 1,
        keptDependents: 2,
      });
      expect([...(outcome.objects[0].heldBy ?? [])].sort()).toEqual(['Contact', 'Task']);
      expect(org.has('Contact', THEIRS)).toBe(true);
      expect(org.has('Task', FLOW_TASK)).toBe(true);
      // What the platform itself made comes with the run whoever it wrote as.
      expect(org.has('Account', PLATFORM_ACCOUNT)).toBe(false);

      const included = await removeRunRecords(org, plan, options({ includeChanged: true }));

      expect(included.objects[0]).toMatchObject({ deleted: 2, keptDependents: 0 });
      expect(org.has('Contact', THEIRS)).toBe(false);
    });

    it('asks nothing of who wrote it where nothing was made under its records, nor for a rewind, whose plan reads what it deletes', async () => {
      const bare = accountWithContacts();
      const rewound = withTheirs(DURING_RUN);

      await removeRunRecords(bare.org, bare.plan, options());
      const outcome = await removeRunRecords(
        rewound.org,
        rewound.plan,
        options({ alongAccepted: true }),
      );

      expect(bare.org.queries.filter((soql) => /SELECT Id, CreatedById/.test(soql))).toEqual([]);
      expect(outcome.objects[0]).toMatchObject({ deleted: 2, keptDependents: 0 });
      expect(rewound.org.queries.filter((soql) => soql.includes('UserType'))).toEqual([]);
    });
  });

  it('names neither the duplicate rule’s report on a record of the run nor a person account’s own contact among what came along, and both still go', async () => {
    // Each is the record's own other half, which the org deletes with it:
    // named, a removal said that a contact and a report "came along" with
    // every person account and every account a rule matched.
    const org = new FakeOrg();
    org.relationships.set('Account', [
      ...ACCOUNT_CHILDREN,
      { childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true },
    ]);
    org.fields.set('Account', ['Id', 'Name', 'IsPersonAccount']);
    org.add(
      'Account',
      runRow(ACCOUNT, { IsPersonAccount: false }),
      runRow(id('001', 2), { IsPersonAccount: true }),
    );
    org.add(
      'Contact',
      {
        Id: id('003', 1),
        AccountId: id('001', 2),
        IsPersonAccount: true,
        CreatedDate: DURING_RUN,
        LastModifiedDate: DURING_RUN,
      },
      // Made as the run wrote, under the business account: this one is named.
      { ...runRow(CAME, { AccountId: ACCOUNT }), IsPersonAccount: false },
    );
    const aSecondAfter = new Date(Date.parse(RUN_ENDED) + 1_000).toISOString();
    org.add('DuplicateRecordItem', {
      Id: id('0GL', 1),
      RecordId: ACCOUNT,
      DuplicateRecordSetId: id('0GK', 1),
      CreatedDate: aSecondAfter,
      LastModifiedDate: aSecondAfter,
    });

    const outcome = await removeRunRecords(
      org,
      [{ objectApiName: 'Account', ids: [ACCOUNT, id('001', 2)] }],
      options(),
    );

    expect(outcome.objects[0]).toMatchObject({
      objectApiName: 'Account',
      deleted: 2,
      keptDependents: 0,
      cameAlong: { count: 1, objects: ['Contact'] },
    });
    expect(org.has('Contact', id('003', 1))).toBe(false);
    expect(org.has('Contact', CAME)).toBe(false);
    expect(org.has('DuplicateRecordItem', id('0GL', 1))).toBe(false);
  });

  it('reads nothing further down once what goes along was read and accepted before, as a rewind’s plan does', async () => {
    const { org, plan } = withMember(ADDED_SINCE);
    const asked: string[] = [];
    org.onQuery = (soql) => asked.push(soql);

    const outcome = await removeRunRecords(org, plan, options({ alongAccepted: true }));

    expect(outcome.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0 });
    // The run's own contacts are read for their members at their turn; the
    // one that came with the run is not.
    expect(asked.filter((soql) => soql.includes('FROM CampaignMember'))).toHaveLength(1);
    expect(asked.filter((soql) => soql.includes(CAME))).toHaveLength(0);
  });

  it('reads four levels down what came with the run, and keeps the parent past them, unread', async () => {
    // Account, its contact, the contact's member, then two levels of custom
    // details, every one of them made as the run wrote.
    const chain = (levels: number) => {
      const { org, plan } = withMember({ CreatedDate: DURING_RUN, LastModifiedDate: DURING_RUN });
      const objects = ['CampaignMember', 'Detail__c', 'Subdetail__c'].slice(0, levels - 1);
      objects.forEach((parent, at) => {
        const child = ['Detail__c', 'Subdetail__c'][at];
        org.relationships.set(parent, [
          { childSObject: child, field: 'ParentId', cascadeDelete: true },
        ]);
        org.add(
          child,
          runRow(id(child === 'Detail__c' ? 'a01' : 'a02', 1), {
            ParentId: at === 0 ? MEMBER : id('a01', 1),
          }),
        );
      });
      return { org, plan };
    };
    const read = chain(2);
    const past = chain(3);

    const deleted = await removeRunRecords(read.org, read.plan, options());
    const kept = await removeRunRecords(past.org, past.plan, options());

    expect(deleted.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0 });
    expect(kept.objects[1]).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['Contact', 'CampaignMember', 'Detail__c', 'Subdetail__c'],
    });
  });

  it.each([
    [
      'takes the post its automation left on the account as a call landed, unchanged since',
      43,
      true,
    ],
    ['keeps one changed five seconds after, which does not say by whom', 48, false],
  ])('of a run killed during a call, %s', async (_what, changed, goes) => {
    const user = id('005', 1);
    const at = (seconds: number) =>
      new Date(Date.parse('2026-11-13T20:00:00.000Z') + seconds * 1_000).toISOString();
    const org = new FakeOrg();
    org.relationships.set('Account', [
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'FeedItem', field: 'ParentId', cascadeDelete: true },
    ]);
    const post = ['Id', 'ParentId', 'Type', 'CreatedDate', 'LastModifiedDate', 'CreatedById'];
    org.columns.set('FeedItem', [...post, 'SystemModstamp']);
    const made = (seconds: number) => ({
      CreatedDate: at(seconds),
      LastModifiedDate: at(seconds),
      CreatedById: user,
    });
    const account = id('001', 1);
    org.add('Account', { Id: account, ...made(2), LastModifiedById: user });
    const contact = { Id: id('003', 1), AccountId: account };
    org.add('Contact', { ...contact, ...made(43), LastModifiedById: user });
    const feedItem = { Id: id('0D5', 1), ParentId: account, Type: 'TextPost', ...made(43) };
    org.add('FeedItem', { ...feedItem, LastModifiedDate: at(changed) });
    const found = { objectApiName: 'Contact', ids: [contact.Id] };

    await removeRunRecords(org, [found, { objectApiName: 'Account', ids: [account] }], {
      // Its last line says the call went, two seconds in; it landed forty after.
      runRecordedAt: new Date(at(3)),
      runDurationMs: 3_000,
      endedByItsWrites: true,
      foundSince: [found],
      runUserId: user,
      includeChanged: false,
    });

    expect(org.has('Contact', contact.Id)).toBe(false);
    expect(org.has('Account', account)).toBe(!goes);
  });
});

describe('removeRunRecords — the duplicate record sets the target’s rules made of the run’s records', () => {
  const RUN_USER = id('005', 3);
  /** The org's Automated Process user, who creates the sets a rule makes. */
  const AUTOMATED = id('005', 4);
  /** The rule's report of the run's two contacts, made as it wrote them. */
  const SET = id('0GK', 1);
  /** A set the target already held, into which a contact of the run was reported. */
  const HELD_SET = id('0GK', 2);
  /** A set made in the window, two items of which report colleagues' contacts. */
  const SHARED_SET = id('0GK', 3);

  function withSets(): { org: FakeOrg; plan: ForgeRunObjectRecords[] } {
    const { org, plan } = accountWithContacts();
    org.relationships.set('DuplicateRecordSet', [
      { childSObject: 'DuplicateRecordItem', field: 'DuplicateRecordSetId', cascadeDelete: true },
    ]);
    org.relationships.set('Contact', [
      { childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true },
    ]);
    org.notWorked.add('DuplicateRecordItem');
    // Created by the org's Automated Process user within the second of the
    // save, restamped as the run's user as its records went in.
    const made = { CreatedById: AUTOMATED, LastModifiedById: RUN_USER };
    org.add(
      'DuplicateRecordSet',
      { Id: SET, CreatedDate: DURING_RUN, LastModifiedDate: DURING_RUN, ...made },
      { Id: HELD_SET, CreatedDate: BEFORE_RUN, LastModifiedDate: DURING_RUN, ...made },
      { Id: SHARED_SET, CreatedDate: DURING_RUN, LastModifiedDate: DURING_RUN, ...made },
    );
    org.add(
      'DuplicateRecordItem',
      { Id: id('0GL', 1), DuplicateRecordSetId: SET, RecordId: id('003', 1) },
      { Id: id('0GL', 2), DuplicateRecordSetId: SET, RecordId: id('003', 2) },
      { Id: id('0GL', 3), DuplicateRecordSetId: HELD_SET, RecordId: id('003', 1) },
      { Id: id('0GL', 4), DuplicateRecordSetId: SHARED_SET, RecordId: id('003', 2) },
      { Id: id('0GL', 5), DuplicateRecordSetId: SHARED_SET, RecordId: id('003', 9) },
      { Id: id('0GL', 6), DuplicateRecordSetId: SHARED_SET, RecordId: id('003', 8) },
    );
    return { org, plan };
  }

  it('takes the set made as the run wrote of a record of the run and one the org held, its items with it, and keeps the org’s record', async () => {
    // Replayed for real into an org whose rule on accounts alerts: an
    // account met one the org held, and the removal left their set and the
    // held account's item, which nothing named.
    const { org, plan } = withSets();
    const ALIKE_SET = id('0GK', 4);
    const made = { CreatedById: AUTOMATED, LastModifiedById: AUTOMATED };
    org.add('DuplicateRecordSet', {
      Id: ALIKE_SET,
      CreatedDate: DURING_RUN,
      LastModifiedDate: DURING_RUN,
      ...made,
    });
    org.add(
      'DuplicateRecordItem',
      { Id: id('0GL', 7), DuplicateRecordSetId: ALIKE_SET, RecordId: id('003', 1) },
      { Id: id('0GL', 8), DuplicateRecordSetId: ALIKE_SET, RecordId: id('003', 7) },
    );

    const outcome = await removeRunRecords(org, plan, options({ runUserId: RUN_USER }));

    expect(org.has('DuplicateRecordSet', ALIKE_SET)).toBe(false);
    expect(org.has('DuplicateRecordItem', id('0GL', 8))).toBe(false);
    expect(org.has('DuplicateRecordSet', SHARED_SET)).toBe(true);
    expect(outcome.objects.find((o) => o.objectApiName === 'DuplicateRecordSet')).toMatchObject({
      planned: 2,
      deleted: 2,
      platformCopies: 2,
    });
  });

  it('takes the sets made as the run wrote whose every item reports a record of the run, whoever created them, and says them apart', async () => {
    // Live, a clone of the whole org left the two sets the target's Lead and
    // Contact rules had made of its records, empty: 427 sets before, 433 after.
    // Read by the run's user as their creator, a removal still left both: the
    // org's Automated Process user creates them.
    const { org, plan } = withSets();

    const outcome = await removeRunRecords(org, plan, options({ runUserId: RUN_USER }));

    expect(org.has('DuplicateRecordSet', SET)).toBe(false);
    expect(org.has('DuplicateRecordSet', HELD_SET)).toBe(true);
    expect(org.has('DuplicateRecordSet', SHARED_SET)).toBe(true);
    expect(outcome.objects.find((o) => o.objectApiName === 'DuplicateRecordSet')).toMatchObject({
      planned: 1,
      deleted: 1,
      platformCopies: 1,
    });
    expect(removalStatus(outcome.objects, outcome.cancelled)).toBe('success');
  });

  it('counts them in a preview, deleting nothing', async () => {
    const { org, plan } = withSets();

    const outcome = await removeRunRecords(
      org,
      plan,
      options({ runUserId: RUN_USER, previewOnly: true }),
    );

    expect(
      outcome.preview?.objects.find((o) => o.objectApiName === 'DuplicateRecordSet'),
    ).toMatchObject({ planned: 1, toDelete: 1, platformCopies: 1 });
    expect(org.deletes).toEqual([]);
  });

  it.each([
    [
      'takes the set a rule made of the records of a call that landed after the run was killed',
      RUN_USER,
    ],
    ['keeps it once a colleague modified it since', id('005', 9)],
  ])('%s', async (_what, modifier) => {
    const at = (seconds: number) =>
      new Date(Date.parse('2026-11-13T20:00:00.000Z') + seconds * 1_000).toISOString();
    const org = new FakeOrg();
    org.relationships.set('Account', ACCOUNT_CHILDREN);
    org.relationships.set('DuplicateRecordSet', [
      { childSObject: 'DuplicateRecordItem', field: 'DuplicateRecordSetId', cascadeDelete: true },
    ]);
    org.relationships.set('Contact', [
      { childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true },
    ]);
    org.notWorked.add('DuplicateRecordItem');
    const by = { CreatedById: RUN_USER, LastModifiedById: RUN_USER };
    const contacts = [id('003', 1), id('003', 2)];
    org.add('Account', { Id: id('001', 1), CreatedDate: at(2), LastModifiedDate: at(2), ...by });
    for (const Id of contacts) {
      const landed = { CreatedDate: at(43), LastModifiedDate: at(43) };
      org.add('Contact', { Id, AccountId: id('001', 1), ...landed, ...by });
      org.add('DuplicateRecordItem', {
        Id: Id.replace(/^003/, '0GL'),
        DuplicateRecordSetId: SET,
        RecordId: Id,
      });
    }
    org.add('DuplicateRecordSet', {
      Id: SET,
      CreatedDate: at(43),
      LastModifiedDate: at(modifier === RUN_USER ? 43 : 90),
      CreatedById: AUTOMATED,
      LastModifiedById: modifier,
    });
    const found = { objectApiName: 'Contact', ids: contacts };

    const outcome = await removeRunRecords(
      org,
      [found, { objectApiName: 'Account', ids: [id('001', 1)] }],
      {
        // Its last line says the call went, two seconds in; it landed forty after.
        runRecordedAt: new Date(at(3)),
        runDurationMs: 3_000,
        endedByItsWrites: true,
        foundSince: [found],
        runUserId: RUN_USER,
        includeChanged: false,
      },
    );

    expect(outcome.objects.find((o) => o.objectApiName === 'Contact')).toMatchObject({
      deleted: 2,
      keptChanged: 0,
    });
    expect(outcome.objects.find((o) => o.objectApiName === 'Account')).toMatchObject({
      deleted: 1,
    });
    expect(org.has('DuplicateRecordSet', SET)).toBe(modifier !== RUN_USER);
  });

  it('takes the set the platform made in the second a cut run ended and filled the next, modified by no one since', async () => {
    // Run for real: the run's contacts and its end at 20:00:37; the
    // Automated Process made their set at 20:00:37, and its two items at
    // 20:00:38, which restamped it. Read by its own date, the removal kept it
    // (`keptChanged 1`), and it stayed, empty.
    const org = new FakeOrg();
    org.relationships.set('Account', ACCOUNT_CHILDREN);
    org.relationships.set('DuplicateRecordSet', [
      { childSObject: 'DuplicateRecordItem', field: 'DuplicateRecordSetId', cascadeDelete: true },
    ]);
    org.relationships.set('Contact', [
      { childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true },
    ]);
    org.notWorked.add('DuplicateRecordItem');
    const at = (time: string) => `2026-11-13T${time}.000+0000`;
    const saved = { CreatedDate: at('20:00:37'), LastModifiedDate: at('20:00:37') };
    org.add('Account', runRow(id('001', 1), saved));
    org.add(
      'Contact',
      runRow(id('003', 1), { AccountId: id('001', 1), ...saved }),
      runRow(id('003', 2), { AccountId: id('001', 1), ...saved }),
    );
    org.add('DuplicateRecordSet', {
      Id: SET,
      CreatedById: AUTOMATED,
      LastModifiedById: AUTOMATED,
      CreatedDate: at('20:00:37'),
      LastModifiedDate: at('20:00:38'),
    });
    org.add(
      'DuplicateRecordItem',
      {
        Id: id('0GL', 1),
        DuplicateRecordSetId: SET,
        RecordId: id('003', 1),
        CreatedDate: at('20:00:38'),
      },
      {
        Id: id('0GL', 2),
        DuplicateRecordSetId: SET,
        RecordId: id('003', 2),
        CreatedDate: at('20:00:38'),
      },
    );
    const plan = [
      { objectApiName: 'Contact', ids: [id('003', 2), id('003', 1)] },
      { objectApiName: 'Account', ids: [id('001', 1)] },
    ];

    const outcome = await removeRunRecords(org, plan, {
      runStartedAt: new Date('2026-11-13T19:59:40.000Z'),
      runEndedAt: new Date('2026-11-13T20:00:37.000Z'),
      includeChanged: false,
      runUserId: RUN_USER,
    });

    expect(org.has('DuplicateRecordSet', SET)).toBe(false);
    expect(outcome.objects.find((o) => o.objectApiName === 'DuplicateRecordSet')).toMatchObject({
      planned: 1,
      deleted: 1,
      keptChanged: 0,
    });
    expect(removalStatus(outcome.objects, outcome.cancelled)).toBe('success');
  });

  it('takes the set the platform made seconds after a cut run’s last write, modified by no one since, and keeps one modified since', async () => {
    // Run for real: the run saved its two contacts by REST at 14:50:46–47
    // and was killed, its part ending at 14:50:48; the Automated Process
    // made their set at 14:50:53, its last modifier. Read by its own date,
    // the removal kept it, empty (`keptChanged 1`).
    const org = new FakeOrg();
    org.relationships.set('Account', ACCOUNT_CHILDREN);
    org.relationships.set('DuplicateRecordSet', [
      { childSObject: 'DuplicateRecordItem', field: 'DuplicateRecordSetId', cascadeDelete: true },
    ]);
    org.relationships.set('Contact', [
      { childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true },
    ]);
    org.notWorked.add('DuplicateRecordItem');
    const saved = (at: string) => ({ CreatedDate: at, LastModifiedDate: at });
    org.add('Account', runRow(id('001', 1), saved('2026-11-13T14:50:45.000+0000')));
    org.add(
      'Contact',
      runRow(id('003', 1), { AccountId: id('001', 1), ...saved('2026-11-13T14:50:46.000+0000') }),
      runRow(id('003', 2), { AccountId: id('001', 1), ...saved('2026-11-13T14:50:47.000+0000') }),
    );
    const made = '2026-11-13T14:50:53.000+0000';
    org.add(
      'DuplicateRecordSet',
      { Id: SET, CreatedById: AUTOMATED, LastModifiedById: AUTOMATED, ...saved(made) },
      // Made alike, then modified again: a change since the run, kept.
      {
        Id: SHARED_SET,
        CreatedById: AUTOMATED,
        LastModifiedById: AUTOMATED,
        CreatedDate: made,
        LastModifiedDate: '2026-11-13T14:50:58.000+0000',
      },
    );
    org.add(
      'DuplicateRecordItem',
      { Id: id('0GL', 1), DuplicateRecordSetId: SET, RecordId: id('003', 1) },
      { Id: id('0GL', 2), DuplicateRecordSetId: SET, RecordId: id('003', 2) },
      { Id: id('0GL', 3), DuplicateRecordSetId: SHARED_SET, RecordId: id('003', 2) },
    );
    const plan = [
      { objectApiName: 'Contact', ids: [id('003', 2), id('003', 1)] },
      { objectApiName: 'Account', ids: [id('001', 1)] },
    ];

    const outcome = await removeRunRecords(org, plan, {
      runStartedAt: new Date('2026-11-13T14:49:42.000Z'),
      runEndedAt: new Date('2026-11-13T14:50:48.000Z'),
      includeChanged: false,
      runUserId: RUN_USER,
    });

    expect(org.has('DuplicateRecordSet', SET)).toBe(false);
    expect(org.has('DuplicateRecordSet', SHARED_SET)).toBe(true);
    expect(outcome.objects.find((o) => o.objectApiName === 'DuplicateRecordSet')).toMatchObject({
      planned: 2,
      deleted: 1,
      keptChanged: 1,
    });
  });

  it('leaves a set that reports two records that stay, no part of its plan nor of its counts', async () => {
    // The contact a Frozen reload had deactivated, and the one it wrote again:
    // their set, held by the first one's item, refused every reload after it.
    const { org, plan } = withSets();
    const staying = new Set([id('003', 1), id('003', 2)]);

    const { preview } = await removeRunRecords(
      org,
      plan,
      options({
        runUserId: RUN_USER,
        previewOnly: true,
        previewHeld: true,
        keptInPlace: staying,
      }),
    );

    expect(preview?.objects.map((o) => o.objectApiName)).toEqual(['Contact', 'Account']);
    expect(preview?.objects[0]).toMatchObject({ planned: 2, keptInPlace: 2 });
    for (const contact of org.rows.get('Contact') ?? []) contact.LastModifiedDate = AFTER_RUN;

    const outcome = await removeRunRecords(org, plan, options({ runUserId: RUN_USER }));

    expect(org.has('DuplicateRecordSet', SET)).toBe(true);
    expect(outcome.objects.map((o) => o.objectApiName)).toEqual(['Contact', 'Account']);
  });

  it('says of a set it keeps as changed when it was, though it leaves the one read before it', async () => {
    const { org, plan } = withSets();
    const later = '2026-09-20T12:30:00.000+0000';
    // Both contacts stay, changed since: SET, which reports them, is left. The
    // other reports one of them, and one the removal takes.
    for (const contact of org.rows.get('Contact') ?? []) contact.LastModifiedDate = AFTER_RUN;
    org.add('Contact', runRow(id('003', 3), { AccountId: id('001', 1) }));
    const changed = id('0GK', 4);
    org.add('DuplicateRecordSet', {
      Id: changed,
      CreatedDate: DURING_RUN,
      LastModifiedDate: later,
      CreatedById: AUTOMATED,
      LastModifiedById: COLLEAGUE,
    });
    org.add(
      'DuplicateRecordItem',
      { Id: id('0GL', 7), DuplicateRecordSetId: changed, RecordId: id('003', 1) },
      { Id: id('0GL', 8), DuplicateRecordSetId: changed, RecordId: id('003', 3) },
    );
    const [contacts, ...rest] = plan;
    const kept = vi.fn();

    await removeRunRecords(
      org,
      [{ ...contacts, ids: [...contacts.ids, id('003', 3)] }, ...rest],
      options({ runUserId: RUN_USER, onKept: kept }),
    );

    expect(org.has('DuplicateRecordSet', SET)).toBe(true);
    expect(kept.mock.calls.filter(([object]) => object === 'DuplicateRecordSet')).toEqual([
      ['DuplicateRecordSet', changed, { at: Date.parse(later) }],
    ]);
  });

  it.each([
    ['takes', 'two seconds after the run', '2026-09-20T10:05:02.000+0000', 1],
    ['keeps', 'an hour after it, as someone may have', AFTER_RUN, 0],
  ])(
    '%s a set that reports a record the org held beside one it takes, reported there %s',
    async (_does, _when, CreatedDate, deleted) => {
      const { org, plan } = withSets();
      // An org that lays the items out, as one read for real did: they are read.
      org.notWorked.clear();
      const items = org.rows.get('DuplicateRecordItem') ?? [];
      items[1].RecordId = id('003', 7);
      for (const item of items) Object.assign(item, { CreatedDate, CreatedById: AUTOMATED });

      const outcome = await removeRunRecords(org, plan, options({ runUserId: RUN_USER }));

      expect(org.has('DuplicateRecordSet', SET)).toBe(deleted === 0);
      expect(outcome.objects.find((o) => o.objectApiName === 'DuplicateRecordSet')).toMatchObject({
        planned: 1,
        deleted,
        keptDependents: 1 - deleted,
      });
      expect(removalStatus(outcome.objects, outcome.cancelled)).toBe('success');
    },
  );

  it('looks for none without the run’s user, nor in a rewind’s removal', async () => {
    const { org, plan } = withSets();
    const rewound = withSets().org;

    await removeRunRecords(org, plan, options());
    await removeRunRecords(rewound, plan, options({ runUserId: RUN_USER, alongAccepted: true }));

    for (const asked of [org, rewound]) {
      expect(asked.queries.filter((soql) => soql.includes('FROM DuplicateRecordSet '))).toEqual([]);
      expect(asked.has('DuplicateRecordSet', SET)).toBe(true);
    }
  });
});

describe('removeRunRecords — what only a removal of the run changed since', () => {
  const ACCOUNT = id('001', 1);
  const CONTACT = id('003', 1);
  const CASE = id('500', 1);
  const PLAN = [
    { objectApiName: 'Contact', ids: [CONTACT] },
    { objectApiName: 'Account', ids: [ACCOUNT] },
  ];

  /**
   * An account and its contact the run created, and a case the target's
   * automation opened under the account for the contact while the run went:
   * deleting the contact clears the case's lookup, and the org restamps the
   * case as `restampedBy`.
   */
  function accountWithCase(restampedBy: string): FakeOrg {
    const org = new FakeOrg();
    org.relationships.set('Account', [
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Case', field: 'AccountId', cascadeDelete: true },
    ]);
    org.add('Account', runRow(ACCOUNT));
    org.add('Contact', runRow(CONTACT, { AccountId: ACCOUNT }));
    org.add('Case', {
      Id: CASE,
      AccountId: ACCOUNT,
      ContactId: CONTACT,
      CreatedDate: DURING_RUN,
      LastModifiedDate: DURING_RUN,
      CreatedById: COLLEAGUE,
      LastModifiedById: COLLEAGUE,
    });
    org.onDelete = (object, row) => {
      if (object !== 'Contact') return;
      for (const kase of org.rows.get('Case') ?? []) {
        if (kase.ContactId !== row.Id) continue;
        Object.assign(kase, {
          ContactId: null,
          LastModifiedDate: org.now(),
          LastModifiedById: restampedBy,
        });
      }
    };
    return org;
  }

  it('lets a record created during the run go with its parent when only this removal changed it', async () => {
    const org = accountWithCase(USER);

    const outcome = await removeRunRecords(org, PLAN, options());

    expect(outcome.objects[1]).toMatchObject({ deleted: 1, keptDependents: 0 });
    expect(org.has('Case', CASE)).toBe(false);
  });

  it('keeps for it a parent when someone else changed it since', async () => {
    const org = accountWithCase(COLLEAGUE);

    const outcome = await removeRunRecords(org, PLAN, options());

    expect(outcome.objects[1]).toMatchObject({ deleted: 0, keptDependents: 1, heldBy: ['Case'] });
    expect(org.has('Case', CASE)).toBe(true);
  });

  it('reads what an earlier removal changed, as its user while it went, as no change since', async () => {
    const earlier = { first: '2026-09-21T08:00:00.000Z', last: '2026-09-21T08:01:00.000Z' };
    const withCase = (modifiedAt: string): FakeOrg => {
      const org = new FakeOrg();
      org.relationships.set('Account', [
        { childSObject: 'Case', field: 'AccountId', cascadeDelete: true },
      ]);
      org.add('Account', runRow(ACCOUNT));
      org.add('Case', {
        Id: CASE,
        AccountId: ACCOUNT,
        CreatedDate: DURING_RUN,
        LastModifiedDate: modifiedAt,
        CreatedById: COLLEAGUE,
        LastModifiedById: USER,
      });
      return org;
    };
    const spans = { removalSpans: [{ ...earlier, userId: USER }] };
    const accountOnly = [{ objectApiName: 'Account', ids: [ACCOUNT] }];

    const within = await removeRunRecords(
      withCase('2026-09-21T08:00:30.000+0000'),
      accountOnly,
      options(spans),
    );
    const outside = await removeRunRecords(
      withCase('2026-09-21T09:00:00.000+0000'),
      accountOnly,
      options(spans),
    );

    expect(within.objects[0]).toMatchObject({ deleted: 1, keptDependents: 0 });
    expect(outside.objects[0]).toMatchObject({ deleted: 0, keptDependents: 1 });
  });

  it('keeps for a record created after the run, whoever changed it last', async () => {
    const org = accountWithCase(USER);
    Object.assign(org.rows.get('Case')?.[0] ?? {}, { CreatedDate: AFTER_RUN });

    const outcome = await removeRunRecords(org, PLAN, options());

    expect(outcome.objects[1]).toMatchObject({ deleted: 0, keptDependents: 1 });
  });
});

describe('removeRunRecords — the last part of a granted sweep', () => {
  it('is made once, after the last delete of the run records', async () => {
    const { org, plan } = accountWithContacts();
    const deletesBefore: number[] = [];
    const afterRemoval = vi.fn(async () => {
      deletesBefore.push(org.deletes.length);
      return true;
    });

    const outcome = await removeRunRecords(org, plan, options({ afterRemoval }));

    expect(afterRemoval).toHaveBeenCalledTimes(1);
    expect(deletesBefore).toEqual([org.deletes.length]);
    expect(removalStatus(outcome.objects, outcome.cancelled)).toBe('success');
  });

  it('dates the removal when it alone wrote, every record of the run already gone', async () => {
    const { org, plan } = accountWithContacts();
    for (const object of ['Account', 'Contact']) {
      for (const row of org.rows.get(object) ?? []) org.bin.add(row.Id);
      org.rows.set(object, []);
    }

    const outcome = await removeRunRecords(org, plan, options({ afterRemoval: async () => true }));

    expect(org.deletes).toEqual([]);
    expect(outcome.span).toMatchObject({ userId: USER.slice(0, 15) });
  });

  it('is not made by a preview, nor by a removal stopped before it', async () => {
    const preview = accountWithContacts();
    const afterPreview = vi.fn(async () => true);
    await removeRunRecords(
      preview.org,
      preview.plan,
      options({ previewOnly: true, afterRemoval: afterPreview }),
    );

    const stopped = accountWithContacts();
    const stop = new AbortController();
    const afterStop = vi.fn(async () => true);
    const outcome = await removeRunRecords(
      stopped.org,
      stopped.plan,
      options({
        afterRemoval: afterStop,
        signal: stop.signal,
        onProgress: (_settled, _total, objectApiName) => {
          if (objectApiName === 'Account') stop.abort();
        },
      }),
    );

    expect(afterPreview).not.toHaveBeenCalled();
    expect(afterStop).not.toHaveBeenCalled();
    expect(outcome.cancelled).toBe(true);
  });
});

describe('removeRunRecords — a call the target’s automation refuses for a Salesforce limit', () => {
  /**
   * What a trap org answered every record of a delete of 116 by one call,
   * its trigger running a query per record before delete: nothing deleted,
   * every record refused under this code, not `DELETE_FAILED`.
   */
  const LIMIT = {
    statusCode: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
    message: 'Item_Trigger: System.LimitException: Too many SOQL queries: 101',
  };
  const LIMIT_REASON = `${LIMIT.statusCode}: ${LIMIT.message}`;

  /**
   * An org whose trigger on `Item__c` refuses whole a delete of more than
   * `most` records, and any call holding one of `heavy`, alone or not.
   */
  class LimitedOrg extends FakeOrg {
    constructor(
      private readonly most: number,
      private readonly heavy: ReadonlySet<string> = new Set(),
    ) {
      super();
    }

    override async destroy(objectApiName: string, ids: string[]): Promise<unknown> {
      if (
        objectApiName === 'Item__c' &&
        (ids.length > this.most || ids.some((recordId) => this.heavy.has(recordId)))
      ) {
        this.deletes.push({ object: objectApiName, ids: [...ids] });
        return ids.map((recordId) => ({
          id: recordId,
          success: false,
          errors: [{ ...LIMIT, fields: [] }],
        }));
      }
      return super.destroy(objectApiName, ids);
    }
  }

  /** 116 items the run created, in an org whose trigger refuses them as `org` says. */
  function items(org: FakeOrg): ForgeRunObjectRecords[] {
    const ids = Array.from({ length: 116 }, (_, n) => id('a0B', n + 1));
    org.add('Item__c', ...ids.map((recordId) => runRow(recordId)));
    return [{ objectApiName: 'Item__c', ids }];
  }

  const callsOf = (org: FakeOrg): number[] =>
    org.deletes.filter((d) => d.object === 'Item__c').map((d) => d.ids.length);

  it('deletes the 116 a trigger refused in one call, a record on its own then in calls of 58, and says so', async () => {
    const org = new LimitedOrg(100);
    const plan = items(org);

    const outcome = await removeRunRecords(org, plan, options());

    expect(callsOf(org)).toEqual([116, 1, 58, 57]);
    expect(org.rows.get('Item__c') ?? []).toEqual([]);
    const result = outcome.objects.find((o) => o.objectApiName === 'Item__c');
    expect(result).toMatchObject({ planned: 116, deleted: 116, refused: 0 });
    expect(result?.reasons).toEqual([
      'Item_Trigger hit Too many SOQL queries on a call of 116: sent 58 at a time, 3 calls more.',
    ]);
  });

  it('leaves them refused, and sends them no second time, when it is allowed no smaller call', async () => {
    const org = new LimitedOrg(100);
    const plan = items(org);

    const outcome = await removeRunRecords(org, plan, options({ splitting: limitSplitting(0) }));

    expect(callsOf(org)).toEqual([116]);
    const result = outcome.objects.find((o) => o.objectApiName === 'Item__c');
    expect(result).toMatchObject({ deleted: 0, refused: 116 });
    expect(result?.reasons).toEqual([
      'Item_Trigger hit Too many SOQL queries on a call of 116.',
      '116 not sent in smaller calls: what the org has left today allowed the removal none.',
      LIMIT_REASON,
    ]);
  });

  it('stops after two records refused on their own, and sends the rest no second time', async () => {
    const plan: ForgeRunObjectRecords[] = [];
    const all = new Set(Array.from({ length: 116 }, (_, n) => id('a0B', n + 1)));
    const org = new LimitedOrg(200, all);
    plan.push(...items(org));

    const outcome = await removeRunRecords(org, plan, options());

    expect(callsOf(org)).toEqual([116, 1, 1]);
    const result = outcome.objects.find((o) => o.objectApiName === 'Item__c');
    expect(result).toMatchObject({ deleted: 0, refused: 116 });
    expect(result?.reasons).toEqual([
      'Item_Trigger hit Too many SOQL queries on a call of 116, and 2 records sent on their own were refused too: not sent in smaller calls, 2 calls more.',
      GOVERNOR_LIMIT_KEPT_WHOLE,
      LIMIT_REASON,
    ]);
  });

  it('deletes every record but one past the limit alone, and that one refused sent on its own', async () => {
    const heavy = id('a0B', 40);
    const org = new LimitedOrg(200, new Set([heavy]));
    const plan = items(org);

    const outcome = await removeRunRecords(org, plan, options());

    expect(callsOf(org).length).toBeLessThan(20);
    const result = outcome.objects.find((o) => o.objectApiName === 'Item__c');
    expect(result).toMatchObject({ deleted: 115, refused: 1 });
    expect(org.has('Item__c', heavy)).toBe(true);
    expect(result?.reasons).toContain(GOVERNOR_LIMIT_ALONE);
  });

  it('never splits a refusal of one record, which a smaller call does not cure, and sends it again once', async () => {
    const org = new LimitedOrg(200);
    const plan = items(org);
    const kept = id('a0B', 7);
    org.refusals.set(kept, {
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message: 'Items in use are kept',
    });

    const outcome = await removeRunRecords(org, plan, options());

    // The call of 116, then the second try of the record refused.
    expect(callsOf(org)).toEqual([116, 1]);
    const result = outcome.objects.find((o) => o.objectApiName === 'Item__c');
    expect(result).toMatchObject({ deleted: 115, refused: 1 });
    expect(result?.reasons.some((reason) => reason.includes(' hit '))).toBe(false);
  });

  it('hands its sizes and smaller calls to the sweep, which spends them with it', async () => {
    const org = new LimitedOrg(100);
    const plan = items(org);
    const splitting = limitSplitting(50);
    const sweep = vi.fn(async () => false);
    const afterRemoval = vi.fn(async () => false);

    await removeRunRecords(org, plan, options({ splitting, sweep, afterRemoval }));

    expect(sweep).toHaveBeenCalledWith(splitting);
    expect(afterRemoval).toHaveBeenCalledWith(splitting);
    expect(splitting.allowance.spent).toBe(3);
  });
});
