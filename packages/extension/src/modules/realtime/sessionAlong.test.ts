import { describe, expect, it, vi } from 'vitest';
import { MemoryRemovalOrg, type MemoryChild } from '../../test/memoryRemovalOrg.js';
import { fakeId } from '../../test/sampleSource.js';
import { inEnglish } from '../../core/common/say.js';
import { sayIn } from '../../test/sayIn.js';
import { workedObjects } from '../dataops/RecordRemoval.js';
import type { OrgReader } from './RealtimeApplier.js';
import { SessionAlong } from './sessionAlong.js';

const CHILDREN: Readonly<Record<string, readonly MemoryChild[]>> = {
  Account: [
    { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
    { childSObject: 'Case', field: 'AccountId', restrictedDelete: true },
  ],
  Contact: [{ childSObject: 'Task', field: 'WhoId', cascadeDelete: true }],
};
const [A1, A2] = [fakeId('001', 1), fakeId('001', 2)];
const [C1, C2] = [fakeId('003', 1), fakeId('003', 2)];
const T1 = fakeId('00T', 1);

/** Two accounts, a contact under each, a task under the first contact. */
function target(changes: Partial<OrgReader> = {}): OrgReader {
  const org = new MemoryRemovalOrg(CHILDREN);
  org.add('Account', { Id: A1 });
  org.add('Account', { Id: A2 });
  org.add('Contact', { Id: C1, AccountId: A1 });
  org.add('Contact', { Id: C2, AccountId: A2 });
  org.add('Task', { Id: T1, WhoId: C1 });
  return {
    query: async (soql) => (await org.query(soql)).records,
    describe: async (name) =>
      (await org.describe(name)) as Awaited<ReturnType<OrgReader['describe']>>,
    workedObjects: () => workedObjects(org),
    ...changes,
  };
}

/** What the session says once it deleted `ids`, accounts, the target refusing the others. */
async function afterDeleting(
  along: SessionAlong,
  wanted: readonly string[],
  gone: readonly string[] = wanted,
): Promise<string[]> {
  const read = along.before();
  await read.under('Account', wanted);
  along.add(read, new Map([['Account', wanted]]), (id) => gone.includes(id));
  return along.notes(inEnglish);
}

describe('SessionAlong', () => {
  it('counts what hangs from the records deleted, level by level, and nothing of one the target kept', async () => {
    expect(await afterDeleting(new SessionAlong(target()), [A1, A2], [A1])).toEqual([
      'With the 1 record of Account the session deleted, the target also deleted what hung from ' +
        'it there, whoever made it: Contact: 1, Task: 1.',
    ]);
    expect(await afterDeleting(new SessionAlong(target()), [A1, A2], [])).toEqual([]);
  });

  it('says it in the editor’s language, the space before a French colon among it', async () => {
    const along = new SessionAlong(target());
    await afterDeleting(along, [A1, A2]);

    expect(along.notes(sayIn('fr'))).toEqual([
      'Avec les 2 enregistrements Account que la session a supprimés, la cible a aussi supprimé ' +
        "ce qui leur était rattaché, quel qu'en soit l'auteur : Contact : 2, Task : 1.",
    ]);
  });

  it('says why it could not all be read, once, and asks the target’s objects again', async () => {
    const asked = vi
      .fn<NonNullable<OrgReader['workedObjects']>>()
      .mockRejectedValueOnce(new Error('UNABLE_TO_LOCK_ROW'))
      .mockResolvedValue(new Set(['Contact', 'Task']));
    const along = new SessionAlong(target({ workedObjects: asked }));
    const unread =
      'What hung in the target from the records of Account the session deleted could not all be ' +
      'read (UNABLE_TO_LOCK_ROW): more may have been deleted with them than is said.';

    expect(await afterDeleting(along, [A1])).toEqual([unread]);
    expect(await afterDeleting(along, [A2])).toEqual([
      'With the 2 records of Account the session deleted, the target also deleted what hung from ' +
        'them there, whoever made it: Contact: 1.',
      unread,
    ]);
    await afterDeleting(along, [A1]);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('counts nothing of a target that does not say which objects a person works with', async () => {
    const { query, describe: described } = target();
    const along = new SessionAlong({ query, describe: described });

    expect(await afterDeleting(along, [A1])).toEqual([]);
  });

  it('says of each record held for a decision what would go with it', async () => {
    const each = await new SessionAlong(target()).withEach('Account', [A1, A2]);

    expect(each).toEqual(
      new Map([
        [
          A1,
          {
            goesAlong: [
              { objectApiName: 'Contact', records: 1 },
              { objectApiName: 'Task', records: 1 },
            ],
          },
        ],
        [A2, { goesAlong: [{ objectApiName: 'Contact', records: 1 }] }],
      ]),
    );
  });

  it('says of each why it could not be told', async () => {
    const refused = target({ workedObjects: async () => Promise.reject(new Error('CUT')) });

    expect(await new SessionAlong(refused).withEach('Account', [A1])).toEqual(
      new Map([[A1, { goesAlongUnread: 'CUT' }]]),
    );
  });
});
