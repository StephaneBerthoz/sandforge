import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrgCheckpoint } from '@sandforge/shared';
import { sayUnreadThrough } from '../../core/storage/unreadKept.js';
import { organizationKey } from './OrgCheckpointStore.js';
import {
  DATA_CHANGES_FILE,
  changedSince,
  dataChangesFileOf,
  dataChangesOf,
  dataChangesOfOrg,
  erasedSinceRefusal,
  markDataChange,
  maskedAsideOf,
  markRewindBegun,
  markUndoBegun,
  maskedSinceSaid,
  maskingEndOf,
  withMaskedAside,
  type DataChangeMark,
} from './dataChangeMarks.js';

const ORG = '00D000000000001AAA';
/** The folder its checkpoints and its changes are filed under. */
const KEY = organizationKey(ORG);
const TAKEN_FROM = '2026-11-20T10:00:00.000Z';

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-marks-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  sayUnreadThrough();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const checkpoint: Pick<OrgCheckpoint, 'readFrom' | 'objects' | 'ignoredFields'> = {
  readFrom: TAKEN_FROM,
  ignoredFields: ['Contact.Description'],
  objects: [
    {
      objectApiName: 'Contact',
      fields: ['Id', 'LastName', 'Email', 'Phone', 'Description', 'LastModifiedDate'],
    },
    { objectApiName: 'Account', fields: ['Id', 'Name', 'Phone'] },
  ] as unknown as OrgCheckpoint['objects'],
};

const masked = (at: string, fields: string[]): DataChangeMark => ({ kind: 'masked', at, fields });

describe('markDataChange', () => {
  it('appends one line of names and a date to the org folder of the store, readable by its owner alone', async () => {
    const root = tempDir();
    await markDataChange(
      ORG,
      { kind: 'masked', fields: ['Contact.Email', 'Contact.Phone', 'Contact.Email'] },
      { root, now: new Date('2026-11-21T08:00:00.000Z') },
    );
    await markDataChange(
      ORG,
      { kind: 'erased', objects: ['Contact', 'Lead'] },
      { root, now: new Date('2026-11-22T08:00:00.000Z') },
    );

    const file = dataChangesFileOf(root, ORG);
    expect(file).toBe(join(root, KEY, DATA_CHANGES_FILE));
    expect(
      readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual([
      {
        kind: 'masked',
        at: '2026-11-21T08:00:00.000Z',
        fields: ['Contact.Email', 'Contact.Phone'],
      },
      { kind: 'erased', at: '2026-11-22T08:00:00.000Z', objects: ['Contact', 'Lead'] },
    ]);
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(join(root, KEY)).mode & 0o777).toBe(0o700);
    }
  });

  it('files the 15-character form of an org under its 18-character folder, as its checkpoints are', async () => {
    const root = tempDir();
    await markDataChange(ORG.slice(0, 15), { kind: 'erased', objects: ['Contact'] }, { root });

    expect(readFileSync(join(root, KEY, DATA_CHANGES_FILE), 'utf8')).toContain('"erased"');
  });

  it('keeps nothing of a change that names no field nor object it can keep, never a value', async () => {
    const root = tempDir();
    await markDataChange(ORG, { kind: 'masked', fields: ['not a field', 'Contact.'] }, { root });

    await expect(
      dataChangesOf({ dir: join(root, KEY, 'ck-x'), organizationId: KEY }, root),
    ).resolves.toEqual([]);
  });
});

describe('dataChangesOf', () => {
  it('reads the store the checkpoint is kept in and the default store, each file once, and leaves out a line that does not parse', async () => {
    const named = tempDir();
    const fallback = tempDir();
    await markDataChange(ORG, { kind: 'masked', fields: ['Contact.Email'] }, { root: fallback });
    writeFileSync(
      join(fallback, KEY, DATA_CHANGES_FILE),
      `${readFileSync(join(fallback, KEY, DATA_CHANGES_FILE), 'utf8')}{"kind":"masked","at":"x"}\nnot json\n`,
    );
    await markDataChange(ORG, { kind: 'erased', objects: ['Lead'] }, { root: named });

    const read = await dataChangesOf(
      { dir: join(named, KEY, 'ck-1'), organizationId: KEY },
      fallback,
    );
    expect(read.map((mark) => mark.kind).sort()).toEqual(['erased', 'masked']);

    const same = await dataChangesOf({ dir: join(named, KEY, 'ck-1'), organizationId: KEY }, named);
    expect(same).toHaveLength(1);
  });

  it('says a line that was cut short in the log, naming the file and nothing it held, and reads the one written after it on the same row', async () => {
    const warn = vi.fn();
    sayUnreadThrough(warn);
    const root = tempDir();
    const folder = { dir: join(root, KEY, 'ck-1'), organizationId: KEY };
    const file = join(root, KEY, DATA_CHANGES_FILE);
    const now = new Date('2026-11-21T08:00:00.000Z');
    await markDataChange(ORG, { kind: 'masked', fields: ['Contact.Email'] }, { root, now });
    expect(await dataChangesOf(folder, root)).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();

    // The machine went down as the line was written: no end, and no new line.
    writeFileSync(file, readFileSync(file, 'utf8').slice(0, -20));
    await markDataChange(ORG, { kind: 'masked', fields: ['Lead.Phone'] }, { root, now });

    await expect(dataChangesOf(folder, root)).resolves.toEqual([
      masked(now.toISOString(), ['Lead.Phone']),
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    const said = String(warn.mock.calls[0]?.[0]);
    expect(said).toContain(`1 line of ${file} could not be read`);
    expect(said).not.toContain('Contact');
  });

  it('says a whole line it cannot read as it says one cut short: a masking kept there is not counted', async () => {
    const warn = vi.fn();
    sayUnreadThrough(warn);
    const root = tempDir();
    const folder = { dir: join(root, KEY, 'ck-1'), organizationId: KEY };
    const file = join(root, KEY, DATA_CHANGES_FILE);
    const now = new Date('2026-11-21T08:00:00.000Z');
    await markDataChange(ORG, { kind: 'masked', fields: ['Contact.Email'] }, { root, now });
    const kept = readFileSync(file, 'utf8');
    writeFileSync(file, `${kept.replace('"masked"', '"masked-otherwise"')}${kept}`);

    expect(await dataChangesOf(folder, root)).toHaveLength(1);
    expect(warn.mock.calls.flat()).toEqual([
      expect.stringContaining(`1 line of ${file} could not be read: a masking or an erasure`),
    ]);
  });

  it('reads a masking killed on its way, and none once the org refused all it sent', async () => {
    const root = tempDir();
    const folder = { dir: join(root, KEY, 'ck-1'), organizationId: KEY };
    const now = new Date('2026-11-21T08:00:00.000Z');
    await markDataChange(
      ORG,
      { kind: 'masking', fields: ['Contact.Email', 'not a field'], run: 'run-1' },
      { root, now },
    );

    await expect(dataChangesOf(folder, root)).resolves.toEqual([
      {
        ...masked('2026-11-21T08:00:00.000Z', ['Contact.Email']),
        began: '2026-11-21T08:00:00.000Z',
        unfinished: true,
      },
    ]);

    await markDataChange(ORG, { kind: 'unmasked', run: 'run-1' }, { root });

    await expect(dataChangesOf(folder, root)).resolves.toEqual([]);
    await expect(dataChangesOfOrg(ORG, root)).resolves.toEqual([]);
  });

  it('reads a masking given back by its own restore, then brought back by a backup kept while it held', async () => {
    const root = tempDir();
    const folder = { dir: join(root, KEY, 'ck-1'), organizationId: KEY };
    const day = (n: number): Date => new Date(Date.UTC(2026, 10, n));
    const masking = { fields: ['Contact.Email'], run: 'run-1', rows: { Contact: '3-a1' } };
    await markDataChange(ORG, { kind: 'masked', ...masking }, { root, now: day(1) });
    await markDataChange(ORG, { kind: 'restored', ...masking }, { root, now: day(3) });
    await expect(dataChangesOf(folder, root)).resolves.toEqual([]);

    const fields = ['Contact.Email', 'not a field'];
    await markDataChange(
      ORG,
      { kind: 'restoring', from: day(2).toISOString(), fields },
      { root, now: day(4) },
    );

    // Dated from when it came back, with the time it had held before.
    await expect(dataChangesOf(folder, root)).resolves.toEqual([
      {
        ...masked(day(4).toISOString(), ['Contact.Email']),
        began: day(4).toISOString(),
        heldBefore: [{ from: day(1).toISOString(), to: day(3).toISOString() }],
      },
    ]);
  });

  describe('of values a rewind, or its undo, puts back in an org a masking was given back of', () => {
    const day = (n: number): Date => new Date(Date.UTC(2026, 10, n));
    /** One masking of `fields` between the 1st and the 3rd, in a store of its own. */
    async function givenBack(fields: string[]): Promise<{ root: string; folder: Folder }> {
      const root = tempDir();
      const masking = { fields, run: 'run-1', rows: { Contact: '3-a1', Account: '3-a1' } };
      await markDataChange(ORG, { kind: 'masked', ...masking }, { root, now: day(1) });
      await markDataChange(ORG, { kind: 'restored', ...masking }, { root, now: day(3) });
      return { root, folder: { dir: join(root, KEY, 'ck-1'), organizationId: KEY } };
    }
    type Folder = { dir: string; organizationId: string };
    /** The checkpoint above, read as the masking held, of `objects` with these fields. */
    const readMasked = (
      objects: Record<string, string[]>,
    ): Pick<OrgCheckpoint, 'readFrom' | 'takenAt' | 'objects'> => ({
      readFrom: day(2).toISOString(),
      takenAt: day(2).toISOString(),
      objects: Object.entries(objects).map(([objectApiName, fields]) => ({
        objectApiName,
        fields,
      })) as unknown as OrgCheckpoint['objects'],
    });

    it('names the rewind that brought the masking back', async () => {
      const { root, folder } = await givenBack(['Contact.Email']);

      const held = readMasked({ Contact: ['Id', 'Email'] });
      await markRewindBegun(folder, 'rw-1', held, { now: day(4), defaultRoot: root });

      await expect(dataChangesOf(folder, root)).resolves.toMatchObject([
        { at: day(4).toISOString(), fields: ['Contact.Email'], broughtBackBy: 'rw-1' },
      ]);
    });

    it('counts it again for an undo that gives back what the org held as the rewind ran', async () => {
      const { root, folder } = await givenBack(['Contact.Email', 'Account.Phone']);

      const { objects } = readMasked({ Contact: ['Id', 'Email'], Account: ['Id', 'Phone'] });
      const [from, to] = [day(2).toISOString(), day(2).toISOString()];
      const undo = { undoes: 'rw-1', from, to, objects: ['Contact'] };
      await markUndoBegun(folder, undo, objects, { now: day(4), defaultRoot: root });

      await expect(dataChangesOf(folder, root)).resolves.toMatchObject([
        { at: day(4).toISOString(), fields: ['Contact.Email'] },
      ]);
    });

    it('takes a contact with its account in an org with person accounts, and there alone', async () => {
      for (const [flag, fields] of [
        [['IsPersonAccount'], ['Account.PersonEmail']],
        [[], []],
      ]) {
        const { root, folder } = await givenBack(['Account.PersonEmail']);
        const held = readMasked({
          Contact: ['Id', 'Email', ...(flag ?? [])],
          Account: ['Id', 'Name'],
        });
        const limitedTo = new Set(['Contact']);
        await markRewindBegun(folder, 'rw-1', held, { limitedTo, now: day(4), defaultRoot: root });

        const marks = await dataChangesOf(folder, root);
        expect(marks.flatMap((mark) => (mark.kind === 'masked' ? mark.fields : []))).toEqual(
          fields,
        );
      }
    });
  });

  it('keeps nothing of values put back in an org no masking was kept of', async () => {
    const root = tempDir();
    const fields = ['Contact.Email'];
    await markDataChange(
      ORG,
      { kind: 'restoring', from: '2026-11-21T08:00:00.000Z', fields },
      { root },
    );
    await markDataChange(ORG, { kind: 'restored', run: 'run-1', fields }, { root });

    expect(existsSync(join(root, KEY))).toBe(false);
  });

  it('reads no change of an org nothing was kept for', async () => {
    const root = tempDir();
    await expect(
      dataChangesOf({ dir: join(root, KEY, 'ck-1'), organizationId: KEY }, root),
    ).resolves.toEqual([]);
  });
});

describe('changedSince', () => {
  it('names the compared fields of the checkpoint a masking that ended after the take began wrote over, as the checkpoint names them', () => {
    const since = changedSince(
      [
        masked('2026-11-19T10:00:00.000Z', ['Contact.LastName']),
        masked('2026-11-20T10:00:01.000Z', ['contact.email', 'Lead.Email', 'Contact.Description']),
        masked('2026-11-21T10:00:00.000Z', ['Account.Phone', 'Contact.LastModifiedDate']),
      ],
      checkpoint,
    );

    // LastName was masked before the take began: the checkpoint holds it
    // masked. Lead is not held, and a stamp is never compared. Description,
    // which its owner stopped comparing, is named apart.
    expect(since.maskedSince).toEqual({
      fields: ['Account.Phone', 'Contact.Email'],
      notCompared: ['Contact.Description'],
      at: '2026-11-21T10:00:00.000Z',
      maskedAt: {
        'Account.Phone': '2026-11-21T10:00:00.000Z',
        'Contact.Email': '2026-11-20T10:00:01.000Z',
        'Contact.Description': '2026-11-20T10:00:01.000Z',
      },
    });
    expect(since.erasedSince).toBeUndefined();
  });

  it('says a field its owner stopped comparing masked, alone as beside others, and leaves in the recycle bin what holds it from before', () => {
    const { maskedSince } = changedSince(
      [masked('2026-11-21T10:00:00.000Z', ['contact.description'])],
      checkpoint,
    );

    expect(maskedSince).toEqual({
      fields: [],
      notCompared: ['Contact.Description'],
      at: '2026-11-21T10:00:00.000Z',
      maskedAt: { 'Contact.Description': '2026-11-21T10:00:00.000Z' },
    });
    expect(maskedAsideOf(maskedSince, false)).toMatchObject({
      objects: ['Contact'],
      fields: ['Contact.Description'],
      endedAt: '2026-11-21T10:00:00.000Z',
    });
    expect(maskedAsideOf(maskedSince, true)).toBeUndefined();
    expect(withMaskedAside(checkpoint, maskedSince, false).ignoredFields).toEqual([
      'Contact.Description',
    ]);
  });

  it('names the unit price of an opportunity product whose total price was masked, the org having worked it out again', () => {
    const lines = {
      ...checkpoint,
      objects: [
        { objectApiName: 'OpportunityLineItem', fields: ['Id', 'UnitPrice', 'TotalPrice'] },
      ] as unknown as OrgCheckpoint['objects'],
    };
    const since = changedSince(
      [masked('2026-11-21T10:00:00.000Z', ['OpportunityLineItem.TotalPrice'])],
      lines,
    );

    expect(since.maskedSince?.fields).toEqual(['OpportunityLineItem.UnitPrice']);
  });

  it.each(['UnitPrice', 'TotalPrice'])(
    'names apart the total price a product is made again with once its owner stopped comparing the unit one, %s masked, and sets it aside with the rest',
    (field) => {
      const lines = {
        ...checkpoint,
        ignoredFields: ['OpportunityLineItem.UnitPrice'],
        objects: [
          { objectApiName: 'OpportunityLineItem', fields: ['Id', 'UnitPrice', 'TotalPrice'] },
        ] as unknown as OrgCheckpoint['objects'],
      };
      const { maskedSince } = changedSince(
        [masked('2026-11-21T10:00:00.000Z', [`OpportunityLineItem.${field}`])],
        lines,
      );

      // Neither compared nor given back to a product still in the org: named
      // among those that are, the rewind said the org was unmasked.
      expect(maskedSince).toEqual({
        fields: [],
        madeAgain: ['OpportunityLineItem.TotalPrice'],
        at: '2026-11-21T10:00:00.000Z',
        maskedAt: { 'OpportunityLineItem.TotalPrice': '2026-11-21T10:00:00.000Z' },
      });
      expect(withMaskedAside(lines, maskedSince, false).ignoredFields).toEqual([
        'OpportunityLineItem.UnitPrice',
        'OpportunityLineItem.TotalPrice',
      ]);
      expect(maskedAsideOf(maskedSince, false)).toMatchObject({
        objects: ['OpportunityLineItem'],
        fields: ['OpportunityLineItem.TotalPrice'],
      });
    },
  );

  it.each([
    ['first', ['2026-11-21T10:00:00.000Z', '2026-11-21T10:20:00.000Z']],
    ['last', ['2026-11-21T10:20:00.000Z', '2026-11-21T10:00:00.000Z']],
  ])(
    'dates each object by the last masking of its own fields, the contacts masked %s',
    (_when, [contacts, accounts]) => {
      const { maskedSince } = changedSince(
        [
          // An earlier one, which the last of the object stands for.
          masked('2026-11-20T11:00:00.000Z', ['Contact.Email', 'Account.Phone']),
          masked(contacts, ['Contact.Description']),
          masked(accounts, ['Account.Phone']),
        ],
        checkpoint,
      );
      const aside = maskedAsideOf(maskedSince, false);

      expect(maskingEndOf(aside, 'contact')).toBe(contacts);
      expect(maskingEndOf(aside, 'Account')).toBe(accounts);
      expect(maskingEndOf(aside, 'Lead')).toBeUndefined();
      expect(maskingEndOf(undefined, 'Contact')).toBeUndefined();
      // The date of them all stays the last one.
      expect(maskedSince?.at).toBe('2026-11-21T10:20:00.000Z');
      expect(maskedSince?.maskedAt).toEqual({
        'Contact.Email': '2026-11-20T11:00:00.000Z',
        'Contact.Description': contacts,
        'Account.Phone': accounts,
      });
    },
  );

  it('dates an object by the last masking of all where it has no date of its own', () => {
    const aside = { objects: ['Contact'], fields: ['Contact.Email'], endedAt: TAKEN_FROM };
    expect(maskingEndOf(aside, 'Contact')).toBe(TAKEN_FROM);
  });

  it('counts no masking brought back since for what was read whole while it had held, and counts it for what was read before, or as it went', () => {
    const again: DataChangeMark = {
      kind: 'masked',
      at: '2026-11-25T08:00:00.000Z',
      fields: ['Contact.Email'],
      heldBefore: [{ from: '2026-11-20T09:00:00.000Z', to: '2026-11-22T08:00:00.000Z' }],
    };
    const fieldsFor = (readFrom: string, takenAt: string): string[] | undefined =>
      changedSince([again], { ...checkpoint, readFrom, takenAt }).maskedSince?.fields;

    expect(fieldsFor(TAKEN_FROM, '2026-11-20T10:05:00.000Z')).toBeUndefined();
    expect(fieldsFor('2026-11-20T08:00:00.000Z', '2026-11-20T08:05:00.000Z')).toEqual([
      'Contact.Email',
    ]);
    // Read as the restore gave the values back: some of them masked, some not.
    expect(fieldsFor('2026-11-22T07:55:00.000Z', '2026-11-22T08:05:00.000Z')).toEqual([
      'Contact.Email',
    ]);
  });

  it('counts a masking that ended while the take read, which may have changed rows it read before', () => {
    const since = changedSince([masked(TAKEN_FROM, ['Contact.Email'])], checkpoint);
    expect(since.maskedSince).toBeUndefined();

    const during = changedSince(
      [masked('2026-11-20T10:00:00.500Z', ['Contact.Email'])],
      checkpoint,
    );
    expect(during.maskedSince?.fields).toEqual(['Contact.Email']);
  });

  it('names every object an erasure after the take wrote to, whatever the checkpoint holds, with the last one', () => {
    const since = changedSince(
      [
        { kind: 'erased', at: '2026-11-10T00:00:00.000Z', objects: ['Case'] },
        { kind: 'erased', at: '2026-11-22T00:00:00.000Z', objects: ['Lead'] },
        { kind: 'erased', at: '2026-11-21T00:00:00.000Z', objects: ['Contact', 'Lead'] },
      ],
      checkpoint,
    );

    expect(since).toEqual({
      erasedSince: { objects: ['Contact', 'Lead'], at: '2026-11-22T00:00:00.000Z' },
    });
  });
});

describe('withMaskedAside', () => {
  const maskedSince = {
    fields: ['Contact.Email', 'Contact.Description'],
    at: '2026-11-21T00:00:00.000Z',
  };

  it('sets the fields masked since aside with those its owner chose, each once', () => {
    expect(withMaskedAside(checkpoint, maskedSince, false).ignoredFields).toEqual([
      'Contact.Description',
      'Contact.Email',
    ]);
    // The checkpoint itself is left as it was.
    expect(checkpoint.ignoredFields).toEqual(['Contact.Description']);
  });

  it('gives them back when asked, and says so', () => {
    expect(withMaskedAside(checkpoint, maskedSince, true)).toBe(checkpoint);
    expect(maskedSinceSaid(maskedSince, true)).toEqual({ ...maskedSince, givenBack: true });
    expect(maskedSinceSaid(maskedSince, false)).toBe(maskedSince);
    expect(maskedSinceSaid(undefined, true)).toBeUndefined();
  });
});

describe('erasedSinceRefusal', () => {
  it('refuses under its code, naming the objects, when it ended and every way to accept it', () => {
    const refusal = erasedSinceRefusal(
      'DEV-ED',
      { objects: ['Contact', 'Lead'], at: '2026-11-22T08:15:42.000Z' },
      'No record would be read or written.',
    );

    expect(refusal.code).toBe('REWIND_PREDATES_ERASURE');
    expect(refusal.message).toContain('from DEV-ED (Contact, Lead) on 2026-11-22 08:15 UTC');
    // The mark names the objects written, not what the org deleted in cascade with them, so the
    // checkpoint may or may not hold the person: the refusal says it may.
    expect(refusal.message).toContain('it may still hold them, and a rewind would bring them back');
    expect(refusal.message).toContain('--accept-erased');
    expect(refusal.message).toContain('Checkpoint panel');
    expect(refusal.message).toMatch(/No record would be read or written\.$/);
    expect(refusal.reasons).toEqual([
      { code: 'erasedSince', names: ['Contact', 'Lead'], at: '2026-11-22T08:15:42.000Z' },
    ]);
  });
});
