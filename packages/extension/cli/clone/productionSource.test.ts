import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Connection } from 'jsforce';

vi.mock('../../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));

import { parseArgs } from './args';
import { typeOrg, type TypedOrg } from './remove';
import {
  readsSource,
  resumeAnonymizedWords,
  sourceAnonymizationOf,
  sourceRuleOf,
  typedOnce,
  type SourceRule,
} from './productionSource';

/*
 * Whether a clone anonymizes, from its line and its source: read through the
 * line's own parser and the typing the clone gives its target, against an org
 * that answers the two statements `typeOrg` sends as an org answers them.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const RECORD = '001000000000001AAA';
const ORG_ID = '00D000000000001AAA';

/** What the source says it is: a sandbox, a Developer Edition, a production org, or nothing it can be told by. */
type SourceKind = 'sandbox' | 'developer' | 'production' | 'noRecord' | 'unreadable';

/**
 * An org answering `typeOrg` as Salesforce does: `IsSandbox` from its
 * Organization record, then, of an org that is not a sandbox, its edition.
 * No record, or a query refused, leaves it untold.
 */
function orgOf(kind: SourceKind): { conn: Connection; sent: string[] } {
  const sent: string[] = [];
  const conn = {
    query: async (soql: string) => {
      sent.push(soql);
      if (kind === 'unreadable') {
        throw new Error('INVALID_SESSION_ID: Session expired or invalid');
      }
      if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
        return {
          totalSize: kind === 'noRecord' ? 0 : 1,
          done: true,
          records: kind === 'noRecord' ? [] : [{ Id: ORG_ID, IsSandbox: kind === 'sandbox' }],
        };
      }
      if (soql === 'SELECT OrganizationType FROM Organization LIMIT 1') {
        return {
          totalSize: 1,
          done: true,
          records: [
            { OrganizationType: kind === 'developer' ? 'Developer Edition' : 'Enterprise Edition' },
          ],
        };
      }
      throw new Error(`unexpected statement: ${soql}`);
    },
  };
  return { conn: conn as unknown as Connection, sent };
}

let dir: string;
let stderr: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-production-source-'));
  stderr = '';
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(typeof code === 'number' ? code : undefined);
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** A template the panel exported, of a record, anonymizing or not. */
function templateFile(anonymizes: boolean): string {
  const path = join(dir, `tpl-${String(anonymizes)}.json`);
  writeFileSync(
    path,
    JSON.stringify({
      id: 'tpl-1',
      name: 'Accounts',
      description: '',
      config: {
        inputMode: 'record',
        recordId: RECORD,
        depth: 'direct',
        anonymizePII: anonymizes,
        skipEmpty: true,
        batchSize: 'auto',
      },
      ...(anonymizes ? { anonymization: { rules: { email: 'fake' } } } : {}),
      objectCount: 1,
      recordCount: 1,
      createdAt: '2026-10-01T08:00:00.000Z',
      lastUsedAt: '2026-10-01T08:00:00.000Z',
    }),
    'utf8',
  );
  return path;
}

/** The line of a clone, as its parser reads it. */
function lineOf(words: string[], env: NodeJS.ProcessEnv = {}) {
  return parseArgs(
    ['node', 'sandforge-clone.ts', '--source', 'SRC', '--target', 'TGT', ...words],
    env,
  );
}

type Depth = 'scoped' | 'whole';
type Flag = 'none' | '--anonymize' | '--no-anonymize';
type Template = 'none' | 'anonymizes' | 'does not';

/** The words of a clone of one depth, one flag and one template. */
function wordsOf(depth: Depth, flag: Flag, template: Template): string[] {
  return [
    ...(depth === 'whole'
      ? ['--depth', 'all']
      : template === 'none'
        ? ['--record', RECORD]
        : ['--template', templateFile(template === 'anonymizes')]),
    ...(flag === 'none' ? [] : [flag]),
  ];
}

const PRODUCTION_WHY =
  'SRC being a production org (--no-anonymize copies its personal data as it is)';

/** What the rule says of each case: whether the run anonymizes, and why when the source made it. */
function expected(flag: Flag, template: Template, source: SourceKind): SourceRule {
  if (flag === '--anonymize') return { anonymize: true };
  if (flag === '--no-anonymize') return { anonymize: false };
  if (template === 'anonymizes') return { anonymize: true };
  if (source === 'sandbox' || source === 'developer') return { anonymize: false };
  if (source === 'production') return { anonymize: true, why: PRODUCTION_WHY };
  return {
    anonymize: true,
    why:
      'SRC could not be told from a production org (its Organization record could not be read: ' +
      (source === 'noRecord'
        ? 'The org gave no Organization record: whether it is a sandbox cannot be told'
        : 'INVALID_SESSION_ID: Session expired or invalid') +
      '; --no-anonymize copies its personal data as it is)',
  };
}

describe('the rule of a production source', () => {
  const sources: SourceKind[] = ['sandbox', 'developer', 'production', 'noRecord', 'unreadable'];
  const flags: Flag[] = ['none', '--anonymize', '--no-anonymize'];
  const cases: Array<[Depth, SourceKind, Flag, Template]> = [];
  for (const source of sources) {
    for (const flag of flags) {
      for (const template of ['none', 'anonymizes', 'does not'] as const) {
        cases.push(['scoped', source, flag, template]);
      }
      cases.push(['whole', source, flag, 'none']);
    }
  }

  it.each(cases)(
    'a %s clone from a %s source, flag %s, template %s: anonymizes as the table says, the source read only when the line leaves it open',
    async (depth, source, flag, template) => {
      const args = lineOf(wordsOf(depth, flag, template));
      const org = orgOf(source);
      const typeSource = vi.fn(() => typeOrg(org.conn));
      const wholeOrg = depth === 'whole';
      const open = flag === 'none' && template !== 'anonymizes';

      if (wholeOrg && (source === 'noRecord' || source === 'unreadable')) {
        // A clone of the whole org lets the read fail the run, as it did.
        await expect(sourceAnonymizationOf(args, true, typeSource)).rejects.toThrow(
          source === 'noRecord' ? 'The org gave no Organization record' : 'INVALID_SESSION_ID',
        );
        return;
      }
      const ruled = await sourceAnonymizationOf(args, wholeOrg, typeSource);

      expect(ruled.rule).toEqual(expected(flag, template, source));
      expect(readsSource(args, wholeOrg)).toBe(wholeOrg || open);
      expect(typeSource).toHaveBeenCalledTimes(wholeOrg || open ? 1 : 0);
      if (wholeOrg || open) {
        expect(org.sent[0]).toBe('SELECT Id, IsSandbox FROM Organization LIMIT 1');
      } else {
        expect(org.sent).toEqual([]);
      }
      if (typeSource.mock.calls.length > 0 && source !== 'noRecord' && source !== 'unreadable') {
        expect(ruled.typed?.id).toBe(ORG_ID);
      } else {
        expect(ruled.typed).toBeUndefined();
      }
    },
  );

  it('anonymizes a production source unasked at every depth, where a record from one was copied as read', async () => {
    for (const words of [
      ['--record', RECORD],
      ['--query', 'SELECT Id FROM Account LIMIT 5'],
      ['--object', 'Account'],
    ]) {
      const ruled = await sourceAnonymizationOf(lineOf(words), false, () =>
        typeOrg(orgOf('production').conn),
      );
      expect(ruled.rule).toEqual({ anonymize: true, why: PRODUCTION_WHY });
    }
  });

  it('decides in the mode everything without reading the source, the variable as the flag', async () => {
    for (const [words, env] of [
      [['--record', RECORD, '--anonymize-everything'], {}],
      [['--record', RECORD], { SANDFORGE_ANONYMIZATION: 'everything' }],
    ] as const) {
      const typeSource = vi.fn(() => typeOrg(orgOf('production').conn));
      const ruled = await sourceAnonymizationOf(lineOf([...words], env), false, typeSource);
      expect(ruled.rule).toEqual({ anonymize: true });
      expect(typeSource).not.toHaveBeenCalled();
    }
  });
});

describe('--files from a source the rule anonymizes', () => {
  /** The rule of a line with these words, from a source of this kind. */
  async function ruleOf(
    words: string[],
    source: SourceKind,
    wholeOrg = false,
  ): Promise<SourceRule> {
    return (await sourceAnonymizationOf(lineOf(words), wholeOrg, () => typeOrg(orgOf(source).conn)))
      .rule;
  }

  it('is refused for a production source, each way out said, and each way out goes', async () => {
    const refused = await ruleOf(['--record', RECORD, '--files'], 'production');

    expect(refused.filesRefusal).toBe(
      '--files: SRC is a production org, whose personal data a clone anonymizes unless ' +
        '--no-anonymize is given, and the content of a file cannot be anonymized: add ' +
        '--files-as-is to accept that files are copied as they are, give --no-anonymize, or ' +
        'leave out --files.',
    );
    // Each way out it names, taken: refused no more.
    expect(await ruleOf(['--record', RECORD, '--files', '--files-as-is'], 'production')).toEqual({
      anonymize: true,
      why: PRODUCTION_WHY,
    });
    expect(await ruleOf(['--record', RECORD, '--files', '--no-anonymize'], 'production')).toEqual({
      anonymize: false,
    });
    expect(await ruleOf(['--record', RECORD], 'production')).toEqual({
      anonymize: true,
      why: PRODUCTION_WHY,
    });
  });

  it('keeps the words a clone of the whole org said, to the letter', async () => {
    expect((await ruleOf(['--depth', 'all', '--files'], 'production', true)).filesRefusal).toBe(
      '--files: SRC is a production org, whose personal data a clone of the whole org ' +
        'anonymizes unless --no-anonymize is given, and the content of a file cannot be ' +
        'anonymized: add --files-as-is to accept that files are copied as they are, give ' +
        '--no-anonymize, or leave out --files.',
    );
  });

  it('is refused for a source that could not be told from a production org, saying so', async () => {
    const refused = await ruleOf(['--record', RECORD, '--files'], 'unreadable');

    expect(refused.filesRefusal).toBe(
      '--files: SRC could not be told from a production org (its Organization record could ' +
        'not be read: INVALID_SESSION_ID: Session expired or invalid), whose personal data a ' +
        'clone then anonymizes unless --no-anonymize is given, and the content of a file ' +
        'cannot be anonymized: add --files-as-is to accept that files are copied as they are, ' +
        'give --no-anonymize, or leave out --files.',
    );
    expect(
      (await ruleOf(['--record', RECORD, '--files', '--files-as-is'], 'unreadable')).filesRefusal,
    ).toBeUndefined();
  });

  it('names View Setup and Configuration for a source whose user may not read its Organization record', async () => {
    const typeSource = async (): Promise<never> => {
      throw Object.assign(new Error("sObject type 'Organization' is not supported."), {
        errorCode: 'INVALID_TYPE',
      });
    };
    const asked = { source: 'SRC', anonymize: false, anonymizeGiven: false, files: undefined };

    // A clone of a record goes on, and anonymizes: its line says what lets the source be told.
    const { rule } = await sourceAnonymizationOf(asked, false, typeSource);
    expect(rule.anonymize).toBe(true);
    expect(rule.why).toMatch(
      /could not be read: SRC would not show its Organization record .* View Setup and Configuration permission/,
    );
    // A clone of the whole org ends on it.
    await expect(sourceAnonymizationOf(asked, true, typeSource)).rejects.toMatchObject({
      code: 'ORG_UNTYPED',
      message: expect.stringContaining('View Setup and Configuration permission'),
    });
  });

  it('is not refused for a sandbox', async () => {
    expect(await ruleOf(['--record', RECORD, '--files'], 'sandbox')).toEqual({ anonymize: false });
  });
});

describe('the read of the source', () => {
  it('is made once for the audit and the rule, its failure given to both', async () => {
    const read = vi.fn(async (): Promise<TypedOrg> => ({ id: ORG_ID, sandbox: true }));
    const once = typedOnce(read);

    expect(await once()).toEqual({ id: ORG_ID, sandbox: true });
    expect(await once()).toEqual({ id: ORG_ID, sandbox: true });
    expect(read).toHaveBeenCalledTimes(1);

    const failing = vi.fn(async (): Promise<TypedOrg> => {
      throw new Error('INVALID_SESSION_ID');
    });
    const failed = typedOnce(failing);
    await expect(failed()).rejects.toThrow('INVALID_SESSION_ID');
    const ruled = await sourceAnonymizationOf(lineOf(['--record', RECORD]), false, failed);
    expect(ruled.rule.why).toContain('could not be told from a production org');
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it('is left unread by a rule given the line alone', () => {
    expect(sourceRuleOf(lineOf(['--record', RECORD]), false, undefined)).toEqual({
      anonymize: false,
    });
  });
});

describe('the line', () => {
  it('takes --no-anonymize with a record, a query and tables, no longer refused, exit 2', () => {
    for (const words of [
      ['--record', RECORD],
      ['--query', 'SELECT Id FROM Account LIMIT 5'],
      ['--object', 'Account'],
    ]) {
      const args = lineOf([...words, '--no-anonymize']);
      expect(args).toMatchObject({ anonymize: false, anonymizeGiven: true });
    }
    expect(stderr).toBe('');
  });

  it('turns off with --no-anonymize what a template anonymizes, its mode everything too', () => {
    expect(lineOf(['--template', templateFile(true), '--no-anonymize'])).toMatchObject({
      anonymize: false,
      anonymizeGiven: true,
      anonymizationMode: 'standard',
    });
    expect(lineOf(['--template', templateFile(true)])).toMatchObject({
      anonymize: true,
      anonymizeGiven: false,
    });
  });

  it('refuses --anonymize and --no-anonymize together, exit 2, whatever the depth', () => {
    expect(() => lineOf(['--record', RECORD, '--anonymize', '--no-anonymize'])).toThrow(ExitCalled);
    expect(vi.mocked(process.exit)).toHaveBeenCalledWith(2);
    expect(stderr).toBe(
      '--anonymize anonymizes the personal data, and --no-anonymize copies it as the source ' +
        'holds it: give one of them.\n',
    );
    stderr = '';
    expect(() => lineOf(['--depth', 'all', '--anonymize', '--no-anonymize'])).toThrow(ExitCalled);
    expect(stderr).toContain('it is given --no-anonymize too: give one of them');
  });

  it('still refuses --yes with any other depth than all, exit 2', () => {
    expect(() => lineOf(['--record', RECORD, '--yes'])).toThrow(ExitCalled);
    expect(vi.mocked(process.exit)).toHaveBeenCalledWith(2);
    expect(stderr).toBe('--yes goes with --depth all: no other clone asks before it writes.\n');
  });
});

describe('a resume refused for the anonymization alone', () => {
  const PRODUCTION = { source: 'SRC', anonymize: true, why: PRODUCTION_WHY };

  it('names --no-anonymize when the run taken up copied the data as it is and the source alone anonymizes this one', () => {
    expect(resumeAnonymizedWords({ anonymizePII: false }, PRODUCTION)).toBe(
      ' The run taken up copied the personal data of SRC as it holds it, and this one ' +
        'anonymizes it, as its anonymize line says: --no-anonymize takes it up as it began.',
    );
  });

  it('says nothing when the run taken up anonymized, the line asked for it, or the journal keeps no config', () => {
    expect(resumeAnonymizedWords({ anonymizePII: true }, PRODUCTION)).toBe('');
    expect(resumeAnonymizedWords({ anonymizePII: false }, { source: 'SRC', anonymize: true })).toBe(
      '',
    );
    expect(
      resumeAnonymizedWords({ anonymizePII: false }, { source: 'SRC', anonymize: false }),
    ).toBe('');
    expect(resumeAnonymizedWords(undefined, PRODUCTION)).toBe('');
  });
});
