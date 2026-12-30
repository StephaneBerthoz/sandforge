import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  auditCleanupRun,
  cleanupOutcome,
  cleanupWriteRun,
  type CleanupRun,
} from './cleanupAudit.js';
import { diskAuditTrail } from '../src/modules/audit/diskAuditTrail.js';

const ORG = '00D000000000001AAA';

const cleanup = (over: Partial<CleanupRun> = {}): CleanupRun => ({
  orgId: ORG,
  operationId: 'sandforge-cleanup-1',
  since: 'today',
  objects: [
    { objectApiName: 'Case', found: 2, deleted: 2, failed: 0 },
    { objectApiName: 'Lead', found: 0, deleted: 0, failed: 0 },
  ],
  ...over,
});

const saved = process.env['SANDFORGE_JOURNAL_DIR'];
const made: string[] = [];

afterEach(() => {
  if (saved === undefined) delete process.env['SANDFORGE_JOURNAL_DIR'];
  else process.env['SANDFORGE_JOURNAL_DIR'] = saved;
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('cleanupOutcome', () => {
  it('says a cleanup that deleted all it found succeeded', () => {
    expect(cleanupOutcome(cleanup().objects)).toBe('success');
  });

  it('says one that left records, refused, kept, past --max or of an object it could not read, partial when it deleted some', () => {
    expect(cleanupOutcome([{ objectApiName: 'Case', found: 2, deleted: 1, failed: 1 }])).toBe(
      'partial',
    );
    expect(
      cleanupOutcome([{ objectApiName: 'Case', found: 2, deleted: 2, failed: 0, pastMax: true }]),
    ).toBe('partial');
    expect(
      cleanupOutcome([{ objectApiName: 'Account', found: 2, deleted: 1, failed: 0, kept: 1 }]),
    ).toBe('partial');
    expect(
      cleanupOutcome([
        { objectApiName: 'Case', found: 2, deleted: 2, failed: 0 },
        { objectApiName: 'Asset', found: 0, deleted: 0, failed: 0, error: 'REQUEST_LIMIT' },
      ]),
    ).toBe('partial');
  });

  it('says one that deleted none of what it found failed', () => {
    expect(cleanupOutcome([{ objectApiName: 'Case', found: 2, deleted: 0, failed: 2 }])).toBe(
      'failure',
    );
  });
});

describe('cleanupWriteRun', () => {
  it('counts per object what it deleted and what the target refused, and nothing of an object it found nothing of', () => {
    expect(cleanupWriteRun(cleanup())).toEqual({
      action: 'cleanup_delete',
      module: 'cleanup',
      operationId: 'sandforge-cleanup-1',
      orgId: ORG,
      outcome: 'success',
      objects: [{ objectApiName: 'Case', created: 0, updated: 0, deleted: 2, failed: 0 }],
      details: { since: 'today' },
    });
  });

  it('records a cleanup refused before its first delete as stopped, under the refusal’s code', () => {
    expect(
      cleanupWriteRun(cleanup({ refused: { code: 'AUTOMATION_NOT_ACCEPTED' } })),
    ).toMatchObject({ outcome: 'stopped', code: 'AUTOMATION_NOT_ACCEPTED', objects: [] });
  });

  it('records nothing of a cleanup that found nothing to delete', () => {
    expect(
      cleanupWriteRun(
        cleanup({ objects: [{ objectApiName: 'Case', found: 0, deleted: 0, failed: 0 }] }),
      ),
    ).toBeUndefined();
  });
});

describe('auditCleanupRun', () => {
  it("adds the entry to this machine's trail, the org by its alias and the user by a hash", () => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-cleanup-audit-'));
    made.push(dir);
    process.env['SANDFORGE_JOURNAL_DIR'] = dir;

    auditCleanupRun(cleanup(), { alias: 'DEV', username: 'someone@example.test' });

    const [entry] = diskAuditTrail(join(dir, 'audit'), () => undefined).read();
    expect(entry).toMatchObject({
      action: 'cleanup_delete',
      module: 'cleanup',
      orgId: ORG,
      orgAlias: 'DEV',
      surface: 'cli',
      outcome: 'success',
    });
    expect(JSON.stringify(entry)).not.toContain('someone@example.test');
  });
});
