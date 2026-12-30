import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RewindSelectionPlan } from '@sandforge/shared';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { NOT_UNDELETABLE_WORDS } from '../../core/removal/recycleBin.js';
import {
  CHILDREN,
  COLLEAGUE,
  FIELDS,
  PREVIEWED,
  SINCE,
  STAMP_FIELDS,
  T0,
  account,
  automationOf,
  clock,
  contact,
  id,
  previewed,
  removeTaken,
  request,
  resultOf,
  rewound,
  taken,
  undone,
  writable,
  RewindTestOrg,
  type Taken,
} from '../../test/rewindTestOrg.js';
import { MEMORY_ORG_USER, relatedElsewhereWords } from '../../test/memoryRemovalOrg.js';
import { previewDirOf, rewindDirOf } from './OrgCheckpointStore.js';
import { previewCheckpoint } from './previewCheckpoint.js';
import { objectsWrittenBy, rewindStepsOf, selectionDiff } from './rewindBounds.js';
import { planSelection, snapshotRowsOf } from './rewindPlan.js';

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The relation the platform writes between a contact and its account, in an
 * org with Contacts to Multiple Accounts, as a rewind meets it on the memory
 * org. A relation goes to the recycle bin with its contact and with its
 * account, and Salesforce undeletes none on its own (its describe says it is
 * not undeletable). Run for real on an Autopilot run's checkpoint of Account,
 * Contact and their relation (19/11): a rewind limited to Contact deleted the
 * run's 1,000 contacts, and their 1,000 relations with them, and said
 * "deleted 1,001"; its undo said "brought back 1,001" for 2,001. Its rewind
 * of every object, its preview read without --accept-outside, refused for
 * two relations Undo couldn't bring back: those of the two contacts it kept.
 */

const RELATION = 'AccountContactRelation';
/** An object the checkpoint does not hold whose records the org deletes with their contact. */
const SURVEY = 'Survey__c';
const relation = (n: number): string => id('07k', n);
const survey = (n: number): string => id('a0S', n);

/** An org whose contacts hold a relation to their account, and surveys the checkpoint does not hold. */
function relationsOrg(notes = 0, accountNotes = 0): RewindTestOrg {
  /** Objects people work in whose records hang from a contact, `notes` of them, or from an account. */
  const noted = Array.from({ length: notes }, (_, n) => `ContactNote${n}__c`);
  const accountNoted = Array.from({ length: accountNotes }, (_, n) => `AccountNote${n}__c`);
  const org = new RewindTestOrg({
    fields: {
      ...FIELDS,
      ...Object.fromEntries(
        noted.map((name) => [
          name,
          [...STAMP_FIELDS, writable('Contact__c', 'reference', { referenceTo: ['Contact'] })],
        ]),
      ),
      ...Object.fromEntries(
        accountNoted.map((name) => [
          name,
          [...STAMP_FIELDS, writable('Account__c', 'reference', { referenceTo: ['Account'] })],
        ]),
      ),
      [RELATION]: [
        ...STAMP_FIELDS,
        writable('AccountId', 'reference', { referenceTo: ['Account'], updateable: false }),
        writable('ContactId', 'reference', { referenceTo: ['Contact'], updateable: false }),
        writable('Roles'),
        writable('IsDirect', 'boolean', { createable: false, updateable: false }),
      ],
      [SURVEY]: [
        ...STAMP_FIELDS,
        writable('Score__c', 'double'),
        writable('Contact__c', 'reference', { referenceTo: ['Contact'] }),
      ],
    },
    children: {
      ...CHILDREN,
      Account: [
        ...(CHILDREN.Account ?? []),
        { childSObject: RELATION, field: 'AccountId', cascadeDelete: true },
        ...accountNoted.map((name) => ({
          childSObject: name,
          field: 'Account__c',
          cascadeDelete: true,
        })),
      ],
      Contact: [
        { childSObject: RELATION, field: 'ContactId', cascadeDelete: true },
        { childSObject: SURVEY, field: 'Contact__c', cascadeDelete: true },
        ...noted.map((name) => ({ childSObject: name, field: 'Contact__c', cascadeDelete: true })),
      ],
    },
  });
  org.comesBackOnlyWithParent.add(RELATION);
  return org;
}

/** What the org held long before the checkpoint: an account, its contact, their relation. */
function atCheckpoint(org: RewindTestOrg): void {
  org.add('Account', { Id: account(1), Name: 'Account one' });
  org.add('Contact', { Id: contact(1), LastName: 'One', AccountId: account(1) });
  org.add(RELATION, { Id: relation(1), AccountId: account(1), ContactId: contact(1) });
}

/** A contact made since under `under`, with the relation the platform writes with it. */
function contactMade(org: RewindTestOrg, n: number, under: string): void {
  org.add('Contact', {
    Id: contact(n),
    LastName: 'Made since',
    AccountId: under,
    LastModifiedById: COLLEAGUE,
  });
  org.add(RELATION, {
    Id: relation(n),
    AccountId: under,
    ContactId: contact(n),
    LastModifiedById: COLLEAGUE,
  });
}

/** The checkpoint of accounts, contacts and their relations, then a run's account and its contacts. */
async function afterTheRun(more: (org: RewindTestOrg) => void = () => undefined): Promise<Taken> {
  const t = await taken(atCheckpoint, relationsOrg(), ['Account', 'Contact', RELATION]);
  clock.now = SINCE;
  t.org.add('Account', { Id: account(4), Name: 'Made since', LastModifiedById: COLLEAGUE });
  contactMade(t.org, 4, account(4));
  contactMade(t.org, 5, account(4));
  more(t.org);
  return t;
}

/** What the page is told of the selection `objects`, planned from the preview `previewId`. */
async function planOf(
  t: Taken,
  previewId: string,
  readAt: string,
  objects: readonly string[] | undefined,
  acceptOutside: boolean,
): Promise<RewindSelectionPlan> {
  return planSelection({
    checkpoint: t.checkpoint,
    previewDir: previewDirOf(t.folder, previewId),
    readAt,
    ...(objects ? { objects: new Set(objects) } : {}),
    acceptOutside,
    heldRows: snapshotRowsOf(t.checkpoint, t.folder),
  });
}

const liveIdsOf = (t: Taken, objectApiName: string): string[] =>
  t.org
    .all(objectApiName)
    .map((row) => row.Id)
    .sort();
const binIdsOf = (t: Taken, objectApiName: string): string[] =>
  t.org
    .inBin(objectApiName)
    .map((row) => row.Id)
    .sort();

/** Per object, what a rewind set out to delete and deleted. */
const deletedOf = (result: ReturnType<typeof resultOf>) =>
  result.deleted.map(({ objectApiName, planned, deleted }) => ({
    objectApiName,
    planned,
    deleted,
  }));

/** The lines of a rewind's journal of one kind, as it keeps them. */
function journalLinesOf(
  t: Taken,
  rewindId: string,
  kind: string,
): Array<{ objectApiName: string; ids: string[]; parents?: string[] }> {
  return readFileSync(join(rewindDirOf(t.folder, rewindId), 'journal.ndjson'), 'utf8')
    .split('\n')
    .filter((text) => text !== '')
    .map(
      (text) =>
        JSON.parse(text) as {
          kind: string;
          objectApiName: string;
          ids: string[];
          parents?: string[];
        },
    )
    .filter((line) => line.kind === kind);
}

beforeEach(() => {
  clock.now = T0;
});

afterEach(() => {
  removeTaken();
  vi.mocked(getJsforceConnection).mockReset();
});

describe('a rewind limited to contacts, the relations made with them', () => {
  it('says, before it runs, that the relations of the contacts it deletes go with them, though relations are not picked', async () => {
    const t = await afterTheRun();
    const diff = await previewed(t);

    const plan = await planOf(t, diff.previewId, diff.readAt, ['Contact'], true);

    expect(plan.acts).toEqual([
      {
        objectApiName: RELATION,
        picked: false,
        toDelete: 2,
        withParent: 2,
        toGiveBack: 0,
        toBringBack: 0,
        toRecreate: 0,
      },
      {
        objectApiName: 'Contact',
        picked: true,
        toDelete: 2,
        toGiveBack: 0,
        toBringBack: 0,
        toRecreate: 0,
      },
    ]);
    expect(plan.left).toEqual([]);
  });

  it('counts deleted, beside the contacts it sends, the relations that went to the recycle bin with them, each named in its journal beside its contact', async () => {
    const t = await afterTheRun();
    const diff = await previewed(t);

    const result = resultOf(
      await rewound(t, diff.previewId, { request: { objects: ['Contact'], acceptOutside: true } }),
    );

    expect(result.status).toBe('success');
    expect(t.org.deletes.flatMap(({ ids }) => ids).sort()).toEqual([contact(4), contact(5)]);
    expect(binIdsOf(t, RELATION)).toEqual([relation(4), relation(5)]);
    // The account is not rewound: it stays, with nothing under it.
    expect(liveIdsOf(t, 'Account')).toContain(account(4));
    expect(deletedOf(result)).toEqual([
      { objectApiName: RELATION, planned: 2, deleted: 2 },
      { objectApiName: 'Contact', planned: 2, deleted: 2 },
    ]);
    expect(result.wentAlong).toEqual([{ objectApiName: RELATION, count: 2 }]);
    const along = journalLinesOf(t, result.rewindId, 'goingAlong');
    expect(
      along.map(({ objectApiName, ids, parents }) => ({ objectApiName, ids, parents })),
    ).toEqual([
      // Each beside its contact, by the key the journal names a record by.
      {
        objectApiName: RELATION,
        ids: [relation(4), relation(5)],
        parents: [contact(4).slice(0, 15), contact(5).slice(0, 15)],
      },
    ]);
  });

  it('counts brought back, in its undo, the relations that came back with their contacts, sending the undelete the contacts alone', async () => {
    const t = await afterTheRun();
    const diff = await previewed(t);
    const rewind = resultOf(
      await rewound(t, diff.previewId, { request: { objects: ['Contact'], acceptOutside: true } }),
    );
    const undelete = vi.spyOn(t.org, 'undelete');

    const undo = await undone(t, rewind.rewindId);

    expect(undo.status).toBe('success');
    expect(liveIdsOf(t, RELATION)).toEqual([relation(1), relation(4), relation(5)]);
    expect(undelete.mock.calls.flatMap(([ids]) => ids).sort()).toEqual([contact(4), contact(5)]);
    expect(
      undo.undeleted.map(({ objectApiName, planned, undeleted }) => ({
        objectApiName,
        planned,
        undeleted,
      })),
    ).toEqual([
      { objectApiName: 'Contact', planned: 2, undeleted: 2 },
      { objectApiName: RELATION, planned: 2, undeleted: 2 },
    ]);
    expect(undo.cameBackAlong).toEqual([{ objectApiName: RELATION, count: 2 }]);
  });

  it('keeps the contacts the relations made since hang from when deleting them was not accepted, and counts nothing gone with them', async () => {
    const t = await afterTheRun();
    const diff = await previewed(t);

    const result = resultOf(
      await rewound(t, diff.previewId, { request: { objects: ['Contact'] } }),
    );

    expect(liveIdsOf(t, 'Contact')).toEqual([contact(1), contact(4), contact(5)]);
    expect(liveIdsOf(t, RELATION)).toEqual([relation(1), relation(4), relation(5)]);
    expect(t.org.deletes).toEqual([]);
    expect(result.wentAlong).toBeUndefined();
  });
});

describe('the relation of a contact to its account, its contact kept', () => {
  /** The run's first contact answered a survey, which the checkpoint does not hold. */
  const surveyed = (org: RewindTestOrg): void => {
    org.add(SURVEY, {
      Id: survey(1),
      Score__c: 9,
      Contact__c: contact(4),
      LastModifiedById: COLLEAGUE,
    });
  };

  it('is kept with its contact, never refusing the rewind for what Undo couldn’t bring back: Salesforce deletes it only with its contact', async () => {
    const t = await afterTheRun(surveyed);
    const diff = await previewed(t);

    const plan = await planOf(t, diff.previewId, diff.readAt, undefined, false);
    expect(plan.undoCannot).toEqual([]);
    expect(plan.left).toEqual(
      expect.arrayContaining([
        { objectApiName: 'Contact', reason: 'outsideNotAccepted', count: 1 },
        { objectApiName: RELATION, reason: 'contactKept', count: 1 },
      ]),
    );
    expect(plan.acts.find((act) => act.objectApiName === RELATION)).toMatchObject({
      toDelete: 1,
      withParent: 1,
    });

    const outcome = await rewound(t, diff.previewId);
    const result = resultOf(outcome);

    // Never sent: the second contact goes, and its relation with it.
    expect(t.org.deletes.flatMap(({ ids }) => ids)).toEqual([contact(5)]);
    expect(liveIdsOf(t, RELATION)).toEqual([relation(1), relation(4)]);
    expect(liveIdsOf(t, 'Contact')).toEqual([contact(1), contact(4)]);
    expect(result.residual).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ objectApiName: RELATION, reason: 'kept', count: 1 }),
      ]),
    );
    const kept = result.residual.find((entry) => entry.objectApiName === RELATION);
    expect(kept?.message).toContain('only with the contact');
  });

  it('still refuses, unaccepted, to delete on its own a relation to another account whose contact and account both stay: Undo couldn’t bring it back', async () => {
    const t = await afterTheRun((org) => {
      surveyed(org);
      org.add(RELATION, {
        Id: relation(6),
        AccountId: account(1),
        ContactId: contact(4),
        LastModifiedById: COLLEAGUE,
      });
    });
    const diff = await previewed(t);

    const plan = await planOf(t, diff.previewId, diff.readAt, undefined, false);
    expect(plan.undoCannot).toEqual([{ objectApiName: RELATION, count: 1 }]);

    const outcome = await rewound(t, diff.previewId);
    expect(outcome.rewound).toBe(false);
    if (outcome.rewound) return;
    expect(outcome.refusal.code).toBe('NO_UNDO');
    expect(outcome.refusal.message).toContain(
      `Undo couldn't bring back 1 ${RELATION} record(s) this rewind deletes`,
    );
  });

  /**
   * A colleague changes the roles of the first contact's relation as the
   * rewind begins to read the org: dated after Tr, it no longer goes with
   * its contact by the dates the removal reads, and Salesforce deletes a
   * contact's relation to its own account only with the contact.
   */
  const rolesChangedAsItReads = (t: Taken, n = 4, by = COLLEAGUE): void => {
    t.org.refuse.set(
      relation(n),
      'To remove a direct relationship between a contact and an account, change the ' +
        "contact's primary account or delete the contact.",
    );
    const read = t.org.serverTime.bind(t.org);
    let changed = false;
    t.org.serverTime = async () => {
      const at = await read();
      if (!changed) {
        changed = true;
        t.org.edit(RELATION, relation(n), { Roles: 'Decision Maker' }, by);
      }
      return at;
    };
  };

  it('names the relation changed as it reads as changed while it ran, its status unstable, though the user who changed it is the one it writes as', async () => {
    // On an org of one user, the one SandForge connects as, a change made as
    // the rewind read the org was taken for the rewind's own, and the
    // relation it kept for it named in the words of the relations kept with
    // their contacts, the rewind said partial.
    const t = await afterTheRun(surveyed);
    const diff = await previewed(t);
    rolesChangedAsItReads(t, 5, MEMORY_ORG_USER);

    const result = resultOf(await rewound(t, diff.previewId));

    expect(result.status, JSON.stringify(result.residual)).toBe('unstable');
    expect(result.residual).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          objectApiName: RELATION,
          reason: 'changedDuringRewind',
          by: MEMORY_ORG_USER,
          count: 1,
          ids: [relation(5)],
        }),
        expect.objectContaining({
          objectApiName: RELATION,
          reason: 'kept',
          count: 1,
          ids: [relation(4)],
        }),
      ]),
    );
  });

  it('never names a relation changed while it ran, and again once it wrote, in the words of the relations kept with their contacts', async () => {
    const t = await afterTheRun((org) => {
      surveyed(org);
      org.add('Account', { Id: account(6), Name: 'Made since', LastModifiedById: COLLEAGUE });
    });
    const diff = await previewed(t);
    rolesChangedAsItReads(t, 5, MEMORY_ORG_USER);
    // Changed again by the same user once the rewind deletes.
    t.org.beforeDelete = () => {
      t.org.beforeDelete = undefined;
      clock.now += 2_000;
      t.org.edit(RELATION, relation(5), { Roles: 'Influencer' }, MEMORY_ORG_USER);
    };

    const result = resultOf(await rewound(t, diff.previewId));

    expect(t.org.deletes.flatMap(({ ids }) => ids)).toEqual([account(6)]);
    const words = result.residual.filter((entry) => entry.ids.includes(relation(5)));
    expect(words).toHaveLength(1);
    expect(words[0]?.message ?? '').not.toContain('only with the contact');
  });

  it('is never sent on its own when changed as the rewind reads: kept, with its contact, and the rewind not refused for what Undo couldn’t bring back', async () => {
    const t = await afterTheRun();
    const diff = await previewed(t);
    rolesChangedAsItReads(t);

    const outcome = await rewound(t, diff.previewId);
    const result = resultOf(outcome);

    expect(t.org.deletes.flatMap(({ ids }) => ids)).not.toContain(relation(4));
    expect(liveIdsOf(t, RELATION)).toEqual([relation(1), relation(4)]);
    expect(liveIdsOf(t, 'Contact')).toEqual([contact(1), contact(4)]);
    // The other contact goes, and its relation with it.
    expect(binIdsOf(t, 'Contact')).toEqual([contact(5)]);
    expect(result.residual).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          objectApiName: RELATION,
          reason: 'changedDuringRewind',
          count: 1,
        }),
        expect.objectContaining({ objectApiName: 'Contact', reason: 'kept', count: 1 }),
      ]),
    );
  });

  it('is never sent on its own when changed as the rewind reads, Undo’s limits accepted: Salesforce would refuse it', async () => {
    const t = await afterTheRun();
    const diff = await previewed(t);
    rolesChangedAsItReads(t);

    const result = resultOf(await rewound(t, diff.previewId, { request: { acceptNoUndo: true } }));

    expect(t.org.deletes.flatMap(({ ids }) => ids)).not.toContain(relation(4));
    expect(result.deleted.flatMap(({ refused }) => refused)).toEqual(result.deleted.map(() => 0));
    expect(liveIdsOf(t, RELATION)).toEqual([relation(1), relation(4)]);
    expect(result.undo?.cannot ?? []).toEqual([]);
  });

  it('is kept, its contact not picked, in a rewind limited to the relations, naming Contact to add', async () => {
    const t = await afterTheRun();
    const diff = await previewed(t);

    const plan = await planOf(t, diff.previewId, diff.readAt, [RELATION], false);
    expect(plan.left).toEqual([{ objectApiName: RELATION, reason: 'contactKept', count: 2 }]);
    expect(plan.needs).toEqual([{ objectApiName: 'Contact', records: 2 }]);
    expect(plan.undoCannot).toEqual([]);

    const result = resultOf(await rewound(t, diff.previewId, { request: { objects: [RELATION] } }));
    expect(t.org.deletes).toEqual([]);
    expect(liveIdsOf(t, RELATION)).toEqual([relation(1), relation(4), relation(5)]);
    expect(result.residual[0]?.message).toContain('Rewind Contact with it');
  });
});

describe('what runs as the relations go with their contacts', () => {
  /**
   * Triggers on a relation's and a contact's delete. Salesforce runs neither
   * for a record its parent's delete takes along: a task deleted with its
   * contact, a contact with its account, live (GC3, GC4), each refused when
   * deleted on its own.
   */
  const relationGuard = {
    objectApiName: RELATION,
    flows: [],
    triggers: [
      { name: 'RelationGuard', events: ['beforeDelete' as const, 'afterDelete' as const] },
    ],
  };
  const contactGuard = {
    objectApiName: 'Contact',
    flows: [],
    triggers: [{ name: 'ContactGuard', events: ['beforeDelete' as const] }],
  };

  it('asks nothing of a rewind of contacts alone for the relations deleted with them', async () => {
    const t = await afterTheRun();
    const diff = await previewed(t);
    const plan = await planOf(t, diff.previewId, diff.readAt, ['Contact'], true);

    expect(rewindStepsOf(selectionDiff(diff, plan)).delete).toEqual(['Contact']);

    // The contacts are sent on their own, their account left: their trigger runs.
    const outcome = await rewound(t, diff.previewId, {
      deps: { readAutomation: automationOf({ objects: [relationGuard] }) },
      request: { objects: ['Contact'], acceptOutside: true },
    });
    expect(outcome.rewound).toBe(true);
    if (!outcome.rewound) return;
    expect(outcome.result.status).toBe('success');
  });

  it('asks nothing of a rewind of every object for the contacts and relations deleted with their account', async () => {
    const t = await afterTheRun();
    const diff = await previewed(t);

    expect(rewindStepsOf(diff).delete).toEqual(['Account']);

    const outcome = await rewound(t, diff.previewId, {
      deps: { readAutomation: automationOf({ objects: [relationGuard, contactGuard] }) },
    });
    expect(outcome.rewound).toBe(true);
    if (!outcome.rewound) return;
    expect(outcome.result.status).toBe('success');
    expect(t.org.deletes.flatMap(({ ids }) => ids)).toEqual([account(4)]);
  });
});

describe('the relation of a contact to its account, brought back from the recycle bin with it since', () => {
  /**
   * A contact in the recycle bin at the checkpoint, its relation to its own
   * account with it, both brought back since by a colleague: older than
   * the checkpoint, the relation no longer went with its contact by its
   * dates, and was sent on its own before it, which Salesforce refuses.
   */
  async function broughtBackSince(): Promise<Taken> {
    const t = await taken(
      (org) => {
        atCheckpoint(org);
        org.add('Contact', { Id: contact(2), LastName: 'Two', AccountId: account(1) });
        org.add(RELATION, { Id: relation(2), AccountId: account(1), ContactId: contact(2) });
        org.trash('Contact', contact(2));
      },
      relationsOrg(),
      ['Account', 'Contact', RELATION],
    );
    clock.now = SINCE;
    t.org.untrash(contact(2), COLLEAGUE);
    t.org.refuse.set(
      relation(2),
      'To remove a direct relationship between a contact and an account, change the ' +
        "contact's primary account or delete the contact.",
    );
    return t;
  }

  it('says before it runs that the relation goes with its contact, and that Undo brings both back', async () => {
    const t = await broughtBackSince();

    const diff = await previewed(t);

    expect(diff.undoCannot).toEqual([]);
    expect(diff.withParentDeleted).toEqual([{ objectApiName: RELATION, count: 1 }]);
  });

  it('deletes the contact alone, its relation going with it, never refused for what Undo couldn’t bring back, and its undo brings both back', async () => {
    const t = await broughtBackSince();
    const diff = await previewed(t);

    const result = resultOf(await rewound(t, diff.previewId));

    expect(result.status).toBe('success');
    expect(t.org.deletes.flatMap(({ ids }) => ids)).toEqual([contact(2)]);
    expect(binIdsOf(t, RELATION)).toEqual([relation(2)]);
    expect(result.wentAlong).toEqual([{ objectApiName: RELATION, count: 1 }]);
    expect(result.undo?.cannot ?? []).toEqual([]);

    const undo = await undone(t, result.rewindId);

    expect(undo.status).toBe('success');
    expect(liveIdsOf(t, 'Contact')).toEqual([contact(1), contact(2)]);
    expect(liveIdsOf(t, RELATION)).toEqual([relation(1), relation(2)]);
    expect(undo.cameBackAlong).toEqual([{ objectApiName: RELATION, count: 1 }]);
  });

  it('takes it along in a rewind of contacts alone once that was accepted, and keeps the contact for it otherwise, as a relation made since', async () => {
    const t = await broughtBackSince();
    const diff = await previewed(t);

    const accepted = await planOf(t, diff.previewId, diff.readAt, ['Contact'], true);
    const kept = await planOf(t, diff.previewId, diff.readAt, ['Contact'], false);

    expect(accepted.acts).toEqual([
      expect.objectContaining({ objectApiName: RELATION, picked: false, withParent: 1 }),
      expect.objectContaining({ objectApiName: 'Contact', picked: true, toDelete: 1 }),
    ]);
    expect(accepted.left).toEqual([]);
    expect(kept.left).toEqual([
      { objectApiName: 'Contact', reason: 'outsideNotAccepted', count: 1 },
    ]);
  });
});

describe('the estimate of a rewind that keeps an account for what hangs from one of its contacts', () => {
  /**
   * A survey, outside the checkpoint, answered by the run's first contact,
   * and more contacts made under the same account: without --accept-outside
   * the contact stays, and so does the account, and the account's other
   * contacts no longer go with it but are deleted one by one, each read for
   * what hangs from it. Priced as gone with their account, a rewind that
   * kept one was estimated 91 requests and sent 113, live.
   */
  const run = (org: RewindTestOrg): void => {
    org.add(SURVEY, {
      Id: survey(1),
      Score__c: 9,
      Contact__c: contact(4),
      LastModifiedById: COLLEAGUE,
    });
    for (let n = 10; n < 610; n++) contactMade(org, n, account(4));
  };

  /** What the rewind of the run sent, against what its own preview estimated. */
  async function sentAndEstimated(
    acceptOutside: boolean,
  ): Promise<{ sent: number; estimated: number }> {
    const t = await afterTheRun(run);
    clock.now = PREVIEWED;
    const preview = await previewCheckpoint(
      { org: t.org, store: t.store },
      { ...request(t), acceptOutside, reusesPreview: true },
    );
    if (!preview.previewed) throw new Error(preview.refusal.message);
    const result = resultOf(
      await rewound(t, preview.diff.previewId, {
        request: { acceptOutside, reusesPreview: preview.diff },
      }),
    );
    removeTaken();
    return { sent: result.apiRequests.used, estimated: preview.estimate.apiRequests };
  }

  it('prices the contacts the account it keeps no longer takes along, deleted one by one: its estimate holds what it sends', async () => {
    const kept = await sentAndEstimated(false);
    const along = await sentAndEstimated(true);

    expect(kept.sent).toBeGreaterThan(along.sent);
    // The contacts deleted one by one cost what going with the account did not.
    expect(kept.estimated, JSON.stringify({ kept, along })).toBeGreaterThanOrEqual(kept.sent);
  });

  it('refuses before its first write, as its own gate counts those contacts, a rewind past what the org has left today', async () => {
    const { sent } = await sentAndEstimated(false);
    const t = await afterTheRun(run);
    clock.now = PREVIEWED;
    const preview = await previewCheckpoint({ org: t.org, store: t.store }, request(t));
    if (!preview.previewed) throw new Error(preview.refusal.message);
    t.org.limits = { Max: 15_000, Remaining: sent - 1 };

    const outcome = await rewound(t, preview.diff.previewId, {
      request: { reusesPreview: preview.diff },
    });

    expect(outcome.rewound).toBe(false);
    if (outcome.rewound) return;
    expect(outcome.refusal.code).toBe('API_BUDGET');
    expect(t.org.deletes).toEqual([]);
  });
});

describe('the estimate of a rewind that keeps a contact made since under an account of its own', () => {
  /**
   * The run made two accounts: one with two contacts, the other with one,
   * who answered a survey outside the checkpoint. Without --accept-outside
   * that contact stays, its relation with it, and its account; nothing of
   * Contact or of their relations is sent on its own, the other contacts
   * going with their account.
   */
  async function sentAndEstimated(
    acceptOutside: boolean,
  ): Promise<{ sent: number; estimated: number }> {
    const t = await taken(atCheckpoint, relationsOrg(20), ['Account', 'Contact', RELATION]);
    clock.now = SINCE;
    t.org.add('Account', { Id: account(4), Name: 'Made since', LastModifiedById: COLLEAGUE });
    contactMade(t.org, 4, account(4));
    contactMade(t.org, 5, account(4));
    t.org.add('Account', { Id: account(6), Name: 'Made since', LastModifiedById: COLLEAGUE });
    contactMade(t.org, 6, account(6));
    t.org.add(SURVEY, {
      Id: survey(1),
      Score__c: 9,
      Contact__c: contact(6),
      LastModifiedById: COLLEAGUE,
    });
    clock.now = PREVIEWED;
    const preview = await previewCheckpoint(
      { org: t.org, store: t.store },
      { ...request(t), acceptOutside, reusesPreview: true },
    );
    if (!preview.previewed) throw new Error(preview.refusal.message);
    const result = resultOf(
      await rewound(t, preview.diff.previewId, {
        request: { acceptOutside, reusesPreview: preview.diff },
      }),
    );
    removeTaken();
    return { sent: result.apiRequests.used, estimated: preview.estimate.apiRequests };
  }

  it('never prices what it keeps as sent: it estimates no more past what it sends than the rewind that keeps nothing', async () => {
    // Priced as sent, the contacts and relations a rewind kept for a
    // duplicate rule's items made it estimate 118 requests where it sent 86,
    // live: 88 before.
    const kept = await sentAndEstimated(false);
    const along = await sentAndEstimated(true);

    expect(kept.estimated - kept.sent, JSON.stringify({ kept, along })).toBeLessThanOrEqual(
      along.estimated - along.sent + 3,
    );
    expect(kept.estimated).toBeGreaterThanOrEqual(kept.sent);
  });
});

describe('the contacts of the accounts a rewind deletes, related to other accounts', () => {
  /** A relation of `of` to the account `to`, beside the one to its own. */
  const relatedTo = (org: RewindTestOrg, n: number, of: number, to: number): void => {
    org.add(RELATION, {
      Id: relation(n),
      AccountId: account(to),
      ContactId: contact(of),
      IsDirect: false,
      LastModifiedById: COLLEAGUE,
    });
  };
  const accountMade = (org: RewindTestOrg, n: number): void => {
    org.add('Account', { Id: account(n), Name: 'Made since', LastModifiedById: COLLEAGUE });
  };
  /** The ids of each delete the rewind sent, in the order they went. */
  const sent = (t: Taken): string[][] => t.org.deletes.map(({ ids }) => [...ids]);

  describe('one that stays', () => {
    /** The run's two contacts, each related to the account the checkpoint holds. */
    const related = (org: RewindTestOrg): void => {
      relatedTo(org, 14, 4, 1);
      relatedTo(org, 15, 5, 1);
    };

    it('says, before it runs, that those relations are deleted first and Undo couldn’t bring them back, in the preview and in the plan of a selection alike', async () => {
      const t = await afterTheRun(related);

      const diff = await previewed(t);
      const plan = await planOf(t, diff.previewId, diff.readAt, undefined, false);

      expect(diff.undoCannot).toEqual([
        { objectApiName: RELATION, count: 2, reason: 'deletedBeforeParent' },
      ]);
      expect(diff.withParentDeleted).toEqual([
        { objectApiName: RELATION, count: 2 },
        { objectApiName: 'Contact', count: 2 },
      ]);
      expect(plan.undoCannot).toEqual(diff.undoCannot);
      expect(rewindStepsOf(diff).delete).toEqual([RELATION, 'Account']);
    });

    it('is refused before anything is written when that was not accepted, never tried and refused by the org', async () => {
      const t = await afterTheRun(related);
      const diff = await previewed(t);

      const outcome = await rewound(t, diff.previewId);

      expect(outcome.rewound).toBe(false);
      if (outcome.rewound) return;
      expect(outcome.refusal.code).toBe('NO_UNDO');
      expect(outcome.refusal.message).toContain(`2 ${RELATION} record(s)`);
      expect(t.org.deletes).toEqual([]);
    });

    it('deletes those relations, then the accounts, their contacts with them, and names the relations its undo cannot bring back', async () => {
      const t = await afterTheRun(related);
      const diff = await previewed(t);

      const result = resultOf(
        await rewound(t, diff.previewId, { request: { acceptNoUndo: true } }),
      );

      expect(result.status, JSON.stringify(result.residual)).toBe('success');
      expect(sent(t)).toEqual([[relation(14), relation(15)], [account(4)]]);
      expect(liveIdsOf(t, 'Account')).toEqual([account(1)]);
      expect(liveIdsOf(t, 'Contact')).toEqual([contact(1)]);
      expect(liveIdsOf(t, RELATION)).toEqual([relation(1)]);
      expect(result.deleted.flatMap(({ refused }) => refused)).toEqual(result.deleted.map(() => 0));
      expect(result.undo?.cannot).toEqual([
        { objectApiName: RELATION, count: 2, reason: 'deletedBeforeParent' },
      ]);

      const undo = await undone(t, result.rewindId);

      expect(liveIdsOf(t, 'Contact')).toEqual([contact(1), contact(4), contact(5)]);
      // The relation of each to its own account comes back with it, and no other.
      expect(liveIdsOf(t, RELATION)).toEqual([relation(1), relation(4), relation(5)]);
      expect(undo.status).toBe('partial');
    });

    it('does the same for the contacts and relations of a rewind limited to accounts, once taking them along was accepted', async () => {
      const t = await afterTheRun(related);
      const diff = await previewed(t);

      const plan = await planOf(t, diff.previewId, diff.readAt, ['Account'], true);
      expect(plan.undoCannot).toEqual([
        { objectApiName: RELATION, count: 2, reason: 'deletedBeforeParent' },
      ]);
      const result = resultOf(
        await rewound(t, diff.previewId, {
          request: { objects: ['Account'], acceptOutside: true, acceptNoUndo: true },
        }),
      );

      expect(result.status, JSON.stringify(result.residual)).toBe('success');
      expect(sent(t)).toEqual([[relation(14), relation(15)], [account(4)]]);
    });

    it('sends a contact deleted on its own without its relations, which go with it', async () => {
      const t = await afterTheRun(related);
      const diff = await previewed(t);

      const result = resultOf(
        await rewound(t, diff.previewId, {
          request: { objects: ['Contact'], acceptOutside: true },
        }),
      );

      expect(result.status).toBe('success');
      expect(sent(t)).toEqual([[contact(4), contact(5)]]);
      expect(binIdsOf(t, RELATION)).toEqual([relation(4), relation(5), relation(14), relation(15)]);
    });
  });

  describe('one it deletes too', () => {
    /** Two more accounts of the run, to which the contacts of the first are related. */
    const related = (org: RewindTestOrg): void => {
      accountMade(org, 6);
      accountMade(org, 7);
      contactMade(org, 6, account(6));
      relatedTo(org, 14, 4, 6);
      relatedTo(org, 15, 5, 7);
    };

    /** What Undo couldn’t bring back of `count` relations. */
    const lost = (count: number) => [
      { objectApiName: RELATION, count, reason: 'deletedBeforeParent' },
    ];

    it('says, before it runs, that Undo couldn’t bring those relations back, both their contact and their account deleted, and asks first', async () => {
      // Run for real, three such relations were counted going with the account
      // they name, which was to bring them back: nothing was asked, and the
      // undo said the org was back as it was, without them.
      const t = await afterTheRun(related);
      const diff = await previewed(t);

      expect(diff.undoCannot).toEqual(lost(2));
      expect((await planOf(t, diff.previewId, diff.readAt, undefined, false)).undoCannot).toEqual(
        lost(2),
      );
      const outcome = await rewound(t, diff.previewId);

      expect(outcome.rewound).toBe(false);
      if (outcome.rewound) return;
      expect(outcome.refusal.code).toBe('NO_UNDO');
      expect(outcome.refusal.message).toContain(`2 ${RELATION} record(s)`);
      expect(t.org.deletes).toEqual([]);
    });

    it('deletes them first once that was accepted, then every account in one call: nothing refused, and its undo names them as not back', async () => {
      const t = await afterTheRun(related);
      const diff = await previewed(t);

      const result = resultOf(
        await rewound(t, diff.previewId, { request: { acceptNoUndo: true } }),
      );

      expect(result.status, JSON.stringify(result.residual)).toBe('success');
      expect(sent(t)).toEqual([
        [relation(14), relation(15)],
        [account(4), account(6), account(7)],
      ]);
      expect(result.deleted.flatMap(({ refused, reasons }) => [refused, ...reasons])).toEqual(
        result.deleted.map(() => 0),
      );
      expect(result.undo?.cannot).toEqual(lost(2));

      const undo = await undone(t, result.rewindId);

      // The three accounts and contacts, each relation of a contact to its own
      // account with it, and neither of the two others.
      expect(liveIdsOf(t, 'Account')).toHaveLength(4);
      expect(liveIdsOf(t, RELATION)).toEqual([1, 4, 5, 6].map(relation));
      expect(undo.status).toBe('partial');
      expect(undo.undeleted.find(({ objectApiName }) => objectApiName === RELATION)).toMatchObject({
        refused: 2,
        reasons: [NOT_UNDELETABLE_WORDS],
      });
    });

    it('does the same of accounts related in a chain, and of accounts whose contacts are related to each other', async () => {
      for (const [n, of, to] of [
        [16, 6, 7],
        [16, 6, 4],
      ]) {
        const t = await afterTheRun((org) => {
          related(org);
          relatedTo(org, n, of, to);
        });
        const diff = await previewed(t);

        expect(diff.undoCannot).toEqual(lost(3));
        const result = resultOf(
          await rewound(t, diff.previewId, { request: { acceptNoUndo: true } }),
        );

        expect(result.status, JSON.stringify(result.residual)).toBe('success');
        expect(sent(t)).toEqual([
          [relation(14), relation(15), relation(16)],
          [account(4), account(6), account(7)],
        ]);
        removeTaken();
      }
    });

    it('asks as well for a contact it deletes on its own, its own account staying, related to an account it deletes', async () => {
      const t = await afterTheRun((org) => {
        accountMade(org, 6);
        contactMade(org, 8, account(1));
        relatedTo(org, 18, 8, 6);
      });
      const diff = await previewed(t);

      expect(diff.undoCannot).toEqual(lost(1));
      const result = resultOf(
        await rewound(t, diff.previewId, { request: { acceptNoUndo: true } }),
      );
      expect(result.status, JSON.stringify(result.residual)).toBe('success');
      expect(sent(t)[0]).toEqual([relation(18)]);

      const undo = await undone(t, result.rewindId);

      expect(undo.status).toBe('partial');
      expect(liveIdsOf(t, 'Contact')).toContain(contact(8));
      expect(liveIdsOf(t, RELATION)).toContain(relation(8));
      expect(liveIdsOf(t, RELATION)).not.toContain(relation(18));
    });
  });

  describe('one someone else deletes after the rewind', () => {
    /** An account the checkpoint holds, and a contact made since under the other, related to it. */
    async function deletedSince(): Promise<{ t: Taken; rewindId: string }> {
      const t = await taken((org) => {
        atCheckpoint(org);
        org.add('Account', { Id: account(2), Name: 'Account two' });
      }, relationsOrg());
      clock.now = SINCE;
      contactMade(t.org, 8, account(1));
      relatedTo(t.org, 18, 8, 2);
      const diff = await previewed(t);
      expect(diff.undoCannot).toEqual([]);
      const result = resultOf(await rewound(t, diff.previewId));
      expect(result.status, JSON.stringify(result.residual)).toBe('success');
      expect(sent(t)).toEqual([[contact(8)]]);
      return { t, rewindId: result.rewindId };
    }

    it('has the undo read the relations again: the one Salesforce kept in the bin is named, never counted back, and the undo ends partial', async () => {
      const { t, rewindId } = await deletedSince();
      t.org.trash('Account', account(2), COLLEAGUE);

      const undo = await undone(t, rewindId);

      expect(liveIdsOf(t, RELATION)).toEqual([relation(1), relation(8)]);
      expect(undo.status).toBe('partial');
      expect(undo.residual).toEqual([
        {
          objectApiName: RELATION,
          count: 1,
          ids: [relation(18)],
          by: {},
          reason: 'relationGone',
        },
      ]);
      expect(undo.cameBackAlong).toEqual([{ objectApiName: RELATION, count: 1 }]);
      expect(undo.takenBackWhole).toBeUndefined();
    });

    it('names none when both came back with the contact, and says in a note that it could not read them when the org refuses the read', async () => {
      const back = await deletedSince();
      const whole = await undone(back.t, back.rewindId);
      expect(whole.status).toBe('success');
      expect(whole.residual).toEqual([]);
      expect(whole.cameBackAlong).toEqual([{ objectApiName: RELATION, count: 2 }]);
      removeTaken();

      const unread = await undoneUnread(new Error('the read was refused'));
      expect(unread.notes.join(' ')).toContain('came back with it could not be read (the read was');
      expect(unread.takenBackWhole).toBeUndefined();
      expect(unread.status).toBe('success');
    });

    it('ends partial when the org did not answer that read, and says where to look', async () => {
      const unread = await undoneUnread(new Error('request failed, reason: socket hang up'));

      expect(unread.status).toBe('partial');
      expect(unread.notes.join(' ')).toContain('could not be read (request failed');
      expect(unread.notes.at(-1)).toContain('Check these records in the org once it answers');
      expect(unread.takenBackWhole).toBeUndefined();
    });

    /** The undo of such a rewind, the org failing the read of its relations with `failure`. */
    async function undoneUnread(failure: Error): ReturnType<typeof undone> {
      const { t, rewindId } = await deletedSince();
      const query = t.org.query.bind(t.org);
      t.org.query = (soql: string, options?: { scanAll?: boolean }) =>
        soql.startsWith(`SELECT Id FROM ${RELATION} WHERE Id IN`)
          ? Promise.reject(failure)
          : query(soql, options);
      return undone(t, rewindId);
    }
  });

  describe('whose checkpoint does not hold those relations', () => {
    /** The run's account and its two contacts, under a checkpoint of `objects` alone. */
    async function heldWithout(
      objects: string[],
      more: (org: RewindTestOrg) => void,
    ): Promise<Taken> {
      const t = await taken(atCheckpoint, relationsOrg(), objects);
      clock.now = SINCE;
      accountMade(t.org, 4);
      contactMade(t.org, 4, account(4));
      contactMade(t.org, 5, account(4));
      more(t.org);
      return t;
    }
    /** The two contacts, each related to the account the checkpoint holds. */
    const related = (org: RewindTestOrg): void => {
      relatedTo(org, 14, 4, 1);
      relatedTo(org, 15, 5, 1);
    };

    /**
     * Why Undo couldn't bring them back: before the accounts their contacts go
     * with, or, held by the checkpoint, on their own while the other stays.
     */
    const why = (objects: string[]): { reason?: 'deletedBeforeParent' } =>
      objects.includes(RELATION) ? {} : { reason: 'deletedBeforeParent' };

    it.each([[['Account']], [['Account', RELATION]]])(
      'of %j says, before it runs, that they are deleted first and Undo couldn’t bring them back, in the preview and in the plan of a selection alike',
      async (objects) => {
        const t = await heldWithout(objects, related);

        const diff = await previewed(t);

        expect(diff.unread).toEqual([]);
        expect(diff.undoCannot).toEqual([{ objectApiName: RELATION, count: 2, ...why(objects) }]);
        expect(rewindStepsOf(diff).delete).toEqual([RELATION, 'Account']);
        expect(objectsWrittenBy(diff)).toEqual([RELATION, 'Account']);
        for (const picked of [undefined, ['Account']]) {
          const plan = await planOf(t, diff.previewId, diff.readAt, picked, true);
          expect(plan.undoCannot).toEqual(diff.undoCannot);
          expect(plan.acts.filter((act) => act.objectApiName === RELATION)).toEqual([
            expect.objectContaining({
              picked: picked === undefined && objects.includes(RELATION),
              // The two of the contacts to their own account go with them.
              toDelete: objects.includes(RELATION) ? 4 : 2,
            }),
          ]);
          expect(rewindStepsOf(selectionDiff(diff, plan)).delete).toEqual([RELATION, 'Account']);
        }
      },
    );

    it.each([[['Account']], [['Account', RELATION]]])(
      'of %j is refused before anything is written when that was not accepted, never tried and refused by the org',
      async (objects) => {
        const t = await heldWithout(objects, related);
        const diff = await previewed(t);

        const outcome = await rewound(t, diff.previewId, { request: { acceptOutside: true } });

        expect(outcome.rewound).toBe(false);
        if (outcome.rewound) return;
        expect(outcome.refusal.code).toBe('NO_UNDO');
        expect(outcome.refusal.message).toContain(`2 ${RELATION} record(s)`);
        expect(t.org.deletes).toEqual([]);
      },
    );

    it.each([
      [['Account'], undefined],
      [['Account'], ['Account']],
      [['Account', RELATION], undefined],
      [['Account', RELATION], ['Account']],
    ])(
      'of %j deletes them, then the accounts, their contacts with them, limited to %j, and names them as what its undo cannot bring back',
      async (objects, picked) => {
        const t = await heldWithout(objects, related);
        const diff = await previewed(t);

        const result = resultOf(
          await rewound(t, diff.previewId, {
            request: {
              acceptOutside: true,
              acceptNoUndo: true,
              ...(picked ? { objects: picked } : {}),
            },
          }),
        );

        expect(result.status, JSON.stringify(result.residual)).toBe('success');
        expect(sent(t)).toEqual([[relation(14), relation(15)], [account(4)]]);
        expect(liveIdsOf(t, 'Account')).toEqual([account(1)]);
        expect(liveIdsOf(t, 'Contact')).toEqual([contact(1)]);
        expect(liveIdsOf(t, RELATION)).toEqual([relation(1)]);
        expect(result.deleted.flatMap(({ refused, reasons }) => [refused, ...reasons])).toEqual(
          result.deleted.map(() => 0),
        );
        expect(result.undo?.cannot).toEqual([
          { objectApiName: RELATION, count: 2, ...why(objects) },
        ]);

        const undo = await undone(t, result.rewindId);

        expect(liveIdsOf(t, 'Account')).toEqual([account(1), account(4)]);
        expect(liveIdsOf(t, 'Contact')).toEqual([contact(1), contact(4), contact(5)]);
        expect(liveIdsOf(t, RELATION)).toEqual([relation(1), relation(4), relation(5)]);
        expect(undo.status).toBe('partial');
      },
    );

    it.each([
      [['Account'], 4],
      // Its contact deleted on its own, from under an account that stays.
      [['Account', 'Contact'], 8],
    ])(
      'of %j asks first for those to an account it deletes too, and its undo names them as not back',
      async (objects, of) => {
        const t = await heldWithout(objects, (org) => {
          accountMade(org, 6);
          contactMade(org, 8, account(1));
          relatedTo(org, 14, of, 6);
        });
        const diff = await previewed(t);

        expect(diff.undoCannot).toEqual([
          { objectApiName: RELATION, count: 1, reason: 'deletedBeforeParent' },
        ]);
        const result = resultOf(
          await rewound(t, diff.previewId, {
            request: { acceptOutside: true, acceptNoUndo: true },
          }),
        );

        expect(result.status, JSON.stringify(result.residual)).toBe('success');
        expect(sent(t)[0]).toEqual([relation(14)]);
        const undo = await undone(t, result.rewindId);
        expect(undo.status).toBe('partial');
        expect(liveIdsOf(t, 'Account')).toContain(account(6));
        expect(liveIdsOf(t, RELATION)).not.toContain(relation(14));
      },
    );

    it('leaves them all on an account the rewind keeps, for a contact older than the checkpoint moved under it', async () => {
      const t = await heldWithout(['Account'], (org) => {
        related(org);
        org.edit('Contact', contact(1), { AccountId: account(4) }, COLLEAGUE);
      });
      const diff = await previewed(t);

      expect(diff.undoCannot).toEqual([]);
      await rewound(t, diff.previewId, {
        request: { acceptOutside: true, acceptNoUndo: true },
      });

      expect(liveIdsOf(t, 'Account')).toEqual([account(1), account(4)]);
      expect(liveIdsOf(t, RELATION)).toContain(relation(14));
      expect(liveIdsOf(t, RELATION)).toContain(relation(15));
    });

    it('leaves them on an account the rewind keeps, its contacts made since not accepted to go', async () => {
      const t = await heldWithout(['Account'], related);
      const diff = await previewed(t);

      const plan = await planOf(t, diff.previewId, diff.readAt, undefined, false);
      expect(plan.undoCannot).toEqual([]);
      const result = resultOf(await rewound(t, diff.previewId));

      expect(t.org.deletes).toEqual([]);
      expect(result.undo?.cannot ?? []).toEqual([]);
    });

    it('leaves the accounts as they are when those relations could not be read, saying why', async () => {
      const t = await heldWithout(['Account'], related);
      t.org.unqueryable.add(RELATION);
      t.org.refuseRead.set(RELATION, {
        errorCode: 'SERVER_UNAVAILABLE',
        message: '503 Service Unavailable',
      });

      const diff = await previewed(t);

      expect(diff.undoCannot).toEqual([]);
      expect(diff.unread).toEqual([
        {
          objectApiName: 'Account',
          reason: expect.stringMatching(/relations .*503 Service Unavailable/s),
        },
      ]);
    });
  });

  /** An account of a contact related to another account, at the checkpoint, `deleted` since one after the other. */
  async function relatedAtTheCheckpoint(deleted: readonly number[]): Promise<Taken> {
    const t = await taken(
      (org) => {
        atCheckpoint(org);
        org.add('Account', { Id: account(2), Name: 'Account two' });
        org.add('Account', { Id: account(3), Name: 'Account three' });
        org.add('Contact', { Id: contact(2), LastName: 'Two', AccountId: account(2) });
        org.add(RELATION, {
          Id: relation(2),
          AccountId: account(2),
          ContactId: contact(2),
          IsDirect: true,
        });
        relatedTo(org, 12, 2, 3);
      },
      relationsOrg(),
      ['Account', 'Contact', RELATION],
    );
    clock.now = SINCE;
    for (const n of deleted) await t.org.destroy('Account', [account(n)]);
    return t;
  }

  it('sends back to the recycle bin, in its undo, the account the rewind brought back, a contact related to it: the relation goes with the account that brought it back', async () => {
    const t = await relatedAtTheCheckpoint([3]);
    const diff = await previewed(t);
    const rewind = resultOf(await rewound(t, diff.previewId));
    expect(rewind.status, JSON.stringify(rewind.residual)).toBe('success');
    expect(liveIdsOf(t, RELATION)).toEqual([relation(1), relation(2), relation(12)]);
    t.org.deletes.length = 0;

    const undo = await undone(t, rewind.rewindId);

    expect(undo.status, JSON.stringify(undo)).toBe('success');
    expect(liveIdsOf(t, 'Account')).toEqual([account(1), account(2)]);
    expect(liveIdsOf(t, RELATION)).toEqual([relation(1), relation(2)]);
    // Never on its own: Salesforce would then keep it in the bin for good.
    expect(sent(t).flat()).not.toContain(relation(12));
  });

  it('counts to make again, never to bring back, the relation of a contact and an account both deleted since, and makes it again once accepted', async () => {
    const t = await relatedAtTheCheckpoint([3, 2]);

    const diff = await previewed(t);

    const relations = diff.objects.find(({ objectApiName }) => objectApiName === RELATION);
    expect(relations?.toRecreate).toBe(1);
    expect(relations?.toBringBack).toMatchObject({ inBin: 0, withParent: 1 });
    const result = resultOf(
      await rewound(t, diff.previewId, { request: { acceptRecreate: true } }),
    );

    expect(result.status, JSON.stringify(result.residual)).toBe('success');
    const now = t.org.all(RELATION).filter((row) => row.ContactId === contact(2));
    expect(now.map((row) => row.AccountId).sort()).toEqual([account(2), account(3)]);
  });

  describe('the estimate of their rewind', () => {
    /** What the rewind of `t` sent, against what its own preview estimated. */
    async function sentAndEstimated(
      t: Taken,
      { objects }: { objects?: string[] } = {},
    ): Promise<{ sent: number; estimated: number; status: string }> {
      clock.now = PREVIEWED;
      const preview = await previewCheckpoint(
        { org: t.org, store: t.store },
        {
          ...request(t),
          ...(objects ? { objects } : {}),
          acceptOutside: true,
          reusesPreview: true,
        },
      );
      if (!preview.previewed) throw new Error(preview.refusal.message);
      const result = resultOf(
        await rewound(t, preview.diff.previewId, {
          request: {
            ...(objects ? { objects } : {}),
            acceptOutside: true,
            acceptNoUndo: true,
            reusesPreview: preview.diff,
          },
        }),
      );
      return {
        sent: result.apiRequests.used,
        estimated: preview.estimate.apiRequests,
        status: result.status,
      };
    }

    /** Three accounts a run made, as fifty objects hang from an account in a real org. */
    async function threeAccounts(
      more: (org: RewindTestOrg) => void,
      objects = ['Account', 'Contact', RELATION],
    ): Promise<Taken> {
      const t = await taken(atCheckpoint, relationsOrg(0, 50), objects);
      clock.now = SINCE;
      for (const n of [4, 6, 7]) accountMade(t.org, n);
      contactMade(t.org, 4, account(4));
      contactMade(t.org, 5, account(4));
      more(t.org);
      return t;
    }

    it('holds what it sends when the relations are to the two other accounts it deletes, as the rewind of a Sync, live', async () => {
      const t = await threeAccounts((org) => {
        relatedTo(org, 14, 4, 6);
        relatedTo(org, 15, 5, 7);
      });

      const { sent: used, estimated, status } = await sentAndEstimated(t);

      expect(status).toBe('success');
      expect(estimated).toBeGreaterThanOrEqual(used);
      expect(estimated - used).toBeLessThanOrEqual(5);
    });

    it('holds what it sends when the relations are to an account that stays, as the rewind of a Seed, live, limited to accounts too', async () => {
      const related = (org: RewindTestOrg): void => {
        relatedTo(org, 14, 4, 1);
        relatedTo(org, 15, 5, 1);
      };

      const whole = await sentAndEstimated(await threeAccounts(related));
      removeTaken();
      const limited = await sentAndEstimated(await threeAccounts(related), {
        objects: ['Account'],
      });

      for (const { sent: used, estimated, status } of [whole, limited]) {
        expect(status).toBe('success');
        expect(estimated).toBeGreaterThanOrEqual(used);
        expect(estimated - used).toBeLessThanOrEqual(8);
      }
    });

    it('holds what it sends when the checkpoint does not hold the relations, read with the accounts', async () => {
      const going = (org: RewindTestOrg): void => {
        relatedTo(org, 14, 4, 6);
        relatedTo(org, 15, 5, 7);
      };
      const staying = (org: RewindTestOrg): void => {
        relatedTo(org, 14, 4, 1);
        relatedTo(org, 15, 5, 1);
      };

      const whole = await threeAccounts(going, ['Account']);
      const first = await sentAndEstimated(whole);
      expect(sent(whole)).toEqual([
        [relation(14), relation(15)],
        [account(4), account(6), account(7)],
      ]);
      const limited = [];
      for (const objects of [undefined, ['Account']]) {
        removeTaken();
        limited.push(
          await sentAndEstimated(await threeAccounts(staying, ['Account']), {
            ...(objects ? { objects } : {}),
          }),
        );
      }

      for (const { sent: used, estimated, status } of [first, ...limited]) {
        expect(status).toBe('success');
        expect(estimated).toBeGreaterThanOrEqual(used);
        expect(estimated - used).toBeLessThanOrEqual(8);
      }
    });
  });

  it('says the org’s own words when it still refuses an account once the rest has gone', async () => {
    const t = await afterTheRun();
    const diff = await previewed(t);
    t.org.refuse.set(account(4), relatedElsewhereWords([{ Id: contact(4), LastName: 'Unseen' }]));

    const result = resultOf(await rewound(t, diff.previewId));

    const left = result.residual.find((entry) => entry.objectApiName === 'Account');
    expect(left?.message).toMatch(
      /^Refused again once the rest had gone\. DELETE_FAILED: You can't delete this account because one or more of its direct contacts are related to other accounts\. Remove the indirect relationships/,
    );
  });
});
