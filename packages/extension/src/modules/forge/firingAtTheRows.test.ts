import { describe, expect, it } from 'vitest';
import type { ForgeGraph, ForgeTargetAutomation } from '@sandforge/shared';
import {
  askedOfTheRows,
  automationAskedWhen,
  emailsAskedWhen,
  firingObjectsOf,
  questionWaitsForTheRows,
  surelyWrittenOf,
  writesOfTheRehearsal,
} from './firingAtTheRows.js';
import type { RunWrites } from './writesOfTheRows.js';

/** A graph of the objects named, each with the rows discovery counted, the first the root. */
function graphOf(
  ...objects: Array<{ objectApiName: string; recordCount?: number; included?: boolean }>
): Pick<ForgeGraph, 'nodes'> {
  return {
    nodes: objects.map(({ objectApiName, recordCount = 10, included = true }, i) => ({
      objectApiName,
      recordCount,
      included,
      level: i === 0 ? 0 : 1,
    })) as ForgeGraph['nodes'],
  };
}

/** A target whose Apex trigger runs, on each object named, on the events given. */
function firingOn(
  on: Record<string, Array<'beforeInsert' | 'afterInsert' | 'afterUpdate'>>,
  unread: ForgeTargetAutomation['unread'] = [],
): Pick<ForgeTargetAutomation, 'objects' | 'unread' | 'objectsRead'> {
  return {
    objectsRead: Object.keys(on),
    objects: Object.entries(on).map(([objectApiName, events]) => ({
      objectApiName,
      flows: [],
      triggers: [{ name: `${objectApiName}Trigger`, events }],
    })),
    unread,
  };
}

const INSERTS: RunWrites = (_objectApiName, write) => write === 'insert';
const RECORD = { inputMode: 'record', recordId: '00Q000000000001AAA' } as const;
const LEAD = graphOf({ objectApiName: 'Lead' }, { objectApiName: 'Contact' });

describe('surelyWrittenOf', () => {
  it('counts on the object a record is of, and on no other the clone reaches from it', () => {
    const surely = surelyWrittenOf(LEAD, RECORD);
    expect([surely('Lead'), surely('lead'), surely('Contact')]).toEqual([true, true, false]);

    const query = {
      inputMode: 'soql',
      queryScope: 'records',
      soqlQuery: 'SELECT Id FROM Lead',
    } as const;
    expect(surelyWrittenOf(LEAD, query)('Lead')).toBe(true);
    expect(surelyWrittenOf(LEAD, query)('Contact')).toBe(false);
  });

  it('counts on the tables discovery counted records of, but not one a filter may empty or the run leaves out', () => {
    const graph = graphOf(
      { objectApiName: 'Lead' },
      { objectApiName: 'Contact' },
      { objectApiName: 'Case', recordCount: 0 },
      { objectApiName: 'Task', included: false },
    );
    const surely = surelyWrittenOf(graph, {
      inputMode: 'soql',
      soqlQuery: 'SELECT Id FROM Lead',
      objectSoqlFilters: { contact: "Email != ''" },
    });
    expect(['Lead', 'Contact', 'Case', 'Task'].filter(surely)).toEqual(['Lead']);
    expect(surelyWrittenOf(graph, { inputMode: 'org' })('Contact')).toBe(true);
  });

  it('counts on nothing for a sample, nor for a run taken up or tried again', () => {
    const sample = { withinMB: 5 } as never;
    expect(surelyWrittenOf(LEAD, { inputMode: 'org', sample })('Lead')).toBe(false);
    expect(surelyWrittenOf(LEAD, RECORD, { goesOn: true })('Lead')).toBe(false);
  });
});

describe('automationAskedWhen', () => {
  const surely = surelyWrittenOf(LEAD, RECORD);

  it('waits for the rows when all that runs is on objects the run may write nothing of', () => {
    expect(automationAskedWhen(firingOn({ Contact: ['beforeInsert'] }), INSERTS, surely)).toBe(
      'atTheRows',
    );
  });

  it('asks now for what runs on the record itself, and for what could not be read', () => {
    const both = firingOn({ Contact: ['beforeInsert'], Lead: ['afterInsert'] });
    expect(automationAskedWhen(both, INSERTS, surely)).toBe('now');
    const unread = firingOn({}, [{ part: 'flows', reason: 'INSUFFICIENT_ACCESS' }]);
    expect(automationAskedWhen(unread, INSERTS, surely)).toBe('now');
  });

  it('asks nothing for what the run never makes run', () => {
    const onUpdate = firingOn({ Lead: ['afterUpdate'] });
    expect(automationAskedWhen(onUpdate, INSERTS, surely)).toBe('none');
    expect(automationAskedWhen(onUpdate, () => true, surely)).toBe('now');
  });
});

describe('emailsAskedWhen', () => {
  const surely = surelyWrittenOf(LEAD, RECORD);
  const stop = { code: 'EMAILS_NOT_ACCEPTED', message: 'refused' } as const;
  const gate = { verdict: 'asks', confirmation: {}, stop } as const;
  const sender = (objectApiName: string) =>
    ({ objectApiName, kind: 'flow', name: 'Alert', why: 'email' }) as const;

  it('waits for the rows when every sender is on an object the run may write nothing of', () => {
    expect(emailsAskedWhen({ ofRun: { senders: [sender('Contact')] }, gate }, surely)).toBe(
      'atTheRows',
    );
    const withLead = { ofRun: { senders: [sender('Contact'), sender('Lead')] }, gate };
    expect(emailsAskedWhen(withLead, surely)).toBe('now');
    const unread = { ofRun: { senders: [], sendersUnread: "the target's flows" }, gate };
    expect(emailsAskedWhen(unread, surely)).toBe('now');
  });

  it('asks nothing when the gate stops nothing', () => {
    const accepted = { ofRun: { senders: [sender('Lead')] }, gate: { ...gate, stop: undefined } };
    expect(emailsAskedWhen(accepted, surely)).toBe('none');
    expect(emailsAskedWhen(undefined, surely)).toBe('none');
  });
});

describe('questionWaitsForTheRows', () => {
  const surely = surelyWrittenOf(LEAD, RECORD);
  type Read = Parameters<typeof questionWaitsForTheRows>[0];
  type Emails = Parameters<typeof questionWaitsForTheRows>[2];
  const waits = (read: Read, emails?: Emails): boolean =>
    questionWaitsForTheRows(read, INSERTS, emails, surely);
  const unread: ForgeTargetAutomation['unread'] = [
    { part: 'flows', reason: 'INSUFFICIENT_ACCESS' },
  ];

  it('waits as soon as something runs on an object the run may write no record of', () => {
    expect(waits({ automation: firingOn({ Contact: ['beforeInsert'] }) })).toBe(true);
    expect(
      waits({ automation: firingOn({ Lead: ['beforeInsert'], Contact: ['beforeInsert'] }) }),
    ).toBe(true);
    expect(waits({ automation: firingOn({ Contact: ['beforeInsert'] }, unread) })).toBe(true);
  });

  it('does not wait when nothing it names could be cut', () => {
    expect(waits({ automation: firingOn({ Lead: ['beforeInsert'] }) })).toBe(false);
    expect(waits({ automation: firingOn({}) })).toBe(false);
    expect(waits({ automation: firingOn({}, unread) })).toBe(false);
    expect(waits({ unread: 'ECONNRESET' })).toBe(false);
  });

  it('waits for a sender of emails on an object the run may write no record of', () => {
    const stop = { code: 'EMAILS_NOT_ACCEPTED', message: 'refused' } as const;
    const gate = { verdict: 'asks', confirmation: {}, stop } as const;
    const sender = { objectApiName: 'Contact', kind: 'flow', name: 'Alert', why: 'email' } as const;
    const onTheLead = { automation: firingOn({ Lead: ['beforeInsert'] }) };

    expect(waits(onTheLead, { ofRun: { senders: [sender] }, gate })).toBe(true);
    // The target delivers none of them: the question does not name it.
    expect(
      waits(onTheLead, { ofRun: { senders: [sender] }, gate: { ...gate, stop: undefined } }),
    ).toBe(false);
  });

  it('waits for what may refuse a removal, asked about alone of a run Review did not show', () => {
    const read: Read = {
      automation: {
        objectsRead: ['Contact'],
        objects: [
          {
            objectApiName: 'Contact',
            flows: [],
            triggers: [{ name: 'KeepContacts', events: ['beforeDelete'] }],
          },
        ],
        unread: [],
      },
    };

    expect(questionWaitsForTheRows(read, INSERTS, undefined, surely, true)).toBe(true);
    // Review said it: nothing is asked.
    expect(questionWaitsForTheRows(read, INSERTS, undefined, surely, false)).toBe(false);
  });
});

describe('what the rows make run', () => {
  const automation = firingOn({ Contact: ['beforeInsert'], Order: ['afterUpdate'] });
  const all: RunWrites = () => true;

  it('names each object something runs on, of the writes given', () => {
    expect(firingObjectsOf(automation, all)).toEqual(['Contact', 'Order']);
    expect(firingObjectsOf(automation, INSERTS)).toEqual(['Contact']);
  });

  it('keeps the updates of the objects the rows are of', () => {
    const rows: RunWrites = (name) => name === 'Order';
    const asked = askedOfTheRows(
      automation,
      [
        { objectApiName: 'Order', steps: ['statuses'] },
        { objectApiName: 'Contact', steps: ['lookups'] },
      ],
      rows,
    );
    expect(asked.updated.map((object) => object.objectApiName)).toEqual(['Order']);
    expect([asked.inserted('Order'), asked.inserted('Contact')]).toEqual([true, false]);
  });

  it('takes a rehearsal for the rows and updates it sends, and what the platform writes with them', () => {
    const writes = writesOfTheRehearsal(
      {
        objects: [{ objectApiName: 'Contact', rows: 2 }],
        updates: [{ objectApiName: 'Order', updates: 1 }],
      },
      all,
    );
    expect(writes('Contact', 'insert')).toBe(true);
    // The direct relation the platform writes with a contact given its account.
    expect(writes('AccountContactRelation', 'insert')).toBe(true);
    expect(writes('Case', 'insert')).toBe(false);
    expect([writes('Order', 'insert'), writes('Order', 'update')]).toEqual([false, true]);
  });
});
