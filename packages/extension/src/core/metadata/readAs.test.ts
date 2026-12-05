import { describe, expect, it, vi } from 'vitest';
import { MemoryEmptyOrg } from '../../test/memoryEmptyOrg.js';
import {
  READ_AS_REQUESTS,
  READ_AS_SOQL,
  readAsLine,
  readAsNoted,
  readAsOf,
  readAsOnce,
  readAsSaid,
  readAsWhen,
} from './readAs.js';

describe('readAsOf', () => {
  it('reads that a user without View All Data reads the org bounded, in one request', async () => {
    const org = new MemoryEmptyOrg([], { viewAllData: false });

    expect(await readAsOf(org)).toEqual({ viewAllData: false });
    expect(org.requestsSent()).toBe(READ_AS_REQUESTS);
  });

  it('reads that a user with View All Data reads the org whole', async () => {
    const org = new MemoryEmptyOrg([], { viewAllData: true });

    expect(await readAsOf(org)).toEqual({ viewAllData: true });
  });

  it('asks the statement Checkpoint and Empty ask for the same permission', async () => {
    const query = vi.fn(async () => ({ records: [{ PermissionsViewAllData: true }] }));

    await readAsOf({ query });

    expect(query).toHaveBeenCalledWith(READ_AS_SOQL);
    expect(READ_AS_SOQL).toBe('SELECT PermissionsViewAllData FROM UserPermissionAccess');
  });

  it('says why when the org refuses the statement, and never throws', async () => {
    const read = await readAsOf({
      query: async () => {
        throw new Error("INVALID_TYPE: sObject type 'UserPermissionAccess' is not supported.");
      },
    });

    expect(read).toEqual({
      unread: "INVALID_TYPE: sObject type 'UserPermissionAccess' is not supported.",
    });
  });

  it('takes an answer without the permission for one it could not read, not for a user without it', async () => {
    expect(await readAsOf({ query: async () => ({ records: [] }) })).toEqual({
      unread: 'the org answered no View All Data for its user',
    });
    expect(await readAsOf({ query: async () => ({ records: [{ Id: '0PS' }] }) })).toEqual({
      unread: 'the org answered no View All Data for its user',
    });
  });
});

describe('readAsOnce', () => {
  it('reads the org once for the run, however many times it is asked', async () => {
    const org = new MemoryEmptyOrg([], { viewAllData: false });
    const read = readAsOnce(org);

    await read();
    await read();

    expect(await read()).toEqual({ viewAllData: false });
    expect(org.requestsSent()).toBe(1);
  });
});

describe('readAsSaid', () => {
  it('takes a reader that throws for permissions not read, never for a failed run', async () => {
    expect(
      await readAsSaid(async () => {
        throw new Error('socket hang up');
      }),
    ).toEqual({ unread: 'socket hang up' });
  });
});

describe('readAsLine', () => {
  it('says that what the user cannot see is neither counted nor copied, of a user without View All Data', () => {
    expect(readAsLine({ viewAllData: false }, 'SRC')).toBe(
      'the user SandForge reads SRC as has no View All Data: what that user cannot see is ' +
        'neither counted nor copied',
    );
  });

  it('says the permissions were not read, and why, when they were not', () => {
    expect(readAsLine({ unread: 'socket hang up' }, 'SRC')).toBe(
      'permissions not read: whether the user SandForge reads SRC as has View All Data is not ' +
        'known (socket hang up); without it, what that user cannot see is neither counted nor ' +
        'copied',
    );
  });

  it('says nothing of a user who sees every record, or of a read nobody made', () => {
    expect(readAsLine({ viewAllData: true }, 'SRC')).toBeUndefined();
    expect(readAsLine(undefined, 'SRC')).toBeUndefined();
  });
});

describe('readAsNoted', () => {
  it('reads the org and says the line where the read is bounded', async () => {
    const said: string[] = [];

    const read = await readAsNoted(new MemoryEmptyOrg([], { viewAllData: false }), 'SRC', (line) =>
      said.push(line),
    );

    expect(read).toEqual({ viewAllData: false });
    expect(said).toEqual([readAsLine({ viewAllData: false }, 'SRC')]);
  });

  it('says nothing of a user with View All Data', async () => {
    const said: string[] = [];

    await readAsNoted(new MemoryEmptyOrg([], { viewAllData: true }), 'SRC', (line) =>
      said.push(line),
    );

    expect(said).toEqual([]);
  });
});

describe('readAsWhen', () => {
  it('reads and says only when the run asked for it over an open connection', async () => {
    const org = new MemoryEmptyOrg([], { viewAllData: false });
    const said: string[] = [];
    const say = (line: string): void => {
      said.push(line);
    };

    expect(await readAsWhen(undefined, org, 'SRC', say)).toBeUndefined();
    expect(await readAsWhen(true, undefined, 'SRC', say)).toBeUndefined();
    expect(org.requestsSent()).toBe(0);
    expect(await readAsWhen(true, org, 'SRC', say)).toEqual({ viewAllData: false });
    expect(said).toHaveLength(1);
  });
});
