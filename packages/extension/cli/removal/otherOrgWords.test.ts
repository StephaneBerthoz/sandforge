import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SyncRunKept } from '../../src/modules/sync/SyncRunCreations.js';
import { typedWord } from '../invocation.js';
import {
  organizationIdOfJournal,
  otherOrgCloneRefusal,
  otherOrgRefusal,
  panelRunNote,
} from './otherOrgWords.js';

const REGISTERED = '00D000000000001AAA';
const NOW = '00D000000000002AAA';

/** A run file as the panel wrote it before it kept the Id its org answers with. */
const run = (over: Partial<SyncRunKept> = {}): SyncRunKept =>
  ({
    runId: 'run-1',
    configId: 'cfg-1',
    configName: 'Accounts',
    sourceOrgId: '00D000000000009AAA',
    targetOrgId: REGISTERED,
    startedAt: '2026-11-12T09:00:00.000Z',
    created: [{ objectApiName: 'Account', ids: ['001000000000001AAA'] }],
    ...over,
  }) as SyncRunKept;

describe('otherOrgRefusal — a run whose file names another org than --target', () => {
  it('names the page that takes back a run whose file names its org by the registered Id alone', () => {
    expect(otherOrgRefusal('QA', { run: run(), targetOrgId: REGISTERED }, 'delete')).toEqual({
      code: 'OTHER_ORG',
      message:
        `QA is not the org the run wrote to (${REGISTERED}), and what it created is deleted from ` +
        'that org only. Nothing was deleted. The panel made this run, and its file names the org ' +
        'by the Id it was registered with: if QA is that sandbox, refreshed before the run, ' +
        "delete what the run created on the Sync page's History tab. Refreshed after the run, it " +
        'holds nothing of it.',
    });
  });

  it.each([
    ['cfg-1', 'verify', "verify the run on the Sync page's History tab"],
    ['realtime:s-1', 'preview', "under Earlier sessions on the Sync page's Real-Time tab"],
    [
      'realtime:s-1',
      'verify',
      'its records are there, and can no longer be verified, only deleted under Earlier sessions ' +
        "on the Sync page's Real-Time tab",
    ],
    ['sandforge-seed', 'delete', 'delete what the run created under History on the Seed page'],
    ['sandforge-seed', 'tests', "write the run's tests under History on the Seed page"],
  ] as const)('names the page of a run of %s asked to %s', (configId, asked, words) => {
    expect(panelRunNote(run({ configId }), 'QA', asked)).toContain(words);
  });

  it('says it of a run that names that Id twice as one the panel may have made', () => {
    // A pipeline's: the panel kept the registered Id beside itself, the command
    // line the Id its org answered with.
    expect(panelRunNote(run({ targetOrganizationId: REGISTERED }), 'QA', 'delete')).toContain(
      ' If the panel made this run, its file may name the org by the Id it was registered with: ',
    );
  });

  it('gives an Autopilot run, which no page takes back, the listing of what was created since', () => {
    const autopilot = run({ configId: 'sandforge-autopilot', targetAlias: 'My DEV' });
    const line = `--target ${typedWord('My DEV')} --since 2026-11-12 --objects Account --max 1 --dry-run`;
    expect(panelRunNote(autopilot, 'My DEV', 'delete')).toContain(line);
    expect(panelRunNote(autopilot, 'My DEV', 'verify')).toBe('');
  });

  it('adds nothing for a run whose file says the Id its org answered with', () => {
    // Of the page since, and of the command line, whose file has the alias beside the Id.
    expect(panelRunNote(run({ targetOrganizationId: NOW }), 'QA', 'delete')).toBe('');
    expect(panelRunNote(run({ targetAlias: 'DEV' }), 'QA', 'delete')).toBe('');
    expect(
      panelRunNote(run({ targetOrgId: 'DEV', targetOrganizationId: NOW }), 'QA', 'delete'),
    ).toBe('');
  });
});

describe('a clone, told by its journal', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  /** A journal whose clone was set up into `setUpInto`, its target answering with `answered`. */
  function journal(setUpInto: string, answered?: string): string {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-other-org-'));
    const file = join(dir, 'forge-run-1.ndjson');
    const config = {
      inputMode: 'record',
      recordId: '003000000000001AAA',
      depth: 'direct',
      sourceOrgId: '00D000000000009AAA',
      targetOrgId: setUpInto,
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
    };
    const graph = {
      nodes: [],
      edges: [],
      totalRecords: 0,
      estimatedSizeMB: 0,
      estimatedDurationSeconds: 0,
    };
    const resume = {
      sourceOrgId: '00D000000000009AAA',
      fingerprint: 'a'.repeat(64),
      ...(answered !== undefined ? { targetSalesforceOrgId: answered } : {}),
      startedWith: { graph, config },
    };
    const head = {
      journalId: 'forge-run-1',
      targetOrgId: REGISTERED,
      startedAt: '2026-11-12T09:00:00.000Z',
      resume,
    };
    writeFileSync(file, `${JSON.stringify({ run: head })}\n`);
    return file;
  }

  it('wrote to the org its target answered as, and to the one it names when it says no other', () => {
    const resume = { sourceOrgId: 'src', fingerprint: 'a'.repeat(64) };
    expect(organizationIdOfJournal({ targetOrgId: REGISTERED })).toBe(REGISTERED);
    expect(organizationIdOfJournal({ targetOrgId: REGISTERED, resume })).toBe(REGISTERED);
    expect(
      organizationIdOfJournal({
        targetOrgId: REGISTERED,
        resume: { ...resume, targetSalesforceOrgId: NOW },
      }),
    ).toBe(NOW);
  });

  it('names the Forge page for one of the panel whose journal names the registered Id alone', async () => {
    for (const answered of [undefined, REGISTERED]) {
      const refusal = await otherOrgCloneRefusal(
        'QA',
        { targetOrgId: REGISTERED, journal: journal(REGISTERED, answered) },
        'delete',
      );
      expect(refusal.code).toBe('OTHER_ORG');
      expect(refusal.message).toContain(
        `QA is not the org the run wrote to (${REGISTERED}), and its records are deleted from ` +
          'that org only. Nothing was deleted. The panel made this run, and its journal may name ' +
          'the org by the Id it was registered with: if QA is that sandbox, refreshed before ',
      );
      expect(refusal.message).toContain(
        'delete what the run created under History on the Forge page',
      );
    }
    const kept = { targetOrgId: REGISTERED, journal: journal(REGISTERED) };
    expect((await otherOrgCloneRefusal('QA', kept, 'verify')).message).toContain(
      'can no longer be verified, only deleted under History on the Forge page',
    );
  });

  it('adds nothing for one of the command line, one that names the org now, or a journal gone', async () => {
    const said = async (file: string | undefined) =>
      (
        await otherOrgCloneRefusal(
          'QA',
          { targetOrgId: REGISTERED, ...(file !== undefined ? { journal: file } : {}) },
          'verify',
        )
      ).message;
    const alone =
      `QA is not the org the run wrote to (${REGISTERED}), and its records are verified in that ` +
      'org only. Nothing of the run was read.';
    expect(await said(journal('DEV', REGISTERED))).toBe(alone);
    expect(await said(journal(REGISTERED, NOW))).toBe(alone);
    expect(await said('/nowhere/forge-run-2.ndjson')).toBe(alone);
    expect(await said(undefined)).toBe(alone);
  });
});
