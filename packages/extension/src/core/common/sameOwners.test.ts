import { describe, expect, it } from 'vitest';
import {
  firstUserNamed,
  orgQueuesOf,
  orgUserOf,
  ownsRecords,
  sameQueueOf,
  sameUserOf,
  sameUsernamesOf,
  sandboxSuffixOf,
  withoutSandboxSuffix,
  type OrgUser,
} from './sameOwners.js';

const user = (id: string, username: string, over: Partial<OrgUser> = {}): OrgUser => ({
  id,
  username,
  isActive: true,
  userType: 'Standard',
  ...over,
});

describe('a username across a sandbox and its production', () => {
  it('takes the sandbox name off the end of a username read from a sandbox', () => {
    expect(withoutSandboxSuffix('ada@example.com.uat')).toBe('ada@example.com');
    expect(sandboxSuffixOf('ada@example.com.uat')).toBe('.uat');
  });

  it('leaves a domain of one dot alone: it has no sandbox name to take off', () => {
    expect(withoutSandboxSuffix('ada@example.com')).toBe('ada@example.com');
    expect(sandboxSuffixOf('ada@example.com')).toBeUndefined();
    expect(sandboxSuffixOf(undefined)).toBeUndefined();
  });

  it('tries the username read, its production one, then that one under the target sandbox name', () => {
    expect(sameUsernamesOf('Ada@Example.com.dev', true, '.uat')).toEqual([
      'ada@example.com.dev',
      'ada@example.com',
      'ada@example.com.uat',
    ]);
  });

  it('never cuts a username read from a production org, whose last label is its domain', () => {
    expect(sameUsernamesOf('ada@corp.example.com', false, '.uat')).toEqual([
      'ada@corp.example.com',
      'ada@corp.example.com.uat',
    ]);
    expect(sameUsernamesOf('ada@corp.example.com', false, undefined)).toEqual([
      'ada@corp.example.com',
    ]);
  });

  it('picks the first name a user of the other org holds, in the order tried', () => {
    const found = new Map([
      ['ada@example.com.uat', user('005B', 'ada@example.com.uat')],
      ['ada@example.com', user('005C', 'ada@example.com')],
    ]);
    expect(
      firstUserNamed(['ada@example.com.dev', 'ada@example.com', 'ada@example.com.uat'], found)?.id,
    ).toBe('005C');
    expect(firstUserNamed(['nobody@example.com'], found)).toBeUndefined();
  });
});

describe('the user that stands for one read', () => {
  it('is the user of the same Id first, when it may own records', () => {
    expect(sameUserOf(user('005A', 'a@x.io'), user('005B', 'a@x.io.uat'))).toEqual({
      id: '005A',
      how: 'id',
    });
  });

  it('is the user of the same username when the same Id is held inactive', () => {
    expect(
      sameUserOf(user('005A', 'a@x.io', { isActive: false }), user('005B', 'a@x.io.uat')),
    ).toEqual({ id: '005B', how: 'username' });
  });

  it('says inactive when the other org holds the user but not as one that may own a record', () => {
    expect(sameUserOf(user('005A', 'a@x.io', { isActive: false }), undefined)).toEqual({
      why: 'inactive',
    });
    expect(sameUserOf(undefined, user('005B', 'a@x.io', { userType: 'Guest' }))).toEqual({
      why: 'inactive',
    });
  });

  it('says notInTarget when the other org holds no such user', () => {
    expect(sameUserOf(undefined, undefined)).toEqual({ why: 'notInTarget' });
  });

  it('reads a user from a row, and nothing from a row without its id or username', () => {
    expect(
      orgUserOf({ Id: '005A', Username: 'a@x.io', IsActive: true, UserType: 'Standard' }),
    ).toEqual(user('005A', 'a@x.io'));
    expect(orgUserOf({ Id: '005A' })).toBeUndefined();
    expect(ownsRecords(orgUserOf({ Id: '005A', Username: 'a@x.io' }))).toBe(false);
  });
});

describe('the queue that stands for one read', () => {
  const queues = orgQueuesOf(
    [
      { QueueId: '00G000000000001AAA', SobjectType: 'Case' },
      { QueueId: '00G000000000002AAA', SobjectType: 'Lead' },
    ],
    [
      { Id: '00G000000000001AAA', DeveloperName: 'Support' },
      { Id: '00G000000000002AAA', DeveloperName: 'Sales' },
    ],
  );

  it('reads each queue with the objects it takes', () => {
    expect(queues).toEqual([
      { id: '00G000000000001AAA', developerName: 'Support', sobjectTypes: ['Case'] },
      { id: '00G000000000002AAA', developerName: 'Sales', sobjectTypes: ['Lead'] },
    ]);
  });

  it('is the queue of the same Id, compared on fifteen characters, when it takes the object', () => {
    expect(sameQueueOf(queues, 'Case', '00G000000000001', undefined)).toBe('00G000000000001AAA');
  });

  it('is the queue of the same developer name when the Id differs', () => {
    expect(sameQueueOf(queues, 'Lead', '00G00000000000ZAAA', 'Sales')).toBe('00G000000000002AAA');
  });

  it('is none when the queue of that name does not take records of the object', () => {
    expect(sameQueueOf(queues, 'Case', '00G00000000000ZAAA', 'Sales')).toBeUndefined();
    expect(sameQueueOf(queues, 'Lead', '00G000000000001AAA', undefined)).toBeUndefined();
  });
});
