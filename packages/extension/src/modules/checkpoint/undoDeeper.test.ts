import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { markDataChange } from './dataChangeMarks.js';
import { openCheckpointStore, type CheckpointFolder } from './OrgCheckpointStore.js';
import { deeperInBin, sinceWithDeeper, sureOf, type DeeperRead } from './undoDeeper.js';

const ORG_ID = '00D000000000001AAA';
const ADA = '005000000000001AAA';
const BEGAN = '2026-10-22T14:08:12.731Z';
const ENDED = '2026-10-22T14:09:00.000Z';

let root: string;
let folder: CheckpointFolder;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sandforge-deeper-'));
  const opened = openCheckpointStore({ root, locksDir: join(root, 'locks') });
  if ('refusal' in opened) throw new Error('no store');
  folder = opened.store.folderOf(ORG_ID, 'ck-20261022-140512-4f3a');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A read whose recycle bin holds a record of each object of `bin`, and refuses `refused`. */
function reading(
  bin: readonly string[],
  over: Partial<DeeperRead> = {},
  refused: readonly string[] = [],
): { read: DeeperRead; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    read: {
      org: {
        queryDeleted: async (soql) => {
          asked.push(soql);
          const object = / FROM (\w+) /.exec(soql)?.[1] ?? '';
          if (refused.includes(object)) throw new Error('INVALID_TYPE');
          return { records: bin.includes(object) ? [{ Id: '00T000000000001AAA' }] : [] };
        },
      },
      folder,
      plans: { beganAt: BEGAN, comesUnnamed: { outside: ['Contact'], unseen: [], unsaid: false } },
      held: [{ objectApiName: 'Account' }],
      users: () => Promise.resolve([ADA, ADA]),
      endedAt: ENDED,
      access: { unseenOf: () => Promise.resolve([]) },
      ...over,
    },
  };
}

const masked = (...fields: string[]): Promise<void> =>
  markDataChange(ORG_ID, { kind: 'masked', fields }, { root });

describe('deeperInBin', () => {
  it('asks one record of each object a masking names that the journal does not, as the rewind’s user, from the second it began', async () => {
    await masked('Account.Name', 'contact.LastName', 'Task.Subject', 'Task.Description');
    await masked('Lead.Email', 'Order.Name');
    const { read, asked } = reading(['Task'], {}, ['Order']);

    await expect(deeperInBin(read)).resolves.toEqual({
      found: ['Task'],
      gone: ['Lead'],
      unread: ['Order'],
    });
    expect(asked).toHaveLength(3);
    expect(asked).toContain(
      'SELECT Id FROM Task WHERE IsDeleted = true AND SystemModstamp >= 2026-10-22T14:08:12.000Z ' +
        `AND SystemModstamp <= 2026-10-22T14:14:00.000Z AND LastModifiedById IN ('${ADA}') LIMIT 1`,
    );
  });

  it('reads nothing when the journal says nothing went along unnamed, or no masking names another object', async () => {
    await masked('Account.Name', 'Contact.LastName');
    const none = { found: [], gone: [], unread: [] };
    const known = reading(['Task']);
    await expect(deeperInBin(known.read)).resolves.toEqual(none);
    await masked('Task.Subject');
    const alone = reading(['Task'], {
      plans: { beganAt: BEGAN, comesUnnamed: { outside: [], unseen: [], unsaid: false } },
    });
    await expect(deeperInBin(alone.read)).resolves.toEqual(none);
    expect([...known.asked, ...alone.asked]).toEqual([]);
  });

  it('does not take an empty answer for none of an object its user is not proven to see', async () => {
    await masked('Task.Subject', 'Lead.Email');
    const { read } = reading(['Lead'], {
      access: { unseenOf: (names) => Promise.resolve([...names]) },
    });

    await expect(deeperInBin(read)).resolves.toEqual({
      found: ['Lead'],
      gone: [],
      unread: ['Task'],
    });
  });
});

describe('sinceWithDeeper', () => {
  const since = {
    maskedSince: {
      fields: ['Contact.LastName', 'Lead.Email', 'Order.Name', 'Task.Subject'],
      mayComeBack: ['Lead.Email', 'Order.Name', 'Task.Subject'],
      maskedAt: {
        'Contact.LastName': '2026-10-22T15:00:00.000Z',
        'Lead.Email': '2026-10-22T17:00:00.000Z',
        'Order.Name': '2026-10-22T16:00:00.000Z',
        'Task.Subject': '2026-10-22T14:30:00.000Z',
      },
      at: '2026-10-22T17:00:00.000Z',
    },
    erasedSince: { objects: ['Lead'], at: '2026-10-22T17:00:00.000Z' },
  };

  it('says a field found there comes back, leaves out one of which nothing is there, and keeps in doubt what was not read', () => {
    expect(sinceWithDeeper(since, { found: ['Task'], gone: ['Lead'], unread: ['Order'] })).toEqual({
      erasedSince: since.erasedSince,
      maskedSince: {
        fields: ['Contact.LastName', 'Order.Name', 'Task.Subject'],
        mayComeBack: ['Order.Name'],
        maskedAt: {
          'Contact.LastName': '2026-10-22T15:00:00.000Z',
          'Order.Name': '2026-10-22T16:00:00.000Z',
          'Task.Subject': '2026-10-22T14:30:00.000Z',
        },
        at: '2026-10-22T16:00:00.000Z',
      },
    });
  });

  it('asks nothing of the masking once all it may bring back is gone, and leaves what is sure as it was', () => {
    const may = { ...since.maskedSince, fields: ['Lead.Email'], mayComeBack: ['Lead.Email'] };
    expect(
      sinceWithDeeper({ ...since, maskedSince: may }, { found: [], gone: ['Lead'], unread: [] }),
    ).toEqual({ erasedSince: since.erasedSince });
    const sure = { maskedSince: { fields: ['Contact.LastName'], at: since.maskedSince.at } };
    expect(sinceWithDeeper(sure, { found: [], gone: ['Contact'], unread: [] })).toBe(sure);
  });

  it('keeps of what this machine knows what the undo is sure to bring back', () => {
    expect(sureOf(since)).toEqual({
      erasedSince: since.erasedSince,
      maskedSince: { fields: ['Contact.LastName'], at: '2026-10-22T15:00:00.000Z' },
    });
  });
});
