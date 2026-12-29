import { describe, it, expect } from 'vitest';
import type { AuditLogEntry } from '@sandforge/shared';
import { auditTrailCsv, auditTrailJson } from './auditTrailExport';

/** A Forge clone, set up as its entry says, with a skipped object. */
const forgeRun: AuditLogEntry = {
  id: 'aud-forge',
  action: 'forge_execute',
  module: 'forge',
  orgId: '00D000000000001AAA',
  orgAlias: 'target-sandbox',
  sourceOrgId: '00D000000000002AAA',
  sourceOrgAlias: 'source-uat',
  operationId: 'op-1',
  outcome: 'partial',
  guard: 'confirmed',
  userId: 'sha256:0123456789ab',
  objects: [
    { objectApiName: 'Account', created: 3, updated: 0, deleted: 0, failed: 1 },
    {
      objectApiName: 'Contract',
      created: 0,
      updated: 0,
      deleted: 0,
      failed: 0,
      skipped: 'uncounted',
    },
  ],
  context: {
    anonymized: true,
    contactPoints: 'neutralized',
    reviewSkipped: false,
    simulatedMinutesBefore: 6,
    firedOnInsert: { flow: 2, trigger: 1, process: 0, workflowRule: 0, unread: ['processes'] },
    firedOnUpdate: { flow: 1, trigger: 0, process: 0, workflowRule: 1 },
    confirmed: ['automation', 'volume'],
    decisions: [
      { kind: 'map_value', count: 2, rows: 9 },
      { kind: 'ignore', count: 1 },
    ],
  },
  details: { contactPoints: 'neutralized', contactPointFields: 2, contactPointValues: 7 },
  timestamp: '2026-10-06T10:00:00.000Z',
};

/** A run a check stopped, whose alias and details a spreadsheet would read as formulas. */
const hostile: AuditLogEntry = {
  id: 'aud-stop',
  action: 'sync_execute',
  module: 'sync',
  orgId: '00D000000000001AAA',
  orgAlias: '=HYPERLINK("http://x","click")',
  outcome: 'stopped',
  objects: [],
  details: { code: '+SUM(A1)', note: 'a "quoted", comma' },
  timestamp: '2026-10-06T09:00:00.000Z',
};

/** The cells of a CSV line written by `csvCell`: quoted, quotes doubled. */
function cells(line: string): string[] {
  return [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replace(/""/g, '"'));
}

describe('auditTrailCsv', () => {
  it('writes a header and a row per entry, in the order given', () => {
    const lines = auditTrailCsv([forgeRun, hostile]).split('\n');

    expect(lines).toHaveLength(3);
    expect(cells(lines[0]).slice(0, 4)).toEqual(['Timestamp', 'Action', 'Module', 'Outcome']);
    expect(cells(lines[1])[0]).toBe('2026-10-06T10:00:00.000Z');
    expect(cells(lines[2])[0]).toBe('2026-10-06T09:00:00.000Z');
  });

  it('says where each run was started and the zone of its hours in the last columns, the others where a sheet reads them', () => {
    const [header, fromCli, unsaid] = auditTrailCsv([
      { ...forgeRun, surface: 'cli' },
      hostile,
    ]).split('\n');

    expect(cells(header).slice(-4)).toEqual([
      'Details',
      'Started from',
      'Target org id (deduced)',
      'Time zone',
    ]);
    expect(cells(fromCli).slice(-3)).toEqual(['cli', '', 'UTC']);
    expect(cells(unsaid).slice(-3)).toEqual(['', '', 'UTC']);
  });

  it('keeps the alias a run was filed under alone, and says the org deduced from it in a column of its own', () => {
    const filed = { ...forgeRun, orgId: 'uat', orgAlias: 'uat', likelyOrgId: '00D000000000003AAA' };
    const [header, line] = auditTrailCsv([filed]).split('\n');
    const byColumn = Object.fromEntries(cells(header).map((name, i) => [name, cells(line)[i]]));

    expect(byColumn).toMatchObject({
      'Target org': 'uat',
      'Target org id': 'uat',
      'Target org id (deduced)': '00D000000000003AAA',
    });
    expect(JSON.parse(auditTrailJson([filed], {}, '2026-10-06T10:00:00.000Z')).entries).toEqual([
      filed,
    ]);
  });

  it('says how the run was set up, a column each, and what it did per object', () => {
    const [header, line] = auditTrailCsv([forgeRun]).split('\n');
    const byColumn = Object.fromEntries(cells(header).map((name, i) => [name, cells(line)[i]]));

    expect(byColumn).toMatchObject({
      Outcome: 'partial',
      Guard: 'confirmed',
      'Target org': 'target-sandbox',
      'Source org': 'source-uat',
      'User (hash)': 'sha256:0123456789ab',
      Anonymized: 'yes',
      'Contact points': 'neutralized',
      'Review skipped': 'no',
      'Simulated (min before)': '6',
      'Rehearsed (min before)': '',
      'Flows on insert': '2',
      'Triggers on insert': '1',
      'Flows on update': '1',
      'Triggers on update': '0',
      'Workflow rules on update': '1',
      'Automation unread': 'processes',
      Confirmed: 'automation; volume',
      Decisions: 'map_value 2 (9 rows); ignore 1',
      Objects: 'Account created=3 failed=1; Contract skipped=uncounted',
      Details: 'contactPoints=neutralized; contactPointFields=2; contactPointValues=7',
    });
  });

  it('names the licenses the org took back with the sets a run deleted apart from its deletes', () => {
    const usersRun: AuditLogEntry = {
      ...forgeRun,
      action: 'users_apply',
      module: 'recovery',
      objects: [
        { objectApiName: 'PermissionSetAssignment', created: 0, updated: 0, deleted: 1, failed: 0 },
        {
          objectApiName: 'PermissionSetLicenseAssign',
          created: 0,
          updated: 0,
          deleted: 0,
          failed: 0,
          goneWithTheRun: 1,
        },
      ],
    };
    const [header, line] = auditTrailCsv([usersRun]).split('\n');
    const byColumn = Object.fromEntries(cells(header).map((name, i) => [name, cells(line)[i]]));

    expect(byColumn['Objects']).toBe(
      'PermissionSetAssignment deleted=1; PermissionSetLicenseAssign goneWithTheRun=1',
    );
  });

  it('names what a restore brought back from the recycle bin', () => {
    const contacts = { objectApiName: 'Contact', created: 0, updated: 2, deleted: 0, failed: 0 };
    const restore: AuditLogEntry = {
      ...forgeRun,
      action: 'backup_restore',
      module: 'dataops',
      objects: [{ ...contacts, broughtBack: 800 }],
    };
    const [header, line] = auditTrailCsv([restore]).split('\n');
    const byColumn = Object.fromEntries(cells(header).map((name, i) => [name, cells(line)[i]]));

    expect(byColumn['Objects']).toBe('Contact updated=2 broughtBack=800');
  });

  it('names the records a stopped run left with a lookup empty or as drafts among an object’s counts', () => {
    const stopped: AuditLogEntry = {
      ...forgeRun,
      action: 'autopilot_execute',
      module: 'autopilot',
      objects: [
        {
          objectApiName: 'Order',
          created: 8,
          updated: 0,
          deleted: 0,
          failed: 0,
          lookupsLeftEmpty: 3,
          lookupsNotFilled: 2,
          statusesNotGivenBack: 5,
        },
      ],
    };
    const [header, line] = auditTrailCsv([stopped]).split('\n');
    const byColumn = Object.fromEntries(cells(header).map((name, i) => [name, cells(line)[i]]));

    expect(byColumn.Objects).toBe(
      'Order created=8 lookupsLeftEmpty=3 lookupsNotFilled=2 statusesNotGivenBack=5',
    );
  });

  it("gives a verification of a run's records its verdict, in a column of its own", () => {
    const verification = {
      ...forgeRun,
      action: 'forge_verify' as const,
      verdict: 'unstable' as const,
    };
    const [header, line] = auditTrailCsv([verification]).split('\n');
    const byColumn = Object.fromEntries(cells(header).map((name, i) => [name, cells(line)[i]]));

    expect(byColumn).toMatchObject({ Action: 'forge_verify', Verdict: 'unstable' });
  });

  it('quotes every cell, its quotes doubled, so a comma or a quote stays in its cell', () => {
    const line = auditTrailCsv([hostile]).split('\n')[1];

    expect(line.startsWith('"')).toBe(true);
    expect(line).toContain('"note=a ""quoted"", comma"');
  });

  it('writes a cell that begins as a formula after a quote mark, read as text', () => {
    const [header, line] = auditTrailCsv([hostile]).split('\n');
    const byColumn = Object.fromEntries(cells(header).map((name, i) => [name, cells(line)[i]]));

    expect(byColumn['Target org']).toBe(`'=HYPERLINK("http://x","click")`);
    expect(byColumn['Code']).toBe(`'+SUM(A1)`);
  });

  it('leaves the columns of how a run was set up empty for an entry that does not say', () => {
    const [header, line] = auditTrailCsv([hostile]).split('\n');
    const byColumn = Object.fromEntries(cells(header).map((name, i) => [name, cells(line)[i]]));

    expect(byColumn['Anonymized']).toBe('');
    expect(byColumn['Review skipped']).toBe('');
    expect(byColumn['Objects']).toBe('');
  });
});

describe('auditTrailJson', () => {
  it('keeps each entry as the trail holds it, with the filters and the time it was made', () => {
    const file = JSON.parse(
      auditTrailJson(
        [forgeRun],
        { module: 'forge', orgId: undefined, action: 'forge_execute' },
        '2026-10-06T12:00:00.000Z',
      ),
    ) as Record<string, unknown>;

    expect(file).toEqual({
      exportedAt: '2026-10-06T12:00:00.000Z',
      timeZone: 'UTC',
      filter: { module: 'forge', action: 'forge_execute' },
      total: 1,
      entries: [forgeRun],
    });
  });
});
