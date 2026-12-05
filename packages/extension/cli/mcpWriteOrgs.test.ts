import { describe, expect, it } from 'vitest';

import {
  ANY_ORG,
  READ_ONLY_FLAG,
  READ_ONLY_VARIABLE,
  WRITE_ORGS_FLAG,
  WRITE_ORGS_VARIABLE,
  writeOrgsInstructions,
  writeOrgsLog,
  writeOrgsOf,
  writeRefusalOf,
  type WriteOrgs,
} from './mcpWriteOrgs.js';

/*
 * The orgs the MCP server may write to, as the person who starts it sets
 * them: read off its line and its environment, said to the model, and the
 * refusal of a call that writes elsewhere.
 */

/** What `writeOrgsOf` read, or the test fails with the refusal it gave. */
function read(args: readonly string[], env: NodeJS.ProcessEnv = {}) {
  const got = writeOrgsOf(args, env);
  if ('refusal' in got) throw new Error(`refused: ${got.refusal}`);
  return got;
}

/** The refusal `writeOrgsOf` gave, or the test fails with what it read. */
function refusalOf(args: readonly string[], env: NodeJS.ProcessEnv = {}): string {
  const got = writeOrgsOf(args, env);
  if (!('refusal' in got)) throw new Error(`read: ${JSON.stringify(got)}`);
  return got.refusal;
}

const SEED = {
  definition: { name: 'seed_run' },
  writes: 'creates the records of the seed in it',
  readFirst: 'a dry run of the same seed says what it would write and meet',
};

describe('writeOrgsOf: what the server is started with', () => {
  it('writes to any org, as before, with neither flag nor variable', () => {
    expect(read([], {})).toEqual({ writeOrgs: ANY_ORG, unread: [] });
    expect(read([], { [READ_ONLY_VARIABLE]: '0' })).toEqual({ writeOrgs: ANY_ORG, unread: [] });
    expect(read([], { [READ_ONLY_VARIABLE]: 'false' })).toEqual({
      writeOrgs: ANY_ORG,
      unread: [],
    });
  });

  it('reads the orgs --write-orgs names, each once, around commas and spaces, repeated or not', () => {
    expect(read([WRITE_ORGS_FLAG, 'DEV,SB']).writeOrgs).toEqual({
      kind: 'listed',
      orgs: ['DEV', 'SB'],
      setBy: 'line',
    });
    expect(
      read([WRITE_ORGS_FLAG, ' DEV , ci+dev@example.com,', WRITE_ORGS_FLAG, 'SB,DEV']).writeOrgs,
    ).toEqual({ kind: 'listed', orgs: ['DEV', 'ci+dev@example.com', 'SB'], setBy: 'line' });
  });

  it('writes to no org with --read-only', () => {
    expect(read([READ_ONLY_FLAG]).writeOrgs).toEqual({ kind: 'none', setBy: 'line' });
  });

  it('reads the variables when the line sets neither', () => {
    expect(read([], { [WRITE_ORGS_VARIABLE]: 'DEV, SCRATCH' }).writeOrgs).toEqual({
      kind: 'listed',
      orgs: ['DEV', 'SCRATCH'],
      setBy: 'environment',
    });
    for (const on of ['1', 'true', 'TRUE', ' 1 ']) {
      expect(read([], { [READ_ONLY_VARIABLE]: on }).writeOrgs, on).toEqual({
        kind: 'none',
        setBy: 'environment',
      });
    }
  });

  it('takes the line over the variables, and names those it did not read', () => {
    const env = { [READ_ONLY_VARIABLE]: '1', [WRITE_ORGS_VARIABLE]: 'UAT' };

    expect(read([WRITE_ORGS_FLAG, 'DEV'], env)).toEqual({
      writeOrgs: { kind: 'listed', orgs: ['DEV'], setBy: 'line' },
      unread: [READ_ONLY_VARIABLE, WRITE_ORGS_VARIABLE],
    });
    expect(read([READ_ONLY_FLAG], { [WRITE_ORGS_VARIABLE]: 'UAT' })).toEqual({
      writeOrgs: { kind: 'none', setBy: 'line' },
      unread: [WRITE_ORGS_VARIABLE],
    });
    // A variable the line overrides is not read, so not refused either.
    expect(read([READ_ONLY_FLAG], { [READ_ONLY_VARIABLE]: 'yes' }).writeOrgs.kind).toBe('none');
  });

  it('refuses the two together, on the line or in the environment', () => {
    expect(refusalOf([READ_ONLY_FLAG, WRITE_ORGS_FLAG, 'DEV'])).toContain(
      '--read-only and --write-orgs are both given',
    );
    expect(refusalOf([], { [READ_ONLY_VARIABLE]: '1', [WRITE_ORGS_VARIABLE]: 'DEV' })).toContain(
      `${READ_ONLY_VARIABLE} and ${WRITE_ORGS_VARIABLE} are both set`,
    );
  });

  it('refuses a list that names no org rather than writing to every one', () => {
    for (const empty of ['', ' ', ',', ' , ']) {
      expect(refusalOf([], { [WRITE_ORGS_VARIABLE]: empty }), JSON.stringify(empty)).toContain(
        `${WRITE_ORGS_VARIABLE} names no org`,
      );
      expect(refusalOf([WRITE_ORGS_FLAG, empty]), JSON.stringify(empty)).toContain(
        '--write-orgs names no org',
      );
    }
  });

  it('refuses a word that is no alias, naming it and where it was read', () => {
    expect(refusalOf([WRITE_ORGS_FLAG, 'DEV,my sandbox'])).toContain(
      '--write-orgs names "my sandbox"',
    );
    expect(refusalOf([], { [WRITE_ORGS_VARIABLE]: 'DEV;rm' })).toContain(
      `${WRITE_ORGS_VARIABLE} names "DEV;rm"`,
    );
    expect(refusalOf([WRITE_ORGS_FLAG, '-DEV'])).toContain('names "-DEV"');
  });

  it('refuses a value of the read-only variable it cannot read as on or off', () => {
    expect(refusalOf([], { [READ_ONLY_VARIABLE]: 'yes' })).toContain(
      `${READ_ONLY_VARIABLE} is "yes"`,
    );
  });
});

describe('writeRefusalOf: a call that writes', () => {
  const listed: WriteOrgs = { kind: 'listed', orgs: ['DEV', 'SB'], setBy: 'line' };

  it('lets every call through when the server writes to any org, or the call writes nothing', () => {
    expect(writeRefusalOf(ANY_ORG, SEED, 'UAT')).toBeUndefined();
    expect(writeRefusalOf(listed, SEED, undefined)).toBeUndefined();
    expect(writeRefusalOf({ kind: 'none', setBy: 'line' }, SEED, undefined)).toBeUndefined();
  });

  it('lets a write to a listed org through, the alias exactly as listed', () => {
    expect(writeRefusalOf(listed, SEED, 'DEV')).toBeUndefined();
    expect(writeRefusalOf(listed, SEED, 'dev')?.code).toBe('ORG_NOT_ALLOWED');
    expect(writeRefusalOf(listed, SEED, 'DEV ')?.code).toBe('ORG_NOT_ALLOWED');
  });

  it('refuses a write to another org, naming the orgs it may write to and the line that sets them', () => {
    const refusal = writeRefusalOf(listed, SEED, 'UAT');

    expect(refusal?.code).toBe('ORG_NOT_ALLOWED');
    expect(refusal?.message).toBe(
      'seed_run writes to UAT: it creates the records of the seed in it. This server writes ' +
        'to DEV and SB alone, as --write-orgs on its line sets it, and no argument of a call ' +
        'changes that, confirm included. A dry run of the same seed says what it would write ' +
        'and meet, and still runs. To write to UAT, the person using you adds it to ' +
        '--write-orgs where their MCP client starts this server, then starts it again. ' +
        'Refused: nothing was read or written.',
    );
  });

  it('names the variable when the environment set the orgs', () => {
    const refusal = writeRefusalOf(
      { kind: 'listed', orgs: ['DEV', 'SB', 'SCRATCH'], setBy: 'environment' },
      { definition: { name: 'checkpoint_delete' } },
      'UAT',
    );

    expect(refusal?.message).toContain(
      'This server writes to DEV, SB and SCRATCH alone, as SANDFORGE_MCP_WRITE_ORGS in its ' +
        'environment sets it',
    );
    expect(refusal?.message).toContain('adds it to SANDFORGE_MCP_WRITE_ORGS where their MCP');
    // A tool that names no write of its own, nor where to read it first.
    expect(refusal?.message).toContain('checkpoint_delete writes to UAT: it writes to the org.');
    expect(refusal?.message).not.toContain('still runs');
  });

  it('refuses every write of a read-only server, saying how the person lifts it', () => {
    const line = writeRefusalOf({ kind: 'none', setBy: 'line' }, SEED, 'DEV');
    const env = writeRefusalOf({ kind: 'none', setBy: 'environment' }, SEED, 'DEV');

    expect(line?.code).toBe('READ_ONLY');
    expect(line?.message).toContain(
      'This server writes to no org, as --read-only on its line sets it',
    );
    expect(line?.message).toContain(
      'the person using you starts this server without --read-only, or with --write-orgs DEV',
    );
    expect(env?.code).toBe('READ_ONLY');
    expect(env?.message).toContain(`as ${READ_ONLY_VARIABLE} in its environment sets it`);
    expect(env?.message).toContain(
      `without ${READ_ONLY_VARIABLE}, or with ${WRITE_ORGS_VARIABLE}=DEV`,
    );
    expect(env?.message).toMatch(/Refused: nothing was read or written\.$/);
  });
});

describe('writeOrgsInstructions and writeOrgsLog: what the model and stderr are told', () => {
  it('adds nothing when the server writes to any org', () => {
    expect(writeOrgsInstructions(ANY_ORG)).toBe('');
    expect(writeOrgsLog({ writeOrgs: ANY_ORG, unread: [] })).toEqual([]);
  });

  it('tells the model the orgs it may write to, and the code of a refusal', () => {
    const words = writeOrgsInstructions({ kind: 'listed', orgs: ['DEV'], setBy: 'environment' });

    expect(words).toMatch(/^ This server writes to DEV alone/);
    expect(words).toContain('(ORG_NOT_ALLOWED)');
    expect(words).toContain('confirm included');
    expect(words).toContain('a dry run, a preview, a plan or a read of any org still runs');
  });

  it('tells the model a read-only server writes to no org', () => {
    const words = writeOrgsInstructions({ kind: 'none', setBy: 'line' });

    expect(words).toMatch(/^ This server writes to no org/);
    expect(words).toContain('(READ_ONLY)');
  });

  it('says on stderr what the server writes to, and the variables its line overrides', () => {
    expect(
      writeOrgsLog({
        writeOrgs: { kind: 'listed', orgs: ['DEV', 'SB'], setBy: 'line' },
        unread: [READ_ONLY_VARIABLE],
      }),
    ).toEqual([
      'sandforge mcp: writes to DEV and SB alone (--write-orgs on its line)',
      `sandforge mcp: ${READ_ONLY_VARIABLE} is set and not read: the line decides`,
    ]);
    expect(writeOrgsLog({ writeOrgs: { kind: 'none', setBy: 'environment' }, unread: [] })).toEqual(
      [`sandforge mcp: writes to no org (${READ_ONLY_VARIABLE} in its environment)`],
    );
  });
});
