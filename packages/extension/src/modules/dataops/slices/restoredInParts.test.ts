import { describe, expect, it, vi } from 'vitest';

import type { BackupSet, BackupSlice } from './backupSet.js';
import {
  maskingAnswerOf,
  refusedBefore,
  restoredInParts,
  saidOfMasking,
  type PartsReads,
} from './restoredInParts.js';

/*
 * Whether a masking set put back a few slices at a time is back whole: the
 * slices put back before are read again, and each record held to its backup.
 */

type Row = Record<string, unknown> & { Id: string };

const AT = '2026-11-21T09:00:00.000Z';
const contact = (n: number, fields: Record<string, unknown> = {}): Row => ({
  Id: `003${String(n).padStart(12, '0')}AAA`,
  Email: `person${n}@example.com`,
  Title: 'CTO',
  ...fields,
});
const account = (n: number, fields: Record<string, unknown> = {}): Row => ({
  Id: `001${String(n).padStart(12, '0')}AAA`,
  BillingStreet: `${n} rue Example`,
  ...fields,
});
/** A person, as the backup of a masking keeps its contact and its account: the masked fields alone. */
const person = (n: number, email = `person${n}@example.com`): { contact: Row; account: Row } => ({
  contact: contact(n, { Email: email }),
  account: account(n, { PersonEmail: email, IsPersonAccount: true }),
});
/** The account of a person as the org answers which contact it is. */
const inOrg = (n: number, email?: string): Row => ({
  ...person(n, email).account,
  PersonContactId: contact(n).Id,
});

const slice = (index: number, rows: number, over: Partial<BackupSlice> = {}): BackupSlice =>
  ({
    index,
    snapshotId: `set-1-s${index}`,
    state: 'restored',
    rows,
    restoredAt: AT,
    ...over,
  }) as BackupSlice;

const setOf = (objects: Record<string, BackupSlice[]>, kind = 'masking'): BackupSet =>
  ({
    setId: 'set-1',
    kind,
    objects: Object.entries(objects).map(([objectApiName, slices]) => ({ objectApiName, slices })),
  }) as BackupSet;

/** The reads of a set whose backups hold `kept`, on an org that holds `held`. */
function readsOf(kept: Record<string, Row[]>, held: Row[], over: Partial<PartsReads> = {}) {
  const query = vi.fn(async (soql: string) => {
    const [, object, ids = ''] = / FROM (\w+) WHERE (?:\w+) IN \(([^)]*)\)/.exec(soql) ?? [];
    const records = held.filter(
      (row) =>
        row.Id.startsWith(object === 'Account' ? '001' : '003') &&
        (ids.includes(row.Id) || ids.includes(String(row.PersonContactId))),
    );
    return { totalSize: records.length, records };
  });
  const read = vi.fn();
  const reads: PartsReads = {
    batches: async (snapshotId) => ({
      async *[Symbol.asyncIterator]() {
        for (const row of kept[snapshotId] ?? []) yield [{ ...row }];
      },
    }),
    leftOut: async () => new Set(['createddate']),
    org: { query },
    read,
    stopped: () => false,
    log: vi.fn(),
    ...over,
  };
  return { reads, query, read };
}

describe('restoredInParts', () => {
  const [one, two] = [slice(1, 2), slice(2, 1)];
  const set = setOf({ Contact: [one, two] });
  const kept = { 'set-1-s1': [contact(1), contact(2)], 'set-1-s2': [contact(3)] };

  it('proves back the slices an earlier restore wrote, each record read again, and tells which fields', async () => {
    const { reads, query, read } = readsOf(kept, [contact(1), contact(2), contact(3)]);

    expect(await restoredInParts(set, [{ slice: two }], reads)).toEqual({ proven: true });
    // The slice the restore wrote was read again as it was written.
    expect(query.mock.calls.some(([soql]) => soql.includes(contact(3).Id))).toBe(false);
    expect(read).toHaveBeenCalledWith('Contact', [contact(1)], new Set(['createddate']));
  });

  it('names by object and field what holds another value now, and proves nothing of it', async () => {
    const { reads } = readsOf(kept, [contact(1, { Email: 'typed@example.com' }), contact(2)]);

    expect(await restoredInParts(set, [{ slice: two }], reads)).toEqual({
      proven: false,
      otherwise: {
        total: 1,
        objects: [{ objectApiName: 'Contact', count: 1, fields: ['Email'] }],
      },
    });
  });

  it('accuses no one of a field its user reads masked: it names it apart, and proves nothing of it', async () => {
    const hidden = Object.assign(async () => ['Title'], { unread: () => undefined });
    const held = [contact(1, { Title: 'XXO' }), contact(2)];

    const { reads } = readsOf(kept, held, { readMasked: hidden });

    expect(await restoredInParts(set, [{ slice: two }], reads)).toEqual({
      proven: false,
      otherwise: undefined,
      readMasked: {
        total: 1,
        objects: [{ objectApiName: 'Contact', count: 1, fields: ['Title'] }],
      },
    });
  });

  it('proves nothing of a record gone, a backup that lost rows, an org not read or a restore stopped', async () => {
    const held = [contact(1), contact(2)];
    const short = { proven: false, otherwise: undefined };
    const written = [{ slice: two }];

    expect(await restoredInParts(set, written, readsOf(kept, held.slice(1)).reads)).toEqual(short);
    const lost = readsOf({ 'set-1-s1': [contact(1)] }, held).reads;
    expect(await restoredInParts(set, written, lost)).toEqual(short);
    const unread = readsOf(kept, held, {
      org: { query: vi.fn().mockRejectedValue(new Error('REQUEST_LIMIT_EXCEEDED')) },
    }).reads;
    expect(await restoredInParts(set, written, unread)).toEqual(short);
    const stopped = readsOf(kept, held, { stopped: () => true }).reads;
    expect(await restoredInParts(set, written, stopped)).toEqual(short);
  });

  it('reads nothing when the set is a backup, is not all back, or was written whole by the restore', async () => {
    const { reads, query } = readsOf(kept, []);
    const waiting = setOf({
      Contact: [slice(1, 2, { state: 'masked', restoredAt: undefined }), two],
    });

    expect(await restoredInParts(waiting, [{ slice: two }], reads)).toBeUndefined();
    expect(await restoredInParts(set, [{ slice: one }, { slice: two }], reads)).toBeUndefined();
    const backup = setOf({ Contact: [one, two] }, 'backup');
    expect(await restoredInParts(backup, [{ slice: two }], reads)).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });

  describe('one of which went back but for a value the org refused', () => {
    const short = slice(1, 2, {
      restoredAt: undefined,
      restoredBut: { at: AT, fields: ['Email'] },
    });
    const partly = setOf({ Contact: [short, two] });

    it('proves the rest back, and names the records that still lack it', async () => {
      const held = [contact(1), contact(2, { Email: 'xk41@example.invalid' })];
      const { reads, read } = readsOf(kept, held);

      expect(await restoredInParts(partly, [{ slice: two }], reads)).toEqual({
        proven: true,
        refused: { 'Contact.Email': [contact(2).Id] },
      });
      // Its field is told with the others: what still counts is named from them.
      expect(read).toHaveBeenCalledWith('Contact', [contact(1)], new Set(['createddate']));
      // Given since the value the backup holds, none lacks it any more.
      const typed = readsOf(kept, [contact(1), contact(2)]).reads;
      expect(await restoredInParts(partly, [{ slice: two }], typed)).toEqual({ proven: true });
    });

    it('says beside it the records that hold another value of any other field, or that could not be read', async () => {
      const held = [contact(1, { Title: 'typed' }), contact(2, { Email: 'xk41@example.invalid' })];

      expect(
        await restoredInParts(partly, [{ slice: two }], readsOf(kept, held).reads),
      ).toMatchObject({
        proven: false,
        otherwise: { total: 1, objects: [{ count: 1, fields: ['Title'] }] },
        refused: { 'Contact.Email': [contact(2).Id] },
      });
      const { reads } = readsOf(kept, held);
      reads.org.query = vi.fn(async () => {
        throw new Error('REQUEST_LIMIT_EXCEEDED');
      });
      expect(await restoredInParts(partly, [{ slice: two }], reads)).toMatchObject({
        proven: false,
      });
    });

    it('takes a person account whose contact no slice holds by its own backup, but for that value', async () => {
      const accounts = slice(2, 1, {
        restoredAt: undefined,
        restoredBut: { at: AT, fields: ['PersonEmail'] },
      });
      const contacts = slice(1, 1);
      const people = setOf({ Contact: [contacts], Account: [accounts] });
      const backups = { 'set-1-s1': [contact(9)], 'set-1-s2': [person(1).account] };
      const { reads } = readsOf(backups, [contact(9), inOrg(1, 'xk41@example.invalid')]);

      expect(await restoredInParts(people, [{ slice: contacts }], reads)).toEqual({
        proven: true,
        refused: { 'Account.PersonEmail': [account(1).Id] },
      });
    });
  });

  describe('of person accounts, masked as contacts then as accounts', () => {
    const contacts = slice(1, 2);
    const accounts = slice(2, 2);
    const people = setOf({ Contact: [contacts], Account: [accounts] });
    const masked = 'xk41@example.invalid';
    /** The backup of the accounts was taken once the contacts were masked. */
    const backups = {
      'set-1-s1': [person(1).contact, person(2).contact],
      'set-1-s2': [person(1, masked).account, person(2, masked).account],
    };
    const real = [1, 2].flatMap((n) => [person(n).contact, inOrg(n)]);

    it('takes what the two share from the backup of the contacts, whichever was put back before', async () => {
      const { reads } = readsOf(backups, real);

      expect(await restoredInParts(people, [{ slice: contacts }], reads)).toEqual({ proven: true });
      // The accounts written last: the contacts read again hold the masked values.
      const after = readsOf(backups, [person(1, masked).contact, person(2, masked).contact]);
      expect(await restoredInParts(people, [{ slice: accounts }], after.reads)).toMatchObject({
        proven: false,
        otherwise: { total: 2 },
      });
    });

    it('holds an account to all its backup says when it holds a value of its own otherwise, or no slice holds its contact', async () => {
      const street = [inOrg(1), { ...inOrg(2), BillingStreet: 'typed since' }];
      expect(
        await restoredInParts(people, [{ slice: contacts }], readsOf(backups, street).reads),
      ).toMatchObject({ otherwise: { objects: [{ count: 1, fields: ['BillingStreet'] }] } });

      const alone = { ...backups, 'set-1-s1': [person(1).contact, contact(9)] };
      expect(
        await restoredInParts(people, [{ slice: contacts }], readsOf(alone, real).reads, 1),
      ).toMatchObject({ otherwise: { objects: [{ count: 1, fields: ['PersonEmail'] }] } });
    });

    it('takes them the other way round when the accounts were masked first', async () => {
      const turned = setOf({ Account: [slice(1, 2)], Contact: [slice(2, 2)] });
      const [first, second] = turned.objects.flatMap((o) => o.slices);
      const kept = {
        'set-1-s1': [person(1).account, person(2).account],
        'set-1-s2': [person(1, masked).contact, person(2, masked).contact],
      };

      expect(await restoredInParts(turned, [{ slice: first }], readsOf(kept, real).reads)).toEqual({
        proven: true,
      });
      expect(second.index).toBe(2);
      // A field of the contact its account's backup does not hold is the contact's to say.
      const typed = real.map((row) =>
        row.Id === contact(2).Id ? { ...row, Title: 'typed' } : row,
      );
      expect(
        await restoredInParts(turned, [{ slice: first }], readsOf(kept, typed).reads),
      ).toMatchObject({ otherwise: { objects: [{ count: 1, fields: ['Title'] }] } });
    });

    it('says in the log, and proves nothing, when the org does not say which contact is which account', async () => {
      const { reads } = readsOf(backups, real);
      const query = reads.org.query;
      reads.org.query = vi.fn(async (soql: string) => {
        if (soql.includes('PersonContactId')) throw new Error('INVALID_FIELD: no such column');
        return query(soql);
      });

      expect(await restoredInParts(people, [{ slice: contacts }], reads)).toEqual({
        proven: false,
        otherwise: undefined,
      });
      expect(reads.log).toHaveBeenCalledWith(expect.stringContaining('INVALID_FIELD'));
    });

    it('compares what the two share when the backup of the first does not hold it', async () => {
      const unseen = {
        ...backups,
        'set-1-s1': [1, 2].map((n) => ({ Id: contact(n).Id, Title: 'CTO' })),
      };

      expect(
        await restoredInParts(people, [{ slice: contacts }], readsOf(unseen, real).reads),
      ).toMatchObject({ otherwise: { objects: [{ count: 2, fields: ['PersonEmail'] }] } });
    });
  });
});

describe('saidOfMasking', () => {
  const otherwise = {
    total: 3,
    objects: [{ objectApiName: 'Contact', count: 3, fields: ['Email', 'Phone'] }],
  };
  const lifted = { of: 'set-1', inSlices: true, fields: [] };
  const counting = { ...lifted, fields: ['Contact.Email'] };

  it('says a masking lifted, and nothing while slices are still to be put back or when nothing is kept of it', () => {
    expect(saidOfMasking(lifted, { proven: true }, true)).toContain(
      'The masking of set set-1 is lifted',
    );
    expect(saidOfMasking({ ...lifted, of: 'run-1', inSlices: false }, undefined, true)).toContain(
      'The masking of run run-1 is lifted',
    );
    expect(saidOfMasking(undefined, undefined, true)).toBeUndefined();
    // Lifted before, and a record of it changed since: no claim is made of its values.
    expect(saidOfMasking(lifted, { proven: false, otherwise }, true)).toBeUndefined();
  });

  it('says what keeps it counting, and what puts the whole set back, on the command line and in the panel', () => {
    const cli = saidOfMasking(counting, { proven: false, otherwise }, true);
    expect(cli).toContain('3 record(s) of the slices put back before hold another value now');
    expect(cli).toContain('Contact 3 (Email, Phone)');
    expect(cli).toContain('--restore set-1 --rewrite-all');
    const page = saidOfMasking(counting, { proven: false, otherwise: undefined }, false);
    expect(page).toContain('could not all be read again');
    expect(page).toContain('Write every row of the backup back');
    expect(saidOfMasking(counting, undefined, true)).toContain(
      'still ask about it, for Contact.Email',
    );
  });

  it('names the records the org refused a value of in the slices put back before, and what says why', () => {
    const short = { ...counting, refused: ['Contact.Email'] };
    const refused = { 'Contact.Email': [contact(1).Id, contact(2).Id] };
    const cli = saidOfMasking(short, { proven: true, refused }, true);
    expect(cli).toContain('still counts, for Contact.Email of those records alone');
    expect(cli).toContain(
      'Of the slices put back before, the org does not hold every value kept: Contact.Email: ' +
        `${contact(1).Id}, ${contact(2).Id}. --restore set-1 tries them again, and gives the reason.`,
    );
    expect(saidOfMasking(short, { proven: true, refused }, false)).toContain(
      'A restore of the whole set tries them again',
    );
    // Beside what else keeps it counting, they are named too.
    const both = { ...short, fields: ['Contact.Email', 'Contact.Phone'] };
    for (const parts of [
      { proven: true as const, refused },
      { proven: false as const, otherwise, refused },
    ]) {
      expect(saidOfMasking(both, parts, true)).toContain(`kept: Contact.Email: ${contact(1).Id}`);
    }
    expect(refusedBefore({ proven: true, refused })).toEqual(['Contact.Email']);
    expect(refusedBefore({ proven: true })).toEqual([]);
    expect(refusedBefore(undefined)).toEqual([]);
  });

  it('says a masking counts for the values the org refused alone, and what lets the previews go on', () => {
    const short = { ...counting, refused: ['Contact.Email'] };
    expect(saidOfMasking(short, undefined, true)).toBe(
      'Every other value of this backup is back: the masking of set set-1 still counts, for ' +
        'Contact.Email of those records alone, and a rewind, an undo and a replay still ask ' +
        'about it. --accept-unmask lets a rewind, an undo or a replay go on.',
    );
    expect(saidOfMasking(short, { proven: true }, false)).toContain(
      'Ticking the box of its question lets',
    );
    expect(maskingAnswerOf(short, undefined)).toEqual({
      maskingLifted: false,
      maskingCounts: { fields: ['Contact.Email'], refused: ['Contact.Email'] },
    });
    // Beside what else keeps it counting, that is said, and what mends it.
    expect(saidOfMasking(short, { proven: false, otherwise }, true)).toContain('--rewrite-all');
    const both = {
      ...short,
      fields: ['Contact.Email', 'Contact.Phone'],
      leftOut: ['Contact.Phone'],
    };
    expect(saidOfMasking(both, undefined, true)).toContain(
      'The org lets no one write Contact.Phone now',
    );
  });

  const readMasked = {
    total: 2,
    objects: [{ objectApiName: 'Contact', count: 2, fields: ['Secret__c'] }],
  };

  it('asks for View Encrypted Data before the set is written back whole for a field read masked', () => {
    const cli = saidOfMasking(counting, { proven: false, otherwise: undefined, readMasked }, true);
    expect(cli).toContain(
      '2 record(s) of the slices put back before could not be read back, as the user SandForge ' +
        'connects as lacks View Encrypted Data: Contact 2 (Secret__c). Once that user has it, ' +
        '--restore set-1 --rewrite-all puts the whole set back.',
    );
    expect(cli).not.toContain('another value');
    // Beside records changed since: both are said, and one line mends both.
    const both = saidOfMasking(counting, { proven: false, otherwise, readMasked }, false);
    expect(both).toContain('hold another value now: Contact 3 (Email, Phone); 2 record(s)');
    expect(both).toContain('Once that user has it, a restore with Write every row');
  });

  it('says a masking counts on when what the restore wrote itself was not all read back, and what then proves it', () => {
    const run = { ...counting, of: 'run-1', inSlices: false };
    expect(saidOfMasking({ ...run, unproven: {} }, undefined, true)).toBe(
      'What it wrote could not all be read back, so the masking of run run-1 still counts, and ' +
        'a rewind, an undo and a replay still ask about it, for Contact.Email. Once the org can ' +
        'be read, --restore run-1 --rewrite-all puts it all back and reads it again.',
    );
    expect(saidOfMasking({ ...run, unproven: { readMasked } }, undefined, false)).toContain(
      'Once that user has View Encrypted Data, a restore with Write every row of the backup ' +
        'back ticked puts it all back and reads it again.',
    );
  });

  it('names the fields the org lets no one write now, apart, and what lets go of them, never a restore again', () => {
    const left = { ...counting, fields: ['Contact.Phone'], leftOut: ['Contact.Phone'] };
    const cli = saidOfMasking(left, undefined, true);
    expect(cli).toContain('The org lets no one write Contact.Phone now');
    expect(cli).toContain('--accept-unmask');
    expect(cli).not.toContain('--rewrite-all');
    const page = saidOfMasking(left, undefined, false);
    expect(page).toContain('Ticking the box of its question');
    expect(page).not.toContain('Write every row of the backup back');
    // Records changed since beside them: writing the set back whole mends those, and those alone.
    const both = saidOfMasking(left, { proven: false, otherwise }, true);
    expect(both).toContain('--restore set-1 --rewrite-all');
    expect(both).toContain('The org lets no one write Contact.Phone now');
  });
});

describe('maskingAnswerOf', () => {
  const counting = { of: 'set-1', inSlices: true, fields: ['Contact.Email', 'Contact.Phone'] };

  it('says a masking lifted, or what still counts and why, and nothing of one nothing is kept of', () => {
    expect(maskingAnswerOf(undefined, undefined)).toEqual({});
    expect(maskingAnswerOf({ ...counting, fields: [] }, { proven: true })).toEqual({
      maskingLifted: true,
    });
    expect(maskingAnswerOf(counting, { proven: false, otherwise: undefined })).toEqual({
      maskingLifted: false,
      maskingCounts: { fields: counting.fields, slicesBefore: true },
    });
    expect(maskingAnswerOf({ ...counting, leftOut: ['Contact.Phone'] }, undefined)).toEqual({
      maskingLifted: false,
      maskingCounts: { fields: counting.fields, leftOut: ['Contact.Phone'] },
    });
    const readMasked = {
      total: 2,
      objects: [{ objectApiName: 'Contact', count: 2, fields: ['Phone'] }],
    };
    const named = { fields: counting.fields, readMasked: ['Contact.Phone'] };
    expect(
      maskingAnswerOf(counting, { proven: false, otherwise: undefined, readMasked }).maskingCounts,
    ).toEqual({ ...named, slicesBefore: true });
    expect(
      maskingAnswerOf({ ...counting, unproven: { readMasked } }, undefined).maskingCounts,
    ).toEqual({ ...named, unproven: true });
    expect(maskingAnswerOf({ ...counting, unproven: {} }, undefined).maskingCounts).toEqual({
      fields: counting.fields,
      unproven: true,
    });
  });
});
