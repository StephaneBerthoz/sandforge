import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  ANY_ORG,
  barredOfferOf,
  mayWriteTo,
  NO_ORG_WORD,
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
 * them: read off its line and its environment, the strictest setting
 * winning, said to the model, and the refusal of a call that writes elsewhere.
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
    expect(read([], {})).toEqual({ writeOrgs: ANY_ORG, overridden: [] });
    expect(read([], { [READ_ONLY_VARIABLE]: '0' })).toEqual({ writeOrgs: ANY_ORG, overridden: [] });
    expect(read([], { [READ_ONLY_VARIABLE]: 'false' })).toEqual({
      writeOrgs: ANY_ORG,
      overridden: [],
    });
  });

  it('reads the orgs --write-orgs names, each once, around commas and spaces, repeated or not', () => {
    expect(read([WRITE_ORGS_FLAG, 'DEV,SB']).writeOrgs).toEqual({
      kind: 'listed',
      orgs: ['DEV', 'SB'],
      setBy: [WRITE_ORGS_FLAG],
    });
    expect(
      read([WRITE_ORGS_FLAG, ' DEV , ci+dev@example.com,', WRITE_ORGS_FLAG, 'SB,DEV']).writeOrgs,
    ).toEqual({
      kind: 'listed',
      orgs: ['DEV', 'ci+dev@example.com', 'SB'],
      setBy: [WRITE_ORGS_FLAG],
    });
  });

  it('writes to no org with --read-only', () => {
    expect(read([READ_ONLY_FLAG]).writeOrgs).toEqual({
      kind: 'none',
      setBy: [READ_ONLY_FLAG],
      why: 'readOnly',
    });
  });

  it('writes to no org when a list names none alone, as read-only, a list beside it not applied', () => {
    const line = read([WRITE_ORGS_FLAG, 'none']);
    const variable = read([], { [WRITE_ORGS_VARIABLE]: ' None ' });
    const both = read([WRITE_ORGS_FLAG, 'none'], { [WRITE_ORGS_VARIABLE]: 'DEV' });

    expect(line.writeOrgs).toEqual({
      kind: 'none',
      setBy: [`${WRITE_ORGS_FLAG} none`],
      why: 'readOnly',
    });
    expect(variable.writeOrgs).toEqual({
      kind: 'none',
      setBy: [`${WRITE_ORGS_VARIABLE}=none`],
      why: 'readOnly',
    });
    expect(both).toEqual({
      writeOrgs: { kind: 'none', setBy: [`${WRITE_ORGS_FLAG} none`], why: 'readOnly' },
      overridden: [WRITE_ORGS_VARIABLE],
    });
    expect(writeOrgsLog(line)).toEqual([
      'sandforge mcp: writes to no org (--write-orgs none on its line)',
    ]);
    const refusal = writeRefusalOf(line.writeOrgs, SEED, 'DEV');
    expect(refusal?.code).toBe('READ_ONLY');
    expect(refusal?.message).toContain(
      'This server writes to no org, as --write-orgs none on its line sets it',
    );
    expect(refusal?.message).toContain(
      'takes off --write-orgs none where their MCP client starts this server',
    );
  });

  it('refuses none beside other orgs, which would read as an org of that alias', () => {
    expect(refusalOf([WRITE_ORGS_FLAG, 'DEV,none'])).toBe(
      `${WRITE_ORGS_FLAG} names none beside other orgs: none alone has the server write to no ` +
        'org, or name the aliases alone. The server did not start.',
    );
    expect(refusalOf([], { [WRITE_ORGS_VARIABLE]: 'none, SB' })).toContain(
      `${WRITE_ORGS_VARIABLE} names none beside other orgs`,
    );
  });

  /** The Claude Code plugin's manifest, and the line it starts the server with for an answer. */
  function plugin() {
    const manifest = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'cli', '.claude-plugin', 'plugin.json'), 'utf8'),
    ) as {
      userConfig?: Record<string, Record<string, unknown>>;
      mcpServers: Record<string, { args: string[] }>;
    };
    const args = manifest.mcpServers.sandforge?.args ?? [];
    const line = (answer: string) =>
      args
        .slice(args.indexOf('mcp') + 1)
        .map((arg) => arg.replace('${user_config.write_orgs}', answer));
    return { plugin: manifest, args, line };
  }

  it("starts the Claude Code plugin's server on the orgs its person names, none included", () => {
    const { plugin: manifest, args, line } = plugin();

    expect(manifest.userConfig?.write_orgs).toMatchObject({ type: 'string', required: true });
    expect(String(manifest.userConfig?.write_orgs?.description)).toContain(`or ${NO_ORG_WORD}`);
    expect(args).toContain('${user_config.write_orgs}');
    expect(read(line('DEV, SCRATCH')).writeOrgs).toMatchObject({
      kind: 'listed',
      orgs: ['DEV', 'SCRATCH'],
    });
    expect(read(line('none')).writeOrgs).toMatchObject({ kind: 'none', why: 'readOnly' });
  });

  it("says the plugin's setting has no answer when its value came empty or not at all, and where to give it", () => {
    const { plugin: manifest, line } = plugin();
    const title = String(manifest.userConfig?.write_orgs?.title);

    // A client that gives no answer: the reference left as the manifest writes it, or nothing.
    for (const unanswered of ['${user_config.write_orgs}', '']) {
      const refusal = refusalOf(line(unanswered));
      expect(refusal, JSON.stringify(unanswered)).toContain(`"${title}" has no answer.`);
      expect(refusal).toContain('Give it in /config:');
      expect(refusal).toContain(`separated by commas, or ${NO_ORG_WORD}.`);
      expect(refusal).toContain(
        `claude mcp add sandforge -- npx -y sandforge mcp ${WRITE_ORGS_FLAG} <aliases>`,
      );
      expect(refusal).toMatch(/The server did not start\.$/);
    }
    expect(refusalOf(line('${user_config.write_orgs}'))).not.toContain("no org's alias");
    // The line the refusal names starts a server that writes where it says.
    expect(read([WRITE_ORGS_FLAG, 'DEV']).writeOrgs).toMatchObject({ orgs: ['DEV'] });
  });

  it('reads the variables as it reads the flags', () => {
    expect(read([], { [WRITE_ORGS_VARIABLE]: 'DEV, SCRATCH' }).writeOrgs).toEqual({
      kind: 'listed',
      orgs: ['DEV', 'SCRATCH'],
      setBy: [WRITE_ORGS_VARIABLE],
    });
    for (const on of ['1', 'true', 'TRUE', ' 1 ']) {
      expect(read([], { [READ_ONLY_VARIABLE]: on }).writeOrgs, on).toEqual({
        kind: 'none',
        setBy: [READ_ONLY_VARIABLE],
        why: 'readOnly',
      });
    }
  });

  it('takes read-only over any list, wherever each is set, and names the lists it did not apply', () => {
    // A variable exported in a shell is as much the person's as the line a
    // project's file gives: the line once won, and --write-orgs DEV wrote to
    // DEV under SANDFORGE_MCP_READ_ONLY=1.
    expect(read([WRITE_ORGS_FLAG, 'DEV'], { [READ_ONLY_VARIABLE]: '1' })).toEqual({
      writeOrgs: { kind: 'none', setBy: [READ_ONLY_VARIABLE], why: 'readOnly' },
      overridden: [WRITE_ORGS_FLAG],
    });
    expect(read([READ_ONLY_FLAG], { [WRITE_ORGS_VARIABLE]: 'UAT' })).toEqual({
      writeOrgs: { kind: 'none', setBy: [READ_ONLY_FLAG], why: 'readOnly' },
      overridden: [WRITE_ORGS_VARIABLE],
    });
    expect(read([READ_ONLY_FLAG, WRITE_ORGS_FLAG, 'DEV'])).toEqual({
      writeOrgs: { kind: 'none', setBy: [READ_ONLY_FLAG], why: 'readOnly' },
      overridden: [WRITE_ORGS_FLAG],
    });
    expect(read([], { [READ_ONLY_VARIABLE]: '1', [WRITE_ORGS_VARIABLE]: 'DEV' })).toEqual({
      writeOrgs: { kind: 'none', setBy: [READ_ONLY_VARIABLE], why: 'readOnly' },
      overridden: [WRITE_ORGS_VARIABLE],
    });
    expect(
      read([READ_ONLY_FLAG, WRITE_ORGS_FLAG, 'DEV'], {
        [READ_ONLY_VARIABLE]: 'true',
        [WRITE_ORGS_VARIABLE]: 'DEV',
      }),
    ).toEqual({
      writeOrgs: { kind: 'none', setBy: [READ_ONLY_FLAG, READ_ONLY_VARIABLE], why: 'readOnly' },
      overridden: [WRITE_ORGS_FLAG, WRITE_ORGS_VARIABLE],
    });
  });

  it('writes to the orgs both lists name when the line and the environment each give one', () => {
    expect(
      read([WRITE_ORGS_FLAG, 'SB,DEV,UAT'], { [WRITE_ORGS_VARIABLE]: 'UAT, SCRATCH, SB' }),
    ).toEqual({
      writeOrgs: {
        kind: 'listed',
        orgs: ['SB', 'UAT'],
        setBy: [WRITE_ORGS_FLAG, WRITE_ORGS_VARIABLE],
      },
      overridden: [],
    });
  });

  it('writes to no org when the two lists name none in common, and says why', () => {
    expect(read([WRITE_ORGS_FLAG, 'DEV'], { [WRITE_ORGS_VARIABLE]: 'SB' })).toEqual({
      writeOrgs: {
        kind: 'none',
        setBy: [WRITE_ORGS_FLAG, WRITE_ORGS_VARIABLE],
        why: 'noOrgInCommon',
      },
      overridden: [],
    });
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
    // Read whatever the line gives: a setting the person wrote is never passed over.
    expect(refusalOf([READ_ONLY_FLAG], { [WRITE_ORGS_VARIABLE]: 'DEV;rm' })).toContain(
      `${WRITE_ORGS_VARIABLE} names "DEV;rm"`,
    );
  });

  it('refuses a value of the read-only variable it cannot read as on or off, whatever the line gives', () => {
    expect(refusalOf([], { [READ_ONLY_VARIABLE]: 'yes' })).toContain(
      `${READ_ONLY_VARIABLE} is "yes"`,
    );
    expect(refusalOf([READ_ONLY_FLAG], { [READ_ONLY_VARIABLE]: 'yes' })).toContain(
      `${READ_ONLY_VARIABLE} is "yes"`,
    );
  });
});

describe('writeRefusalOf: a call that writes', () => {
  const listed: WriteOrgs = { kind: 'listed', orgs: ['DEV', 'SB'], setBy: [WRITE_ORGS_FLAG] };
  const readOnly: WriteOrgs = { kind: 'none', setBy: [READ_ONLY_FLAG], why: 'readOnly' };

  it('lets every call through when the server writes to any org, or the call writes nothing', () => {
    expect(writeRefusalOf(ANY_ORG, SEED, 'UAT')).toBeUndefined();
    expect(writeRefusalOf(listed, SEED, undefined)).toBeUndefined();
    expect(writeRefusalOf(readOnly, SEED, undefined)).toBeUndefined();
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
      'seed_run writes to UAT: it creates the records of the seed in it. Before it, a dry run ' +
        'of the same seed says what it would write and meet. This server writes to DEV and SB ' +
        'alone, as --write-orgs on its line sets it, and no argument of a call changes that, ' +
        'confirm included. A dry run, a preview, a plan or a read of any org still runs. To ' +
        'write to UAT, the person using you adds it to --write-orgs where their MCP client ' +
        'starts this server, then starts it again. Refused: nothing was read or written.',
    );
  });

  it('gives where to read first as the server says it, a tool named first left as the server names it', () => {
    // Put in capitals, env_plan became "Env_plan", a tool the server does not
    // know; and "empty_run's answer … and still runs" was false of a server
    // that refuses empty_run too.
    const destroy = writeRefusalOf(
      listed,
      {
        definition: { name: 'env_destroy' },
        readFirst:
          'env_plan of the same file says what the org holds of the environment and what changed since',
      },
      'UAT',
    );
    const undo = writeRefusalOf(
      readOnly,
      {
        definition: { name: 'empty_undo' },
        readFirst: "empty_run's answer names the run and whether its undo is offered",
      },
      'DEV',
    );

    expect(destroy?.message).toContain('Before it, env_plan of the same file says what the org');
    expect(destroy?.message).not.toContain('Env_plan');
    expect(undo?.message).toContain(
      "Before it, empty_run's answer names the run and whether its undo is offered. ",
    );
    expect(undo?.message).not.toContain('Empty_run');
    for (const message of [destroy?.message, undo?.message]) {
      expect(message).not.toContain('and still runs');
    }
  });

  it('names the variable when the environment set the orgs', () => {
    const refusal = writeRefusalOf(
      { kind: 'listed', orgs: ['DEV', 'SB', 'SCRATCH'], setBy: [WRITE_ORGS_VARIABLE] },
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
    expect(refusal?.message).not.toContain('Before it');
  });

  it('names both lists when the orgs are those both name', () => {
    const refusal = writeRefusalOf(
      { kind: 'listed', orgs: ['SB'], setBy: [WRITE_ORGS_FLAG, WRITE_ORGS_VARIABLE] },
      SEED,
      'DEV',
    );

    expect(refusal?.message).toContain(
      'This server writes to SB alone, as --write-orgs on its line and SANDFORGE_MCP_WRITE_ORGS ' +
        'in its environment set it, the orgs both name,',
    );
    expect(refusal?.message).toContain(
      'adds it to --write-orgs and SANDFORGE_MCP_WRITE_ORGS where their MCP client',
    );
  });

  it('refuses every write of a read-only server, saying how the person lifts it', () => {
    const line = writeRefusalOf(readOnly, SEED, 'DEV');
    const env = writeRefusalOf(
      { kind: 'none', setBy: [READ_ONLY_VARIABLE], why: 'readOnly' },
      SEED,
      'DEV',
    );

    expect(line?.code).toBe('READ_ONLY');
    expect(line?.message).toContain(
      'This server writes to no org, as --read-only on its line sets it',
    );
    expect(line?.message).toContain(
      'the person using you takes off --read-only where their MCP client starts this server, ' +
        'then starts it again, DEV named in --write-orgs and SANDFORGE_MCP_WRITE_ORGS where ' +
        'either is given.',
    );
    expect(env?.code).toBe('READ_ONLY');
    expect(env?.message).toContain(`as ${READ_ONLY_VARIABLE} in its environment sets it`);
    expect(env?.message).toContain(`takes off ${READ_ONLY_VARIABLE} where their MCP client`);
    expect(env?.message).toMatch(/Refused: nothing was read or written\.$/);
  });

  it('refuses every write when the two lists name no org in common, saying so', () => {
    const refusal = writeRefusalOf(
      { kind: 'none', setBy: [WRITE_ORGS_FLAG, WRITE_ORGS_VARIABLE], why: 'noOrgInCommon' },
      SEED,
      'DEV',
    );

    expect(refusal?.code).toBe('READ_ONLY');
    expect(refusal?.message).toContain(
      'This server writes to no org: --write-orgs on its line and SANDFORGE_MCP_WRITE_ORGS in ' +
        'its environment name no org in common,',
    );
    expect(refusal?.message).toContain(
      'the person using you names it in both --write-orgs and SANDFORGE_MCP_WRITE_ORGS',
    );
  });
});

describe('writeOrgsInstructions and writeOrgsLog: what the model and stderr are told', () => {
  it('adds nothing when the server writes to any org', () => {
    expect(writeOrgsInstructions(ANY_ORG)).toBe('');
    expect(writeOrgsLog({ writeOrgs: ANY_ORG, overridden: [] })).toEqual([]);
  });

  it('tells the model the orgs it may write to, and the code of a refusal', () => {
    const words = writeOrgsInstructions({
      kind: 'listed',
      orgs: ['DEV'],
      setBy: [WRITE_ORGS_VARIABLE],
    });

    expect(words).toMatch(/^ This server writes to DEV alone/);
    expect(words).toContain('(ORG_NOT_ALLOWED)');
    expect(words).toContain('confirm included');
    expect(words).toContain('a dry run, a preview, a plan or a read of any org still runs');
  });

  it('tells the model a server that writes to no org so, whatever made it', () => {
    for (const writeOrgs of [
      { kind: 'none', setBy: [READ_ONLY_FLAG], why: 'readOnly' },
      { kind: 'none', setBy: [WRITE_ORGS_FLAG, WRITE_ORGS_VARIABLE], why: 'noOrgInCommon' },
    ] as const) {
      const words = writeOrgsInstructions(writeOrgs);

      expect(words, writeOrgs.why).toMatch(/^ This server writes to no org/);
      expect(words, writeOrgs.why).toContain('(READ_ONLY)');
    }
  });

  it('says on stderr what the server writes to, and why, and the lists it did not apply', () => {
    expect(
      writeOrgsLog({
        writeOrgs: { kind: 'listed', orgs: ['DEV', 'SB'], setBy: [WRITE_ORGS_FLAG] },
        overridden: [],
      }),
    ).toEqual(['sandforge mcp: writes to DEV and SB alone (--write-orgs on its line)']);
    expect(
      writeOrgsLog({
        writeOrgs: { kind: 'none', setBy: [READ_ONLY_VARIABLE], why: 'readOnly' },
        overridden: [WRITE_ORGS_FLAG],
      }),
    ).toEqual([
      `sandforge mcp: writes to no org (${READ_ONLY_VARIABLE} in its environment)`,
      'sandforge mcp: --write-orgs on its line is not applied: read-only wins over any list of orgs',
    ]);
    expect(
      writeOrgsLog({
        writeOrgs: { kind: 'listed', orgs: ['SB'], setBy: [WRITE_ORGS_FLAG, WRITE_ORGS_VARIABLE] },
        overridden: [],
      }),
    ).toEqual([
      'sandforge mcp: writes to SB alone (--write-orgs on its line and SANDFORGE_MCP_WRITE_ORGS ' +
        'in its environment, the orgs both name)',
    ]);
    expect(
      writeOrgsLog({
        writeOrgs: {
          kind: 'none',
          setBy: [WRITE_ORGS_FLAG, WRITE_ORGS_VARIABLE],
          why: 'noOrgInCommon',
        },
        overridden: [],
      }),
    ).toEqual([
      'sandforge mcp: writes to no org: --write-orgs on its line and SANDFORGE_MCP_WRITE_ORGS ' +
        'in its environment name no org in common',
    ]);
  });
});

describe('barredOfferOf and mayWriteTo: an answer that offers a write', () => {
  const scratch: WriteOrgs = { kind: 'listed', orgs: ['SCRATCH'], setBy: [WRITE_ORGS_FLAG] };

  it('offers what it offered when the server may write to the org', () => {
    expect(barredOfferOf(ANY_ORG, 'SB')).toBeUndefined();
    expect(barredOfferOf(scratch, 'SCRATCH')).toBeUndefined();
    expect(mayWriteTo(ANY_ORG, 'SB')).toBe(true);
    expect(mayWriteTo(scratch, 'SCRATCH')).toBe(true);
  });

  it('says in its place that the write is refused, the orgs the server writes to and what the person changes', () => {
    expect(mayWriteTo(scratch, 'SB')).toBe(false);
    expect(barredOfferOf(scratch, 'SB')).toBe(
      'This server writes to SCRATCH alone, as --write-orgs on its line sets it, so a write to ' +
        'SB is refused (ORG_NOT_ALLOWED), confirm or not. To write to SB, the person using you ' +
        'adds it to --write-orgs where their MCP client starts this server, then starts it again.',
    );
    const none: WriteOrgs = { kind: 'none', setBy: [READ_ONLY_VARIABLE], why: 'readOnly' };
    expect(mayWriteTo(none, 'SB')).toBe(false);
    expect(barredOfferOf(none, 'SB')).toContain(
      `This server writes to no org, as ${READ_ONLY_VARIABLE} in its environment sets it, so a ` +
        'write to SB is refused (READ_ONLY), confirm or not.',
    );
  });
});
