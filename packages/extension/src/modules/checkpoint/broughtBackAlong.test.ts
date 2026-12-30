import { describe, expect, it } from 'vitest';
import {
  BroughtBackAlong,
  countedAsBroughtBack,
  emailsBeforeTheirTasks,
} from './broughtBackAlong.js';

const EMAIL = '02s000000000001AAA';
const TASK = '00T000000000001AAA';
const CASE = '500000000000001AAA';
const key = (id: string): string => id.slice(0, 15);
const named = (...names: string[]) => names.map((objectApiName) => ({ objectApiName }));

/** An org whose email names its task live, and in the bin when `inBin`. */
const org = (inBin: boolean) => ({
  query: async (soql: string, options?: { scanAll?: boolean }) => {
    const deleted = options?.scanAll === true;
    const records = soql.includes(' FROM Task ')
      ? [{ Id: TASK }]
      : [{ Id: EMAIL, ActivityId: deleted && !inBin ? null : TASK }];
    return { records, done: true, totalSize: records.length };
  },
  queryMore: async () => ({ records: [], done: true, totalSize: 0 }),
});

describe('emailsBeforeTheirTasks', () => {
  it('sends the emails before the tasks, and moves nothing else', () => {
    const order = emailsBeforeTheirTasks(named('Account', 'Task', 'Case', 'EmailMessage'));
    expect(order.map((each) => each.objectApiName)).toEqual([
      'Account',
      'EmailMessage',
      'Task',
      'Case',
    ]);
  });

  it('leaves an order that needs nothing as it is', () => {
    for (const order of [named('EmailMessage', 'Task'), named('Task', 'Case'), []]) {
      expect(emailsBeforeTheirTasks(order)).toEqual(order);
    }
  });
});

describe('BroughtBackAlong', () => {
  it('counts what came back with a record sent, of what the plan expected with another', () => {
    const along = new BroughtBackAlong(org(true));
    along.expects(TASK);
    const under = new Map([
      [
        key(EMAIL),
        [
          { objectApiName: 'Task', id: TASK },
          { objectApiName: 'EmailMessageRelation', id: '0Dl000000000001AAA' },
        ],
      ],
    ]);

    expect([...along.countOf(under, [EMAIL])]).toEqual([['Task', 1]]);
    // The email did not come back, nor its task then.
    expect([...along.countOf(under, [])]).toEqual([]);
  });

  it('names the task the bin holds of an email about to come back', async () => {
    const along = new BroughtBackAlong(org(true));
    along.begins();
    expect(await along.tasksOf([EMAIL], new Map())).toEqual([{ id: TASK, email: EMAIL }]);
    along.names([TASK]);
    expect(along.cameWith(TASK)).toBe(true);
    expect(await along.tasksCameWith([EMAIL])).toEqual([]);
  });

  it('names it once back, under the record sent it hangs from, where the bin did not tell it', async () => {
    const along = new BroughtBackAlong(org(false));
    along.begins();
    expect(await along.tasksOf([EMAIL], new Map([[key(EMAIL), key(CASE)]]))).toEqual([]);
    expect(await along.tasksCameWith([CASE])).toEqual([
      { id: TASK, email: EMAIL, root: key(CASE) },
    ]);
    // The next batch begins with nothing left to name.
    along.begins();
    expect(await along.tasksCameWith([CASE])).toEqual([]);
  });
});

describe('countedAsBroughtBack', () => {
  const object = {
    objectApiName: 'Task',
    planned: 3,
    undeleted: 1,
    alreadyBack: 2,
    goneForGood: 0,
    refused: 0,
    reasons: [],
  };

  it('counts as brought back those found back that had come with a record sent', () => {
    expect(countedAsBroughtBack(object, 1)).toMatchObject({ undeleted: 2, alreadyBack: 1 });
    // Never more than were found back.
    expect(countedAsBroughtBack(object, 9)).toMatchObject({ undeleted: 3, alreadyBack: 0 });
    expect(countedAsBroughtBack(object, 0)).toBe(object);
  });
});
