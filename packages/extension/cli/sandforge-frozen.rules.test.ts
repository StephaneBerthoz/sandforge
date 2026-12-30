import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({
    alias,
    username: 'someone@example.invalid',
    instanceUrl: 'https://source.example.invalid',
    accessToken: 'token',
  })),
  makeConn: vi.fn(
    () =>
      ({
        query: async () => ({
          done: true,
          totalSize: 1,
          records: [{ Id: '00D000000000009AAA', IsSandbox: true }],
        }),
      }) as unknown as Connection,
  ),
}));
/** The refusal a draft is answered with, for a test that sets one. */
const refused = vi.hoisted(() => ({ message: undefined as string | undefined }));
/** The status the panel's handler answers with, for a test that sets one. */
const status = vi.hoisted(() => ({ answer: undefined as Record<string, unknown> | undefined }));
// The panel's handler, as a draft answers: a keep proposed, which the line after it approves.
vi.mock('../src/bridge/handlers/FrozenDatasetHandler.js', () => ({
  FrozenDatasetHandler: class {
    constructor(
      private readonly deps: {
        broker: { postToWebview: (message: Record<string, unknown>) => void };
      },
    ) {}
    setRegistry(): void {}
    setTargetAutomation(): void {}
    setMuteOffered(): void {}
    setRemovalReads(): void {}
    setSaltKeeper(): void {}
    setOtherModuleRuns(): void {}
    async handle(msg: { id: string; type: string }): Promise<boolean> {
      if (msg.type === 'frozen:status' && status.answer !== undefined) {
        this.deps.broker.postToWebview({
          type: 'frozen:status:response',
          correlationId: msg.id,
          payload: { status: status.answer },
        });
      }
      if (msg.type !== 'frozen:rules:draft') return true;
      if (refused.message !== undefined) {
        this.deps.broker.postToWebview({
          type: 'frozen:rules:draft:error',
          correlationId: msg.id,
          payload: { code: 'RULES_INVALID', message: refused.message },
        });
        return true;
      }
      this.deps.broker.postToWebview({
        type: 'frozen:rules:draft:response',
        correlationId: msg.id,
        payload: {
          rulesPath: '/sas/rules.json',
          rulesVersion: '1.0.0',
          created: true,
          objects: 1,
          addedByBasis: { value: 1 },
          proposedKeep: ['Opportunity.Amount'],
          alreadyRuled: 0,
          keptButPersonal: [],
          unread: [],
          toolingRequests: 1,
        },
      });
      return true;
    }
  },
}));

import { RulesFileError } from '../src/modules/frozendataset/rulesFile.js';
import { approveLine } from './frozenRules.js';
import { main, messageLines, parseArgs } from './sandforge-frozen.js';

/** A command line, as `process.argv` hands it over. */
function argv(...args: string[]): string[] {
  return ['node', 'sandforge-frozen.ts', ...args];
}

afterEach(() => {
  refused.message = undefined;
  status.answer = undefined;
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

describe('sandforge frozen rules', () => {
  it('reads the rules file alone, drafts it from the source, or approves its proposals', () => {
    expect(parseArgs(argv('rules', '--config', 'f.json'))).toMatchObject({
      step: 'rules',
      draft: false,
      approve: false,
    });
    expect(
      parseArgs(argv('rules', '--config', 'f.json', '--source', 'SRC', '--draft')),
    ).toMatchObject({ step: 'rules', draft: true, source: 'SRC' });
    expect(
      parseArgs(
        argv('rules', '--config', 'f.json', '--source', 'SRC', '--approve', '--author', 'Kim'),
      ),
    ).toMatchObject({ step: 'rules', approve: true, author: 'Kim' });
  });

  it('refuses a draft or an approval without the source it reads, both at once, and either on another step', () => {
    expect(refuse('rules', '--config', 'f.json', '--draft')).toEqual({
      code: 2,
      message: 'rules --draft reads the source org: give --source.\n',
    });
    expect(refuse('rules', '--config', 'f.json', '--approve').message).toBe(
      'rules --approve reads the source org again: give --source.\n',
    );
    expect(
      refuse('rules', '--config', 'f.json', '--source', 'SRC', '--draft', '--approve').message,
    ).toContain('--draft writes the proposals and --approve approves them once reviewed');
    expect(refuse('extract', '--config', 'f.json', '--source', 'SRC', '--draft').message).toBe(
      '--draft goes with rules. Run with --help.\n',
    );
    expect(refuse('load', '--config', 'f.json', '--target', 'TGT', '--approve').message).toBe(
      '--approve goes with rules. Run with --help.\n',
    );
  });

  it('names after an extraction the fields it cleared for a keep proposed and not approved', () => {
    const lines = messageLines({
      type: 'frozen:extract:response',
      payload: {
        recordCount: 2,
        datasetDir: '/sas/dataset',
        manifest: {
          version: '1.0.0',
          volumetry: { measured: { Opportunity: 2 } },
          coverage: {
            objects: 1,
            truncated: false,
            maxNodes: 50,
            unboundedObjects: [],
            proposedKeepsCleared: ['Opportunity.Amount'],
            valuesNotKept: [{ field: 'Case.Level__c', values: 3 }],
          },
        },
      },
    });

    expect(lines).toContain(
      'cleared, a keep proposed and not approved: Opportunity.Amount — approve them with ' +
        'rules --approve, then extract again',
    );
    expect(lines.join('\n')).toContain('or an address or a phone number: Case.Level__c (3)');
  });

  it("prints a draft's and an approval's answer, and their refusals", () => {
    const drafted = messageLines({
      type: 'frozen:rules:draft:response',
      payload: {
        rulesPath: '/sas/rules.json',
        rulesVersion: '1.0.0',
        created: true,
        objects: 1,
        addedByBasis: { value: 1 },
        proposedKeep: ['Opportunity.Amount'],
        alreadyRuled: 0,
        keptButPersonal: [],
        unread: [],
        toolingRequests: 1,
      },
    });
    expect(drafted[0]).toContain('rules drafted from the org into /sas/rules.json');
    expect(drafted).toContain(
      '  1 value(s) — keep proposed, cleared until approved: Opportunity.Amount',
    );

    const approved = messageLines({
      type: 'frozen:rules:approve:response',
      payload: {
        rulesPath: '/sas/rules.json',
        rulesVersion: '1.1.0',
        approvedBy: 'Kim',
        approvedAt: '2026-12-03T10:00:00.000Z',
        approved: ['Opportunity.Amount'],
        personal: [],
        unread: [],
        notProposed: [],
        notPending: [],
      },
    });
    expect(approved[0]).toContain('1 keep(s) approved by Kim');

    expect(
      messageLines({
        type: 'frozen:rules:draft:error',
        payload: { message: 'No selection found', code: 'SELECTION_MISSING' },
      }),
    ).toEqual(['! frozen:rules:draft:error: No selection found [SELECTION_MISSING]']);
  });
});

describe('sandforge frozen rules --draft', () => {
  it('gives the line that approves with the sas the draft was given', async () => {
    // Run for real with --sas-dir, the line it printed read the sas in the
    // home folder: followed as printed, the approval read another store.
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-rules-'));
    const sas = join(dir, 'gate sas');
    const configPath = join(dir, 'frozen.json');
    writeFileSync(configPath, JSON.stringify({ rootObject: 'Account', axes: [], edgeCases: [] }));
    let stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    try {
      await main(
        argv('rules', '--config', configPath, '--source', 'SRC', '--draft', '--sas-dir', sas),
      );

      expect(stdout).toContain(`${approveLine(configPath, 'SRC', sas)}\n`);
      expect(stdout).toContain(' --sas-dir ');
    } finally {
      process.exitCode = undefined;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names each fault of a rules file it cannot read on its own line', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-rules-'));
    const configPath = join(dir, 'frozen.json');
    writeFileSync(configPath, JSON.stringify({ rootObject: 'Account', axes: [], edgeCases: [] }));
    refused.message = new RulesFileError('Invalid rules file', [
      'rules.0.action: not an action',
      'rules.4.field: missing',
    ]).message;
    let stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    try {
      await main(argv('rules', '--config', configPath, '--source', 'SRC', '--draft'));

      expect(stdout).toContain(
        '! frozen:rules:draft:error: Invalid rules file:\n- rules.0.action: not an action\n' +
          '- rules.4.field: missing [RULES_INVALID]\n',
      );
    } finally {
      process.exitCode = undefined;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('sandforge frozen rules', () => {
  it('says first that the dataset an earlier version froze holds real addresses, and to extract it again, and names the files it could not read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-rules-'));
    const configPath = join(dir, 'frozen.json');
    writeFileSync(configPath, JSON.stringify({ rootObject: 'Case', axes: [], edgeCases: [] }));
    status.answer = {
      manifest: {
        contactPointsKept: [
          { field: 'EmailMessage.ValidatedFromAddress', kind: 'email', values: 12 },
        ],
        contactPointsUnread: ['Case'],
      },
      rules: { path: '/sas/rules.json', found: true, rulesVersion: '1.0.0', ruleCount: 1 },
    };
    let stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    try {
      await main(argv('rules', '--config', configPath, '--sas-dir', join(dir, 'sas')));

      const said = stdout.indexOf(
        '! the dataset holds, as its source does: 12 email address(es) in ' +
          'EmailMessage.ValidatedFromAddress.',
      );
      expect(said).toBeGreaterThan(-1);
      expect(stdout).toContain('Extract it again, and replace the copies already shared.');
      const unread = stdout.indexOf("! the dataset's files of Case could not be read.");
      expect(unread).toBeGreaterThan(said);
      expect(stdout.indexOf('rules file: /sas/rules.json')).toBeGreaterThan(unread);
    } finally {
      process.exitCode = undefined;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
