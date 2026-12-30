import { describe, expect, it } from 'vitest';

import { TasksBackWithEmails } from './tasksBackWithEmails.js';
import { RecordKeySet } from './spooledRunRecords.js';

const EMAIL = '02s000000000001AAA';
const TASK = '00T000000000001AAA';
const CASE = '500000000000001AAA';

/** An org whose email names its task live, and in the bin when `inBin`, each read it is sent kept. */
const org = (inBin = true) => {
  const asked: string[] = [];
  const answer = async (soql: string, deleted: boolean) => {
    asked.push(soql);
    const records = soql.includes(' FROM Task ')
      ? [{ Id: TASK }]
      : [{ Id: EMAIL, ActivityId: deleted && !inBin ? null : TASK }];
    return { records, done: true, totalSize: records.length };
  };
  return {
    asked,
    query: (soql: string) => answer(soql, false),
    queryDeleted: (soql: string) => answer(soql, true),
  };
};

type Along = Record<string, Array<{ id: string; parent: string }>>;

/** An undo's plans, of what it sends and what comes back with it. */
const plans = (sends: string[], along: Along = {}) =>
  ({
    bringBack: { objects: sends.map((objectApiName) => ({ objectApiName, count: 1 })) },
    comesWithParent: {
      objects: Object.entries(along).map(([objectApiName, { length: count }]) => ({
        objectApiName,
        count,
      })),
      keys: new RecordKeySet(),
      async *pages(objectApiName: string) {
        yield along[objectApiName] ?? [];
      },
    },
  }) as unknown as Parameters<typeof TasksBackWithEmails.of>[1];

const tasks = (alreadyBack: number) => ({
  objectApiName: 'Task',
  ...{ planned: 2, undeleted: 2 - alreadyBack, alreadyBack, goneForGood: 0, refused: 0 },
  reasons: [],
});
const says = (success: boolean) => async (ids: string[]) => ids.map((id) => ({ id, success }));

describe('TasksBackWithEmails', () => {
  it('reads nothing for an undo that sends no task, or brings no email back', async () => {
    const reads = org();
    expect(await TasksBackWithEmails.of(reads, plans(['EmailMessage']))).toBeUndefined();
    expect(await TasksBackWithEmails.of(reads, plans(['Case', 'Task']))).toBeUndefined();
    expect(reads.asked).toEqual([]);
  });

  it.each([
    ['sent, whose task the bin tells', 'EmailMessage', EMAIL, {}, true],
    ['sent, whose task it does not tell', 'EmailMessage', EMAIL, {}, false],
    [
      'that comes back with its case',
      'Case',
      CASE,
      { EmailMessage: [{ id: EMAIL, parent: CASE.slice(0, 15) }] },
      true,
    ],
  ])('counts brought back the task of an email %s', async (_, object, sent, along, inBin) => {
    const back = await TasksBackWithEmails.of(org(inBin), plans([object, 'Task'], along));

    await back?.over(object, says(true))([sent]);
    back?.foundBack(TASK);

    expect(back?.counted([tasks(1)])).toEqual([tasks(0)]);
    // Counted once: another call's outcome is that call's.
    expect(back?.counted([tasks(1)])).toEqual([tasks(1)]);
    expect(back?.among([{ objectApiName: 'Contact', count: 3 }])).toEqual([
      { objectApiName: 'Contact', count: 3 },
      { objectApiName: 'Task', count: 1 },
    ]);
    expect(back?.among([{ objectApiName: 'Task', count: 4 }])).toEqual([
      { objectApiName: 'Task', count: 5 },
    ]);
  });

  it('leaves as found a task whose email the org refused, and one no email names', async () => {
    const back = await TasksBackWithEmails.of(org(), plans(['EmailMessage', 'Task']));

    await back?.over('EmailMessage', says(false))([EMAIL]);
    back?.foundBack(TASK);
    back?.foundBack('00T000000000009AAA');

    expect(back?.counted([tasks(2)])).toEqual([tasks(2)]);
    expect(back?.among([])).toEqual([]);
  });
});
