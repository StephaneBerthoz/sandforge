import { describe, expect, it } from 'vitest';
import { neverClonedRootKind, neverClonedRootWords } from './neverClonedRoot.js';

describe('neverClonedRootKind', () => {
  it('names users and their access, a file, and any other object no clone writes, as --object refuses them', () => {
    for (const name of [
      'Profile',
      'PermissionSet',
      'PermissionSetAssignment',
      'User',
      'Group',
      'GroupMember',
    ]) {
      expect(neverClonedRootKind(name), name).toBe('access');
    }
    expect(neverClonedRootKind('profile')).toBe('access');
    expect(neverClonedRootKind('ContentVersion')).toBe('file');
    for (const name of ['RecordType', 'UserRole', 'Report', 'AccountHistory', 'AccountShare']) {
      expect(neverClonedRootKind(name), name).toBe('other');
    }
  });

  it('names none of the data a clone starts from, nor an object only discovery leaves out by its namespace', () => {
    for (const name of ['Account', 'Contact', 'Case', 'Thing__c', 'vlocity_ins__Party__c']) {
      expect(neverClonedRootKind(name), name).toBeUndefined();
    }
  });
});

describe('neverClonedRootWords', () => {
  it('sends users and their access to the way that gives them, and says what to start from', () => {
    expect(neverClonedRootWords('Profile', { users: 'sandforge users' })).toBe(
      'no clone writes Profile records: users and their access are not data a copy carries. ' +
        "Start from a record of data; sandforge users gives the target's users a profile, " +
        'permission sets, groups and queues.',
    );
    expect(
      neverClonedRootWords('PermissionSet', { users: 'a users resource of the file' }),
    ).toContain("a users resource of the file gives the target's users a profile");
  });

  it('starts a file from the record it hangs on, with the way to its files where the reader has one', () => {
    expect(neverClonedRootWords('ContentVersion', { users: 'sandforge users' })).toBe(
      'a file goes with the record it hangs on, never as a record to start from: start from ' +
        'that record.',
    );
    expect(
      neverClonedRootWords('Attachment', {
        users: 'sandforge users',
        files: 'and give --files to copy its files',
      }),
    ).toBe(
      'a file goes with the record it hangs on, never as a record to start from: start from ' +
        'that record, and give --files to copy its files.',
    );
  });

  it('says what else no copy carries, and nothing of an object a clone writes', () => {
    expect(neverClonedRootWords('RecordType', { users: 'sandforge users' })).toBe(
      "no clone writes RecordType records: metadata, a record's history, feed or sharing rows, " +
        'and the records the platform keeps for itself are not data a copy carries. Start ' +
        'from a record of data.',
    );
    expect(neverClonedRootWords('Account', { users: 'sandforge users' })).toBeUndefined();
  });
});
