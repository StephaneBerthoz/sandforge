import { describe, expect, it, vi } from 'vitest';
import type { ForgeRunObjectRecords } from '@sandforge/shared';
import { removeRunRecords, type RunRemovalOptions } from './ForgeRunRemoval.js';
import { emailNobodyDeletes } from '../../core/removal/undeletableEmails.js';
import {
  MEMORY_ORG_USER,
  MemoryRemovalOrg,
  type MemoryChild,
  type MemoryRow,
} from '../../test/memoryRemovalOrg.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The emails a run wrote, as its removal meets them once someone worked on
 * one of their tasks. "Deleting an EmailMessage record automatically deletes
 * the associated Task" (Salesforce Help): kept as changed since the run, the
 * task went all the same, with its email, after the result had said it stayed.
 */

const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const CASE = fakeId('500', 1);
const email = (n: number): string => fakeId('02s', n);
const task = (n: number): string => fakeId('00T', n);
const COLLEAGUE = fakeId('005', 2);

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const PLAN: ForgeRunObjectRecords[] = [
  { objectApiName: 'Task', ids: [task(2), task(1)] },
  { objectApiName: 'EmailMessage', ids: [email(2), email(1)] },
  { objectApiName: 'Case', ids: [CASE] },
];
const OPTIONS: RunRemovalOptions = {
  runStartedAt: new Date(Date.now() - 11 * 60_000),
  runEndedAt: new Date(Date.now() - 9 * 60_000),
  runUserId: MEMORY_ORG_USER,
  includeChanged: false,
};

/** An org that deletes the task an email names with that email. */
class EmailOrg extends MemoryRemovalOrg {
  protected override removed(objectApiName: string, row: MemoryRow): void {
    if (objectApiName !== 'EmailMessage' || typeof row.ActivityId !== 'string') return;
    if (this.all('Task').some((held) => held.Id === row.ActivityId)) {
      void this.destroy('Task', [row.ActivityId]);
    }
  }
}

/** A task of the org the emails were copied from. */
const ELSEWHERE = fakeId('00T', 99);

/** The same, refusing any call that would delete an email naming a task it never held. */
class RefusingOrg extends EmailOrg {
  readonly calls: Array<[objectApiName: string, ids: string[]]> = [];

  override async destroy(objectApiName: string, ids: string[]): Promise<unknown> {
    this.calls.push([objectApiName, ids]);
    const beyond = this.all('EmailMessage').filter(
      (row) =>
        row.ActivityId === ELSEWHERE &&
        (ids.includes(row.Id) || ids.includes(String(row.ParentId))),
    );
    if (beyond.length === 0) return super.destroy(objectApiName, ids);
    const refusal = {
      statusCode: 'UNKNOWN_EXCEPTION',
      message: 'An unknown exception has occurred.',
    };
    return ids.map(() => ({ success: false, errors: [refusal] }));
  }
}

/** A case of the run, ten minutes old, its two emails and the task each names, which goes with it. */
function emailsOfTheRun<Org extends MemoryRemovalOrg = EmailOrg>(
  changed: Record<string, unknown> = {},
  Of: new (relationships: Record<string, MemoryChild[]>) => Org = EmailOrg as never,
): Org {
  const org = new Of({
    Case: [
      { childSObject: 'EmailMessage', field: 'ParentId', cascadeDelete: true },
      { childSObject: 'Task', field: 'WhatId', cascadeDelete: true },
    ],
  });
  org.add('Case', { Id: CASE }, minutesAgo(10));
  for (const n of [1, 2]) {
    org.add('Task', { Id: task(n), WhatId: CASE, ...(n === 1 ? changed : {}) }, minutesAgo(10));
    org.add('EmailMessage', { Id: email(n), ParentId: CASE, ActivityId: task(n) }, minutesAgo(10));
  }
  return org;
}

/** `org`, its network cut each time `asked`, an email, is asked which task it names. */
function cutAtTheTaskOf(asked: string, org: EmailOrg): EmailOrg {
  const query = org.query.bind(org);
  org.query = async (soql) => {
    const cut = /^SELECT Id, ActivityId FROM EmailMessage/.test(soql) && soql.includes(asked);
    if (cut) throw new Error('socket hang up');
    return query(soql);
  };
  return org;
}

const CHANGED = { LastModifiedDate: minutesAgo(3), LastModifiedById: COLLEAGUE };
const idsOf = (org: MemoryRemovalOrg, object: string) => org.all(object).map((row) => row.Id);
const saidOf = <T extends { objectApiName: string }>(objects: readonly T[], name: string) =>
  objects.find(({ objectApiName }) => objectApiName === name);

describe('the emails of a run whose task someone changed since', () => {
  it('stay with that task and their case, the preview saying so, and the others go', async () => {
    const org = emailsOfTheRun(CHANGED);

    const previewed = await removeRunRecords(org, PLAN, {
      ...OPTIONS,
      previewOnly: true,
      previewHeld: true,
    });
    const { objects } = await removeRunRecords(org, PLAN, OPTIONS);

    expect(saidOf(previewed.preview?.objects ?? [], 'EmailMessage')).toMatchObject({
      toDelete: 1,
      keptDependents: 1,
      heldBy: ['Task'],
    });
    expect(saidOf(objects, 'Task')).toMatchObject({ deleted: 1, keptChanged: 1 });
    expect(saidOf(objects, 'EmailMessage')).toMatchObject({
      deleted: 1,
      keptDependents: 1,
      heldBy: ['Task'],
    });
    expect([idsOf(org, 'Task'), idsOf(org, 'EmailMessage'), idsOf(org, 'Case')]).toEqual([
      [task(1)],
      [email(1)],
      [CASE],
    ]);
  });

  it('go with it once what changed since the run is asked for', async () => {
    const org = emailsOfTheRun(CHANGED);

    await removeRunRecords(org, PLAN, { ...OPTIONS, includeChanged: true });

    expect([...org.all('Task'), ...org.all('EmailMessage'), ...org.all('Case')]).toEqual([]);
  });

  it('stay when the network cuts the read of the tasks they name', async () => {
    const org = cutAtTheTaskOf(email(1), emailsOfTheRun(CHANGED));

    const { objects } = await removeRunRecords(org, PLAN, OPTIONS);

    expect(saidOf(objects, 'EmailMessage')).toMatchObject({
      deleted: 0,
      keptDependents: 2,
      heldUnread: 2,
    });
    expect(idsOf(org, 'Task')).toEqual([task(1)]);
  });

  it('go where the org does not say which task they name', async () => {
    const org = emailsOfTheRun();
    org.missingFields.set('EmailMessage', new Set(['ActivityId']));

    const { objects } = await removeRunRecords(org, PLAN, OPTIONS);

    expect(saidOf(objects, 'EmailMessage')).toMatchObject({ deleted: 2, keptDependents: 0 });
  });
});

describe('an email that goes along with a case of a run', () => {
  /** The case of the run, with an email no list of the run's names, made as it wrote, on no task of the case. */
  const madeUnderTheCase = (changed: Record<string, unknown> = {}): EmailOrg => {
    const org = emailsOfTheRun();
    org.add('Task', { Id: task(3), WhatId: null, ...changed }, minutesAgo(10));
    org.add('EmailMessage', { Id: email(3), ParentId: CASE, ActivityId: task(3) }, minutesAgo(10));
    return org;
  };

  it('stays with the case when someone changed the task it names since', async () => {
    const org = madeUnderTheCase(CHANGED);

    const { objects } = await removeRunRecords(org, PLAN, OPTIONS);

    expect([idsOf(org, 'Task'), idsOf(org, 'EmailMessage'), idsOf(org, 'Case')]).toEqual([
      [task(3)],
      [email(3)],
      [CASE],
    ]);
    expect(saidOf(objects, 'Case')).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['EmailMessage', 'Task'],
    });
  });

  it('stays with the case when the network cuts the read of the task it names', async () => {
    const org = cutAtTheTaskOf(email(3), madeUnderTheCase(CHANGED));

    const { objects } = await removeRunRecords(org, PLAN, OPTIONS);

    expect([idsOf(org, 'Task'), idsOf(org, 'EmailMessage'), idsOf(org, 'Case')]).toEqual([
      [task(3)],
      [email(3)],
      [CASE],
    ]);
    expect(saidOf(objects, 'Case')).toMatchObject({ deleted: 0, keptDependents: 1, heldUnread: 1 });
  });

  it('goes with the case and that task when nobody changed it', async () => {
    const org = madeUnderTheCase();

    await removeRunRecords(org, PLAN, OPTIONS);

    expect([...org.all('Task'), ...org.all('EmailMessage'), ...org.all('Case')]).toEqual([]);
  });
});

describe('an email of a run that names a task of another org', () => {
  it('stays, named with why, and the emails its call had refused go', async () => {
    const org = emailsOfTheRun({}, RefusingOrg);
    org.add(
      'EmailMessage',
      { Id: email(3), ParentId: CASE, ActivityId: ELSEWHERE },
      minutesAgo(10),
    );
    const plan = PLAN.map((object) =>
      object.objectApiName === 'EmailMessage'
        ? { ...object, ids: [email(2), email(3), email(1)] }
        : object,
    );

    const { objects } = await removeRunRecords(org, plan, OPTIONS);

    expect(saidOf(objects, 'EmailMessage')).toMatchObject({
      deleted: 2,
      refused: 1,
      reasons: [emailNobodyDeletes(email(3))],
    });
    // Its case stays for it, and is said so.
    expect(saidOf(objects, 'Case')).toMatchObject({
      deleted: 0,
      keptDependents: 1,
      heldBy: ['EmailMessage'],
    });
    expect([idsOf(org, 'EmailMessage'), idsOf(org, 'Case')]).toEqual([[email(3)], [CASE]]);
    // Refused on its own once, it is not sent again.
    expect(org.calls.filter(([object]) => object === 'EmailMessage').map(([, ids]) => ids)).toEqual(
      [[email(2), email(3), email(1)], [email(2), email(1)], [email(3)]],
    );
  });
});
