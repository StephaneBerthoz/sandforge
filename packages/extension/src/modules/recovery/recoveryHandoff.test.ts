import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { organizationKey } from '../checkpoint/OrgCheckpointStore.js';
import { recoveryStatusOf, type RecoveryFacts } from './recoveryStatus.js';
import {
  RECOVERY_HANDOFF_FOLDER,
  journalDirOf,
  lastHandoffOf,
  newestHandoffOf,
  recoveryHandoffFolderOf,
  recoveryHandoffNoteOf,
  recoveryHandoffPathOf,
  writeRecoveryHandoff,
} from './recoveryHandoff.js';

const BEFORE = '00Dxx00000AbCdE';
const AFTER = '00Dxx00000FgHiJ';
const POSIX = process.platform !== 'win32';

const ORG = {
  organizationId: AFTER,
  kind: 'sandbox' as const,
  alias: 'UAT',
  host: 'acme--uat.sandbox.my.salesforce.com',
};

function status(over: Partial<RecoveryFacts> = {}) {
  return recoveryStatusOf({
    orgId: 'entry-uat',
    alias: 'UAT',
    tier: 'development',
    kind: 'sandbox',
    sandboxType: 'Full',
    organizationId: AFTER,
    refresh: {
      detectedAt: '2026-11-18T08:12:00.000Z',
      evidence: 'connection',
      previousOrganizationId: BEFORE,
      organizationId: AFTER,
      cachesForgotten: true,
    },
    acks: { steps: { endpoints: 'skipped' } },
    checkpointBefore: {
      checkpointId: 'ck-20261117-180000-a1b2',
      name: 'Before refresh',
      takenAt: '2026-11-17T18:00:00.000Z',
    },
    checkpointsNow: [{ takenAt: '2026-11-18T12:00:00.000Z', keptUntilDeleted: true }],
    lastUsersRun: { run: 2, at: '2026-11-18T09:00:00.000Z', status: 'success' },
    ...over,
  });
}

let journal: string;
beforeEach(() => {
  journal = mkdtempSync(join(tmpdir(), 'sandforge-recovery-handoff-'));
});
afterEach(() => rmSync(journal, { recursive: true, force: true }));

describe('the handoff note of Back into service', () => {
  it('says each step, the starting point, what is left and what SandForge leaves to others', () => {
    const note = recoveryHandoffNoteOf({
      status: status(),
      org: ORG,
      at: '2026-11-18T16:00:00.000Z',
      sandforgeVersion: '1.83.0',
    });
    expect(note.split('\n')[0]).toBe('# Handoff: `Back into service` on `UAT`');
    expect(note).toContain('- Org: `UAT`, sandbox `acme--uat`, `00Dxx00000FgHiJ`.');
    expect(note).toContain('the sandbox was `00Dxx00000AbCdE` before.');
    expect(note).toContain(
      '2. Users: done, ran on the sandbox since its refresh, 2026-11-18T09:00:00Z, last run 2, success.',
    );
    expect(note).toContain(
      '4. Replay of the checkpoint of before: to do, checkpoint `Before refresh` of 2026-11-17T18:00:00Z.',
    );
    expect(note).toContain('9. Endpoints that still name production: skipped.');
    expect(note).toContain('taken 2026-11-18T12:00:00Z: what the testers start from');
    // No audit read: each says which step of the page reads it.
    expect(note).toContain(
      '   - Not audited: step 9 of Back into service lists those that still name production.',
    );
    expect(note).toContain('## Not touched by SandForge');
  });

  it('says a checkpoint was replayed unmasked since the masking, beside what its verification attests', () => {
    const at = '2026-11-18T09:30:00.000Z';
    const note = recoveryHandoffNoteOf({
      status: status({
        maskedAt: at,
        masking: { at, by: 'editor' },
        replayedAt: '2026-11-18T11:30:00.000Z',
        replayedUnmaskedAt: '2026-11-18T11:30:00.000Z',
      }),
      org: ORG,
      at: '2026-11-18T16:00:00.000Z',
    });
    expect(note).toContain(
      '3. Masking of the data copied from production: to do, masked, then a checkpoint that may ' +
        'hold real data was replayed without masking, in the editor.',
    );
    expect(note).toContain(
      '- Since: a checkpoint that may hold real data was replayed without masking.',
    );
  });

  it("says a testers' start taken before the replay does not hold it, and what to do", () => {
    const noteOf = (over: Partial<RecoveryFacts>) =>
      recoveryHandoffNoteOf({
        status: status(over),
        org: ORG,
        at: '2026-11-18T16:00:00.000Z',
      });
    // It named that checkpoint "what the testers start from".
    const before = noteOf({ replayedAt: '2026-11-18T13:00:00.000Z' });
    expect(before).toContain(
      '- A checkpoint of the sandbox taken 2026-11-18T12:00:00Z, before the replay: a rewind to ' +
        'it undoes that. Take another before the testers start.',
    );
    expect(before).not.toContain('what the testers start from');
    expect(noteOf({ replayedAt: '2026-11-18T11:00:00.000Z' })).toContain(
      'taken 2026-11-18T12:00:00Z: what the testers start from',
    );
    expect(noteOf({ checkpointsNow: [] })).toContain(
      '- No checkpoint of the sandbox was taken for the testers since its refresh',
    );
  });

  it('says the last users run was taken back once its removal put the users back as they were', () => {
    const note = recoveryHandoffNoteOf({
      status: status({ lastUsersRunTakenBack: true }),
      org: ORG,
      at: '2026-11-18T16:00:00.000Z',
    });
    // It said "to do, last run 2, success." of a run its removal had undone.
    expect(note).toContain('2. Users: to do, last run 2, success, undone by its removal.');
    expect(note).not.toContain('last run 2, success.');
  });

  it('says a masking masked and verified, with the counts its verification attests and where its attestation is', () => {
    const at = '2026-11-18T09:30:00.000Z';
    const note = recoveryHandoffNoteOf({
      status: status({
        maskedAt: at,
        masking: {
          at,
          by: 'env',
          verification: {
            verifiedAt: '2026-11-18T09:31:00.000Z',
            verdict: 'clean',
            verified: 118,
            valuesLeft: 0,
            foundElsewhere: 0,
            historyLeft: 0,
            feedLeft: 2,
            recordsGone: 1,
            recordsNotRead: 5,
            recordsNotKept: 3,
            tiedHolding: 7,
          },
        },
      }),
      org: ORG,
      at: '2026-11-18T16:00:00.000Z',
    });
    expect(note).toContain(
      '3. Masking of the data copied from production: done, masked and verified, ' +
        "2026-11-18T09:30:00Z, by an environment's apply.",
    );
    expect(note).toContain(
      '## Masking verification\n\n' +
        "- Masking: 2026-11-18T09:30:00Z, by an environment's apply.\n" +
        '- Verified: 2026-11-18T09:31:00Z. No value left: every record kept was read, and no ' +
        'value looked for was found in one.\n' +
        '- This verification cannot see, in a text, a first or a last name alone of someone the ' +
        'record is not about (but for a last name after a title), nor the name of someone this ' +
        'masking did not mask.\n' +
        '- Records read again: 118; values left in the fields it masked: 0; found elsewhere in ' +
        'their text fields: 0; lines of field history still holding one: 0; posts of the feed ' +
        'still holding one: 2; gone since: 1; not read: 2; no copy of them kept: 3.\n' +
        '- Not masked: 7 record(s) of other objects tied to them, a task or an email of someone ' +
        'masked, still hold a name, an address or a number of theirs. Verify the masking in ' +
        'DataOps names them.\n' +
        '- Its attestation, counts and names with no value nor record Id: beside the handoff ' +
        'note of `sandforge env apply`, by `sandforge dataops verify --out`, or by Export ' +
        'attestation on Verify the masking in DataOps.',
    );
  });

  it('names the fields a resume of the masking left, beside a verdict held to those it masked', () => {
    const at = '2026-11-18T09:30:00.000Z';
    const note = recoveryHandoffNoteOf({
      status: status({
        maskedAt: at,
        masking: {
          at,
          by: 'dataops',
          verification: {
            verifiedAt: '2026-11-18T09:31:00.000Z',
            verdict: 'clean',
            verified: 118,
            valuesLeft: 0,
            foundElsewhere: 0,
            recordsGone: 0,
            recordsNotRead: 0,
            recognizedSince: ['Contact.Title'],
          },
        },
      }),
      org: ORG,
      at: '2026-11-18T16:00:00.000Z',
    });
    expect(note).toContain('No value left in the fields the run masked:');
    expect(note).toContain(
      '\n- Not masked: Contact.Title: personal in the org since the run began',
    );
  });

  it('says a masking not verified, and one whose verification found values left', () => {
    const at = '2026-11-18T09:30:00.000Z';
    const unverified = recoveryHandoffNoteOf({
      status: status({ maskedAt: at, masking: { at, by: 'editor' } }),
      org: ORG,
      at: '2026-11-18T16:00:00.000Z',
    });
    expect(unverified).toContain(
      '3. Masking of the data copied from production: done, masked, not verified, ' +
        '2026-11-18T09:30:00Z, in the editor.',
    );
    expect(unverified).toContain(
      '## Masking verification\n\n- Masking: 2026-11-18T09:30:00Z, in the editor.\n' +
        '- Not verified: Verify the masking in DataOps, or `sandforge dataops verify`, reads ' +
        'its records again by Id.',
    );
    const keptNone = recoveryHandoffNoteOf({
      status: status({ maskedAt: at, masking: { at, by: 'editor', keptNoValues: true } }),
      org: ORG,
      at: '2026-11-18T16:00:00.000Z',
    });
    expect(keptNone).toContain(
      '- Not verified, and nothing can verify it: the run kept no value to compare the org with.',
    );
    expect(keptNone).not.toContain('sandforge dataops verify');
    const left = recoveryHandoffNoteOf({
      status: status({
        maskedAt: at,
        masking: {
          at,
          by: 'dataops',
          verification: {
            verifiedAt: '2026-11-18T09:31:00.000Z',
            verdict: 'left',
            verified: 118,
            valuesLeft: 2,
            foundElsewhere: 1,
            recordsGone: 0,
            recordsNotRead: 0,
          },
        },
      }),
      org: ORG,
      at: '2026-11-18T16:00:00.000Z',
    });
    expect(left).toContain(
      '3. Masking of the data copied from production: to do, masked, and its verification ' +
        'found values left, by sandforge dataops.',
    );
    expect(left).toContain(
      '- Records read again: 118; values left in the fields it masked: 2; found elsewhere in ' +
        'their text fields: 1; field history not read; gone since: 0; not read, or no copy of ' +
        'them kept: 0.',
    );
  });

  it('says what the audits read, as the command line says it', () => {
    const note = recoveryHandoffNoteOf({
      status: status(),
      org: ORG,
      audits: {
        deliverability: { read: 'open' },
        schedules: { now: 1, jobs: [], kept: 0 },
        endpoints: {
          productionHosts: ['erp.acme.example'],
          found: [
            {
              source: 'namedCredential',
              name: 'Erp',
              url: 'https://erp.acme.example/api',
              host: 'erp.acme.example',
              why: 'listed',
            },
          ],
        },
      },
      at: '2026-11-18T16:00:00.000Z',
    });
    expect(note).toContain('   - Read open, All email');
    expect(note).toContain('`Erp` names `erp.acme.example`');
  });

  it('is kept beside the command line notes, in a folder no environment can be named, its owner alone reading it', async () => {
    const path = recoveryHandoffPathOf(journal, {
      organizationId: AFTER,
      at: '2026-11-18T16:00:00.000Z',
    });
    expect(path).toBe(
      join(
        journal,
        'handoff',
        RECOVERY_HANDOFF_FOLDER,
        `20261118T160000000Z-${organizationKey(AFTER)}.md`,
      ),
    );
    expect(/^[a-z][a-z0-9-]{0,62}$/.test(RECOVERY_HANDOFF_FOLDER)).toBe(false);
    await writeRecoveryHandoff(path, '# note\n');
    expect(readFileSync(path, 'utf8')).toBe('# note\n');
    if (POSIX) {
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(recoveryHandoffFolderOf(journal)).mode & 0o777).toBe(0o700);
    }
  });

  it('tells when the newest note of the org now was written, and nothing of another org', async () => {
    expect(await lastHandoffOf(journal, AFTER)).toBeUndefined();
    const folder = recoveryHandoffFolderOf(journal);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `20261118T160000000Z-${organizationKey(AFTER)}.md`), '');
    writeFileSync(join(folder, `20261118T170500250Z-${organizationKey(AFTER)}.md`), '');
    writeFileSync(join(folder, `20261119T090000000Z-${organizationKey(BEFORE)}.md`), '');
    writeFileSync(join(folder, 'notes.md'), '');
    expect(await lastHandoffOf(journal, AFTER)).toBe('2026-11-18T17:05:00.250Z');
    expect(await lastHandoffOf(journal, '00Dxx00000ZzZzZ')).toBeUndefined();
  });

  it('finds the newest note of the org now, where it is, to open it as it was written', async () => {
    expect(await newestHandoffOf(journal, AFTER)).toBeUndefined();
    const at = '2026-11-18T17:05:00.250Z';
    const path = recoveryHandoffPathOf(journal, { organizationId: AFTER, at });
    await writeRecoveryHandoff(
      recoveryHandoffPathOf(journal, { organizationId: AFTER, at: '2026-11-18T16:00:00.000Z' }),
      'older\n',
    );
    await writeRecoveryHandoff(path, 'newest\n');
    expect(await newestHandoffOf(journal, `${AFTER}AAA`)).toEqual({ at, path });
  });

  it('keeps its files where SANDFORGE_JOURNAL_DIR says, else in .sandforge of the home', () => {
    expect(journalDirOf({ SANDFORGE_JOURNAL_DIR: journal })).toBe(journal);
    expect(journalDirOf({})).toMatch(/\.sandforge$/);
  });
});
