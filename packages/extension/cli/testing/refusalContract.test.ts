import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteRefusal, PRODUCTION_TARGET } from '../jsonFailure.js';
import {
  BAD_LINE_EXIT,
  EXEMPT_REFUSAL_CLASSES,
  NOT_REFUSAL_CLASSES,
  asItExits,
  breachesOf,
  endingAs,
  lineOf,
  playRefusal,
  ranToItsExit,
  recordIdsIn,
  recordWrites,
  type Play,
  type PlayMode,
  type RefusalRow,
} from './refusalContract.js';

/*
 * The helper that plays a refusal of a command line four ways and says how
 * the plays broke its contract: each breach it reads is shown here on a play
 * made by hand, and each way a run in this process could pass for one that
 * held — an exit caught and gone past, an error thrown out of `main` — is
 * ended as the process ends.
 */

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

/** A refusal of the gate, coded on its line; its dry run goes on and names it. */
const GATED: RefusalRow = {
  name: 'more than --max-total',
  code: 'MAX_TOTAL_EXCEEDED',
  line: ['--target', 'TGT'],
  exit: 1,
  dryRun: { as: 'listed', exit: 1 },
  coded: true,
};

const MESSAGE = 'The run would write 12 records, more than --max-total 10. Nothing was written.';

/** A play of `mode` as the contract wants it of GATED, `over` set on its run. */
function playOf(mode: PlayMode, over: Partial<Play['run']> = {}, writes: string[] = []): Play {
  const dry = mode.startsWith('dry run');
  const json = mode.endsWith('--json');
  const line = dry
    ? `a real run would be refused (MAX_TOTAL_EXCEEDED): ${MESSAGE}\n`
    : `refused (MAX_TOTAL_EXCEEDED): ${MESSAGE}\n`;
  const answer = dry
    ? {
        tool: 'sandforge-seed',
        dryRun: true,
        wouldBeRefused: [MESSAGE],
        wouldBeRefusedCodes: ['MAX_TOTAL_EXCEEDED'],
      }
    : {
        tool: 'sandforge-seed',
        dryRun: false,
        refused: { code: 'MAX_TOTAL_EXCEEDED', message: MESSAGE },
      };
  return {
    mode,
    run: {
      code: 1,
      stdout: json ? `${JSON.stringify(answer)}\n` : line,
      stderr: json ? line : '',
      ...over,
    },
    writes,
  };
}

describe('the line of each of the four plays', () => {
  it('adds --dry-run for the dry run and --json last, or takes the dry run’s own line', () => {
    expect(lineOf(GATED, 'dry run')).toEqual(['--target', 'TGT', '--dry-run']);
    expect(lineOf(GATED, 'real run --json')).toEqual(['--target', 'TGT', '--json']);
    expect(lineOf({ ...GATED, dryLine: ['plan'] }, 'dry run --json')).toEqual(['plan', '--json']);
  });
});

describe('what a play is held to', () => {
  it('finds nothing in four plays that hold', () => {
    for (const mode of ['dry run', 'dry run --json', 'real run', 'real run --json'] as const) {
      expect(breachesOf('sandforge-seed', GATED, playOf(mode))).toEqual([]);
    }
  });

  it('names an exit code other than the table’s', () => {
    expect(breachesOf('sandforge-seed', GATED, playOf('dry run', { code: 3 }))).toEqual([
      'dry run: exit 3, where the table says 1',
    ]);
  });

  it('names a dry run that ends on 0 where its real run would be refused, whatever its row says, but for a plan', () => {
    // Four commands ended such a dry run on 0 and six on 1, each table saying its own.
    const row: RefusalRow = { ...GATED, dryRun: { as: 'listed', exit: 0 } };
    const ended = playOf('dry run', { code: 0 });

    expect(breachesOf('sandforge-seed', row, ended)).toEqual([
      'dry run: exit 0, where a real run would be refused',
    ]);
    expect(breachesOf('sandforge-env', row, ended)).toEqual([]);
  });

  it('names a stdout that is not one JSON document under --json', () => {
    expect(breachesOf('sandforge-seed', GATED, playOf('real run --json', { stdout: '' }))).toEqual([
      'real run --json: stdout is empty',
    ]);
    expect(
      breachesOf('sandforge-seed', GATED, playOf('real run --json', { stdout: '{}\n{}\n' })),
    ).toEqual(['real run --json: stdout is not one JSON document']);
  });

  it('names a dry run that ends on 0 with nothing under wouldBeRefusedCodes, as the 1.88.0 sync did', () => {
    const stdout = JSON.stringify({ tool: 'sandforge-seed', dryRun: true, wouldBeRefused: null });

    expect(breachesOf('sandforge-seed', GATED, playOf('dry run --json', { stdout }))).toEqual([
      'dry run --json: wouldBeRefusedCodes null does not hold MAX_TOTAL_EXCEEDED',
    ]);
  });

  it('names a refused run whose code is another, and reads it under refusal as env says it', () => {
    const other = JSON.stringify({ refused: { code: 'FAILED', message: MESSAGE } });
    const env = JSON.stringify({ refusal: { code: 'MAX_TOTAL_EXCEEDED', message: MESSAGE } });

    expect(
      breachesOf('sandforge-seed', GATED, playOf('real run --json', { stdout: other })),
    ).toEqual(['real run --json: refused.code "FAILED", where the table says MAX_TOTAL_EXCEEDED']);
    expect(breachesOf('sandforge-seed', GATED, playOf('real run --json', { stdout: env }))).toEqual(
      [],
    );
  });

  it('names a document of another tool, or one that says it is not the run it is', () => {
    const stdout = JSON.stringify({
      tool: 'sandforge-sync',
      dryRun: true,
      refused: { code: 'MAX_TOTAL_EXCEEDED', message: MESSAGE },
    });

    expect(breachesOf('sandforge-seed', GATED, playOf('real run --json', { stdout }))).toEqual([
      'real run --json: "tool": "sandforge-sync", not "sandforge-seed"',
      'real run --json: "dryRun": true',
    ]);
  });

  it('wants the coded line on stderr under --json, anywhere without it', () => {
    expect(
      breachesOf('sandforge-seed', GATED, playOf('real run --json', { stderr: MESSAGE })),
    ).toEqual(['real run --json: no "refused (MAX_TOTAL_EXCEEDED): …" line on stderr']);
    expect(
      breachesOf(
        'sandforge-seed',
        GATED,
        playOf('real run', { stdout: '', stderr: `refused (MAX_TOTAL_EXCEEDED): ${MESSAGE}` }),
      ),
    ).toEqual([]);
    expect(breachesOf('sandforge-seed', GATED, playOf('dry run', { stdout: MESSAGE }))).toEqual([
      'dry run: no "would be refused (MAX_TOTAL_EXCEEDED): …" line',
    ]);
  });

  it('wants no line of a refusal that says a sentence, its code in the JSON alone', () => {
    const sentence: RefusalRow = { ...GATED, coded: false, dryRun: { as: 'refused', exit: 1 } };
    const stdout = JSON.stringify({ refused: { code: 'MAX_TOTAL_EXCEEDED', message: MESSAGE } });

    expect(
      breachesOf(
        'sandforge-seed',
        sentence,
        playOf('dry run --json', { code: 1, stdout, stderr: '' }),
      ),
    ).toEqual([]);
  });

  it('names a refused code in a dry run that should go, as one asking no question goes', () => {
    const asked: RefusalRow = { ...GATED, code: 'NO_TERMINAL', dryRun: { as: 'goes', exit: 0 } };
    const stdout = JSON.stringify({ refused: { code: 'NO_TERMINAL', message: 'no terminal' } });

    expect(
      breachesOf('sandforge-seed', asked, playOf('dry run --json', { stdout, code: 0 })),
    ).toEqual(['dry run --json: refused.code "NO_TERMINAL"']);
  });

  it('counts the record Ids of what it said of the refusal, never those a summary documents', () => {
    const id = '003000000000001AAA';
    const refusedOf = (message: string) =>
      JSON.stringify({
        refused: { code: 'MAX_TOTAL_EXCEEDED', message },
        roots: { ids: [{ source: id }] },
      });

    expect(
      breachesOf(
        'sandforge-seed',
        GATED,
        playOf('real run --json', { stdout: refusedOf(`--record ${id} (a Contact): refused.`) }),
      ),
    ).toEqual(['real run --json: 1 record Id(s) in what it said of the refusal']);
    expect(
      breachesOf(
        'sandforge-seed',
        GATED,
        playOf('real run --json', { stdout: refusedOf(MESSAGE) }),
      ),
    ).toEqual([]);
    expect(recordIdsIn(`${id}, ${id} and the org 00D000000000001AAA`)).toBe(2);
  });

  it('counts the record Ids of every refusal a document says, in whatever shape it says it', () => {
    const id = '100000000000001AAA';
    const said = `its own dry run says a real run would be refused: --record ${id} (a UserLicense)`;
    const asked: RefusalRow = { ...GATED, coded: false, dryRun: { as: 'refused', exit: 1 } };
    const breachesFor = (answer: Record<string, unknown>) =>
      breachesOf(
        'sandforge-env',
        asked,
        playOf('real run --json', { stdout: JSON.stringify(answer), stderr: '' }),
      ).filter((breach) => breach.includes('record Id'));

    // The environment's plan and apply, as the real gate read them: a sentence under "refusal".
    expect(breachesFor({ refusal: said, refusalCodes: ['ROOT_NEVER_CREATED'] })).toEqual([
      'real run --json: 1 record Id(s) in what it said of the refusal',
    ]);
    expect(breachesFor({ actions: [{ resource: 'cloned', refusal: said }] })).toEqual([
      'real run --json: 1 record Id(s) in what it said of the refusal',
    ]);
    expect(breachesFor({ steps: [{ refusal: said }], refusal: said })).toEqual([
      'real run --json: 2 record Id(s) in what it said of the refusal',
    ]);
    // A Frozen load's dry run, its refusals in words.
    expect(breachesFor({ refusals: [`--record ${id} is refused`] })).toEqual([
      'real run --json: 1 record Id(s) in what it said of the refusal',
    ]);
    // Neither a summary's Ids nor a refusal said as a count.
    expect(
      breachesFor({
        roots: { ids: [{ source: id }] },
        refusal: said.replace(id, '[1 record Id]'),
      }),
    ).toEqual([]);
  });

  it('wants retryAt beside the words that name a date to come back at, wherever the refusal is', () => {
    const at = '2026-12-29T11:17:57Z';
    const message = `The org may still be running it: ask again from ${at}, in about 7 minute(s).`;
    const said = (body: object) =>
      breachesOf(
        'sandforge-seed',
        GATED,
        playOf('real run --json', {
          stdout: JSON.stringify({ refused: { code: GATED.code, message: MESSAGE }, ...body }),
        }),
      );

    expect(said({ refused: { code: GATED.code, message } })).toEqual([
      'real run --json: MAX_TOTAL_EXCEEDED names a date to come back at, and gives no "retryAt"',
    ]);
    expect(said({ alsoRefused: [{ code: 'CALL_UNDERWAY', message }] })).toEqual([
      'real run --json: CALL_UNDERWAY names a date to come back at, and gives no "retryAt"',
    ]);
    expect(said({ refused: { code: GATED.code, message, retryAt: at } })).toEqual([]);
    expect(said({ wouldBeRefused: [message], retryAt: at })).toEqual([]);
    expect(said({ wouldBeRefused: [message] })).toEqual([
      'real run --json: wouldBeRefused names a date to come back at, and gives no "retryAt"',
    ]);
  });

  it('names what the orgs were sent', () => {
    expect(
      breachesOf('sandforge-seed', GATED, playOf('real run', {}, ['sobject(Contact).create'])),
    ).toEqual(['real run: sent sobject(Contact).create']);
  });
});

describe('what stdout carries as the process exits', () => {
  it('answers under --json a failure the run printed no JSON for, by its code', () => {
    const run = {
      code: BAD_LINE_EXIT,
      stdout: '',
      stderr: '"--x" is not a flag this command reads.\n',
    };

    const answered = asItExits('sandforge-seed', ['--x', '--json'], run);

    expect(JSON.parse(answered.stdout)).toMatchObject({
      tool: 'sandforge-seed',
      exitCode: 2,
      refused: { code: 'USAGE' },
    });
  });

  it('leaves the run’s own answer, and a run without --json, as they were', () => {
    const own = { code: 1, stdout: '{"refused":{"code":"X","message":"y"}}\n', stderr: 'y\n' };
    const bare = { code: 2, stdout: '', stderr: 'bad\n' };

    expect(asItExits('sandforge-seed', ['--json'], own)).toEqual(own);
    expect(asItExits('sandforge-seed', [], bare)).toEqual(bare);
  });
});

describe('a run in this process, ended as its process ends', () => {
  it('ends where it first exits, whatever caught the exit, and says nothing after', async () => {
    // As an apply asks its question inside a step's try: caught, "exit 2" said, then exit 1.
    const ran = await ranToItsExit(async () => {
      try {
        process.stderr.write('no terminal to answer: give --yes\n');
        process.exit(2);
      } catch (err: unknown) {
        process.stderr.write(`${(err as Error).message}\n`);
        process.exit(1);
      }
    });

    expect(ran).toEqual({ code: 2, stdout: '', stderr: 'no terminal to answer: give --yes\n' });
  });

  it('takes the code a run set when it exits with none', async () => {
    const ran = await ranToItsExit(async () => {
      process.exitCode = 3;
      process.exit();
    });

    expect(ran.code).toBe(3);
  });

  it('ends an error thrown out of main as the script’s last lines end it, never an exit', async () => {
    const end = (err: unknown) => ({ line: `FATAL: ${(err as Error).message}`, exitCode: 1 });
    const thrown = endingAs(async () => {
      throw new Error('boom');
    }, end);
    const exited = endingAs(async () => {
      process.stderr.write('bad line\n');
      process.exit(2);
    }, end);

    expect(await ranToItsExit(() => thrown([]))).toEqual({
      code: 1,
      stdout: '',
      stderr: 'FATAL: boom\n',
    });
    expect(await ranToItsExit(() => exited([]))).toEqual({
      code: 2,
      stdout: '',
      stderr: 'bad line\n',
    });
  });
});

describe('the four plays of a row', () => {
  it('arranges the orgs afresh for each and finds nothing in a command that holds', async () => {
    let arranged = 0;
    const lines: string[][] = [];
    const breaches = await playRefusal(
      {
        tool: 'sandforge-seed',
        arrange: () => {
          arranged++;
          return { writes: [] };
        },
        run: async (argv) => {
          lines.push(argv.slice(2));
          const dry = argv.includes('--dry-run');
          const json = argv.includes('--json');
          if (dry) {
            const said = `a real run would be refused (MAX_TOTAL_EXCEEDED): ${MESSAGE}\n`;
            if (json) {
              process.stderr.write(said);
              process.stdout.write(
                JSON.stringify({ dryRun: true, wouldBeRefusedCodes: ['MAX_TOTAL_EXCEEDED'] }),
              );
            } else {
              process.stdout.write(said);
            }
            process.exitCode = 1;
            return;
          }
          process.stderr.write(`refused (MAX_TOTAL_EXCEEDED): ${MESSAGE}\n`);
          if (json) {
            process.stdout.write(
              JSON.stringify({
                dryRun: false,
                refused: { code: 'MAX_TOTAL_EXCEEDED', message: MESSAGE },
              }),
            );
          }
          process.exit(1);
        },
      },
      GATED,
    );

    expect(breaches).toEqual([]);
    expect(arranged).toBe(4);
    expect(lines).toEqual([
      ['--target', 'TGT', '--dry-run'],
      ['--target', 'TGT', '--dry-run', '--json'],
      ['--target', 'TGT'],
      ['--target', 'TGT', '--json'],
    ]);
  });
});

describe('each play, a process of its own', () => {
  /** A target typed as production: the dry run notes the refusal, the real run says it alone. */
  const PRODUCTION: RefusalRow = {
    name: 'a production target',
    code: 'PRODUCTION_TARGET',
    line: ['--target', 'TGT'],
    exit: 1,
    dryRun: { as: 'refused', exit: 1 },
    coded: false,
  };
  const SAID = 'TGT is a production org: nothing is written to one.';

  /** A command whose dry run notes its refusal, and whose real run notes it only when `notes`. */
  const refusing = (notes: boolean) => ({
    tool: 'sandforge-seed',
    arrange: () => ({ writes: [] }),
    run: async (argv: string[]) => {
      if (argv.includes('--dry-run') || notes) noteRefusal(PRODUCTION_TARGET, SAID);
      process.stderr.write(`${SAID}\n`);
      process.exit(1);
    },
  });

  it('reads no refusal noted by an earlier play, as a process starts with none', async () => {
    expect(await playRefusal(refusing(false), PRODUCTION)).toEqual([
      'real run --json: refused.code "FAILED", where the table says PRODUCTION_TARGET',
    ]);
  });

  it('reads the refusal the play itself noted', async () => {
    expect(await playRefusal(refusing(true), PRODUCTION)).toEqual([]);
  });

  it('forgets a refusal noted before the play, made as an arrangement of its orgs', async () => {
    const breaches = await playRefusal(
      {
        tool: 'sandforge-seed',
        arrange: () => {
          // A session error made ahead, where the real one is made as sf is asked.
          noteRefusal(PRODUCTION_TARGET, SAID);
          return { writes: [] };
        },
        run: async () => {
          process.stderr.write(`${SAID}\n`);
          process.exit(1);
        },
      },
      PRODUCTION,
    );

    expect(breaches).toEqual([
      'dry run --json: refused.code "FAILED", where the table says PRODUCTION_TARGET',
      'real run --json: refused.code "FAILED", where the table says PRODUCTION_TARGET',
    ]);
  });
});

describe('a connection that names what it is sent', () => {
  it('names each write, by object, and lets every read through unnamed', async () => {
    const writes: string[] = [];
    const conn = recordWrites(
      {
        sobject: (name: string) => ({
          describe: async () => ({ name }),
          create: async () => [{ success: true }],
          update: async () => [{ success: true }],
        }),
        query: async () => ({ records: [] }),
        request: async (_request: unknown) => ({}),
        bulk: { load: async () => ({}) },
        tooling: { query: async () => ({ records: [] }) },
      },
      writes,
    );

    await conn.sobject('Contact').describe();
    await conn.query();
    await conn.tooling.query();
    await conn.request({ url: '/limits' } as never);
    await conn.request({
      method: 'POST',
      url: '/services/data/v66.0/tooling/composite',
      body: JSON.stringify({ compositeRequest: [{ method: 'GET', url: '/x' }] }),
    } as never);
    expect(writes).toEqual([]);

    await conn.sobject('Contact').create();
    await conn.sobject('Account').update();
    await conn.bulk.load();
    await conn.request({ method: 'PATCH', url: '/sobjects/Contact/x' } as never);

    expect(writes).toEqual([
      'sobject(Contact).create',
      'sobject(Account).update',
      'bulk.load',
      'request',
    ]);
  });
});

describe('the classes no table plays', () => {
  it('each says why, in a sentence', () => {
    for (const [name, why] of Object.entries(EXEMPT_REFUSAL_CLASSES)) {
      expect(name).toMatch(/^[A-Z]\w+$/);
      expect(why.length).toBeGreaterThan(40);
    }
  });

  it('each named no refusal says what it is, and none is named both', () => {
    for (const [name, why] of Object.entries(NOT_REFUSAL_CLASSES)) {
      expect(name).toMatch(/^[A-Z]\w+$/);
      expect(why.length).toBeGreaterThan(20);
      expect(EXEMPT_REFUSAL_CLASSES).not.toHaveProperty(name);
    }
  });
});
