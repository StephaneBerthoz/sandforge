import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { BackupRecordStore, nodeBackupFiles } from '../dataops/BackupRecordStore.js';
import type { DataChangeMark } from './dataChangeMarks.js';
import { rewindDirOf, type CheckpointFolder } from './OrgCheckpointStore.js';
import {
  changedSinceRewind,
  undoMaskedParts,
  undoPredatesRefusal,
  type UndoWrites,
} from './undoPredates.js';

/*
 * What an undo would bring back of what DataOps masked or erased since its
 * rewind, from the plans it reads and the values the rewind kept.
 */

const BEGAN = '2026-11-20T10:00:00.000Z';
const REWIND = 'rw-20261120-100000-a1b2';
const BACKUP = 'before-1';
const at = (hour: number): string => `2026-11-20T${String(hour).padStart(2, '0')}:00:00.000Z`;
const contact = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folderOf(): CheckpointFolder {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-undo-predates-'));
  dirs.push(dir);
  return {
    dir,
    checkpointId: 'ck-20261119-100000',
    organizationId: '00D000000000001AAA',
    rewindsDir: join(dir, 'rewinds'),
  } as CheckpointFolder;
}

/** Keep what the rewind wrote over, as its journal does. */
async function wroteOver(
  folder: CheckpointFolder,
  objectApiName: string,
  records: Array<Record<string, unknown>>,
): Promise<void> {
  const dir = rewindDirOf(folder, REWIND);
  mkdirSync(join(dir, 'backups'), { recursive: true });
  await new BackupRecordStore(nodeBackupFiles(dir)).append(BACKUP, objectApiName, records);
}

/** An undo's plans, as far as they are read: counts per object, and the records given back. */
function plansOf(
  counts: {
    bringBack?: Record<string, number>;
    comesWithParent?: Record<string, number>;
    giveBack?: Record<string, number>;
  },
  givenBack: readonly string[] = [],
  comesUnnamed: Partial<UndoWrites['comesUnnamed']> = {},
): UndoWrites {
  const spool = (of: Record<string, number> = {}): unknown => ({
    objects: Object.entries(of).map(([objectApiName, count]) => ({ objectApiName, count })),
  });
  return {
    beganAt: BEGAN,
    bringBack: spool(counts.bringBack),
    comesWithParent: spool(counts.comesWithParent),
    giveBack: spool(counts.giveBack),
    giveBackKeys: { has: (id: string) => givenBack.includes(id) },
    backup: BACKUP,
    comesUnnamed: { outside: [], unseen: [], unsaid: false, ...comesUnnamed },
  } as unknown as UndoWrites;
}

/** The checkpoint's objects. */
const HELD = ['Account', 'Case', 'Contact', 'OpportunityLineItem'].map((objectApiName) => ({
  objectApiName,
  fields: ['Id'],
}));

const masked = (hour: number, ...fields: string[]): DataChangeMark => ({
  kind: 'masked',
  at: at(hour),
  fields,
});

describe('changedSinceRewind', () => {
  it('counts every masked field of an object it brings records of back, with or without their parent', async () => {
    const plans = plansOf({ bringBack: { Account: 1, Case: 0 }, comesWithParent: { Contact: 2 } });

    await expect(
      changedSinceRewind(folderOf(), REWIND, plans, HELD, [
        masked(11, 'contact.Email', 'Case.Subject'),
        masked(12, 'Account.Phone', 'Lead.Email'),
      ]),
    ).resolves.toEqual({
      maskedSince: { fields: ['Account.Phone', 'contact.Email'], at: at(12) },
    });
  });

  it('counts, of the records it gives their values back, the fields the rewind wrote over alone', async () => {
    const folder = folderOf();
    await wroteOver(folder, 'Contact', [
      { Id: contact(1), Title: 'Buyer' },
      // Taken back by an undo before this one: nothing of it is written again.
      { Id: contact(2), Phone: '+33 1 00 00 00 00' },
    ]);
    const plans = plansOf({ giveBack: { Contact: 1 } }, [contact(1)]);

    await expect(
      changedSinceRewind(folder, REWIND, plans, HELD, [
        masked(11, 'Contact.Title'),
        masked(12, 'Contact.Phone', 'Contact.Email'),
      ]),
    ).resolves.toEqual({ maskedSince: { fields: ['Contact.Title'], at: at(11) } });
  });

  it('counts a masking of a product’s unit price for the total price the rewind wrote over', async () => {
    const folder = folderOf();
    const product = '00k000000000001AAA';
    await wroteOver(folder, 'OpportunityLineItem', [{ Id: product, TotalPrice: 200 }]);
    const plans = plansOf({ giveBack: { OpportunityLineItem: 1 } }, [product]);

    await expect(
      changedSinceRewind(folder, REWIND, plans, HELD, [
        masked(11, 'OpportunityLineItem.UnitPrice'),
      ]),
    ).resolves.toMatchObject({ maskedSince: { fields: ['OpportunityLineItem.UnitPrice'] } });
  });

  it('counts an erasure whatever its objects, and neither for an undo that brings nothing back', async () => {
    const erased: DataChangeMark = { kind: 'erased', at: at(11), objects: ['Lead', 'Contact'] };

    await expect(
      changedSinceRewind(folderOf(), REWIND, plansOf({ bringBack: { Case: 1 } }), HELD, [erased]),
    ).resolves.toEqual({ erasedSince: { objects: ['Contact', 'Lead'], at: at(11) } });
    await expect(
      changedSinceRewind(folderOf(), REWIND, plansOf({}), HELD, [
        erased,
        masked(11, 'Case.Subject'),
      ]),
    ).resolves.toEqual({});
  });

  it('judges each masking by its own date and its own objects: one of accounts since says nothing of contacts masked before', async () => {
    const marks = [masked(9, 'Contact.Email'), masked(12, 'Account.Phone')];

    // The rewind wrote contacts alone, masked before it: nothing real comes back.
    await expect(
      changedSinceRewind(folderOf(), REWIND, plansOf({ bringBack: { Contact: 1 } }), HELD, marks),
    ).resolves.toEqual({});
    await expect(
      changedSinceRewind(
        folderOf(),
        REWIND,
        plansOf({ bringBack: { Account: 1, Contact: 1 } }),
        HELD,
        marks,
      ),
    ).resolves.toEqual({ maskedSince: { fields: ['Account.Phone'], at: at(12) } });
  });

  it('counts a field of an object the journal says went along outside the checkpoint, and says it may of what it could not name', async () => {
    const marks = [
      masked(11, 'Asset.SerialNumber', 'Quote.Email'),
      masked(12, 'Contact.Email'),
      masked(13, 'Task.Description', 'Case.Subject'),
    ];
    const back = { bringBack: { Account: 1 } };
    const since = (unnamed: Partial<UndoWrites['comesUnnamed']>) =>
      changedSinceRewind(folderOf(), REWIND, plansOf(back, [], unnamed), HELD, marks);

    // Nothing hung from what the rewind deleted: nothing of it comes back.
    await expect(since({})).resolves.toEqual({});
    // Assets did, and something may hang from them; the checkpoint's own objects are named by Id.
    await expect(since({ outside: ['Asset'] })).resolves.toEqual({
      maskedSince: {
        fields: ['Asset.SerialNumber', 'Quote.Email', 'Task.Description'],
        mayComeBack: ['Quote.Email', 'Task.Description'],
        maskedAt: {
          'Asset.SerialNumber': at(11),
          'Quote.Email': at(11),
          'Task.Description': at(13),
        },
        at: at(13),
      },
    });
    // Out of the user's sight, cases may have gone too, though the checkpoint holds some.
    await expect(since({ unseen: ['Case'] })).resolves.toMatchObject({
      maskedSince: {
        mayComeBack: ['Asset.SerialNumber', 'Case.Subject', 'Quote.Email', 'Task.Description'],
      },
    });
    // Written before the journal said so.
    const unsaid = ['Asset.SerialNumber', 'Quote.Email', 'Task.Description'];
    await expect(since({ unsaid: true })).resolves.toMatchObject({
      maskedSince: { fields: unsaid, mayComeBack: unsaid },
    });
  });

  it('counts nothing that ended before the rewind began', async () => {
    await expect(
      changedSinceRewind(folderOf(), REWIND, plansOf({ bringBack: { Contact: 1 } }), HELD, [
        masked(10, 'Contact.Email'),
        { kind: 'erased', at: at(9), objects: ['Contact'] },
      ]),
    ).resolves.toEqual({});
  });
});

describe('undoPredatesRefusal', () => {
  const since = {
    maskedSince: { fields: ['Contact.Email'], at: at(11) },
    erasedSince: { objects: ['Lead'], at: at(12) },
  };

  it('says apart what it would bring back and what it may, each with when it was masked', () => {
    const maskedSince = {
      fields: ['Asset.SerialNumber', 'Task.Description'],
      mayComeBack: ['Task.Description'],
      maskedAt: { 'Asset.SerialNumber': at(11), 'Task.Description': at(13) },
      at: at(13),
    };
    expect(undoMaskedParts(maskedSince)).toEqual([
      { fields: ['Asset.SerialNumber'], at: at(11), may: false },
      { fields: ['Task.Description'], at: at(13), may: true },
    ]);
    expect(undoMaskedParts(since.maskedSince)).toEqual([{ ...since.maskedSince, may: false }]);
    expect(undoMaskedParts(undefined)).toEqual([]);
    expect(undoPredatesRefusal('DEV-ED', { maskedSince }, {}, 'Nothing done.')?.message).toBe(
      'DataOps masked Asset.SerialNumber in DEV-ED on 2026-11-20 11:00 UTC, after this rewind: ' +
        'its undo would bring back values from before the masking. DataOps masked ' +
        'Task.Description in DEV-ED on 2026-11-20 13:00 UTC, after this rewind: its undo may ' +
        'bring back values from before the masking, on records outside the checkpoint deleted ' +
        'with those the rewind deleted. Undo refused; accept it in the Undo box of the ' +
        'Checkpoint panel, or give --accept-unmask to sandforge checkpoint undo, to undo the ' +
        'rewind all the same. Nothing done.',
    );
  });

  it('names only what was not accepted, and is none once all of it was', () => {
    const left = undoPredatesRefusal('DEV-ED', since, { acceptUnmask: true }, 'Nothing done.');
    expect(left?.code).toBe('REWIND_PREDATES_ERASURE');
    expect(left?.message).not.toContain('Contact.Email');
    expect(left?.message).toContain('give --accept-erased to sandforge checkpoint undo');
    expect(
      undoPredatesRefusal(
        'DEV-ED',
        since,
        { acceptUnmask: true, acceptErased: true },
        'Nothing done.',
      ),
    ).toBeUndefined();
    expect(undoPredatesRefusal('DEV-ED', {}, {}, 'Nothing done.')).toBeUndefined();
  });

  it('says beside its sentence, by a code and names, what a page words in its own language', () => {
    const maskedSince = {
      fields: ['Asset.SerialNumber', 'Task.Description'],
      mayComeBack: ['Task.Description'],
      maskedAt: { 'Asset.SerialNumber': at(11), 'Task.Description': at(13) },
      at: at(13),
    };
    const { erasedSince } = since;
    expect(undoPredatesRefusal('DEV-ED', { maskedSince, erasedSince }, {}, '')?.reasons).toEqual([
      { code: 'maskedSince', names: ['Asset.SerialNumber'], at: at(11) },
      { code: 'maskedOutside', names: ['Task.Description'], at: at(13) },
      { code: 'erasedSince', names: ['Lead'], at: at(12) },
    ]);
  });

  it('says that what is new came after the list accepted, naming it alone, and sends nobody to a box they ticked', () => {
    const accepted = {
      acceptUnmask: true,
      maskedShownAt: at(10),
      acceptErased: true,
      erasedShownAt: at(12),
    };
    const refusal = undoPredatesRefusal(
      'DEV-ED',
      { ...since, maskedSince: { fields: ['Contact.Email', 'Contact.Phone'], at: at(11) } },
      accepted,
      'Nothing done.',
      { maskedSince: { fields: ['Contact.Phone'], at: at(11) } },
    );
    expect(refusal).toEqual({
      code: 'REWIND_PREDATES_ERASURE',
      message:
        'DataOps masked Contact.Phone in DEV-ED on 2026-11-20 11:00 UTC, after the list you ' +
        'accepted was read: the undo would bring back values from before the masking. Undo ' +
        'refused; ask for it again, then accept what the new list says. Nothing done.',
      reasons: [{ code: 'maskedSince', names: ['Contact.Phone'], at: at(11), afterList: true }],
    });
  });
});
