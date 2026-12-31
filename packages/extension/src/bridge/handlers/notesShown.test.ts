import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/*
 * What an act says one line at a time in the log alone. A rewind listed there
 * what it could not read, keep or give back, the command line printed it, and
 * the page said "success" beside its counts. Each loop of a handler that does
 * nothing but log is named here with where the page of its act says the same:
 * a new one is refused until it has its place.
 */

const HANDLERS = __dirname;
const WEBVIEW = path.join(HANDLERS, '..', '..', '..', '..', 'webview', 'src');

/** Where a page is told what a loop logs. */
type Told =
  /** The handler sends the list itself: what its source holds. */
  | { sent: string }
  /** A page says it in words of its own: its file, and what it holds. */
  | { page: string; says: string };

/** Each such loop: by its handler, what it goes through. */
const LOGGED_ONE_BY_ONE: Readonly<Record<string, Readonly<Record<string, Told>>>> = {
  'AutomationHandler.ts': {
    // A confirmation taken back: its step asks for one again.
    revoked: { page: 'pages/Automation/RewindStepConfirm.tsx', says: 'rewindConfirmLead' },
  },
  'AutopilotHandler.ts': {
    // Said in the question the run asks before it writes.
    "emails.checks.filter((c) => c.verdict === 'unread')": { sent: 'emails.checks' },
  },
  'CheckpointHandler.ts': {
    untold: { sent: 'notices: untold.map(actNote)' },
    notes: { sent: 'const notices = notes.map(actNote)' },
    'read.unreadable': { sent: 'notices: leftOut.map(actNote)' },
    busy: { page: 'pages/DataOps/LocalCopiesBefore.tsx', says: 'checkpointsBusy' },
    // Deleted on the day their list has said since they were taken, or rewound.
    'swept.checkpoints': { page: 'pages/Checkpoint/CheckpointList.tsx', says: 'keptUntil' },
    'swept.journals': { page: 'pages/Checkpoint/CheckpointList.tsx', says: 'undoUntil' },
    'swept.skipped': { page: 'pages/Checkpoint/CheckpointList.tsx', says: 'keptUntil' },
    'result.removedJournals ?? []': {
      page: 'pages/Checkpoint/CheckpointList.tsx',
      says: 'undoUntil',
    },
  },
  'DataOpsBackupsHandler.ts': {
    'found.unread': { page: 'pages/DataOps/LocalCopiesBefore.tsx', says: 'dataops.copies.unread' },
  },
  'DataOpsCleanupHandler.ts': {
    'muteLines(given.back, target)': { sent: 'mutedAutomation' },
  },
  'DataOpsComplianceHandler.ts': {
    'muteLines(given.back, target)': { sent: 'mutedAutomation' },
  },
  'DataOpsHandler.ts': {
    'muteLines(released, this.orgNameOf(orgId))': { sent: 'mutedAutomation' },
    'notesWords(objects)': { page: 'pages/DataOps/BackupNotes.tsx', says: 'BackupObjectNotes' },
    'slice ? [] : notesWords([read])': {
      page: 'pages/DataOps/BackupNotes.tsx',
      says: 'BackupObjectNotes',
    },
    // What no one may write, a value the restore could not have changed, is in the log alone.
    'going.said': { page: 'pages/DataOps/RestoreValuesRefused.tsx', says: 'restoreLeftOut' },
    // The volume, which the page counted before Start.
    'check.warnings': { page: 'pages/DataOps/AnonymizePanel.tsx', says: 'recordCount' },
    notLookedFor: { page: 'pages/DataOps/AnonymizePanel.tsx', says: 'lateNotCounted' },
  },
  'ForgeHandler.ts': {
    'inFlightLines(reconciled, targetName)': {
      sent: "callsLookedForNotices(reconciled, targetName, 'resume')",
    },
    "inFlightLines(reconciled, org, 'removal')": {
      sent: "callsLookedForNotices(reconciled, org, 'removal')",
    },
    // Its records are held back, and their record type named.
    'namespaceMismatches(sourceTypes, targetTypes)': {
      page: 'pages/Forge/ReviewGapsTab.tsx',
      says: 'record_type_unmapped',
    },
  },
  'OrgHandler.ts': {
    unreadable: { sent: 'orgs.map((org) => `${orgDisplayName(org)} (${org.reason})`)' },
  },
  'RecoveryHandler.ts': { 'read.notes': { sent: '...noticesOf(read.notes)' } },
  'ReportsHandler.ts': {
    'inventory.unread': { page: 'pages/Reports/InThisOrg.tsx', says: 'reports.inThisOrg.unread' },
  },
  'SeedCloneHandler.ts': {
    'emails?.unknown ?? []': { page: 'pages/Seed/SeedAutomationNotice.tsx', says: 'emailsUnread' },
  },
  'SeedOpsHandler.ts': {
    'emails.unknown ?? []': { page: 'pages/Seed/SeedAutomationNotice.tsx', says: 'emailsUnread' },
    automation: { page: 'pages/Seed/SeedAutomationNotice.tsx', says: 'seed.automation' },
  },
  'SeedRemovalHandler.ts': {
    'jobAnsweredLines(context, answered)': { sent: 'states' },
    said: { sent: 'notices: said.map(actNote)' },
  },
  'SyncRemovalHandler.ts': {
    'jobAnsweredLines(context, answered)': { sent: 'states' },
    // Those it notifies apart are not said twice.
    said: { sent: 'said.filter((note) => !notified.has(note)).map(actNote)' },
  },
};

/** Whether `node` is a call that writes a line in the log. */
function isLogged(node: ts.Node): boolean {
  const call = ts.isExpressionStatement(node) ? node.expression : node;
  return (
    ts.isCallExpression(call) && /(?:^|\.)(?:log|say|warn|info)$/.test(call.expression.getText())
  );
}

/** Whether a loop does nothing but log what it goes through. */
function onlyLogs(body: ts.Node | undefined): boolean {
  if (!body) return false;
  return ts.isBlock(body)
    ? body.statements.length > 0 && body.statements.every(isLogged)
    : isLogged(body);
}

/** What the loops of `source` that only log go through, as it is written there. */
function loggedOneByOne(source: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isForOfStatement(node) && onlyLogs(node.statement)) {
      found.push(node.expression.getText().replace(/\s+/g, ' '));
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'forEach'
    ) {
      const [each] = node.arguments;
      if (each && ts.isArrowFunction(each) && onlyLogs(each.body)) {
        found.push(node.expression.expression.getText().replace(/\s+/g, ' '));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('handler.ts', source, ts.ScriptTarget.Latest, true));
  return found;
}

describe('what a handler logs a line at a time', () => {
  const handlers = readdirSync(HANDLERS, { recursive: true, encoding: 'utf8' })
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => file.endsWith('.ts') && !/\.test\.ts$|\.fixtures\.ts$/.test(file));
  const source = (file: string): string => readFileSync(path.join(HANDLERS, file), 'utf8');

  it('has a place on the page of its act, and names no loop that is gone', () => {
    const logged = handlers.flatMap((file) =>
      loggedOneByOne(source(file)).map((through) => `${file}: ${through}`),
    );
    const placed = Object.entries(LOGGED_ONE_BY_ONE).flatMap(([file, loops]) =>
      Object.keys(loops).map((through) => `${file}: ${through}`),
    );
    expect([...new Set(logged)].sort()).toEqual(placed.sort());
  });

  it.each(
    Object.entries(LOGGED_ONE_BY_ONE).flatMap(([file, loops]) =>
      Object.entries(loops).map(([through, told]) => [file, through, told] as const),
    ),
  )('%s, %s: is told to a page', (file, _through, told) => {
    if ('sent' in told) {
      expect(source(file).includes(told.sent), told.sent).toBe(true);
      return;
    }
    const page = path.join(WEBVIEW, ...told.page.split('/'));
    expect(existsSync(page), told.page).toBe(true);
    expect(readFileSync(page, 'utf8').includes(told.says), told.says).toBe(true);
  });

  it('finds a loop that only logs, and not one that does more', () => {
    expect(
      loggedOneByOne(`
        for (const note of ended.notes) this.deps.log(note);
        for (const note of kept) { this.deps.log(note); sent.push(note); }
        left.forEach((note) => logger.warn(note));
        for (const row of rows) sent.push(row);
      `),
    ).toEqual(['ended.notes', 'left']);
  });
});
