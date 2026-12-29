import { describe, expect, it } from 'vitest';
import {
  cleanNodeRecords,
  type CleanedRecord,
  type CleanNodeRecordsInput,
} from './RecordCleaner.js';
import { IdRemapper } from '../IdRemapper.js';
import type { FieldInfo } from '../ForgeExecutor.js';

/*
 * A clone of a record or of a query's records sends no owner, and the target
 * gives each record the user the run writes as. Under `same`, the owner the
 * target holds as the same user or queue goes with the row, and so does any
 * other lookup at a user it holds the same of.
 */
const SOURCE_ADA = '005000000000001AAA';
const SOURCE_BEN = '005000000000002AAA';
const SOURCE_CY = '005000000000003AAA';
const TARGET_BEN = '005000000000012AAA';
const SOURCE_QUEUE = '00G000000000001AAA';
const TARGET_QUEUE = '00G000000000011AAA';
const MAPPED_TO = '005000000000009AAA';

const WITH_OWNER: FieldInfo[] = [
  { name: 'Id', queryable: true, createable: false, isReference: false },
  { name: 'Subject', queryable: true, createable: true, isReference: false },
  {
    name: 'OwnerId',
    queryable: true,
    createable: true,
    isReference: true,
    referenceTo: ['Group', 'User'],
  },
  {
    name: 'Approver__c',
    queryable: true,
    createable: true,
    isReference: true,
    referenceTo: ['User'],
  },
];

/** What the target holds of the source's users and queues, as `OwnersInTarget` answers. */
const sameOwner = (id: string) =>
  id === SOURCE_ADA
    ? { id: SOURCE_ADA, byUsername: false }
    : id === SOURCE_BEN
      ? { id: TARGET_BEN, byUsername: true }
      : id === SOURCE_QUEUE
        ? { id: TARGET_QUEUE, byUsername: false }
        : { why: 'inactive' as const };

function casesOf(overrides: Partial<CleanNodeRecordsInput> = {}): CleanNodeRecordsInput {
  return {
    objectApiName: 'Case',
    records: [],
    fieldInfos: WITH_OWNER,
    remapper: new IdRemapper(),
    referenceFallback: 'nullify',
    ownerMappings: {},
    excludedFields: new Set(),
    fieldRename: {},
    creatableFields: new Set(['Subject', 'OwnerId', 'Approver__c']),
    picklistValuesByField: null,
    ...overrides,
  };
}

describe('whose the records go in as (owners)', () => {
  it('sends under same the owner the target holds as the same user or queue, and says how it was found', () => {
    const [byId, byUsername, queue, inactive] = cleanNodeRecords(
      casesOf({
        records: [
          { Id: '500A', Subject: 'a', OwnerId: SOURCE_ADA },
          { Id: '500B', Subject: 'b', OwnerId: SOURCE_BEN },
          { Id: '500C', Subject: 'c', OwnerId: SOURCE_QUEUE },
          { Id: '500D', Subject: 'd', OwnerId: SOURCE_CY },
        ],
        owners: { choice: 'same', sameOwner, sameUser: () => undefined },
      }),
    );

    expect(byId.cleaned).toEqual({ Subject: 'a', OwnerId: SOURCE_ADA });
    expect(byId.owner).toBe('kept');
    expect(byUsername.cleaned).toEqual({ Subject: 'b', OwnerId: TARGET_BEN });
    expect(byUsername.owner).toBe('byUsername');
    expect(queue.cleaned).toEqual({ Subject: 'c', OwnerId: TARGET_QUEUE });
    expect(queue.owner).toBe('kept');
    // Left to the target, which gives it the user the run writes as.
    expect(inactive.cleaned).toEqual({ Subject: 'd' });
    expect(inactive.owner).toBe('inactive');
    // No second pass owes an owner either way.
    for (const row of [byId, byUsername, queue, inactive]) expect(row.nullifiedFks).toEqual([]);
  });

  it('gives every owner to the user the run writes as under me, as a clone of a record always did', () => {
    const [out] = cleanNodeRecords(
      casesOf({
        records: [{ Id: '500A', Subject: 'a', OwnerId: SOURCE_ADA, Approver__c: SOURCE_ADA }],
        owners: { choice: 'me' },
      }),
    );

    expect(out.cleaned).toEqual({ Subject: 'a' });
    expect(out.owner).toBe('toRunningUser');
  });

  it('counts under me each other lookup at a user a clone of records leaves empty, and none the platform fills', () => {
    const user = (name: string): FieldInfo => ({
      name,
      queryable: true,
      createable: true,
      isReference: true,
      referenceTo: ['User'],
    });
    const [out, none] = cleanNodeRecords(
      casesOf({
        fieldInfos: [...WITH_OWNER, user('Reviewer__c'), user('CreatedById')],
        creatableFields: new Set([
          'Subject',
          'OwnerId',
          'Approver__c',
          'Reviewer__c',
          'CreatedById',
        ]),
        records: [
          {
            Id: '500A',
            Subject: 'a',
            OwnerId: SOURCE_ADA,
            Approver__c: SOURCE_ADA,
            Reviewer__c: SOURCE_CY,
            CreatedById: SOURCE_ADA,
          },
          { Id: '500B', Subject: 'b', OwnerId: SOURCE_ADA, Approver__c: null },
        ],
        owners: { choice: 'me' },
      }),
    );

    expect(out.cleaned).toEqual({ Subject: 'a' });
    expect(out.userLookups).toEqual({ kept: 0, leftEmpty: 2 });
    expect(none).not.toHaveProperty('userLookups');
  });

  it('puts an owner mapping before the owner found the same', () => {
    const [out] = cleanNodeRecords(
      casesOf({
        records: [{ Id: '500B', Subject: 'b', OwnerId: SOURCE_BEN }],
        ownerMappings: { [SOURCE_BEN]: MAPPED_TO },
        owners: { choice: 'same', sameOwner, sameUser: () => undefined },
      }),
    );

    expect(out.cleaned).toEqual({ Subject: 'b', OwnerId: MAPPED_TO });
    expect(out.owner).toBe('kept');
  });

  it('keeps under same a lookup at a user the target holds the same of, and counts the one it leaves empty', () => {
    const [kept, empty] = cleanNodeRecords(
      casesOf({
        records: [
          { Id: '500A', Subject: 'a', Approver__c: SOURCE_BEN },
          { Id: '500B', Subject: 'b', Approver__c: SOURCE_CY },
        ],
        owners: {
          choice: 'same',
          sameOwner,
          sameUser: (id) => (id === SOURCE_BEN ? TARGET_BEN : undefined),
        },
      }),
    );

    expect(kept.cleaned).toEqual({ Subject: 'a', Approver__c: TARGET_BEN });
    expect(kept.userLookups).toEqual({ kept: 1, leftEmpty: 0 });
    expect(empty.cleaned).toEqual({ Subject: 'b' });
    expect(empty.userLookups).toEqual({ kept: 0, leftEmpty: 1 });
    // No owner read, none counted.
    expect(kept).not.toHaveProperty('owner');
  });

  describe('of a lookup that names a user or a record the run copies', () => {
    const CONTACT = '003000000000001AAA';
    const membersOf = (overrides: Partial<CleanNodeRecordsInput> = {}) =>
      cleanNodeRecords(
        casesOf({
          objectApiName: 'CaseTeamMember',
          records: [SOURCE_ADA, SOURCE_BEN, SOURCE_CY, CONTACT].map((MemberId, i) => ({
            Id: `0B7${i}`,
            MemberId,
          })),
          fieldInfos: [
            { name: 'Id', queryable: true, createable: false, isReference: false },
            {
              name: 'MemberId',
              queryable: true,
              createable: true,
              isReference: true,
              referenceTo: ['Contact', 'User'],
            },
          ],
          creatableFields: new Set(['MemberId']),
          ...overrides,
        }),
      );
    // Ada under the same id, Ben under his username, Cy nowhere.
    const sameUser = (id: string) =>
      id === SOURCE_ADA ? SOURCE_ADA : id === SOURCE_BEN ? TARGET_BEN : undefined;
    const same = { choice: 'same' as const, sameOwner, sameUser };

    it('sends under same the same user of the target, as a lookup at a user alone, and owes nothing of it', () => {
      const [ada, ben, cy, contact] = membersOf({ owners: same });

      expect(ada.cleaned).toEqual({ MemberId: SOURCE_ADA });
      expect(ben.cleaned).toEqual({ MemberId: TARGET_BEN });
      for (const row of [ada, ben]) {
        expect(row.nullifiedFks).toEqual([]);
        expect(row.userLookups).toEqual({ kept: 1, leftEmpty: 0 });
      }
      // Nobody the same, and a contact, wait for their record as they did.
      for (const row of [cy, contact]) {
        expect(row.cleaned).toEqual({});
        expect(row.nullifiedFks.map(({ field }) => field)).toEqual(['MemberId']);
        expect(row).not.toHaveProperty('userLookups');
      }
    });

    it('carries as read, in a run of whole tables, the user the target holds under its id, and looks for the others', () => {
      const [ada, ben, cy, contact] = membersOf({
        referenceFallback: 'keep',
        targetLacks: new Set([SOURCE_BEN, SOURCE_CY]),
        owners: same,
      });

      expect(ada.cleaned).toEqual({ MemberId: SOURCE_ADA });
      expect(ben.cleaned).toEqual({ MemberId: TARGET_BEN });
      for (const row of [ada, ben]) {
        expect(row).not.toHaveProperty('lookupsOutsideTheRun');
        expect(row.userLookups).toEqual({ kept: 1, leftEmpty: 0 });
      }
      expect(cy.cleaned).toEqual({});
      expect(cy.lookupsOutsideTheRun).toEqual(['MemberId']);
      expect(contact.cleaned).toEqual({ MemberId: CONTACT });
      expect(contact).not.toHaveProperty('userLookups');
    });

    it('looks for nobody under me', () => {
      expect(membersOf({ owners: { choice: 'me' } }).map(({ cleaned }) => cleaned)).toEqual([
        {},
        {},
        {},
        {},
      ]);
    });

    it('writes no user into a field the target has as no lookup', () => {
      const [, ben] = membersOf({
        owners: same,
        fieldRename: { MemberId: 'Member_Name__c' },
        targetLookups: new Set(),
      });

      expect(ben.cleaned).toEqual({});
    });
  });

  it('drops the owner of a run of whole tables under me, never saying the target lacked it', () => {
    const [out] = cleanNodeRecords(
      casesOf({
        records: [{ Id: '500A', Subject: 'a', OwnerId: SOURCE_ADA }],
        referenceFallback: 'keep',
        targetLacks: new Set([SOURCE_ADA]),
        owners: { choice: 'me' },
      }),
    );

    expect(out.cleaned).toEqual({ Subject: 'a' });
    expect(out.owner).toBe('toRunningUser');
    expect(out).not.toHaveProperty('lookupsNotCarried');
  });

  it('says of a run of whole tables why an owner went to the user it writes as', () => {
    const [kept, lacking, queue, inactive] = cleanNodeRecords(
      casesOf({
        records: [
          { Id: '500A', Subject: 'a', OwnerId: SOURCE_ADA },
          { Id: '500B', Subject: 'b', OwnerId: SOURCE_BEN },
          { Id: '500C', Subject: 'c', OwnerId: SOURCE_QUEUE },
          { Id: '500D', Subject: 'd', OwnerId: SOURCE_CY },
        ],
        referenceFallback: 'keep',
        targetLacks: new Set([SOURCE_BEN, SOURCE_QUEUE]),
        inactiveOwners: new Set([SOURCE_CY]),
        owners: { choice: 'same' },
      }),
    );

    expect(kept.owner).toBe('kept');
    expect(kept.cleaned.OwnerId).toBe(SOURCE_ADA);
    expect(lacking.owner).toBe('notInTarget');
    expect(queue.owner).toBe('queueMissing');
    expect(inactive.owner).toBe('inactive');
  });

  it('keeps under same, of a run of whole tables, the owner the target lacks under its Id as the same user or queue, asking only of those', () => {
    const asked: string[] = [];
    const [byId, byUsername, queue, inactive] = cleanNodeRecords(
      casesOf({
        records: [
          { Id: '500A', Subject: 'a', OwnerId: SOURCE_ADA },
          { Id: '500B', Subject: 'b', OwnerId: SOURCE_BEN },
          { Id: '500C', Subject: 'c', OwnerId: SOURCE_QUEUE },
          { Id: '500D', Subject: 'd', OwnerId: SOURCE_CY },
        ],
        referenceFallback: 'keep',
        targetLacks: new Set([SOURCE_BEN, SOURCE_QUEUE, SOURCE_CY]),
        owners: {
          choice: 'same',
          sameOwner: (id) => {
            asked.push(id);
            return sameOwner(id);
          },
          sameUser: () => undefined,
        },
      }),
    );

    // The owner the target holds under its Id goes as read, never looked for.
    expect(byId.cleaned).toEqual({ Subject: 'a', OwnerId: SOURCE_ADA });
    expect(byId.owner).toBe('kept');
    expect(asked).toEqual([SOURCE_BEN, SOURCE_QUEUE, SOURCE_CY]);
    expect(byUsername.cleaned).toEqual({ Subject: 'b', OwnerId: TARGET_BEN });
    expect(byUsername.owner).toBe('byUsername');
    expect(queue.cleaned).toEqual({ Subject: 'c', OwnerId: TARGET_QUEUE });
    expect(queue.owner).toBe('kept');
    for (const row of [byId, byUsername, queue])
      expect(row).not.toHaveProperty('lookupsNotCarried');
    // None found, the row goes without its owner, said why.
    expect(inactive.cleaned).toEqual({ Subject: 'd' });
    expect(inactive.owner).toBe('inactive');
    expect(inactive.lookupsNotCarried).toEqual(['OwnerId']);
  });

  describe('of a lookup at a user a field map writes under another name', () => {
    const sameUser = (id: string) => (id === SOURCE_BEN ? TARGET_BEN : undefined);
    const renamed = (overrides: Partial<CleanNodeRecordsInput> = {}) =>
      cleanNodeRecords(
        casesOf({
          records: [
            { Id: '500A', Subject: 'a', Approver__c: SOURCE_BEN },
            { Id: '500B', Subject: 'b', Approver__c: SOURCE_CY },
          ],
          fieldRename: { Approver__c: 'Reviewer__c' },
          targetLookups: new Set(['Reviewer__c']),
          ...overrides,
        }),
      ).map((row) => row.cleaned);

    it('sends, in a clone of records, the same user of the target under same, and none under me', () => {
      // The map wrote the id as read, which another org holds no user under:
      // the target refused every row of the object for it.
      expect(renamed({ owners: { choice: 'same', sameOwner, sameUser } })).toEqual([
        { Subject: 'a', Reviewer__c: TARGET_BEN },
        { Subject: 'b' },
      ]);
      expect(renamed({ owners: { choice: 'me' } })).toEqual([{ Subject: 'a' }, { Subject: 'b' }]);
    });

    it('goes without it, in a run of whole tables, only where the target holds no such user', () => {
      expect(
        renamed({
          referenceFallback: 'keep',
          targetLacks: new Set([SOURCE_CY]),
          owners: { choice: 'me' },
        }),
      ).toEqual([{ Subject: 'a', Reviewer__c: SOURCE_BEN }, { Subject: 'b' }]);
    });

    it('decides it as the same lookup unmapped, whoever the records go to and whatever the run copies', () => {
      const records = [
        { Id: '500A', Subject: 'a', Approver__c: SOURCE_ADA },
        { Id: '500B', Subject: 'b', Approver__c: SOURCE_BEN },
        { Id: '500C', Subject: 'c', Approver__c: SOURCE_CY },
      ];
      // Ada under the same id, as two sandboxes of one production share them;
      // Ben under his username; Cy nowhere.
      const sameUserOf = (id: string) =>
        id === SOURCE_ADA ? SOURCE_ADA : id === SOURCE_BEN ? TARGET_BEN : undefined;
      const tables = {
        referenceFallback: 'keep' as const,
        targetLacks: new Set([SOURCE_BEN, SOURCE_CY]),
      };
      const runs: [string, Partial<CleanNodeRecordsInput>, (string | undefined)[]][] = [
        ['records, me', { owners: { choice: 'me' } }, [undefined, undefined, undefined]],
        [
          'records, same',
          { owners: { choice: 'same', sameOwner, sameUser: sameUserOf } },
          [SOURCE_ADA, TARGET_BEN, undefined],
        ],
        ['tables, me', { ...tables, owners: { choice: 'me' } }, [SOURCE_ADA, undefined, undefined]],
        [
          'tables, same',
          { ...tables, owners: { choice: 'same', sameOwner, sameUser: sameUserOf } },
          [SOURCE_ADA, TARGET_BEN, undefined],
        ],
      ];
      /** What the run decided of the lookup, under the name `field`. */
      const decided = (row: CleanedRecord, field: string) => ({
        user: row.cleaned[field],
        notCarried: row.lookupsNotCarried?.map((name) => (name === field ? 'lookup' : name)),
        userLookups: row.userLookups,
      });
      for (const [run, overrides, users] of runs) {
        const unmapped = cleanNodeRecords(casesOf({ records, ...overrides }));
        const mapped = cleanNodeRecords(
          casesOf({
            records,
            ...overrides,
            fieldRename: { Approver__c: 'Reviewer__c' },
            targetLookups: new Set(['Reviewer__c']),
          }),
        );
        expect(
          mapped.map((row) => row.cleaned['Reviewer__c']),
          run,
        ).toEqual(users);
        expect(
          mapped.map((row) => decided(row, 'Reviewer__c')),
          run,
        ).toEqual(unmapped.map((row) => decided(row, 'Approver__c')));
      }
    });

    it('sends the id as read into a field that is no lookup, or that the target would not describe', () => {
      const asRead = [
        { Subject: 'a', Reviewer__c: SOURCE_BEN },
        { Subject: 'b', Reviewer__c: SOURCE_CY },
      ];
      expect(renamed({ targetLookups: new Set() })).toEqual(asRead);
      expect(renamed({ targetLookups: undefined })).toEqual(asRead);
    });

    it('sends an owner mapped, found the same, or none under the name the map gives', () => {
      const owned = (overrides: Partial<CleanNodeRecordsInput>) =>
        renamed({
          records: [{ Id: '500A', Subject: 'a', OwnerId: SOURCE_BEN }],
          fieldRename: { OwnerId: 'Reviewer__c' },
          ...overrides,
        })[0];
      expect(owned({ ownerMappings: { [SOURCE_BEN]: MAPPED_TO } })).toEqual({
        Subject: 'a',
        Reviewer__c: MAPPED_TO,
      });
      expect(owned({ owners: { choice: 'same', sameOwner, sameUser } })).toEqual({
        Subject: 'a',
        Reviewer__c: TARGET_BEN,
      });
      expect(owned({ owners: { choice: 'me' } })).toEqual({ Subject: 'a' });
    });
  });

  it('keeps under same, of a run of whole tables, a lookup at a user the target lacks under its Id for the same user, and counts every lookup at a user', () => {
    const asked: string[] = [];
    const [asRead, found, empty] = cleanNodeRecords(
      casesOf({
        records: [
          { Id: '500A', Subject: 'a', Approver__c: SOURCE_ADA },
          { Id: '500B', Subject: 'b', Approver__c: SOURCE_BEN },
          { Id: '500C', Subject: 'c', Approver__c: SOURCE_CY },
        ],
        referenceFallback: 'keep',
        targetLacks: new Set([SOURCE_BEN, SOURCE_CY]),
        owners: {
          choice: 'same',
          sameOwner,
          sameUser: (id) => {
            asked.push(id);
            return id === SOURCE_BEN ? TARGET_BEN : undefined;
          },
        },
      }),
    );

    expect(asked).toEqual([SOURCE_BEN, SOURCE_CY]);
    expect(asRead.cleaned).toEqual({ Subject: 'a', Approver__c: SOURCE_ADA });
    expect(asRead.userLookups).toEqual({ kept: 1, leftEmpty: 0 });
    expect(found.cleaned).toEqual({ Subject: 'b', Approver__c: TARGET_BEN });
    expect(found.userLookups).toEqual({ kept: 1, leftEmpty: 0 });
    expect(found).not.toHaveProperty('lookupsNotCarried');
    expect(empty.cleaned).toEqual({ Subject: 'c' });
    expect(empty.userLookups).toEqual({ kept: 0, leftEmpty: 1 });
    expect(empty.lookupsNotCarried).toEqual(['Approver__c']);
  });

  it('counts no other lookup at a user of a run of whole tables under me', () => {
    const [out] = cleanNodeRecords(
      casesOf({
        records: [{ Id: '500A', Subject: 'a', Approver__c: SOURCE_ADA }],
        referenceFallback: 'keep',
        owners: { choice: 'me' },
      }),
    );

    expect(out.cleaned).toEqual({ Subject: 'a', Approver__c: SOURCE_ADA });
    expect(out).not.toHaveProperty('userLookups');
  });

  it('counts no owner the write does not send: excluded, or not createable', () => {
    const [excluded] = cleanNodeRecords(
      casesOf({
        records: [{ Id: '500A', Subject: 'a', OwnerId: SOURCE_ADA }],
        excludedFields: new Set(['OwnerId']),
        owners: { choice: 'same', sameOwner },
      }),
    );
    const [detail] = cleanNodeRecords(
      casesOf({
        records: [{ Id: '500A', Subject: 'a', OwnerId: SOURCE_ADA }],
        creatableFields: new Set(['Subject']),
        owners: { choice: 'same', sameOwner },
      }),
    );

    expect(excluded.cleaned).toEqual({ Subject: 'a' });
    expect(excluded).not.toHaveProperty('owner');
    expect(detail).not.toHaveProperty('owner');
  });
});
