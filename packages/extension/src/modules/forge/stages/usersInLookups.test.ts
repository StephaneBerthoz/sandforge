import { beforeEach, describe, it, expect, vi } from 'vitest';
import { runNoteWords } from '@sandforge/shared';
import type { FieldInfo } from '../ForgeExecutor.js';
import {
  canNameAUserToo,
  isHeldOnceRead,
  namesAUser,
  objectsTheTargetLacks,
  rowsOfNobodyThere,
  type RowsNamingUsers,
} from './usersInLookups.js';

const CONTACT = '003000000000001AAA';
const ADA = '005000000000001AAA';
const BEN = '005000000000002AAA';
const CY = '005000000000003AAA';

const lookup = (name: string, referenceTo: string[], overrides: Partial<FieldInfo> = {}) =>
  ({
    name,
    queryable: true,
    createable: true,
    isReference: true,
    referenceTo,
    nillable: false,
    ...overrides,
  }) satisfies FieldInfo;

describe('canNameAUserToo', () => {
  it('is said of a lookup at a user beside an object a copy writes, and of no other', () => {
    expect(canNameAUserToo(['Contact', 'User'])).toBe(true);
    expect(canNameAUserToo(['User', 'Lead', 'Contact', 'Calendar'])).toBe(true);
    // At a user alone, or at what no copy writes: asked of the target whole.
    expect(canNameAUserToo(['User'])).toBe(false);
    expect(canNameAUserToo(['Group', 'User'])).toBe(false);
    expect(canNameAUserToo(['Account', 'Opportunity'])).toBe(false);
    expect(canNameAUserToo([])).toBe(false);
    expect(canNameAUserToo(undefined)).toBe(false);
    // Of a run that copies the users, a lookup at one waits for its copy.
    expect(canNameAUserToo(['Contact', 'User'], () => false)).toBe(false);
  });
});

describe('objectsTheTargetLacks', () => {
  it('is the one object of a lookup, and of one that can name several those the ids are of', () => {
    expect(objectsTheTargetLacks(['Account'], ['001000000000001AAA'])).toBe('Account');
    expect(objectsTheTargetLacks(['Contact', 'User'], [ADA])).toBe('User');
    expect(objectsTheTargetLacks(['Contact', 'User'], [ADA, CONTACT])).toBe('Contact, User');
    expect(objectsTheTargetLacks(['Contact', 'User'], [CONTACT], undefined, 'User')).toBe(
      'Contact, User',
    );
    const prefixes = new Map([['Visit__c', 'a0B']]);
    expect(
      objectsTheTargetLacks(['Case', 'Visit__c', 'Site__c'], ['a0B000000000001AAA'], prefixes),
    ).toBe('Visit__c');
    expect(objectsTheTargetLacks(['Group', 'User'])).toBe('Group');
    expect(objectsTheTargetLacks(undefined)).toBeUndefined();
  });
});

describe('isHeldOnceRead', () => {
  const held = [{ field: 'MemberId', ids: new Set([CONTACT]) }];

  it('takes a row that names an id in scope or a user, and leaves the others', () => {
    expect(isHeldOnceRead({ MemberId: CONTACT }, held)).toBe(true);
    expect(isHeldOnceRead({ MemberId: ADA }, held)).toBe(true);
    expect(isHeldOnceRead({ MemberId: '003000000000002AAA' }, held)).toBe(false);
    expect(isHeldOnceRead({ MemberId: null }, held)).toBe(false);
    expect(isHeldOnceRead({}, held)).toBe(false);
  });

  it('holds a row to each lookup, and to nothing when there is none', () => {
    const both = [...held, { field: 'OtherId', ids: new Set([CONTACT]) }];

    expect(isHeldOnceRead({ MemberId: ADA, OtherId: CONTACT }, both)).toBe(true);
    expect(isHeldOnceRead({ MemberId: ADA, OtherId: '003000000000002AAA' }, both)).toBe(false);
    expect(isHeldOnceRead({ MemberId: null })).toBe(true);
  });
});

describe('namesAUser', () => {
  it('tells a user by the first characters of its id', () => {
    expect([ADA, CONTACT, '', null, undefined, 5].map(namesAUser)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe('rowsOfNobodyThere', () => {
  const members = [CONTACT, ADA, BEN, CY].map((MemberId, i) => ({ Id: `0B7${i}`, MemberId }));
  /** The target has Ben under his username. */
  const sameUsers = () => ({
    learn: vi.fn(async () => undefined),
    userId: (id: string) => (id === BEN ? '005000000000009AAA' : undefined),
  });
  const read = { add: vi.fn() };
  beforeEach(() => read.add.mockClear());
  const heldOf = (overrides: Partial<RowsNamingUsers> = {}) =>
    rowsOfNobodyThere({
      objectApiName: 'CaseTeamMember',
      fieldInfos: [lookup('MemberId', ['Contact', 'User']), lookup('ParentId', ['Case'])],
      records: members,
      carried: () => true,
      ...overrides,
    });

  it('holds back, of a run that keeps the owners, the rows naming a user with nobody the same, and says what to do', async () => {
    const users = sameUsers();

    const held = await heldOf({ sameUsers: users });

    expect([...held.keys()]).toEqual([1, 3]);
    expect(held.get(1)).toEqual({
      field: 'MemberId',
      parentObject: 'User',
      reason:
        'MemberId may not be left empty, and names a user the target has nobody for. Give the ' +
        'target an active user of the same username: in VS Code, Retry failed then writes it. ' +
        'Or map that user to one the target has, under Owners (Review → Controls, or ' +
        '--owner-map on the command line). For a mapping, or from the command line, delete ' +
        'what the run created with --remove, then run it again.',
    });
    // What the run says of the row, the page says in its own language.
    expect(runNoteWords(`Not written: ${held.get(1)?.reason}`)?.words).toEqual([
      { key: 'runNotes.forge.noSuchUser', params: { field: 'MemberId' } },
      { key: 'runNotes.forge.giveTheUser', params: {} },
      { key: 'runNotes.forge.mapTheUser', params: {} },
      { key: 'runNotes.forge.deleteThenRunAgain', params: {} },
    ]);
    // Never the contact, whose copy the run knows of.
    expect(users.learn).toHaveBeenCalledWith([ADA, BEN, CY], { absentById: false });
  });

  it('asks a run that carries ids as read which of the users the target lacks, and looks for those alone', async () => {
    const users = sameUsers();
    const lacking = vi.fn<NonNullable<RowsNamingUsers['lacking']>>(async () => new Set([BEN, CY]));

    const held = await heldOf({ sameUsers: users, lacking });

    expect([...held.keys()]).toEqual([3]);
    const [lookups, rows] = lacking.mock.calls[0];
    expect(lookups.map(({ name }) => name)).toEqual(['MemberId']);
    expect(rows).toEqual(members.slice(1));
    expect(users.learn).toHaveBeenCalledWith([BEN, CY], { absentById: true });
  });

  it('holds back what the target lacks of a run that does not keep the owners, and names the choice that looks for them', async () => {
    const held = await heldOf({ lacking: async () => new Set([BEN, CY]) });

    expect([...held.keys()]).toEqual([2, 3]);
    expect(held.get(2)?.reason).toContain('(--owners same)');
    expect(held.get(2)?.reason).toContain('(--owner-map)');
    const words = runNoteWords(`Not written: ${held.get(2)?.reason}`)?.words;
    expect(words?.map(({ key }) => key)).toEqual([
      'runNotes.forge.noSuchUser',
      'runNotes.forge.keepTheOwners',
      'runNotes.forge.mappedInstead',
    ]);
  });

  it('sends the rows of a user mapped to one of the target for that one, when nobody there is the same', async () => {
    const mapped: NonNullable<RowsNamingUsers['mapped']> = new Map();
    const DEE = '005000000000008AAA';
    const run = { config: { ownerMappings: { [ADA]: DEE, [BEN]: DEE } }, ownersRead: read };

    const held = await heldOf({ sameUsers: sameUsers(), run, mapped });

    // Ben is there under his username, and stays himself.
    expect([...held.keys()]).toEqual([3]);
    expect([...mapped]).toEqual([[members[1], { MemberId: DEE }]]);
    expect(read.add.mock.calls).toEqual([[[members[1]], 'MemberId']]);
  });

  it('holds a row back whole when one of the two users it names is mapped and the other not', async () => {
    const mapped: NonNullable<RowsNamingUsers['mapped']> = new Map();
    const held = await heldOf({
      sameUsers: sameUsers(),
      fieldInfos: ['MemberId', 'OtherId'].map((name) => lookup(name, ['Contact', 'User'])),
      records: [{ Id: '0B7', MemberId: ADA, OtherId: CY }],
      run: { config: { ownerMappings: { [ADA]: BEN } }, ownersRead: read },
      mapped,
    });

    expect(held.get(0)?.field).toBe('OtherId');
    expect(mapped.size).toBe(0);
    expect(read.add).not.toHaveBeenCalled();
  });

  it('asks nothing when no row names a user, or when the target holds them all', async () => {
    const lacking = vi.fn(async () => new Set<string>());
    const users = sameUsers();

    expect((await heldOf({ records: [members[0]], lacking, sameUsers: users })).size).toBe(0);
    expect(lacking).not.toHaveBeenCalled();
    expect((await heldOf({ lacking, sameUsers: users })).size).toBe(0);
    expect(users.learn).not.toHaveBeenCalled();
  });

  it('leaves alone a run that looks for no user, a lookup that may go empty or is not sent, and the relations of an email', async () => {
    const lacking = async () => new Set([ADA, BEN, CY]);

    expect((await heldOf()).size).toBe(0);
    expect(
      (
        await heldOf({
          lacking,
          fieldInfos: [lookup('MemberId', ['Contact', 'User'], { nillable: true })],
        })
      ).size,
    ).toBe(0);
    expect((await heldOf({ lacking, carried: (field) => field !== 'MemberId' })).size).toBe(0);
    expect((await heldOf({ lacking, objectApiName: 'EmailMessageRelation' })).size).toBe(0);
  });
});
