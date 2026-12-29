import { describe, expect, it, vi } from 'vitest';
import { LateEmailTies, type LateTieWrites, type TaskField } from './lateEmailTies.js';
import { EmailTarget } from '../../test/emailTarget.js';
import type { FakeRow } from '../../test/fakeSoql.js';
import { TYPED_HERE, emailOfAPerson, tasksHeld } from '../../test/tiedEmail.js';

/*
 * An email a run before this one wrote, tied by this one: Salesforce deletes
 * the task it names and writes one a contact (`EmailTarget`).
 */

const FIELDS: TaskField[] = [
  'Subject',
  'Description',
  'Status',
  'WhoId',
  'WhatId',
  'TaskSubtype',
].map((name) => ({ name, createable: true, updateable: name !== 'TaskSubtype' }));

const SUBJECT = 'Email: Re: broken';
const [TO, COPY] = ['ToAddress', 'CcAddress'];

/** A target where an earlier run wrote emails on a case, each with a task a contact, tied to nobody. */
function earlier({ emails = 1, names = false }: { emails?: number; names?: boolean } = {}) {
  const target = new EmailTarget();
  const add = (object: string, row: Record<string, unknown>): string =>
    target.insert(object, [row])[0].id;
  const on = add('Case', { Subject: 'Broken' });
  const [kim, lee] = ['Kim', 'Lee'].map((LastName) =>
    add('Contact', { LastName, Email: `${LastName.toLowerCase()}@example.com` }),
  );
  const written = Array.from({ length: emails }, () => {
    const task = (WhoId: string, Description: string): string =>
      add('Task', {
        TaskSubtype: 'Email',
        WhoId,
        WhatId: on,
        Subject: SUBJECT,
        Status: 'In Progress',
        Description,
      });
    const tasks = [task(kim, 'Typed for Kim'), task(lee, 'Typed for Lee')];
    const email = add('EmailMessage', {
      Subject: 'Re: broken',
      ToAddress: 'kim@example.com',
      CcAddress: 'lee@example.com',
      ParentId: on,
      ...(names ? { ActivityId: tasks[0] } : {}),
    });
    return { email, tasks };
  });
  const ofTheRun = new Set(written.flatMap(({ tasks }) => tasks));
  const query = vi.fn(async (soql: string) => target.query(soql));
  const ties = new LateEmailTies(query, async () => FIELDS);
  const relation = (email: string, RelationId: string, RelationType: string) => ({
    EmailMessageId: email,
    RelationId,
    RelationType,
    RelationAddress: RelationId === kim ? 'kim@example.com' : 'lee@example.com',
  });
  /** Tie the emails to these people, and put right what Salesforce did of their tasks. */
  const tie = async (people: string[] = [kim, lee], writes: LateTieWrites = {}) => {
    await ties.about(written.map(({ email }) => email));
    target.insert(
      'EmailMessageRelation',
      written.flatMap(({ email }) =>
        people.map((who) => relation(email, who, who === kim ? TO : COPY)),
      ),
    );
    return ties.settle((id) => ofTheRun.has(id), {
      update: async (rows) => target.update('Task', rows),
      insert: async (rows) => target.insert('Task', rows),
      remove: async (ids) => target.remove(ids),
      ...writes,
    });
  };
  const heldNow = (id: string): FakeRow | undefined =>
    target.tables['Task'].find((task) => task['Id'] === id);
  return { target, kim, lee, on, written, ofTheRun, query, ties, tie, heldNow };
}

const BOTH = ['Kim: In Progress, Typed for Kim', 'Lee: In Progress, Typed for Lee'];

describe('LateEmailTies', () => {
  it('deletes the tasks Salesforce writes beside those of the earlier run', async () => {
    const { target, written, tie } = earlier();

    const { moved, deleted, twice } = await tie();

    expect(tasksHeld(target)).toEqual(BOTH);
    expect(target.tables['Task'].map(({ Id }) => Id)).toEqual(written[0].tasks);
    expect(deleted).toHaveLength(2);
    expect([moved.size, twice.size]).toEqual([0, 0]);
  });

  it('gives Salesforce’s what the task the email named held, typed on since it was written', async () => {
    const { target, written, tie, heldNow } = earlier({ names: true });
    const [ofKim, ofLee] = written[0].tasks;
    target.update('Task', [{ Id: ofKim, Description: 'Typed here since', Status: 'Deferred' }]);

    const { moved, deleted, without } = await tie();

    expect(target.deleted.map(({ Id }) => Id)).toEqual([ofKim]);
    expect(tasksHeld(target)).toEqual(['Kim: Deferred, Typed here since', BOTH[1]]);
    expect(heldNow(moved.get(ofKim) ?? '')).toMatchObject({ Description: 'Typed here since' });
    expect(heldNow(ofLee)).toBeDefined();
    expect(deleted).toHaveLength(1);
    expect(without).toEqual([]);
  });

  it('makes again the task of a contact the relations of this run do not name', async () => {
    const { target, lee, written, tie } = earlier({ names: true });
    const [ofKim] = written[0].tasks;

    const { moved, made, deleted } = await tie([lee]);

    expect(tasksHeld(target)).toEqual(BOTH);
    expect([...made]).toEqual([moved.get(ofKim)]);
    expect(deleted).toHaveLength(1);
    expect(target.sent['Task'].at(-1)).toMatchObject({ TaskSubtype: 'Email', Subject: SUBJECT });
  });

  it('gives the one the email names what a task of nobody held', async () => {
    const { target, kim, on, tie, written, ofTheRun } = earlier();
    // Salesforce wrote it with the email, tied to nobody then, and somebody typed on it.
    target.tables['Task'].splice(0);
    const [{ id: ofNobody }] = target.insert('Task', [
      { TaskSubtype: 'Email', WhatId: on, Subject: SUBJECT, Description: 'Typed on it' },
    ]);
    target.tables['EmailMessage'][0]['ActivityId'] = ofNobody;
    ofTheRun.clear();

    const { moved, made } = await tie([kim]);

    expect(tasksHeld(target)).toEqual(['Kim: Completed, Typed on it']);
    expect(moved.get(ofNobody)).toBe(target.tables['EmailMessage'][0]['ActivityId']);
    expect([made.size, written.length]).toEqual([0, 1]);
  });

  it('keeps the tasks of two emails alike apart, each contact having two', async () => {
    const { target, written, tie } = earlier({ emails: 2, names: true });

    const { moved, deleted } = await tie();

    expect(tasksHeld(target)).toEqual([BOTH[0], ...BOTH, BOTH[1]].sort());
    expect([...moved.keys()].sort()).toEqual(written.map(({ tasks }) => tasks[0]).sort());
    expect(new Set(moved.values()).size).toBe(2);
    expect(deleted).toHaveLength(2);
  });

  it('leaves alone those of an email a person sent from the same case since', async () => {
    const { target, kim, lee, on, tie } = earlier({ names: true });
    const sent = new Date(Date.now() - 5_000);
    const theirs = emailOfAPerson(target, { to: kim, cc: lee, on, at: sent });

    await tie();

    expect(tasksHeld(target)).toEqual([...BOTH, `Kim: ${TYPED_HERE}`, `Lee: ${TYPED_HERE}`].sort());
    for (const task of theirs) expect(target.tables['Task']).toContainEqual(task);
  });

  it('knows the task of the earlier run under a subject changed since, or written in another language', async () => {
    const { target, written, tie } = earlier();
    const [ofKim, ofLee] = written[0].tasks;
    target.update('Task', [
      { Id: ofKim, Subject: 'E-mail : Re: broken' },
      { Id: ofLee, Subject: 'Waiting for the parts' },
    ]);

    const { deleted } = await tie();

    expect(deleted).toHaveLength(2);
    expect(target.tables['Task'].map(({ Id }) => Id)).toEqual([ofKim, ofLee]);
  });

  it('does not take for it the task another email names', async () => {
    const { target, kim, lee, on, written, tie, ties } = earlier();
    // The email has no task of Kim; another of the earlier run's emails does.
    target.remove([written[0].tasks[0]]);
    const [ofAnother] = emailOfAPerson(target, { to: kim, cc: lee, on, at: new Date(0) });
    target.update('Task', [{ Id: ofAnother['Id'], Subject: 'Email: Something else' }]);
    written[0].tasks.push(String(ofAnother['Id']));

    const { deleted } = await tie([kim]);

    expect(deleted).toEqual([]);
    // Left for the task the run has still to write.
    expect(ties.free.size).toBe(1);
  });

  it('names those it cannot delete, and why', async () => {
    const refused = async (ids: string[]) =>
      ids.map(() => ({ success: false, errors: ['No delete on tasks'] }));

    const first = await earlier().tie(undefined, { remove: refused });
    const second = await earlier().tie(undefined, { remove: undefined });
    const third = await earlier().tie(undefined, {
      remove: async () => {
        throw new Error('Session expired');
      },
    });

    expect([...first.twice.values()]).toEqual(['No delete on tasks', 'No delete on tasks']);
    expect([...second.twice.values()][0]).toBe('the run deletes nothing');
    expect([...third.twice.values()][0]).toBe('Session expired');
  });

  it('says which task is in the recycle bin when none could be made again', async () => {
    const { lee, written, tie } = earlier({ names: true });

    const { lost, moved } = await tie([lee], {
      insert: async () => [{ success: false, errors: ['A rule wants a phone'] }],
    });

    expect([...lost]).toEqual([[written[0].tasks[0], 'A rule wants a phone']]);
    expect(moved.size).toBe(0);
  });

  it('says what it could not read, and deletes nothing then', async () => {
    const unread = earlier({ names: true });
    unread.query.mockRejectedValueOnce(new Error('First'));
    const said = await unread.tie();
    expect(said.unread).toBe('First');

    const after = earlier({ names: true });
    await after.ties.about(after.written.map(({ email }) => email));
    after.query.mockRejectedValue(new Error('Then'));
    const remove = vi.fn();
    const settled = await after.ties.settle(() => true, { remove });
    expect(settled.unread).toBe('Then');
    expect(remove).not.toHaveBeenCalled();
  });

  it('asks nothing when no email of an earlier run is tied, nor twice for the same', async () => {
    const { query, ties, tie } = earlier();

    await ties.about([]);
    expect(await ties.settle(() => true, {})).toMatchObject({ deleted: [], lost: new Map() });
    expect(query).not.toHaveBeenCalled();

    await tie();
    const asked = query.mock.calls.length;
    await ties.settle(() => true, {});
    expect(query).toHaveBeenCalledTimes(asked);
  });

  it('writes nothing where the relations were refused again', async () => {
    const { target, written, ties } = earlier({ names: true });
    await ties.about(written.map(({ email }) => email));

    const settled = await ties.settle(() => true, {
      update: async (rows) => target.update('Task', rows),
    });

    expect(settled).toMatchObject({ deleted: [], without: [] });
    expect(target.updated).toEqual({});
    expect(tasksHeld(target)).toEqual(BOTH);
  });
});
