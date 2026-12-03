import { describe, it, expect, vi, afterEach } from 'vitest';
import { join } from 'node:path';
import { parseArgs, pageRequest, describeAnswer, monitorExitCode } from './sandforge-monitor.js';

/** A command line, as `process.argv` hands it over. */
function argv(...args: string[]): string[] {
  return ['node', 'sandforge-monitor.ts', ...args];
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** Run a parse that is meant to be refused, and report the exit. */
function refuse(...args: string[]): { code: number | undefined; message: string } {
  let code: number | undefined;
  let message = '';
  vi.spyOn(process, 'exit').mockImplementation(((c?: number) => {
    code = c;
    throw new Error('exit');
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    message += chunk;
    return true;
  }) as never);
  try {
    parseArgs(argv(...args));
  } catch {
    // `process.exit` is stubbed to throw so the parse stops where it would.
  }
  return { code, message };
}

describe('parseArgs', () => {
  it('reads every request the page sends when none is named', () => {
    const args = parseArgs(argv('--org', 'TGT'));
    expect(args.orgs).toEqual(['TGT']);
    expect(args.operations).toEqual([
      'refresh',
      'live-operations',
      'storage',
      'deployments',
      'api-usage',
      'error-logs',
      'sandbox-refresh',
      'alerts',
    ]);
    expect(args.repeat).toBe(1);
  });

  it('reads several orgs, to be read in turn from one host', () => {
    expect(parseArgs(argv('--org', 'SRC', '--org', 'TGT')).orgs).toEqual(['SRC', 'TGT']);
  });

  it('reads the requests asked for and how many passes', () => {
    const args = parseArgs(
      argv('--org', 'T', '--op', 'refresh', '--op', 'alerts', '--repeat', '3'),
    );
    expect(args.operations).toEqual(['refresh', 'alerts']);
    expect(args.repeat).toBe(3);
  });

  it('acts on an alert and does nothing else when that is all it is given', () => {
    const args = parseArgs(argv('--org', 'T', '--acknowledge', 'alert-9'));
    expect(args.acknowledge).toEqual(['alert-9']);
    expect(args.operations).toEqual([]);
  });

  it('refuses to open a browser', () => {
    const { code, message } = refuse('--org', 'T', '--op', 'open-apex-jobs');
    expect(code).toBe(2);
    expect(message).toContain('browser');
  });

  it('names the sf command that opens the Apex Jobs page, for the org the line names', () => {
    const { message } = refuse('--org', 'TGT', '--op', 'open-apex-jobs');
    expect(message).toContain(
      'sf org open --target-org TGT --path /lightning/setup/AsyncApexJobs/home',
    );
  });

  it.each([
    ['sessions', 'login sessions'],
    ['apex-insights', 'estimated from the size of each log'],
  ])('refuses %s, removed from the Monitor, saying why and what it still reads', (op, why) => {
    const { code, message } = refuse('--org', 'T', '--op', op);
    expect(code).toBe(2);
    expect(message).toContain(`--op ${op} was removed from the Monitor`);
    expect(message).toContain(why);
    expect(message).toContain(
      'refresh, live-operations, storage, deployments, api-usage, error-logs, sandbox-refresh, alerts',
    );
  });

  it('refuses a request the page does not send', () => {
    expect(refuse('--org', 'T', '--op', 'deploy').code).toBe(2);
  });

  it('refuses a line with no org', () => {
    expect(refuse('--op', 'refresh').code).toBe(2);
  });

  it('refuses a repeat that is not a whole number from one', () => {
    expect(refuse('--org', 'T', '--repeat', '0').code).toBe(2);
  });
});

describe('pageRequest', () => {
  it('asks for a refresh the way the page does, answered on monitor:data', () => {
    expect(pageRequest('refresh', 'org-1')).toEqual({
      type: 'monitor:refresh',
      payload: { orgId: 'org-1' },
      responseType: 'monitor:data',
    });
  });

  it('sends the alerts and live operations requests with no payload, as the page does', () => {
    expect(pageRequest('alerts', 'org-1')).toEqual({
      type: 'monitor:alerts',
      responseType: 'monitor:alerts:result',
    });
    expect(pageRequest('live-operations', 'org-1')).toEqual({ type: 'monitor:live-operations' });
  });
});

describe('describeAnswer', () => {
  it('tells the alerts of the org on screen from the ones of another org', () => {
    const lines = describeAnswer(
      'monitor:alerts',
      'alerts',
      {
        outcome: 'answered',
        elapsedMs: 5,
        late: false,
        message: {
          id: 'r1',
          type: 'monitor:alerts:result',
          timestamp: 0,
          payload: {
            alerts: [
              { id: 'a1', status: 'active', orgId: 'org-1', message: 'mine' },
              { id: 'a2', status: 'active', orgId: 'org-2', message: 'theirs' },
            ],
            history: [],
          },
        },
      },
      'org-1',
    );
    expect(lines[1]).toContain('2 active alert(s), 1 of this org');
    expect(lines).toContain('    a2 active another org: theirs');
  });

  /** An answered request whose payload is `payload`. */
  function answered(type: string, payload: Record<string, unknown>) {
    return {
      outcome: 'answered' as const,
      elapsedMs: 5,
      late: false,
      message: { id: 'r1', type, timestamp: 0, payload },
    };
  }

  it('says where a list stops when its read came back full, as the page does', () => {
    const deployments = Array.from({ length: 3 }, (_, i) => ({
      status: 'Succeeded',
      startDate: `2026-03-1${i}`,
      componentCount: 1,
    }));
    const [, full] = describeAnswer(
      'monitor:deployments',
      'deployments',
      answered('monitor:deployments:response', { deployments, truncated: true }),
    );
    const [, complete] = describeAnswer(
      'monitor:deployments',
      'deployments',
      answered('monitor:deployments:response', { deployments, truncated: false }),
    );

    expect(full).toBe('  3 deployment(s); the list stops at 3');
    expect(complete).toBe('  3 deployment(s)');
  });

  it('prints the one score the page shows, the health check’s, and says when it was not read', () => {
    const scoreLine = (healthScore: number | null): string | undefined =>
      describeAnswer(
        'monitor:refresh',
        'refresh',
        answered('monitor:data', { healthScore, limits: [], jobs: [] }),
      )[1];

    expect(scoreLine(83)).toMatch(/^ {2}health score 83; 0 limit\(s\)/);
    // It printed "health score null".
    expect(scoreLine(null)).toMatch(/^ {2}health score not read; 0 limit\(s\)/);
  });

  it('says how many of the latest jobs the failed ones were counted among, as the page does', () => {
    const lines = describeAnswer(
      'monitor:refresh',
      'refresh',
      answered('monitor:data', {
        healthScore: 90,
        limits: [],
        jobs: [],
        orgHealthStatus: {
          overall: 'healthy',
          apiLimitsStatus: 'ok',
          storageStatus: 'ok',
          failedJobs: 2,
          failedJobsOutOf: 50,
          recentErrorLogs: 0,
        },
      }),
    );

    expect(lines.find((line) => line.includes('health check'))).toContain(
      'failed jobs 2 of the 50 latest, recent error logs 0',
    );
  });

  /** The org line of a refresh answer about an org of type `type`, created on `createdDate`. */
  function orgLine(type: string, createdDate: string): string | undefined {
    return describeAnswer(
      'monitor:refresh',
      'refresh',
      answered('monitor:data', {
        healthScore: 90,
        limits: [],
        jobs: [],
        orgInfo: {
          type,
          edition: 'Enterprise Edition',
          instanceName: 'CS1',
          apiVersion: '66.0',
          createdDate,
          userCount: 3,
          customObjectCount: 1,
          apexClassCount: 2,
          flowCount: 0,
        },
      }),
    ).find((line) => line.startsWith('  org:'));
  }

  it('leaves out the creation date a sandbox answers with, which is its production org’s', () => {
    // A refresh copies production's date into the sandbox; the panel has left
    // it out since 1.35, and this line printed it as the sandbox's own.
    const line = orgLine('Sandbox', '2015-04-02T09:12:00.000Z');

    expect(line).toContain('type Sandbox');
    expect(line).not.toContain('created');
    expect(line).not.toContain('2015-04-02');
    expect(line).toContain('users 3');
  });

  it('prints the creation date of an org that is not a sandbox', () => {
    expect(orgLine('Production', '2015-04-02T09:12:00.000Z')).toContain(
      'created 2015-04-02T09:12:00.000Z, users 3',
    );
  });

  it('says how many counted objects the storage list stops short of', () => {
    const [, head] = describeAnswer(
      'monitor:storage',
      'storage',
      answered('monitor:storage:response', {
        objects: [{ objectName: 'ObjectPermissions', recordCount: 37000 }],
        totalRecords: 133989,
        objectCount: 216,
      }),
    );

    expect(head).toBe('  1 of 216 object(s) holding records listed, total 133989 record(s)');
  });

  it('says what to do when nothing came back in time: a longer --wait, or fewer --op', () => {
    const lines = describeAnswer('monitor:storage', 'storage', {
      outcome: 'unanswered',
      elapsedMs: 300_000,
      late: true,
    });
    expect(lines).toContain(
      '  nothing came back in 300 s: give a longer --wait, or read fewer requests at once with --op',
    );
  });

  it('says an answer past the page timeout was dropped by the page', () => {
    const [head] = describeAnswer('monitor:refresh', 'refresh', {
      outcome: 'answered',
      elapsedMs: 31_000,
      late: true,
    });
    expect(head).toContain('the page dropped it');
  });
});

describe('the exit code of a read', () => {
  it('exits 1 when a read failed, was refused or was not answered, where it exited 0', () => {
    const read = (outcome: 'answered' | 'failed' | 'refused' | 'unanswered') => ({
      outcome,
      elapsedMs: 10,
      late: false,
    });
    expect(monitorExitCode([read('answered'), read('answered')])).toBe(0);
    expect(monitorExitCode([read('answered'), read('failed')])).toBe(1);
    expect(monitorExitCode([read('refused')])).toBe(1);
    expect(monitorExitCode([read('unanswered')])).toBe(1);
  });

  it('keeps its store in the folder SANDFORGE_JOURNAL_DIR names, where it was a shared temp folder', () => {
    expect(parseArgs(argv('--org', 'TGT')).storeDir).toBe(
      join(String(process.env['SANDFORGE_JOURNAL_DIR']), 'monitor'),
    );
  });

  it('refuses --org=TGT, which it dropped, and a misspelt flag', () => {
    expect(refuse('--org=TGT').code).toBe(2);
    expect(refuse('--org', 'TGT', '--jsn').code).toBe(2);
  });
});
