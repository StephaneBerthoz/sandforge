import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { keepDataChange, type DataChangeOrg } from '../../dataops/dataChangesKept.js';
import { markDataChange, type DataChange } from '../dataChangeMarks.js';
import { organizationKey } from '../OrgCheckpointStore.js';
import {
  replayChangedSince,
  replaySinceAudit,
  type ReplayPredatesInput,
} from './replayPredates.js';

/*
 * What a replay would set up again of what DataOps masked or erased in the
 * checkpoint's org since, from the marks kept in a folder of the test's own
 * and the records its conversion holds.
 */

const SOURCE = '00D000000000001AAA';
const TARGET = '00D000000000002AAA';
const READ_FROM = '2026-11-20T10:00:00.000Z';
const at = (hour: number): Date => new Date(Date.UTC(2026, 10, 20, hour));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function storeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-replay-predates-'));
  dirs.push(dir);
  return dir;
}

const field = (name: string, type = 'string') => ({ name, type, createable: true });

/** The replay of an account and its contact, as its conversion leaves them. */
function replayOf(
  root: string,
  over: {
    objects?: Record<string, Array<Record<string, unknown>>>;
    masked?: string[];
    accepted?: ReplayPredatesInput['accepted'];
    mask?: boolean;
    target?: Partial<ReplayPredatesInput['target']>;
    persons?: true;
  } = {},
): ReplayPredatesInput {
  const objects = over.objects ?? {
    Account: [{ Name: 'SFENV 1' }],
    Contact: [{ LastName: 'Doe', Email: 'jane@example.com', Title: null }],
  };
  return {
    folder: {
      dir: join(root, organizationKey(SOURCE), 'ck-20261120-100000-a1b2'),
      organizationId: organizationKey(SOURCE),
    },
    checkpoint: {
      name: 'Before demo',
      readFrom: READ_FROM,
      org: {
        organizationId: SOURCE,
        alias: 'DEV-ED',
        username: 'dev@example.com.dev1',
        tier: 'sandbox',
      },
      objects: ['Account', 'Contact'].map((objectApiName) => ({
        objectApiName,
        fields: ['Id', ...(over.persons ? ['IsPersonAccount'] : [])],
      })),
    } as unknown as ReplayPredatesInput['checkpoint'],
    choices: { mask: over.mask === true },
    target: { name: 'UAT', organizationId: TARGET, ...over.target },
    converted: {
      conversion: {
        dataset: {
          objects: Object.entries(objects).map(([objectApiName, records]) => ({
            objectApiName,
            records: records.map((fields, n) => ({ referenceId: `${objectApiName}-${n}`, fields })),
          })),
        },
        summary: { masked: { fields: over.masked ?? [] } },
      },
      target: {
        describes: new Map([
          ['Account', { fields: [field('Name'), field('Tier__c')] }],
          ['Contact', { fields: [field('LastName'), field('Email', 'email'), field('Code__c')] }],
        ]),
      },
    } as unknown as ReplayPredatesInput['converted'],
    accepted: over.accepted ?? {},
  };
}

const mark = (root: string, change: DataChange, hour = 14, organizationId = SOURCE) =>
  markDataChange(organizationId, change, { root, now: at(hour) });
const masked = (...fields: string[]): DataChange => ({ kind: 'masked', fields });

describe('replayChangedSince', () => {
  it('refuses the values from before a masking, naming the fields a record holds, and the ways out that work', async () => {
    const root = storeRoot();
    await mark(root, masked('contact.Email', 'Contact.Title', 'Lead.Email'));

    const since = await replayChangedSince(replayOf(root));

    // Contact.Title is empty in the checkpoint, and no lead is replayed.
    expect(since?.maskedSince).toEqual({ fields: ['contact.Email'], at: at(14).toISOString() });
    expect(since?.refusal).toEqual({
      code: 'REWIND_PREDATES_ERASURE',
      message:
        'DataOps masked contact.Email in DEV-ED on 2026-11-20 14:00 UTC, after checkpoint ' +
        "'Before demo' was taken: its replay would set UAT up with the values from before the " +
        'masking. Replay refused; accept it under its simulation in the Checkpoint panel, or give ' +
        '--accept-unmask to sandforge checkpoint replay, to replay it all the same; or replay it ' +
        'masked (--mask); or leave contact out (--exclude-object contact). Nothing was written.',
      params: { target: 'UAT', fields: 'contact.Email', masks: 1, leaveOut: 'contact' },
    });
  });

  it('counts what a person account and its contact share under the name a record holds it by, and names the object to leave out', async () => {
    const root = storeRoot();
    await mark(root, masked('Contact.Email'));
    const persons = true;
    const Account = [{ LastName: 'Doe', PersonEmail: 'jane@example.com' }];
    const Lead = [{ LastName: 'Roe' }];

    const throughTheContact = await replayChangedSince(
      replayOf(root, { persons, objects: { Account, Lead } }),
    );

    expect(throughTheContact?.maskedSince?.fields).toEqual(['Account.PersonEmail']);
    expect(throughTheContact?.refusal?.params?.['leaveOut']).toBe('Account');

    // Left out, the account no longer holds what was masked: its contact does.
    const other = storeRoot();
    await mark(other, masked('Account.PersonEmail', 'Account.Nickname__pc'));
    const Contact = [{ LastName: 'Doe', Email: 'jane@example.com', Nickname__c: 'Jan' }];
    const throughTheAccount = await replayChangedSince(
      replayOf(other, { persons, objects: { Contact, Lead } }),
    );
    expect(throughTheAccount?.maskedSince?.fields).toEqual([
      'Contact.Email',
      'Contact.Nickname__c',
    ]);
  });

  it('keeps a contact’s phone and its account’s apart in an org without person accounts', async () => {
    const root = storeRoot();
    await mark(root, masked('Contact.Phone'));

    await expect(
      replayChangedSince(replayOf(root, { objects: { Account: [{ Phone: '+33 1' }] } })),
    ).resolves.toBeUndefined();
  });

  it('names no masking the detector would not do, and leaves out no object it has alone', async () => {
    const root = storeRoot();
    await mark(root, masked('Contact.Code__c'));

    const alone = await replayChangedSince(
      replayOf(root, { objects: { Contact: [{ Code__c: 'A-1' }], Account: [] } }),
    );

    expect(alone?.refusal?.message).toContain('Replay refused; accept it');
    expect(alone?.refusal?.message).not.toContain('--mask');
    expect(alone?.refusal?.message).not.toContain('--exclude-object');
    expect(alone?.refusal?.params).toEqual({ target: 'UAT', fields: 'Contact.Code__c' });
  });

  it('counts no field the replay masks itself, and still counts a text it only redacts', async () => {
    const root = storeRoot();
    await mark(root, masked('Contact.Email', 'Contact.Description'));
    const objects = {
      Contact: [{ Email: 'x@example.com.invalid', Description: 'Met [redacted] in May' }],
    };

    const some = await replayChangedSince(
      replayOf(root, { objects, mask: true, masked: ['Contact.Email'] }),
    );
    expect(some?.maskedSince?.fields).toEqual(['Contact.Description']);
    expect(some?.refusal?.message).not.toContain('(--mask)');

    await expect(
      replayChangedSince(
        replayOf(root, {
          objects,
          mask: true,
          masked: ['Contact.Email', 'Contact.Description'],
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it('refuses a person erased since whatever the objects replayed, by its own acceptance', async () => {
    const root = storeRoot();
    await mark(root, { kind: 'erased', objects: ['Lead', 'Case'] }, 15);
    await mark(root, masked('Contact.Email'));

    const both = await replayChangedSince(replayOf(root));
    expect(both?.erasedSince).toEqual({ objects: ['Case', 'Lead'], at: at(15).toISOString() });
    expect(both?.refusal?.message).toContain('give --accept-unmask and --accept-erased to');
    // Neither a masking nor an object left out answers for the person erased.
    expect(both?.refusal?.message).not.toContain('--mask)');
    expect(both?.refusal?.message).not.toContain('--exclude-object');

    const unmasked = await replayChangedSince(replayOf(root, { accepted: { acceptUnmask: true } }));
    expect(unmasked?.maskedSince?.givenBack).toBe(true);
    expect(unmasked?.refusal?.message).toContain(
      "DataOps erased a person's records from DEV-ED (Case, Lead) on 2026-11-20 15:00 UTC, after " +
        "checkpoint 'Before demo' was taken: it may still hold them, and its replay would create " +
        'them again in UAT. Replay refused;',
    );
    expect(unmasked?.refusal?.message).not.toContain('DataOps masked');
    expect(unmasked?.refusal?.params).toEqual({ target: 'UAT', objects: 'Case, Lead' });
    expect(replaySinceAudit(unmasked)).toEqual({});

    const accepted = await replayChangedSince(
      replayOf(root, { accepted: { acceptUnmask: true, acceptErased: true } }),
    );
    expect(accepted?.refusal).toBeUndefined();
    expect(replaySinceAudit(accepted)).toEqual({
      replayUnmaskAccepted: true,
      replayErasedAccepted: true,
    });
  });

  it('refuses again what ended after the simulation that was accepted, in either org', async () => {
    const root = storeRoot();
    await mark(root, masked('Contact.Email'));
    await mark(root, { kind: 'erased', objects: ['Lead'] });
    const accepted = {
      acceptUnmask: true,
      maskedShownAt: at(14).toISOString(),
      acceptErased: true,
      erasedShownAt: at(14).toISOString(),
    };
    expect((await replayChangedSince(replayOf(root, { accepted })))?.refusal).toBeUndefined();

    await mark(root, masked('Contact.LastName'), 15);
    const remasked = await replayChangedSince(replayOf(root, { accepted }));
    expect(remasked?.maskedSince?.givenBack).toBeUndefined();
    // Named alone, and said to be new: the other fields were accepted.
    expect(remasked?.maskedSince?.fields).toEqual(['Contact.Email', 'Contact.LastName']);
    expect(remasked?.refusal?.params).toMatchObject({
      fields: 'Contact.LastName',
      maskedAfterList: 1,
    });
    expect(remasked?.refusal?.params).not.toHaveProperty('objects');
    expect(remasked?.refusal?.params).not.toHaveProperty('erasedAfterList');
    expect(remasked?.refusal?.message).toContain('after the list you accepted was read');
    expect(remasked?.refusal?.message).toContain(
      'Replay refused; simulate it again, then accept what the new list says.',
    );
    expect(remasked?.refusal?.message).not.toContain('--accept-unmask');
    expect(replaySinceAudit(remasked)).toEqual({});

    await mark(root, { kind: 'erased', objects: ['Contact'] }, 16, TARGET);
    const both = { ...accepted, maskedShownAt: at(15).toISOString() };
    const erasedThere = await replayChangedSince(replayOf(root, { accepted: both }));
    expect(erasedThere?.refusal?.params).toMatchObject({
      objectsThere: 'Contact',
      erasedAfterList: 1,
    });
    expect(erasedThere?.refusal?.message).toMatch(
      /\(Contact\) on .* UTC, after the list you accepted was read: checkpoint '/,
    );
    expect(erasedThere?.refusal?.params).not.toHaveProperty('fields');

    const read = { ...both, erasedShownAt: at(16).toISOString() };
    expect((await replayChangedSince(replayOf(root, { accepted: read })))?.refusal).toBeUndefined();
  });

  it('judges each masking by its own date and its own objects: one of accounts since says nothing of contacts masked before', async () => {
    const root = storeRoot();
    await mark(root, masked('Contact.Email'), 9);
    await mark(root, masked('Account.Name'), 14);

    // A replay of contacts alone, which the checkpoint holds masked already.
    const contacts = { Contact: [{ Email: 'masked@example.com.invalid' }] };
    await expect(
      replayChangedSince(replayOf(root, { objects: contacts })),
    ).resolves.toBeUndefined();

    const both = await replayChangedSince(replayOf(root));
    expect(both?.maskedSince).toEqual({ fields: ['Account.Name'], at: at(14).toISOString() });
    expect(both?.refusal?.message).not.toContain('Contact');
  });

  it('counts nothing that ended before the checkpoint began to be read, nor a masking undone since', async () => {
    const root = storeRoot();
    await mark(root, masked('Contact.Email'), 9);
    await mark(root, { kind: 'erased', objects: ['Contact'] }, 10);
    const undone = { fields: ['Contact.Email'], run: 'run-1', rows: { Contact: '1-a1' } };
    await mark(root, { kind: 'masked', ...undone }, 12);
    await mark(root, { kind: 'restored', ...undone }, 13);

    await expect(replayChangedSince(replayOf(root))).resolves.toBeUndefined();
    expect(replaySinceAudit(undefined)).toEqual({});
  });

  it('counts whom DataOps erased in the org replayed into, whatever that org and whenever it was, and never what it masked there', async () => {
    const root = storeRoot();
    await mark(root, masked('Contact.Email'), 14, TARGET);
    // Before the checkpoint was read: no erasure is known of its own org, which may hold them.
    await mark(root, { kind: 'erased', objects: ['Contact'] }, 9, TARGET);

    for (const target of [{}, { username: 'dev@example.com.dev1' }]) {
      const since = await replayChangedSince(replayOf(root, { target }));
      expect(since?.maskedSince).toBeUndefined();
      expect(since?.erasedSince).toBeUndefined();
      expect(since?.erasedInTarget).toEqual({ objects: ['Contact'], at: at(9).toISOString() });
      expect(since?.refusal).toEqual({
        code: 'REWIND_PREDATES_ERASURE',
        message:
          "DataOps erased a person's records from UAT (Contact) on 2026-11-20 09:00 UTC: " +
          "checkpoint 'Before demo' may hold them, and its replay would create them again there. " +
          'Replay refused; accept it under its simulation in the Checkpoint panel, or give ' +
          '--accept-erased to sandforge checkpoint replay, to replay it all the same. Nothing was ' +
          'written.',
        params: { target: 'UAT', objectsThere: 'Contact' },
      });
    }

    const accepted = await replayChangedSince(replayOf(root, { accepted: { acceptErased: true } }));
    expect(accepted?.refusal).toBeUndefined();
    expect(replaySinceAudit(accepted)).toEqual({ replayErasedAccepted: true });
  });

  it('says apart whom DataOps erased in each of the two orgs, and asks once for both', async () => {
    const root = storeRoot();
    await mark(root, { kind: 'erased', objects: ['Lead'] }, 14);
    await mark(root, { kind: 'erased', objects: ['Contact'] }, 15, TARGET);

    const since = await replayChangedSince(replayOf(root));

    expect(since?.erasedSince).toEqual({ objects: ['Lead'], at: at(14).toISOString() });
    expect(since?.erasedInTarget).toEqual({ objects: ['Contact'], at: at(15).toISOString() });
    expect(since?.refusal?.message).toMatch(
      /from DEV-ED \(Lead\) .*from UAT \(Contact\) .*give --accept-erased to sandforge/,
    );
    expect(since?.refusal?.params).toEqual({
      target: 'UAT',
      objects: 'Lead',
      objectsThere: 'Contact',
    });
  });

  it('counts no masking of the sandbox its org became, kept under the Organization Id it had too, and still one from before the refresh', async () => {
    const root = storeRoot();
    // As the registry names the sandbox until it is connected again: by the
    // Organization Id it had, beside the one the refresh gave it. A line is
    // written under each, one after the other.
    const org: DataChangeOrg = { registered: SOURCE, refreshed: TARGET };
    let written = 0;
    const keep = (hour: number) => (id: string, change: DataChange) =>
      markDataChange(id, change, { root, now: new Date(at(hour).getTime() + 7 * written++) });
    // The line of 1.93.0, which named no run, then those of a run as they are now.
    await keepDataChange(org, masked('Contact.Email'), () => undefined, 'dataops', keep(16));
    for (const kind of ['masking', 'masked'] as const) {
      const change: DataChange = { kind, fields: ['Contact.LastName'], run: 'run-1' };
      await keepDataChange(org, change, () => undefined, 'dataops', keep(17));
    }
    const target = { formerOrganizationIds: [SOURCE] };

    await expect(replayChangedSince(replayOf(root, { target }))).resolves.toBeUndefined();

    // The same fields masked before the refresh, which its new Organization Id knows nothing of.
    await mark(root, masked('Contact.Email'), 14);
    const before = await replayChangedSince(replayOf(root, { target }));
    expect(before?.maskedSince).toEqual({ fields: ['Contact.Email'], at: at(14).toISOString() });
    // Another org replayed into has its own maskings, which say nothing of the checkpoint's.
    const other = await replayChangedSince(replayOf(root));
    expect(other?.maskedSince?.fields).toEqual(['Contact.Email', 'Contact.LastName']);
  });

  it('counts no masking of a sandbox its org became and was refreshed from since, kept under the Organization Id it had too', async () => {
    const root = storeRoot();
    // Refreshed once, masked, then refreshed again: the masking went with it.
    const between = '00D000000000003AAA';
    const org: DataChangeOrg = { registered: SOURCE, refreshed: between };
    let written = 0;
    const keep = (id: string, change: DataChange) =>
      markDataChange(id, change, { root, now: new Date(at(16).getTime() + 7 * written++) });
    await keepDataChange(org, masked('Contact.Email'), () => undefined, 'dataops', keep);
    const target = { formerOrganizationIds: [SOURCE, between] };

    await expect(replayChangedSince(replayOf(root, { target }))).resolves.toBeUndefined();

    // The checkpoint's own org, masked before it was ever refreshed.
    await mark(root, masked('Contact.LastName'), 14);
    const before = await replayChangedSince(replayOf(root, { target }));
    expect(before?.maskedSince).toEqual({ fields: ['Contact.LastName'], at: at(14).toISOString() });
  });

  it('counts no masking a rewind brought back when the checkpoint was read as it held', async () => {
    const root = storeRoot();
    const masking = { fields: ['Contact.Email'], run: 'run-1', rows: { Contact: '1-a1' } };
    await mark(root, { kind: 'masked', ...masking }, 9);
    await mark(root, { kind: 'restored', ...masking }, 12);
    const [from, to] = [READ_FROM, at(11).toISOString()];
    await mark(root, { kind: 'restoring', from, to, objects: ['Contact'], rewind: 'rw-1' }, 13);

    const readTo = (takenAt: Date): Promise<unknown> => {
      const input = replayOf(root);
      const checkpoint = { ...input.checkpoint, takenAt: takenAt.toISOString() };
      return replayChangedSince({ ...input, checkpoint });
    };
    await expect(readTo(at(11))).resolves.toBeUndefined();
    // Read until after the restore gave some of the values back.
    await expect(readTo(at(13))).resolves.toMatchObject({
      maskedSince: { fields: ['Contact.Email'], at: at(13).toISOString() },
    });
  });
});
