import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  EMAIL,
  EMAIL_OBJECTS,
  RELATION,
  EmailOrg,
  anEmail,
  email,
  relation,
} from '../../test/rewindEmailOrg.js';
import { T0, clock, id, removeTaken, taken, type Taken } from '../../test/rewindTestOrg.js';
import { runRecordsOf, type RunRecords } from '../forge/ForgeRunRemoval.js';
import { withoutTheirsOf } from './emailsTakenUp.js';
import { Recreated } from './snapshotIndex.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * What a rewind taken up leaves out of its deletes; the whole path, on the
 * memory org, is in rewindOrg.emailTasks.test.ts.
 */

const CONTACT_MADE = id('003', 9);
const [emailNow, theirs, another] = [email(7), relation(7), relation(8)];
const [theirTask, aCall] = [id('00T', 7), id('00T', 8)];

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
});

/** The rewind made the email again, Salesforce its relation and its task; a relation and a call are someone's. */
async function madeBefore(): Promise<Taken> {
  const t = await taken((org) => anEmail(org), new EmailOrg(), EMAIL_OBJECTS);
  await Recreated.add(t.folder, [{ objectApiName: EMAIL, from: email(1), to: emailNow }]);
  t.org.add(RELATION, { Id: theirs, EmailMessageId: emailNow, RelationAddress: 'a@example.com' });
  t.org.add(RELATION, { Id: another, EmailMessageId: email(8), RelationAddress: 'b@example.com' });
  t.org.add('Task', { Id: theirTask, TaskSubtype: 'Email' });
  t.org.add('Task', { Id: aCall, TaskSubtype: 'Call' });
  return t;
}

const deletes = runRecordsOf([
  { objectApiName: 'Task', ids: [theirTask, aCall] },
  { objectApiName: RELATION, ids: [theirs, another] },
  { objectApiName: 'Contact', ids: [CONTACT_MADE] },
]);

const making = (...names: string[]) => ({
  objects: names.map((objectApiName) => ({ objectApiName, count: 1 })),
});

async function idsOf(records: RunRecords): Promise<Record<string, string[]>> {
  const ids: Record<string, string[]> = {};
  for (const { objectApiName } of records.objects) {
    ids[objectApiName] = [];
    for await (const page of records.pages(objectApiName)) ids[objectApiName].push(...page);
  }
  return ids;
}

describe('withoutTheirsOf', () => {
  it('leaves out what Salesforce wrote with an email made again before, where the pass makes the checkpoint’s', async () => {
    const { org, folder, checkpoint } = await madeBefore();

    const left = await withoutTheirsOf(deletes, {
      org,
      folder,
      checkpoint,
      recreate: making(RELATION, 'Task'),
    });

    expect(await idsOf(left)).toEqual({
      Task: [aCall],
      [RELATION]: [another],
      Contact: [CONTACT_MADE],
    });
    expect(left.objects.map(({ count }) => count)).toEqual([1, 1, 1]);
    expect([theirs, theirTask, another, aCall].map((key) => left.has(key.slice(0, 15)))).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });

  it('leaves the deletes as they are where the pass makes none of the object, or no email was made again', async () => {
    const { org, folder, checkpoint } = await madeBefore();
    const input = { org, folder, checkpoint };

    expect(await withoutTheirsOf(deletes, { ...input, recreate: making('Contact') })).toBe(deletes);

    const other = await taken((made) => anEmail(made), new EmailOrg(), EMAIL_OBJECTS);
    const query = vi.spyOn(other.org, 'query');
    expect(await withoutTheirsOf(deletes, { ...other, recreate: making(RELATION, 'Task') })).toBe(
      deletes,
    );
    expect(query).not.toHaveBeenCalled();
  });

  it('leaves every one out for the next pass when the org would not say which are Salesforce’s', async () => {
    const { org, folder, checkpoint } = await madeBefore();
    vi.spyOn(org, 'query').mockRejectedValue(new Error('No such column'));

    const left = await withoutTheirsOf(deletes, {
      org,
      folder,
      checkpoint,
      recreate: making(RELATION, 'Task'),
    });

    expect(await idsOf(left)).toEqual({ Contact: [CONTACT_MADE] });
  });
});
