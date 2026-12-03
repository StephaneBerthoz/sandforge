import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMPARE_DATA_TIMEOUT_MS } from '@sandforge/shared';
import type { CompareDataComparison, SalesforceOrg } from '@sandforge/shared';
import type { PanelAnswer, PanelHost, PanelRequest } from './panelHost.js';
import { commandOf } from './invocation.js';
import { compareExitCode, describeAnswer, main, parseArgs } from './sandforge-compare.js';

/** A command line, as `process.argv` hands it over. */
function argv(...args: string[]): string[] {
  return ['node', 'sandforge-compare.ts', ...args];
}

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Two orgs whose data differ on every count the comparison reads. */
function differing(): CompareDataComparison {
  return {
    objects: [
      { objectApiName: 'Invoice__c', source: 1204, target: 0, counted: true },
      { objectApiName: 'Contact', source: 3542, target: 120, counted: false },
    ],
    notRecounted: 0,
    traits: {
      personAccounts: { source: 'on', target: 'off' },
      multiCurrency: { source: 'on', target: 'on' },
      stateCountryPicklists: { source: 'off', target: 'off' },
      currenciesInactiveInTarget: ['GBP'],
    },
    recordTypes: [
      { objectApiName: 'Account', recordType: 'Partner', sourceRecords: 12, inTarget: 'absent' },
    ],
    recordTypesUnread: [],
    customSettings: [{ objectApiName: 'Endpoints__c', source: 3, target: 'absent' }],
    customSettingsUncounted: 0,
    readAt: '2026-12-03T10:00:00.000Z',
  };
}

/** Two orgs alike on every count the comparison reads. */
function alike(): CompareDataComparison {
  return {
    ...differing(),
    objects: [{ objectApiName: 'Contact', source: 3542, target: 3542, counted: false }],
    traits: {
      personAccounts: { source: 'off', target: 'off' },
      multiCurrency: { source: 'off', target: 'off' },
      stateCountryPicklists: { source: 'off', target: 'off' },
      currenciesInactiveInTarget: null,
    },
    recordTypes: [],
    customSettings: [],
  };
}

/** The page's answer to compare:data. */
function answered(data: CompareDataComparison): PanelAnswer {
  return {
    outcome: 'answered',
    message: { id: 'r', type: 'compare:data:response', timestamp: 0, payload: { data } },
    elapsedMs: 2_300,
    late: false,
  };
}

describe('parseArgs, comparing the data', () => {
  it('sends the comparison of the data when asked, and not by default', () => {
    expect(
      parseArgs(argv('--source', 'SRC', '--target', 'TGT', '--op', 'data')).operations,
    ).toEqual(['data']);
    expect(parseArgs(argv('--source', 'SRC', '--target', 'TGT')).operations).not.toContain('data');
  });

  it('takes --fail-on-drift beside the comparison of the data, with no category', () => {
    const args = parseArgs(
      argv('--source', 'SRC', '--target', 'TGT', '--op', 'data', '--fail-on-drift'),
    );
    expect(args.failOnDrift).toBe(true);
  });
});

describe('describeAnswer for the data', () => {
  it('says each object the target holds none of first, counted or approximate, then the rest', () => {
    const lines = describeAnswer('data', answered(differing()));
    expect(lines[0]).toBe('compare:data  answered in 2.3s');
    expect(lines).toContain(
      '  objects holding records in either org: 2; the source holds records of 1 the target holds none of',
    );
    expect(lines).toContain('    Invoice__c: 1204 in the source, 0 in the target (counted now)');
    expect(lines).toContain(
      "  in both: Contact ≈3542 | ≈120 (≈ the orgs' own figures, which may lag behind a write)",
    );
  });

  it('names each feature the target lacks, with the setting an administrator turns on', () => {
    const lines = describeAnswer('data', answered(differing())).join('\n');
    expect(lines).toContain('person accounts: on | off');
    expect(lines).toMatch(/person accounts: on \| off — .*Salesforce Support turns them on/);
    expect(lines).toContain('currencies active in the source and not in the target: GBP');
    expect(lines).toContain('Manage Currencies');
  });

  it('names the record types and custom settings the target lacks, by name and count alone', () => {
    const lines = describeAnswer('data', answered(differing())).join('\n');
    expect(lines).toContain('Account.Partner: 12 records of the source, absent from the target');
    expect(lines).toContain('Endpoints__c: 3 rows in the source, absent from the target');
  });

  it('says when the two orgs hold alike everything it reads', () => {
    const lines = describeAnswer('data', answered(alike()));
    expect(lines).toContain('  the target holds what the source holds, on everything compared');
  });
});

describe('the exit code of a comparison of the data', () => {
  it('reads the data whatever it found, and exits 3 on a gap with --fail-on-drift', () => {
    const data = (d: CompareDataComparison) => [{ op: 'data' as const, answer: answered(d) }];
    expect(compareExitCode(data(differing()))).toBe(0);
    expect(compareExitCode(data(differing()), true)).toBe(3);
    expect(compareExitCode(data(alike()), true)).toBe(0);
  });
});

describe('main, comparing the data', () => {
  /** A host that answers compare:data with `data`, and keeps what it was sent. */
  function hostAnswering(data: CompareDataComparison): { host: PanelHost; sent: PanelRequest[] } {
    const sent: PanelRequest[] = [];
    const org = (id: string): SalesforceOrg =>
      ({ id, orgType: 'Sandbox' }) as unknown as SalesforceOrg;
    return {
      sent,
      host: {
        posted: [],
        connect: (alias) => Promise.resolve(org(`${alias}-id`)),
        request: (request) => {
          sent.push(request);
          return Promise.resolve(answered(data));
        },
      },
    };
  }

  async function run(data: CompareDataComparison, ...args: string[]) {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-compare-data-'));
    dirs.push(dir);
    const { host, sent } = hostAnswering(data);
    let stdout = '';
    let stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    await main(
      argv('--source', 'SRC', '--target', 'TGT', '--store', dir, '--op', 'data', ...args),
      { createHost: () => host },
    );
    return { stdout, stderr, sent, code: Number(process.exitCode ?? 0) };
  }

  it('waits for the data as long as the page does, and gives the line that fills a gap', async () => {
    const { stdout, sent } = await run(differing());
    expect(sent).toEqual([
      {
        type: 'compare:data',
        payload: { sourceOrgId: 'SRC-id', targetOrgId: 'TGT-id' },
        timeoutMs: COMPARE_DATA_TIMEOUT_MS,
      },
    ]);
    expect(stdout).toContain(`${commandOf('clone')} --object Invoice__c --source SRC --target TGT`);
  });

  it('carries the gaps beside the answer with --json, and exits 3 on one with --fail-on-drift', async () => {
    const { stdout, code } = await run(differing(), '--json', '--fail-on-drift');
    const out = JSON.parse(stdout) as { results: Array<{ op: string; gaps?: unknown }> };
    expect(out.results[0]?.gaps).toEqual({
      emptyObjects: 1,
      features: 1,
      currencies: 1,
      recordTypes: 1,
      customSettings: 1,
      total: 5,
    });
    expect(code).toBe(3);
  });
});
