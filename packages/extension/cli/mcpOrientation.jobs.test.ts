import { describe, expect, it } from 'vitest';
import { commandOf } from './invocation.js';
import { ANY_ORG } from './mcpWriteOrgs.js';
import { runsLeftParts } from './mcpOrientation.js';

/*
 * runs_left beside what the audit names that no file counts: a Bulk API job
 * a run left unanswered, and a mute's lease whose count is not known. Listed
 * in "Left: N run(s)", such a row said nothing of why.
 */

const JOB = '750000000000001AAA';

const answer = (rows: unknown[]) => ({
  tool: 'sandforge-audit',
  mode: 'left',
  org: 'DEV',
  readAt: '2026-12-05T10:00:00.000Z',
  rows,
  notTracked: [],
  unread: [],
  panelRead: false,
  organizationIdKnown: true,
});

const parts = (rows: unknown[]) => ({
  head: [],
  said: [`ran: ${commandOf('audit')} --org DEV --left --json`, 'exit 1: any words'],
  added: [],
  structured: { exitCode: 1, answer: answer(rows) } as Record<string, unknown>,
  answer: answer(rows),
  isError: true,
});

describe('runs_left: what no file counts', () => {
  it('names the Bulk API job a run left unanswered, and the lease whose count is not known', () => {
    const settled = runsLeftParts(
      'DEV',
      1,
      parts([
        {
          kind: 'seed',
          module: 'seed',
          surface: 'cli',
          runId: 'seed-job',
          startedAt: '2026-12-01T10:00:00.000Z',
          state: 'unfinished',
          objects: [],
          jobsUnanswered: [
            { job: JOB, objectApiName: 'Task', rows: 250, at: '2026-12-01T10:02:00.000Z' },
          ],
          takeBack: {
            line: `${commandOf('seed')} --remove /j/seed-runs/seed-job.ndjson --target DEV --preview`,
          },
        },
        {
          kind: 'mute',
          module: 'mute',
          runId: 'killed-assigning',
          startedAt: '2026-12-01T09:00:00.000Z',
          state: 'unfinished',
          objects: [],
          leftUncounted: ['PermissionSetAssignment'],
          takeBack: { line: `${commandOf('audit')} --left --release-mute --org DEV` },
        },
      ]),
      ANY_ORG,
      'linux',
    );

    const said = settled.added.join('\n');
    expect(said).toContain(
      `Bulk API job ${JOB} of 250 Task row(s), 2026-12-01 10:02 UTC, not read back: its removal ` +
        'reads it back by its id first',
    );
    expect(said).toContain('left, count unknown: PermissionSetAssignment');
  });
});
