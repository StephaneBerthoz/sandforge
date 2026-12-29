import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  GIVEN_BACK_VARIABLE,
  scriptFile,
  spawnRunner,
  type CommandRun,
  type RunnableScript,
} from './scriptRunner.js';
import { paced } from '../src/test/runnerPace.js';

/*
 * How the MCP server, and an environment, start a script and stop it, on a
 * real process: a probe
 * that hears its stop signals as every command of the folder does
 * (`testing/stopProbe.ts`), run under tsx's loader as the server's scripts
 * run. Each CI runner runs it, Windows's included, where Node ends a child
 * asked to SIGINT at once, before it says what it wrote.
 */

const PROBE = join(__dirname, 'testing', 'stopProbe.ts');
/** Says a line it does not end (`testing/openLineProbe.ts`). */
const OPEN_LINE_PROBE = join(__dirname, 'testing', 'openLineProbe.ts');
/** Long enough for tsx to start on a loaded Windows runner. */
const STARTS_WITHIN = paced(120_000);

let inherited: string[];

beforeEach(() => {
  // The server is started by tsx, and its scripts inherit tsx's loader.
  inherited = process.execArgv;
  process.execArgv = ['--import', 'tsx'];
});

afterEach(() => {
  process.execArgv = inherited;
  vi.restoreAllMocks();
});

/**
 * Run the probe as the server runs a script on `platform`: in `mode`, and
 * stopped as a cancelled call is, once it says it waits.
 */
function runProbe(
  platform: NodeJS.Platform,
  mode: 'exit' | 'wait',
  ...args: string[]
): Promise<CommandRun> {
  const call = new AbortController();
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
    if (String(chunk).includes('waiting')) call.abort();
    return true;
  }) as typeof process.stderr.write);
  const run = spawnRunner({ platform, scriptPath: () => PROBE });
  return run('sandforge-seed', [mode, ...args], call.signal);
}

describe('a script in a process of its own', () => {
  it(
    'runs a script under the runtime the server runs under, its arguments as given and its output kept',
    async () => {
      const ran = await runProbe(process.platform, 'exit', 'two words', 'a "quoted" one');

      expect(ran.code).toBe(0);
      expect(JSON.parse(ran.stdout)).toEqual({
        args: ['two words', 'a "quoted" one'],
        ipc: process.platform === 'win32',
        givenBack: null,
        relayedBy: null,
        anonymization: null,
      });
    },
    STARTS_WITHIN,
  );

  it(
    'stops a script on Windows with the message it hears as Ctrl-C, so that it says what it did and leaves 130',
    async () => {
      const ran = await runProbe('win32', 'wait');

      expect(ran.stderr).toContain('stopped by SIGINT');
      expect(ran.code).toBe(130);
    },
    STARTS_WITHIN,
  );

  // Stopped by the MCP server, as a client's run_stop asks, the script said
  // "Ctrl-C again ends it at once" to a reader no terminal stands behind.
  it(
    'has a script stopped through its channel say the command that started it stopped it, naming no Ctrl-C',
    async () => {
      const ran = await runProbe('win32', 'wait');

      expect(ran.stderr).toContain('stopped by SIGINT (stopped by the command that started it)');
      expect(ran.stderr).not.toContain('Ctrl-C');
    },
    STARTS_WITHIN,
  );

  it(
    'lets a script started with an IPC channel end once its work is done, the channel still open',
    async () => {
      const ran = await runProbe('win32', 'exit');

      expect(ran.code).toBe(0);
      expect(JSON.parse(ran.stdout)).toMatchObject({ ipc: true });
    },
    STARTS_WITHIN,
  );

  it.skipIf(process.platform === 'win32')(
    'stops a script on POSIX with one SIGINT',
    async () => {
      const ran = await runProbe('linux', 'wait');

      expect(ran.stderr).toContain('stopped by SIGINT');
      expect(ran.code).toBe(130);
    },
    STARTS_WITHIN,
  );

  // Its process group its own, no terminal's Ctrl-C reaches the script: the
  // SIGINT it hears is the runner's, and a second would not come from a key.
  it.skipIf(process.platform === 'win32')(
    'has a script it stops on POSIX say the command that started it stopped it, naming no Ctrl-C',
    async () => {
      const ran = await runProbe('linux', 'wait');

      expect(ran.stderr).toContain('stopped by SIGINT (stopped by the command that started it)');
      expect(ran.stderr).not.toContain('Ctrl-C');
      expect(ran.code).toBe(130);
    },
    STARTS_WITHIN,
  );
});

describe('what one run is told beside its line', () => {
  it(
    'leaves out the variable that makes a command line anonymize everything: the file or the call says what a script anonymizes',
    async () => {
      const held = process.env.SANDFORGE_ANONYMIZATION;
      process.env.SANDFORGE_ANONYMIZATION = 'everything';
      try {
        const ran = await runProbe(process.platform, 'exit');
        expect(JSON.parse(ran.stdout)).toMatchObject({ anonymization: null });
      } finally {
        if (held === undefined) delete process.env.SANDFORGE_ANONYMIZATION;
        else process.env.SANDFORGE_ANONYMIZATION = held;
      }
    },
    STARTS_WITHIN,
  );

  it(
    'hands that variable on to the two scripts that run a file, whose lines take no flag for it',
    async () => {
      const held = process.env.SANDFORGE_ANONYMIZATION;
      process.env.SANDFORGE_ANONYMIZATION = 'everything';
      try {
        const run = spawnRunner({ platform: process.platform, scriptPath: () => PROBE });
        const signal = new AbortController().signal;
        const said = async (script: RunnableScript): Promise<unknown> =>
          (JSON.parse((await run(script, ['exit'], signal)).stdout) as { anonymization: unknown })
            .anonymization;

        expect(await said('sandforge-env')).toBe('everything');
        expect(await said('sandforge-pipeline')).toBe('everything');
        expect(await said('sandforge-checkpoint')).toBeNull();
      } finally {
        if (held === undefined) delete process.env.SANDFORGE_ANONYMIZATION;
        else process.env.SANDFORGE_ANONYMIZATION = held;
      }
    },
    STARTS_WITHIN,
  );

  it(
    'tells the script the command that relays this run in place of the runner’s own, and the runner’s own otherwise',
    async () => {
      const run = spawnRunner({
        platform: process.platform,
        scriptPath: () => PROBE,
        relayedBy: 'sandforge mcp',
      });
      const signal = new AbortController().signal;

      const told = await run('sandforge-clone', ['exit'], signal, {
        relayedBy: 'sandforge mcp clone_org',
      });
      const own = await run('sandforge-clone', ['exit'], signal);

      expect(JSON.parse(told.stdout)).toMatchObject({ relayedBy: 'sandforge mcp clone_org' });
      expect(JSON.parse(own.stdout)).toMatchObject({ relayedBy: 'sandforge mcp' });
    },
    STARTS_WITHIN,
  );

  it(
    'tells the script the list of what a reset gave back when the run is given one, and none it inherited otherwise',
    async () => {
      const run = spawnRunner({ platform: process.platform, scriptPath: () => PROBE });
      const signal = new AbortController().signal;
      vi.stubEnv(GIVEN_BACK_VARIABLE, 'another-environment.ndjson');
      try {
        const told = await run('sandforge-seed', ['exit'], signal, { givenBack: 'pool.ndjson' });
        const untold = await run('sandforge-seed', ['exit'], signal);

        expect(JSON.parse(told.stdout)).toMatchObject({ givenBack: 'pool.ndjson' });
        expect(JSON.parse(untold.stdout)).toMatchObject({ givenBack: null });
      } finally {
        vi.unstubAllEnvs();
      }
    },
    STARTS_WITHIN,
  );

  it(
    'hands what the script says on stderr to the run as it says it, and keeps it for the answer all the same',
    async () => {
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const call = new AbortController();
      const heard: string[] = [];
      const run = spawnRunner({ platform: process.platform, scriptPath: () => PROBE });

      const ran = await run('sandforge-seed', ['wait'], call.signal, {
        onStderr: (text) => {
          heard.push(text);
          // Stopped once it says it waits: heard while it runs, not after.
          if (heard.join('').includes('waiting')) call.abort();
        },
      });

      expect(heard.join('')).toBe(ran.stderr);
      expect(ran.stderr).toContain('waiting');
      expect(ran.stderr).toContain('stopped by SIGINT');
      expect(ran.code).toBe(130);
    },
    STARTS_WITHIN,
  );
});

describe('what a runner relays of a script’s lines', () => {
  it(
    'relays them a whole line at a time through the run’s relay, then the runner’s, and keeps them as said for the answer',
    async () => {
      let relayed = '';
      vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
        relayed += String(chunk);
        return true;
      }) as typeof process.stderr.write);
      const run = spawnRunner({
        platform: process.platform,
        scriptPath: () => PROBE,
        relayLine: (line) => line.toUpperCase(),
      });

      const ran = await run(
        'sandforge-checkpoint',
        ['say', 'a first line cut in two', 'refused in its own words', 'the last'],
        new AbortController().signal,
        { relayLine: (line) => (line.startsWith('refused') ? undefined : line) },
      );

      expect(relayed).toBe('A FIRST LINE CUT IN TWO\nTHE LAST\n');
      expect(ran.stderr).toBe('a first line cut in two\nrefused in its own words\nthe last\n');
    },
    STARTS_WITHIN,
  );
});

/*
 * What a runner keeps of a script is the answer of an MCP tool, and what it
 * relays ends in the log of a CI job or of an MCP client: neither is the
 * place of a session id. Each secret below is made up, on the `xx` pod of
 * Salesforce's documentation, and says it is fake.
 */
describe('what a runner lets out of a script’s secrets', () => {
  const FAKE_SESSION = '00Dxx0000000001!AQfake.session.for.tests_only';
  const FAKE_AUTH_URL = 'force://FakeConsumerKey0::fake0refresh0token@example.my.salesforce.com';
  const ORG_ID = '00Dxx0000000001EAA';
  const SAS_FILE = join('/home', 'someone', '.sandforge-sas', `referenceid-mapping.${ORG_ID}.json`);
  /** Its first line is cut in two inside the session id (`say`, `testing/stopProbe.ts`). */
  const SAID = [`session ${FAKE_SESSION} kept`, `signed in with ${FAKE_AUTH_URL}`, SAS_FILE];
  const SAID_WITHOUT = ['session <token> kept', 'signed in with force://<token>', SAS_FILE];

  function expectNoSecret(text: string): void {
    for (const part of ['AQfa', 'tests_only', 'FakeConsumerKey0', 'fake0refresh0token']) {
      expect(text).not.toContain(part);
    }
  }

  /** What the runner writes to this process's stderr while `ran` runs. */
  async function relayedWhile(ran: () => Promise<CommandRun>): Promise<[string, CommandRun]> {
    let relayed = '';
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
      relayed += String(chunk);
      return true;
    }) as typeof process.stderr.write);
    const run = await ran();
    vi.restoreAllMocks();
    return [relayed, run];
  }

  it(
    'keeps the answer without a secret the script printed, its org ids and paths as printed',
    async () => {
      const run = spawnRunner({ platform: process.platform, scriptPath: () => PROBE });

      const ran = await run(
        'sandforge-seed',
        ['exit', ...SAID, ORG_ID],
        new AbortController().signal,
      );

      expectNoSecret(ran.stdout);
      expect(JSON.parse(ran.stdout)).toMatchObject({ args: [...SAID_WITHOUT, ORG_ID] });
    },
    STARTS_WITHIN,
  );

  it(
    'relays a script’s lines without a secret, one cut across two pieces included, and keeps its stderr without them',
    async () => {
      const run = spawnRunner({ platform: process.platform, scriptPath: () => PROBE });

      const [relayed, ran] = await relayedWhile(() =>
        run('sandforge-checkpoint', ['say', ...SAID], new AbortController().signal),
      );

      expectNoSecret(relayed);
      expectNoSecret(ran.stderr);
      expect(relayed).toBe(`${SAID_WITHOUT.join('\n')}\n`);
      expect(ran.stderr).toBe(`${SAID_WITHOUT.join('\n')}\n`);
    },
    STARTS_WITHIN,
  );

  it(
    'relays them without a secret through a relay of the runner’s and of the run’s own',
    async () => {
      const run = spawnRunner({
        platform: process.platform,
        scriptPath: () => PROBE,
        relayLine: (line) => `> ${line}`,
      });

      const [relayed] = await relayedWhile(() =>
        run('sandforge-env', ['say', ...SAID], new AbortController().signal, {
          relayLine: (line) => line,
        }),
      );

      expectNoSecret(relayed);
      expect(relayed).toBe(SAID_WITHOUT.map((line) => `> ${line}\n`).join(''));
    },
    STARTS_WITHIN,
  );

  it(
    'hands the run what the script says without a secret, a whole line at a time, as it keeps it',
    async () => {
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      const heard: string[] = [];
      const run = spawnRunner({ platform: process.platform, scriptPath: () => PROBE });

      const ran = await run('sandforge-seed', ['say', ...SAID], new AbortController().signal, {
        onStderr: (text) => heard.push(text),
      });

      expectNoSecret(heard.join(''));
      expect(heard).toEqual(SAID_WITHOUT.map((line) => `${line}\n`));
      expect(heard.join('')).toBe(ran.stderr);
    },
    STARTS_WITHIN,
  );
});

/*
 * A script may say a line it does not end: a progress it redraws with a
 * carriage return, or a line it was saying when it ended or was stopped. A
 * runner holds a line until its end, so that a secret is read whole.
 */
describe('what a runner lets out of a line a script does not end', () => {
  const FAKE_SESSION = '00Dxx0000000001!AQfake.session.for.tests_only';

  /** Run the probe in `mode`, what the runner relays and hands the run taken down. */
  async function runOpen(
    args: string[],
    stopOn?: string,
  ): Promise<{
    relayed: string;
    heard: string;
    ran: CommandRun;
    relayedPieces: string[];
    heardPieces: string[];
  }> {
    const relayedPieces: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
      relayedPieces.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    const call = new AbortController();
    const heardPieces: string[] = [];
    let heard = '';
    const run = spawnRunner({ platform: process.platform, scriptPath: () => OPEN_LINE_PROBE });
    const ran = await run('sandforge-seed', args, call.signal, {
      onStderr: (text) => {
        heard += text;
        heardPieces.push(text);
        if (stopOn !== undefined && heard.includes(stopOn)) call.abort();
      },
    });
    vi.restoreAllMocks();
    return { relayed: relayedPieces.join(''), heard, ran, relayedPieces, heardPieces };
  }

  it(
    'lets out the last line, said without an end, once the script ends: relayed, handed to the run and kept, without its secret',
    async () => {
      const { relayed, heard, ran } = await runOpen(['open', `session ${FAKE_SESSION} open`]);

      const said = 'whole line\nsession <token> open';
      expect(ran.code).toBe(0);
      expect(relayed).toBe(said);
      expect(heard).toBe(said);
      expect(ran.stderr).toBe(said);
    },
    STARTS_WITHIN,
  );

  it(
    'lets out the line a script was saying when it was stopped',
    async () => {
      const { relayed, heard, ran } = await runOpen(
        ['open-wait', 'Writing Account 500/2000'],
        'waiting',
      );

      expect(ran.code).toBe(130);
      expect(relayed).toBe('waiting\nWriting Account 500/2000');
      expect(heard).toBe('waiting\nWriting Account 500/2000');
      expect(ran.stderr).toBe('waiting\nWriting Account 500/2000');
    },
    STARTS_WITHIN,
  );

  it(
    'relays each redraw of a progress line as the script draws it, its carriage return kept',
    async () => {
      const { relayedPieces, heardPieces, ran } = await runOpen([
        'bar',
        'step 1/3',
        'step 2/3',
        'step 3/3',
      ]);

      // Held whole until the line feed, the bar was said once, at its end.
      const drawn = ['step 1/3\r', 'step 2/3\r', 'step 3/3\r', 'done\n'];
      expect(relayedPieces).toEqual(drawn);
      expect(heardPieces).toEqual(drawn);
      expect(ran.stderr).toBe(drawn.join(''));
    },
    STARTS_WITHIN,
  );
});

describe('the scripts a runner starts', () => {
  /** Every script the runner may be asked for: the type refuses a name missing here. */
  const RUNNABLE: Record<RunnableScript, true> = {
    'sandforge-seed': true,
    'sandforge-clone': true,
    'sandforge-sync': true,
    'sandforge-checkpoint': true,
    'sandforge-frozen': true,
    'sandforge-dataops': true,
    'sandforge-empty': true,
    'sandforge-env': true,
    'sandforge-pipeline': true,
    'sandforge-users': true,
    'sandforge-audit': true,
  };

  it('starts each of them from its own file in this folder', () => {
    for (const script of Object.keys(RUNNABLE) as RunnableScript[]) {
      expect(scriptFile(script)).toBe(join(__dirname, `${script}.ts`));
      expect(existsSync(scriptFile(script)), script).toBe(true);
    }
  });

  it(
    'runs a script the MCP server has no tool for by its name, as an environment runs its steps',
    async () => {
      const asked: string[] = [];
      const run = spawnRunner({
        platform: process.platform,
        scriptPath: (script) => {
          asked.push(script);
          return PROBE;
        },
      });

      const ran = await run('sandforge-frozen', ['exit', 'load'], new AbortController().signal);

      expect(asked).toEqual(['sandforge-frozen']);
      expect(ran.code).toBe(0);
      expect(JSON.parse(ran.stdout)).toMatchObject({ args: ['load'] });
    },
    STARTS_WITHIN,
  );
});
