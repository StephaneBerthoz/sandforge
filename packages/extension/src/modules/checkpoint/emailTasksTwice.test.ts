import { describe, expect, it } from 'vitest';

import { runRecordsOf } from '../forge/ForgeRunRemoval.js';
import { MemoryRestoreOrg } from '../../test/memoryRestoreOrg.js';
import { EmailTasksTwice } from './emailTasksTwice.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;
const task = (n: number): string => id('00T', n);
const contact = (n: number): string => id('003', n);

const BEFORE = '2026-10-22T14:00:00.000Z';
const BEGAN = '2026-10-22T15:00:00Z';
const SINCE = '2026-10-22T15:01:00.000Z';

type Task = { Id: string; CreatedDate: string } & Record<string, unknown>;

/** An org that holds `tasks`, those named binned in its recycle bin. */
function orgWith(tasks: readonly Task[], binned: readonly string[] = []): MemoryRestoreOrg {
  const org = new MemoryRestoreOrg({});
  const email = { TaskSubtype: 'Email', WhatId: id('500', 1), Subject: 'Email: A' };
  for (const row of tasks) org.add('Task', { ...email, ...row }, row.CreatedDate);
  for (const one of binned) org.trash('Task', one);
  return org;
}

const RELATIONS = [{ objectApiName: 'EmailMessageRelation', ids: [id('0CZ', 1)] }];
const RELATED = { objects: [{ objectApiName: 'EmailMessageRelation', count: 1 }] };
const NONE = { recreated: [], givenBack: [] };

/** The records `ids`, as a plan brings them back. */
const spool = (ids: readonly string[]) => ({
  pages: async function* () {
    yield [...ids];
  },
});

/** Of `deletes`, those told written beside others, `bringBack` brought back by the same pass. */
async function twiceOf(
  org: MemoryRestoreOrg,
  deletes: readonly string[],
  bringBack: readonly string[] = [],
): Promise<string[]> {
  const twice = new EmailTasksTwice();
  twice.takesUp({ recreated: RELATIONS, givenBack: [] });
  const notes: string[] = [];
  const found = await twice.among(
    runRecordsOf([{ objectApiName: 'Task', ids: [...deletes] }]),
    spool(bringBack),
    { org, begun: Date.parse(BEGAN), notes },
  );
  expect(notes).toEqual([]);
  return deletes.filter((one) => found?.has(one));
}

describe('EmailTasksTwice', () => {
  const held = { Id: task(1), WhoId: contact(1), CreatedDate: BEFORE };
  const again = { Id: task(2), WhoId: contact(1), CreatedDate: SINCE };

  it('tells the task written beside the one its contact has', async () => {
    expect(await twiceOf(orgWith([held, again]), [task(2)])).toEqual([task(2)]);
  });

  it('counts for there the one the same pass brings back, and no other of the recycle bin', async () => {
    const org = orgWith([held, again], [task(1)]);
    expect(await twiceOf(org, [task(2)], [task(1)])).toEqual([task(2)]);
    expect(await twiceOf(org, [task(2)])).toEqual([]);
  });

  it('leaves any other task to the undo: of another subject, of nobody else’s email, no email’s, made before', async () => {
    const org = orgWith([
      held,
      { ...again, Subject: 'Email: B' },
      { ...again, Id: task(3), WhoId: contact(3) },
      { ...again, Id: task(4), TaskSubtype: 'Task' },
      { ...again, Id: task(5), CreatedDate: BEFORE },
    ]);
    expect(await twiceOf(org, [task(2), task(3), task(4), task(5)])).toEqual([]);
  });

  it('asks the org nothing where no relation of an email was written, or no task is deleted', async () => {
    const asked = (): Promise<never> => Promise.reject(new Error('asked'));
    const the = (notes: string[]) => ({
      org: { query: asked, queryMore: asked },
      begun: Date.parse(BEGAN),
      notes,
    });
    const tasks = runRecordsOf([{ objectApiName: 'Task', ids: [task(2)] }]);
    const contacts = runRecordsOf([{ objectApiName: 'Contact', ids: [contact(1)] }]);
    const notes: string[] = [];

    const twice = new EmailTasksTwice();
    twice.takesUp(NONE);
    expect(await twice.among(tasks, spool([]), the(notes))).toBeUndefined();
    const none = { objects: [] };
    twice.follows({
      recreate: none,
      giveBack: { beforeDeletes: RELATED, afterDeletes: none, heldBy: [] },
    } as unknown as Parameters<EmailTasksTwice['follows']>[0]);
    expect((await twice.among(contacts, spool([]), the(notes)))?.size).toBe(0);
    expect(notes).toEqual([]);

    // Asked, and refused: said, and the undo brings back all that was deleted.
    expect(await twice.among(tasks, spool([]), the(notes))).toBeUndefined();
    expect(notes).toEqual([expect.stringContaining('could not be read (asked)')]);
  });
});
