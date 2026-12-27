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
  readAsListed,
  readAsReader,
  readAsSentence,
  unseenIn,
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

describe('readAsReader', () => {
  it('reads and says only when the run asked for it, once a connection is open', async () => {
    const org = new MemoryEmptyOrg([], { viewAllData: false });
    const said: string[] = [];
    const say = (line: string): void => {
      said.push(line);
    };

    expect(await readAsReader(false, 'SRC', say)(org)).toBeUndefined();
    const read = readAsReader(true, 'SRC', say);
    expect(await read(undefined)).toBeUndefined();
    expect(org.requestsSent()).toBe(0);
    expect(await read(org)).toEqual({ viewAllData: false });
    expect(said).toHaveLength(1);
  });

  it('asks the org once and says the line once, however many times the run reads it', async () => {
    const org = new MemoryEmptyOrg([], { viewAllData: false });
    const said: string[] = [];
    const read = readAsReader(true, 'SRC', (line) => {
      said.push(line);
    });

    await read(org);
    await read(undefined);

    expect(await read(org)).toEqual({ viewAllData: false });
    expect(org.requestsSent()).toBe(1);
    expect(said).toHaveLength(1);
  });
});

describe('readAsSentence', () => {
  it('says the line as a sentence of its own, and nothing of a user who sees every record', () => {
    expect(readAsSentence({ viewAllData: false }, 'SRC')).toBe(
      'The user SandForge reads SRC as has no View All Data: what that user cannot see is ' +
        'neither counted nor copied.',
    );
    expect(readAsSentence({ viewAllData: true }, 'SRC')).toBeUndefined();
  });
});

describe('readAsListed', () => {
  it('marks a copy read bounded, or whose permissions were not read, and nothing else', () => {
    expect(readAsListed({ viewAllData: false })).toBe(
      'read as a user without View All Data: it holds what that user could see',
    );
    expect(readAsListed({ unread: 'socket hang up' })).toBe(
      'permissions not read (socket hang up): it holds what the user it was read as could see',
    );
    expect(readAsListed({ viewAllData: true })).toBeUndefined();
    expect(readAsListed(undefined)).toBeUndefined();
  });
});

describe('unseenIn', () => {
  it('says why finding nothing tells nothing, of a user who may not see every record', async () => {
    expect(await unseenIn(new MemoryEmptyOrg([], { viewAllData: false }), 'TGT')).toBe(
      'the user TGT is read as has no View All Data',
    );
    expect(await unseenIn({ query: async () => ({ records: [] }) }, 'TGT')).toBe(
      'whether the user TGT is read as has View All Data could not be read (the org answered no ' +
        'View All Data for its user)',
    );
  });

  it('is undefined of a user who sees every record', async () => {
    expect(await unseenIn(new MemoryEmptyOrg([], { viewAllData: true }), 'TGT')).toBeUndefined();
  });
});
