import { EventEmitter } from 'node:events';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ANOTHER_PID } from '../../test/otherProcesses.js';
import { SfdxBridge } from './SfdxBridge';
import type { BrowserLoginRun } from './sfBrowserLogin';
import { NoSfTokenError } from './ConnectionHelper';
import type {
  CliTokenReader,
  JwtLoginRequest,
  OrgKindReader,
  OrgSession,
  SfdxUnreadableOrg,
} from './SfdxBridge';

vi.mock('child_process', () => ({
  exec: vi.fn(),
  execFile: vi.fn(),
}));

/** The browser sign-in's own run; sfBrowserLogin.test.ts starts the real one. */
const runBrowserLogin = vi.hoisted(() =>
  vi.fn<(words: string[], options: { signal?: AbortSignal }) => Promise<BrowserLoginRun>>(),
);
vi.mock('./sfBrowserLogin.js', () => ({ runBrowserLogin }));

/** The connection the default org-kind reader opens, through the lazy boundary. */
const jsforceConnection = vi.hoisted(() => ({
  options: undefined as unknown,
  query: async (_soql: string): Promise<unknown> => ({ records: [] }),
  /** What the org answers a call made with its session, by the token it is made with. */
  request: async (_token: string): Promise<unknown> => ({}),
}));

vi.mock('./jsforceEntry.js', () => ({
  // The transport a direct connection is given: none of its requests run here.
  HttpProxyTransport: class {
    httpRequest(): never {
      throw new Error('No request goes out here.');
    }
  },
  jsforce: {
    Connection: class {
      constructor(private readonly options: { accessToken?: string }) {
        jsforceConnection.options = options;
      }
      request(): Promise<unknown> {
        return jsforceConnection.request(this.options.accessToken ?? '');
      }
      query(soql: string): Promise<unknown> {
        return jsforceConnection.query(soql);
      }
    },
  },
}));

import { exec, execFile } from 'child_process';

/** What the fake CLI prints and how it exits for one run. */
interface FakeRun {
  stdout?: string;
  stderr?: string;
  error?: Error & { killed?: boolean };
  /** Never call back, as a CLI whose child keeps the pipe open. */
  hang?: boolean;
}

/** One process start, as the process boundary saw it. */
interface SeenCall {
  file?: string;
  args?: string[];
  /** Windows: the command line `exec` was given. */
  command?: string;
  stdin: string;
  stdinEnded: boolean;
  /** The child's stdin, to emit on as the pipe would. */
  stdinStream?: EventEmitter;
  /** The environment the child was started with. */
  env?: NodeJS.ProcessEnv;
}

type Callback = (error: FakeRun['error'] | null, stdout: string, stderr: string) => void;

/**
 * The `sf` CLI at the process boundary: every start is recorded with its argv
 * (or command line) and what was written to its stdin, and answered from the
 * script in order.
 */
function scriptCli(runs: FakeRun[]): SeenCall[] {
  const calls: SeenCall[] = [];
  const start = (call: SeenCall, callback: Callback): unknown => {
    calls.push(call);
    const run = runs.shift() ?? {};
    if (!run.hang) {
      setImmediate(() => callback(run.error ?? null, run.stdout ?? '', run.stderr ?? ''));
    }
    // An emitter, as the real stdin is: an 'error' nobody listens to throws.
    const stdin = Object.assign(new EventEmitter(), {
      end: (data?: string) => {
        call.stdin += data ?? '';
        call.stdinEnded = true;
      },
    });
    call.stdinStream = stdin;
    return { pid: ANOTHER_PID, stdin };
  };
  vi.mocked(execFile).mockImplementation(((
    file: string,
    args: string[],
    options: { env?: NodeJS.ProcessEnv },
    callback: Callback,
  ) => start({ file, args, stdin: '', stdinEnded: false, env: options.env }, callback)) as never);
  vi.mocked(exec).mockImplementation(((
    command: string,
    options: { env?: NodeJS.ProcessEnv },
    callback: Callback,
  ) => start({ command, stdin: '', stdinEnded: false, env: options.env }, callback)) as never);
  return calls;
}

/** A successful `sf org login … --json` document, access token redacted as the CLI prints it. */
function loginOutput(result: Record<string, unknown>): string {
  return JSON.stringify({
    status: 0,
    result: {
      accessToken: "[REDACTED] Use 'sf org auth show-access-token' to view",
      ...result,
    },
    warnings: ["Secrets are now hidden from 'sf org login jwt' command output."],
  });
}

const JWT_REQUEST: JwtLoginRequest = {
  username: 'integration@example.com',
  clientId: '3MVG9FakeConsumerKey.ForTests_Only',
  keyFile: '/home/someone/keys/server key "prod" $(touch pwned).key',
  loginUrl: 'https://test.salesforce.com',
  alias: 'ci-sandbox',
};

const SIGNED_IN = {
  username: 'integration@example.com',
  orgId: '00D000000000001AAA',
  instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com',
};

// These read the argv sf receives from a POSIX spawn. On Windows the command
// goes through cmd.exe instead, quoted, and a path holding a quote is refused
// there: the Windows suite checks that path with the platform stubbed.
describe.skipIf(process.platform === 'win32')('SfdxBridge.loginJwt', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('runs sf org login jwt with the key file path as one untouched argv entry, and no shell', async () => {
    const calls = scriptCli([{ stdout: loginOutput(SIGNED_IN) }]);

    await new SfdxBridge().loginJwt(JWT_REQUEST);

    expect(exec).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0].file).toBe('sf');
    expect(calls[0].args).toEqual([
      'org',
      'login',
      'jwt',
      '--username',
      'integration@example.com',
      '--jwt-key-file',
      '/home/someone/keys/server key "prod" $(touch pwned).key',
      '--client-id',
      '3MVG9FakeConsumerKey.ForTests_Only',
      '--instance-url',
      'https://test.salesforce.com',
      '--alias',
      'ci-sandbox',
      '--json',
    ]);
    // Nothing is fed to the CLI, and its stdin is closed so no prompt can wait.
    expect(calls[0].stdin).toBe('');
    expect(calls[0].stdinEnded).toBe(true);
  });

  it('returns the org the CLI signed in to', async () => {
    scriptCli([{ stdout: loginOutput(SIGNED_IN) }]);

    expect(await new SfdxBridge().loginJwt(JWT_REQUEST)).toEqual(SIGNED_IN);
  });

  /**
   * The extension host carries ELECTRON_RUN_AS_NODE=1 and VS Code's own
   * variables, which a terminal of the window does not get.
   */
  it('starts sf without the variables of VS Code, colours off', async () => {
    const saved = { ...process.env };
    process.env.ELECTRON_RUN_AS_NODE = '1';
    process.env.VSCODE_PID = String(ANOTHER_PID);
    try {
      const calls = scriptCli([{ stdout: loginOutput(SIGNED_IN) }]);

      await new SfdxBridge().loginJwt(JWT_REQUEST);

      const env = calls[0].env ?? {};
      expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
      expect(env.VSCODE_PID).toBeUndefined();
      expect(env.PATH).toBe(process.env.PATH);
      expect(env.NO_COLOR).toBe('1');
    } finally {
      delete process.env.ELECTRON_RUN_AS_NODE;
      delete process.env.VSCODE_PID;
      Object.assign(process.env, saved);
    }
  });

  it('leaves the alias out when none is given', async () => {
    const calls = scriptCli([{ stdout: loginOutput(SIGNED_IN) }]);

    await new SfdxBridge().loginJwt({ ...JWT_REQUEST, alias: undefined });

    expect(calls[0].args).not.toContain('--alias');
  });

  it('passes the origin of the login URL, never the raw string', async () => {
    const calls = scriptCli([{ stdout: loginOutput(SIGNED_IN) }]);

    await new SfdxBridge().loginJwt({
      ...JWT_REQUEST,
      loginUrl: 'https://Acme.my.salesforce.com/',
    });

    const args = calls[0].args ?? [];
    expect(args[args.indexOf('--instance-url') + 1]).toBe('https://acme.my.salesforce.com');
  });

  it('refuses a login URL off Salesforce before anything runs', async () => {
    const calls = scriptCli([]);

    await expect(
      new SfdxBridge().loginJwt({ ...JWT_REQUEST, loginUrl: 'https://evil.example.com' }),
    ).rejects.toThrow('Invalid instanceUrl');
    expect(calls).toHaveLength(0);
  });

  it("surfaces the CLI's own message when it refuses the login", async () => {
    // What sf prints with --json when the JWT grant fails: the document is on
    // stdout and the process exits 1.
    scriptCli([
      {
        stdout: JSON.stringify({
          name: 'JwtGrantError',
          message:
            "We encountered a JSON web token error, which is likely not an issue with Salesforce CLI. Here's the error: invalid_grant: user hasn't approved this consumer",
          exitCode: 1,
          status: 1,
          commandName: 'LoginJwt',
        }),
        error: Object.assign(new Error('Command failed: sf org login jwt'), { code: 1 }),
      },
    ]);

    await expect(new SfdxBridge().loginJwt(JWT_REQUEST)).rejects.toThrow(
      "We encountered a JSON web token error, which is likely not an issue with Salesforce CLI. Here's the error: invalid_grant: user hasn't approved this consumer",
    );
  });

  it('surfaces the first line the CLI wrote to stderr when it printed no JSON', async () => {
    scriptCli([
      {
        stderr: ' ›   Warning: org login jwt is not a sf command.\n ›   Error: Run sf help org',
        error: Object.assign(new Error('Command failed'), { code: 127 }),
      },
    ]);

    await expect(new SfdxBridge().loginJwt(JWT_REQUEST)).rejects.toThrow(
      '›   Warning: org login jwt is not a sf command.',
    );
  });

  it('says the login did not finish when the CLI is killed on its timeout', async () => {
    scriptCli([{ error: Object.assign(new Error('Command failed'), { killed: true }) }]);

    await expect(new SfdxBridge().loginJwt(JWT_REQUEST)).rejects.toMatchObject({
      message: 'sf org login jwt did not finish within 60 s.',
      words: { failure: { code: 'signInTimedOut', params: { seconds: 60 } } },
    });
  });

  it('refuses a success that does not name the org it signed in to', async () => {
    scriptCli([{ stdout: JSON.stringify({ status: 0, result: {} }) }]);

    await expect(new SfdxBridge().loginJwt(JWT_REQUEST)).rejects.toMatchObject({
      message: 'sf org login jwt succeeded but did not say which org it signed in to.',
      words: { failure: { code: 'signInOrgUnsaid' } },
    });
  });

  describe('when a CLI child keeps the run open past its timeout', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('stops waiting two seconds after the timeout and says so', async () => {
      scriptCli([{ hang: true }]);

      const login = new SfdxBridge().loginJwt(JWT_REQUEST);
      const settled = expect(login).rejects.toThrow('sf org login jwt did not finish within 60 s.');
      await vi.advanceTimersByTimeAsync(62_000);

      await settled;
    });
  });
});

describe('SfdxBridge.loginJwt on Windows', () => {
  const realPlatform = process.platform;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(process, 'platform', { value: 'win32' });
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform });
  });

  it('double-quotes every argument on the command line cmd.exe runs', async () => {
    const calls = scriptCli([{ stdout: loginOutput(SIGNED_IN) }]);

    await new SfdxBridge().loginJwt({
      ...JWT_REQUEST,
      keyFile: 'C:\\Users\\Jane Doe\\keys (old)\\server&prod.key',
    });

    expect(execFile).not.toHaveBeenCalled();
    expect(calls[0].command).toBe(
      'sf "org" "login" "jwt" "--username" "integration@example.com" ' +
        '"--jwt-key-file" "C:\\Users\\Jane Doe\\keys (old)\\server&prod.key" ' +
        '"--client-id" "3MVG9FakeConsumerKey.ForTests_Only" ' +
        '"--instance-url" "https://test.salesforce.com" "--alias" "ci-sandbox" "--json"',
    );
  });

  describe('past its limit', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('stops the shell and the CLI under it, while the shell is there to find it by, then says so', async () => {
      const calls = scriptCli([{ hang: true }]);

      const login = new SfdxBridge().loginJwt({ ...JWT_REQUEST, keyFile: 'C:\\keys\\server.key' });
      const settled = expect(login).rejects.toThrow('sf org login jwt did not finish within 60 s.');
      await vi.advanceTimersByTimeAsync(59_000);
      // Left to exec, the limit would stop the shell alone, and taskkill find nothing by it.
      expect(vi.mocked(exec).mock.calls[0]?.[1]).not.toHaveProperty('timeout');
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(calls[1]).toMatchObject({
        file: expect.stringMatching(/taskkill\.exe$/),
        args: ['/pid', String(ANOTHER_PID), '/T', '/F'],
      });
      // taskkill says it is done: nothing more is waited for.
      await vi.advanceTimersByTimeAsync(1);
      await settled;
    });
  });

  it.each([
    ['a percent sign', 'C:\\keys\\%USERPROFILE%.key'],
    ['an exclamation mark', 'C:\\keys\\!secret!.key'],
    ['a double quote', 'C:\\keys\\a" & calc & ".key'],
    ['a line break', 'C:\\keys\\a\r\ncalc.key'],
  ])('refuses a key file path holding %s before anything runs', async (_label, keyFile) => {
    const calls = scriptCli([]);

    await expect(new SfdxBridge().loginJwt({ ...JWT_REQUEST, keyFile })).rejects.toThrow(
      'The private key file path cannot contain ", %, ! or control characters on Windows',
    );
    expect(calls).toHaveLength(0);
  });
});

describe('SfdxBridge.loginWeb', () => {
  const realPlatform = process.platform;

  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform });
  });

  /** The browser sign-in's run answers with this. */
  const answers = (run: Partial<BrowserLoginRun>): void => {
    runBrowserLogin.mockResolvedValue({ stdout: '', stderr: '', ...run });
  };

  it('runs sf org login web with the login origin, the alias and --json', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    answers({ stdout: loginOutput(SIGNED_IN) });

    await new SfdxBridge().loginWeb('my-org', 'https://Acme.my.salesforce.com/');

    expect(runBrowserLogin.mock.calls[0][0]).toEqual([
      'org',
      'login',
      'web',
      '--instance-url',
      'https://acme.my.salesforce.com',
      '--alias',
      'my-org',
      '--json',
    ]);
  });

  it('leaves the alias out when none is given', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    answers({ stdout: loginOutput(SIGNED_IN) });

    await new SfdxBridge().loginWeb('', 'https://test.salesforce.com');

    expect(runBrowserLogin.mock.calls[0][0]).toEqual([
      'org',
      'login',
      'web',
      '--instance-url',
      'https://test.salesforce.com',
      '--json',
    ]);
  });

  it('double-quotes every word of the command line cmd.exe runs', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    answers({ stdout: loginOutput(SIGNED_IN) });

    await new SfdxBridge().loginWeb('my-org', 'https://Acme.my.salesforce.com/');

    expect(runBrowserLogin.mock.calls[0][0].join(' ')).toBe(
      '"org" "login" "web" "--instance-url" "https://acme.my.salesforce.com" "--alias" "my-org" "--json"',
    );
  });

  it('hands over what cancels it', async () => {
    answers({ stdout: loginOutput(SIGNED_IN) });
    const { signal } = new AbortController();

    await new SfdxBridge().loginWeb('uat', 'https://test.salesforce.com', signal);

    expect(runBrowserLogin.mock.calls[0][1].signal).toBe(signal);
  });

  it('returns the org the CLI signed in to', async () => {
    answers({ stdout: loginOutput(SIGNED_IN) });

    expect(await new SfdxBridge().loginWeb('uat', 'https://test.salesforce.com')).toEqual(
      SIGNED_IN,
    );
  });

  it("surfaces the CLI's own message when the sign-in fails", async () => {
    answers({
      stdout: JSON.stringify({
        status: 1,
        name: 'AuthCodeExchangeError',
        message: 'Error authenticating with auth code due to: invalid_grant',
      }),
      failure: { message: 'sf org login web ended with exit code 1.', code: 1 },
    });

    await expect(new SfdxBridge().loginWeb('uat', 'https://test.salesforce.com')).rejects.toThrow(
      'Error authenticating with auth code due to: invalid_grant',
    );
  });

  it('says the sign-in did not finish when the CLI is ended at its time limit', async () => {
    answers({ failure: { message: 'sf did not finish within 120 s', killed: true } });

    await expect(new SfdxBridge().loginWeb('uat', 'https://test.salesforce.com')).rejects.toThrow(
      'sf org login web did not finish within 120 s.',
    );
  });
});

// These read the argv sf receives from a POSIX spawn. On Windows the command
// goes through cmd.exe instead, quoted, and a path holding a quote is refused
// there: the Windows suite checks that path with the platform stubbed.
describe.skipIf(process.platform === 'win32')('SfdxBridge.loginWithRefreshToken', () => {
  const REFRESH_TOKEN = '5Aep861.FAKE_refresh-token-sentinel';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('writes the authorization URL to the CLI on stdin, never on its command line', async () => {
    const calls = scriptCli([{ stdout: loginOutput(SIGNED_IN) }]);

    const login = await new SfdxBridge().loginWithRefreshToken({
      clientId: '3MVG9FakeConsumerKey.ForTests_Only',
      refreshToken: REFRESH_TOKEN,
      instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com',
      alias: 'uat',
    });

    expect(login).toEqual(SIGNED_IN);
    expect(calls[0].file).toBe('sf');
    expect(calls[0].args).toEqual([
      'org',
      'login',
      'sfdx-url',
      '--alias',
      'uat',
      '--json',
      '--sfdx-url-stdin',
    ]);
    expect(calls[0].stdin).toBe(
      `force://3MVG9FakeConsumerKey.ForTests_Only::${REFRESH_TOKEN}@acme--uat.sandbox.my.salesforce.com\n`,
    );
    expect(calls[0].stdinEnded).toBe(true);
    expect(JSON.stringify(calls[0].args)).not.toContain(REFRESH_TOKEN);
  });

  it('keeps the token off the command line on Windows too', async () => {
    const realPlatform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const calls = scriptCli([{ stdout: loginOutput(SIGNED_IN) }]);

      await new SfdxBridge().loginWithRefreshToken({
        clientId: '3MVG9FakeConsumerKey.ForTests_Only',
        refreshToken: REFRESH_TOKEN,
        instanceUrl: 'https://acme.my.salesforce.com',
      });

      expect(calls[0].command).toBe('sf "org" "login" "sfdx-url" "--json" "--sfdx-url-stdin"');
      expect(calls[0].stdin).toContain(REFRESH_TOKEN);
    } finally {
      Object.defineProperty(process, 'platform', { value: realPlatform });
    }
  });

  it('survives a CLI that closed its stdin before the URL was written', async () => {
    const calls = scriptCli([{ stdout: loginOutput(SIGNED_IN) }]);

    const login = new SfdxBridge().loginWithRefreshToken({
      clientId: '3MVG9FakeConsumerKey.ForTests_Only',
      refreshToken: REFRESH_TOKEN,
      instanceUrl: 'https://acme.my.salesforce.com',
    });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    // What Node emits on a write to a pipe whose reader is gone: unheard, it
    // would be thrown as an uncaught exception in the extension host.
    const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    expect(() => calls[0].stdinStream?.emit('error', epipe)).not.toThrow();

    await expect(login).resolves.toEqual(SIGNED_IN);
  });

  it('refuses a token that would break the authorization URL, without quoting it', async () => {
    const calls = scriptCli([]);

    const attempt = new SfdxBridge().loginWithRefreshToken({
      clientId: '3MVG9FakeConsumerKey.ForTests_Only',
      refreshToken: 'secret@evil.example.com:x',
      instanceUrl: 'https://acme.my.salesforce.com',
    });

    await expect(attempt).rejects.toThrow('cannot store (unexpected characters)');
    await expect(attempt).rejects.not.toThrow('secret@evil');
    expect(calls).toHaveLength(0);
  });

  it('refuses an instance that is not a Salesforce host before anything runs', async () => {
    const calls = scriptCli([]);

    await expect(
      new SfdxBridge().loginWithRefreshToken({
        clientId: '3MVG9FakeConsumerKey.ForTests_Only',
        refreshToken: REFRESH_TOKEN,
        instanceUrl: 'https://acme.example.com',
      }),
    ).rejects.toThrow('Invalid instanceUrl');
    expect(calls).toHaveLength(0);
  });

  it("surfaces the CLI's message when it refuses the session", async () => {
    scriptCli([
      {
        stdout: JSON.stringify({
          status: 1,
          name: 'RefreshTokenAuthError',
          message: 'Error authenticating with the refresh token due to: invalid_client',
        }),
        error: Object.assign(new Error('Command failed'), { code: 1 }),
      },
    ]);

    await expect(
      new SfdxBridge().loginWithRefreshToken({
        clientId: '3MVG9FakeConsumerKey.ForTests_Only',
        refreshToken: REFRESH_TOKEN,
        instanceUrl: 'https://acme.my.salesforce.com',
      }),
    ).rejects.toThrow('Error authenticating with the refresh token due to: invalid_client');
  });
});

// The argv read below is a POSIX spawn's; on Windows sf runs through cmd.exe.
describe.skipIf(process.platform === 'win32')('SfdxBridge.findOrg', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /** What `sf org display --target-org <user> --json` prints of an org it holds. */
  function displayed(result: Record<string, unknown>): FakeRun {
    return {
      stdout: JSON.stringify({
        status: 0,
        result: {
          accessToken: "[REDACTED] Use 'sf org auth show-access-token' to view",
          clientId: 'PlatformCLI',
          ...result,
        },
        warnings: ["Secrets are now hidden from 'sf org display' command output."],
      }),
    };
  }

  const INTEGRATION = {
    id: '00D000000000001AAA',
    username: 'integration@example.com',
    alias: 'uat-ci',
    instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com',
    apiVersion: '66.0',
    connectedStatus: 'Connected',
  };

  /** The token the stand-in CLI reads for the user found. */
  const readToken = vi.fn<CliTokenReader>(async () => ({
    accessToken: '00D000000000001AAA!live-session',
  }));

  /** The org's own answer, as a sandbox gives it. */
  const aSandbox = vi.fn<OrgKindReader>(async () => ({ sandbox: true }));

  it('reads the user signed in to with sf org display, which calls that org alone, and never sf org list', async () => {
    const calls = scriptCli([displayed(INTEGRATION)]);

    const found = await new SfdxBridge(readToken, aSandbox).findOrg('integration@example.com');

    expect(calls.map((call) => call.args)).toEqual([
      ['org', 'display', '--target-org', 'integration@example.com', '--json'],
    ]);
    // `sf org list` calls every org the CLI holds, production and client orgs
    // included: a sign-in no longer runs it, through exec or otherwise.
    expect(vi.mocked(exec)).not.toHaveBeenCalled();
    expect(found?.org).toMatchObject({
      id: '00D000000000001AAA',
      username: 'integration@example.com',
      alias: 'uat-ci',
      orgType: 'Sandbox',
      authMethod: 'sfdx_import',
    });
    expect(found?.org.metadata.apiVersion).toBe('66.0');
  });

  it('types the org from what the org says it is, which the display does not say', async () => {
    const asked: OrgSession[] = [];
    const kinds: Array<[Awaited<ReturnType<OrgKindReader>>, string]> = [
      [{ sandbox: true }, 'Sandbox'],
      [{ sandbox: false, edition: 'Developer Edition' }, 'Developer'],
      [{ sandbox: false, edition: 'Enterprise Edition' }, 'Production'],
      [{ sandbox: false }, 'Production'],
    ];
    for (const [kind, orgType] of kinds) {
      scriptCli([displayed(INTEGRATION)]);
      const readKind = vi.fn<OrgKindReader>(async (session) => {
        asked.push(session);
        return kind;
      });

      const found = await new SfdxBridge(readToken, readKind).findOrg('integration@example.com');

      expect(found?.org.orgType, JSON.stringify(kind)).toBe(orgType);
    }
    // Asked with the session the CLI gave, of the org it showed.
    expect(asked[0]).toEqual({
      instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com',
      accessToken: '00D000000000001AAA!live-session',
      apiVersion: '66.0',
    });
  });

  it('types an org that cannot be asked as a production org, as the guard reads one it cannot tell', async () => {
    scriptCli([displayed(INTEGRATION)]);
    const unreachable = vi.fn<OrgKindReader>(async () => {
      throw new Error('API_DISABLED_FOR_ORG');
    });

    const found = await new SfdxBridge(readToken, unreachable).findOrg('integration@example.com');

    expect(found?.org.orgType).toBe('Production');
    expect(found?.org.safetyTier).toBe('critical');
  });

  it('takes a scratch org at its Dev Hub word, without asking the org', async () => {
    scriptCli([
      displayed({
        ...INTEGRATION,
        connectedStatus: undefined,
        devHubId: 'hub@example.com',
        status: 'Active',
        expirationDate: '2026-11-20',
        edition: 'Developer',
      }),
    ]);

    const found = await new SfdxBridge(readToken, aSandbox).findOrg('integration@example.com');

    expect(found?.org.orgType).toBe('Scratch');
    expect(found?.org.metadata.expirationDate).toBe('2026-11-20');
    expect(aSandbox).not.toHaveBeenCalled();
  });

  it('finds nothing for a scratch org its Dev Hub reports expired', async () => {
    scriptCli([
      displayed({
        ...INTEGRATION,
        connectedStatus: undefined,
        devHubId: 'hub@example.com',
        status: 'Expired',
      }),
    ]);

    expect(
      await new SfdxBridge(readToken, aSandbox).findOrg('integration@example.com'),
    ).toBeUndefined();
  });

  it('finds nothing for a user the CLI cannot reach', async () => {
    scriptCli([displayed({ ...INTEGRATION, connectedStatus: 'Unable to refresh session' })]);

    expect(
      await new SfdxBridge(readToken, aSandbox).findOrg('integration@example.com'),
    ).toBeUndefined();
    expect(readToken).not.toHaveBeenCalled();
  });

  it('finds nothing for a user the CLI does not hold', async () => {
    scriptCli([
      {
        stdout: JSON.stringify({
          status: 1,
          name: 'NamedOrgNotFoundError',
          message: 'No authorization information found for integration@example.com.',
        }),
        error: Object.assign(new Error('Command failed'), { code: 1 }),
      },
    ]);

    expect(
      await new SfdxBridge(readToken, aSandbox).findOrg('integration@example.com'),
    ).toBeUndefined();
  });

  it("says what went wrong, in the CLI's words, when the display fails for another reason", async () => {
    scriptCli([
      {
        stdout: JSON.stringify({
          status: 1,
          name: 'RefreshTokenAuthError',
          message:
            'Error authenticating with the refresh token due to: expired access/refresh token',
        }),
        error: Object.assign(new Error('Command failed'), { code: 1 }),
      },
    ]);

    await expect(
      new SfdxBridge(readToken, aSandbox).findOrg('integration@example.com'),
    ).rejects.toThrow(
      'Error authenticating with the refresh token due to: expired access/refresh token',
    );
  });

  it('reads through the CLI the token the display hides, for the user found', async () => {
    scriptCli([displayed(INTEGRATION)]);

    const found = await new SfdxBridge(readToken, aSandbox).findOrg('integration@example.com');

    expect(readToken).toHaveBeenCalledTimes(1);
    expect(readToken).toHaveBeenCalledWith('integration@example.com', {
      instanceUrl: INTEGRATION.instanceUrl,
    });
    expect(found?.credentials.accessToken).toBe('00D000000000001AAA!live-session');
  });

  it('says which user it could not get a token for, and why, instead of finding it', async () => {
    scriptCli([displayed(INTEGRATION)]);
    const noToken = vi.fn<CliTokenReader>(async () => {
      throw new Error('sf did not answer within 30 s — check the Salesforce CLI');
    });

    await expect(
      new SfdxBridge(noToken, aSandbox).findOrg('integration@example.com'),
    ).rejects.toMatchObject({
      message: expect.stringContaining(
        'The Salesforce CLI gave no access token for integration@example.com: sf did not answer within 30 s',
      ) as unknown,
      // The page names the org its own way, never by the username.
      words: { reason: { text: 'sf did not answer within 30 s — check the Salesforce CLI' } },
    });
  });

  it('refuses a username the CLI would read as a flag before it runs', async () => {
    const calls = scriptCli([]);

    await expect(new SfdxBridge(readToken, aSandbox).findOrg('--json')).rejects.toThrow(
      'Invalid username format: "--json"',
    );
    expect(calls).toEqual([]);
  });

  it('asks the org itself, by default, with two Organization queries and nothing else', async () => {
    scriptCli([displayed(INTEGRATION)]);
    const queries: string[] = [];
    jsforceConnection.query = async (soql: string) => {
      queries.push(soql);
      return soql.includes('IsSandbox')
        ? { records: [{ Id: '00D000000000001AAA', IsSandbox: false }] }
        : { records: [{ OrganizationType: 'Developer Edition' }] };
    };

    const found = await new SfdxBridge(readToken).findOrg('integration@example.com');

    expect(queries).toEqual([
      'SELECT Id, IsSandbox FROM Organization LIMIT 1',
      'SELECT OrganizationType FROM Organization LIMIT 1',
    ]);
    expect(jsforceConnection.options).toEqual({
      instanceUrl: 'https://acme--uat.sandbox.my.salesforce.com',
      accessToken: '00D000000000001AAA!live-session',
      version: '66.0',
    });
    expect(found?.org.orgType).toBe('Developer');
  });
});

// The argv read below is a POSIX spawn's; on Windows sf runs through cmd.exe.
describe.skipIf(process.platform === 'win32')('SfdxBridge.findOrgs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /** What `sf org display --json` prints of one org it holds. */
  function shown(result: Record<string, unknown>): FakeRun {
    return {
      stdout: JSON.stringify({
        status: 0,
        result: {
          accessToken: "[REDACTED] Use 'sf org auth show-access-token' to view",
          apiVersion: '66.0',
          connectedStatus: 'Connected',
          ...result,
        },
      }),
    };
  }

  /**
   * The CLI answering each `sf org display` by the user it names, whatever
   * order the displays start in; every start is recorded with its argv.
   */
  function displaysByUser(byUser: Record<string, FakeRun>): string[][] {
    const seen: string[][] = [];
    vi.mocked(execFile).mockImplementation(((
      _file: string,
      args: string[],
      _options: unknown,
      callback: Callback,
    ) => {
      seen.push(args);
      const run = byUser[args[3] ?? ''] ?? {};
      setImmediate(() => callback(run.error ?? null, run.stdout ?? '', run.stderr ?? ''));
      return {
        pid: ANOTHER_PID,
        stdin: Object.assign(new EventEmitter(), { end: () => undefined }),
      };
    }) as never);
    return seen;
  }

  const readToken = vi.fn<CliTokenReader>(async (username) => ({
    accessToken: `token-of-${username}`,
  }));
  const aSandbox = vi.fn<OrgKindReader>(async () => ({ sandbox: true }));

  /*
   * `sf org display` of an org whose login ended exits 0 with the token it had
   * stored. A sandbox says so in `connectedStatus`; a scratch org gives none,
   * and only a warning, the one a network that failed leaves too.
   */
  describe('a scratch org whose session the CLI could not renew', () => {
    const STORED = 'stored-token';
    const WARNING = 'unable to refresh auth for org';

    /** What the display prints of the scratch org, with the warning. */
    function shownStale(result: Record<string, unknown> = {}): FakeRun {
      return {
        stdout: JSON.stringify({
          status: 0,
          result: {
            id: '00D000000000005AAA',
            username: 'scratch@acme.test',
            alias: 'feature',
            instanceUrl: 'https://feature.scratch.my.salesforce.com',
            apiVersion: '66.0',
            devHubId: 'hub@acme.test',
            status: 'Active',
            expirationDate: '2027-01-20',
            accessToken: "[REDACTED] Use 'sf org auth show-access-token' to view",
            ...result,
          },
          warnings: [WARNING],
        }),
      };
    }

    /** The import of that org, its reads of the token answered in order, the last one for good. */
    async function imported(
      reads: Array<Awaited<ReturnType<CliTokenReader>> | Error>,
      result?: Record<string, unknown>,
    ) {
      displaysByUser({ 'scratch@acme.test': shownStale(result) });
      const read = vi.fn<CliTokenReader>(async () => {
        const next = reads.length > 1 ? reads.shift()! : reads[0]!;
        if (next instanceof Error) throw next;
        return next;
      });
      const leftOut: SfdxUnreadableOrg[] = [];
      const found = await new SfdxBridge(read, aSandbox).findOrgs(['scratch@acme.test'], (org) =>
        leftOut.push(org),
      );
      return { found, leftOut, read };
    }

    /** The org refuses the tokens named, as it refuses a session that ended, and takes any other. */
    function orgRefuses(...tokens: string[]) {
      const asked = vi.fn(async (token: string) => {
        if (!tokens.includes(token)) return {};
        throw Object.assign(new Error('Session expired or invalid'), {
          errorCode: 'INVALID_SESSION_ID',
        });
      });
      jsforceConnection.request = asked;
      return asked;
    }

    afterEach(() => {
      jsforceConnection.request = async () => ({});
    });

    it('is left out, its login said to have ended, when the org refuses the token the CLI had stored', async () => {
      const asked = orgRefuses(STORED);

      const { found, leftOut, read } = await imported([{ accessToken: STORED, notRenewed: true }]);

      expect(found).toEqual([]);
      expect(leftOut).toEqual([
        {
          username: 'scratch@acme.test',
          alias: 'feature',
          orgId: '00D000000000005AAA',
          reason: 'its login in the Salesforce CLI has ended',
          said: { text: 'its login in the Salesforce CLI has ended', code: 'loginEnded' },
          why: 'notConnected',
        },
      ]);
      // Read again once the org had answered: the network was there by then.
      expect(read).toHaveBeenCalledTimes(2);
      expect(asked).toHaveBeenCalledTimes(1);
    });

    it('is left out the same by a CLI that prints the stored token in its display', async () => {
      orgRefuses(STORED);

      const { found, leftOut } = await imported([{ accessToken: STORED, notRenewed: true }], {
        accessToken: STORED,
      });

      expect(found).toEqual([]);
      expect(leftOut[0]?.said?.code).toBe('loginEnded');
    });

    it('is left out the same when the CLI gives no token at all the second time', async () => {
      orgRefuses(STORED);

      const { leftOut } = await imported([
        { accessToken: STORED, notRenewed: true },
        new NoSfTokenError('nothing it could renew'),
      ]);

      expect(leftOut[0]?.said?.code).toBe('loginEnded');
    });

    it('is imported with the token the CLI renews once the network is back, never said ended for a passing cut', async () => {
      orgRefuses(STORED);

      const { found, leftOut } = await imported([
        { accessToken: STORED, notRenewed: true },
        { accessToken: 'renewed-token' },
      ]);

      expect(leftOut).toEqual([]);
      expect(found[0]?.credentials.accessToken).toBe('renewed-token');
      expect(found[0]?.org).toMatchObject({ status: 'connected', orgType: 'Scratch' });
    });

    it('is imported when the org still takes the token the CLI had stored', async () => {
      orgRefuses();

      const { found, leftOut } = await imported([{ accessToken: STORED, notRenewed: true }]);

      expect(leftOut).toEqual([]);
      expect(found[0]?.credentials.accessToken).toBe(STORED);
    });

    it('is left out for the network, its login not said to have ended, when nothing reaches the org', async () => {
      jsforceConnection.request = async () => {
        throw Object.assign(new Error('getaddrinfo ENOTFOUND feature.scratch'), {
          code: 'ENOTFOUND',
        });
      };

      const { found, leftOut, read } = await imported([{ accessToken: STORED, notRenewed: true }]);

      expect(found).toEqual([]);
      expect(leftOut[0]).toMatchObject({
        said: { code: 'notReached', params: { why: 'ENOTFOUND' } },
        why: 'notConnected',
      });
      expect(leftOut[0]?.reason).not.toMatch(/ended/);
      expect(read).toHaveBeenCalledTimes(1);
    });

    it('is left out with what the org answered, when it neither takes the token nor refuses it', async () => {
      jsforceConnection.request = async () => {
        throw new Error('Salesforce answered HTTP 503 with a web page.');
      };

      const { leftOut } = await imported([{ accessToken: STORED, notRenewed: true }]);

      expect(leftOut[0]?.said).toMatchObject({
        code: 'orgAnswered',
        params: { said: 'Salesforce answered HTTP 503 with a web page.' },
      });
    });

    it('is left out as deleted when Salesforce answers HTTP 420 at its address', async () => {
      jsforceConnection.request = async () => {
        throw Object.assign(new Error('HTTP 420, with a web page.'), {
          errorCode: 'ERROR_HTTP_420',
        });
      };

      const { found, leftOut, read } = await imported([{ accessToken: STORED, notRenewed: true }]);

      expect(found).toEqual([]);
      expect(leftOut[0]).toMatchObject({ said: { code: 'scratchGone' }, why: 'notConnected' });
      expect(read).toHaveBeenCalledTimes(1);
    });

    it('asks nothing of a scratch org whose session the CLI renewed', async () => {
      const asked = orgRefuses(STORED);

      const { found, read } = await imported([{ accessToken: 'live-token' }]);

      expect(found[0]?.credentials.accessToken).toBe('live-token');
      expect(read).toHaveBeenCalledTimes(1);
      expect(asked).not.toHaveBeenCalled();
    });

    it('says why a sign-in could not read it back, and not that the CLI gave no token', async () => {
      orgRefuses(STORED);
      displaysByUser({ 'scratch@acme.test': shownStale() });
      const read = vi.fn<CliTokenReader>(async () => ({ accessToken: STORED, notRenewed: true }));

      await expect(
        new SfdxBridge(read, aSandbox).findOrg('scratch@acme.test'),
      ).rejects.toMatchObject({
        message:
          'The Salesforce CLI has no session for scratch@acme.test that its org takes: its login ' +
          'in the Salesforce CLI has ended',
        words: { reason: { code: 'loginEnded' } },
      });
    });
  });

  it('displays each user asked, alone, and never runs sf org list, which calls every org', async () => {
    const seen = displaysByUser({
      'dev@acme.test': shown({
        id: '00D000000000001AAA',
        username: 'dev@acme.test',
        alias: 'dev',
        instanceUrl: 'https://acme--dev.sandbox.my.salesforce.com',
      }),
      'qa@acme.test': shown({
        id: '00D000000000002AAA',
        username: 'qa@acme.test',
        instanceUrl: 'https://acme--qa.sandbox.my.salesforce.com',
      }),
    });

    const found = await new SfdxBridge(readToken, aSandbox).findOrgs([
      'dev@acme.test',
      'qa@acme.test',
    ]);

    // A display of each user asked, and of no other.
    expect(seen).toHaveLength(2);
    expect(seen).toEqual(
      expect.arrayContaining([
        ['org', 'display', '--target-org', 'dev@acme.test', '--json'],
        ['org', 'display', '--target-org', 'qa@acme.test', '--json'],
      ]),
    );
    expect(vi.mocked(exec)).not.toHaveBeenCalled();
    expect(found.map((result) => [result.org.orgId, result.org.alias])).toEqual([
      ['00D000000000001AAA', 'dev'],
      ['00D000000000002AAA', 'qa@acme.test'],
    ]);
    expect(found[0].credentials.accessToken).toBe('token-of-dev@acme.test');
  });

  it('reports each user it leaves out, with why, and keeps the others', async () => {
    displaysByUser({
      'kept@acme.test': shown({
        id: '00D000000000001AAA',
        username: 'kept@acme.test',
        instanceUrl: 'https://acme--dev.sandbox.my.salesforce.com',
      }),
      'gone@acme.test': {
        stdout: JSON.stringify({ status: 1, name: 'NamedOrgNotFoundError', message: 'No auth' }),
        error: Object.assign(new Error('Command failed'), { code: 1 }),
      },
      'stale@acme.test': shown({
        id: '00D000000000003AAA',
        username: 'stale@acme.test',
        alias: 'stale',
        instanceUrl: 'https://stale.scratch.my.salesforce.com',
        connectedStatus: undefined,
        devHubId: 'hub@acme.test',
        status: 'Expired',
        expirationDate: '2026-11-01',
      }),
    });
    const unreadable: unknown[] = [];

    const found = await new SfdxBridge(readToken, aSandbox).findOrgs(
      ['kept@acme.test', 'gone@acme.test', 'stale@acme.test'],
      (org) => unreadable.push(org),
    );

    expect(found.map((result) => result.org.orgId)).toEqual(['00D000000000001AAA']);
    expect(unreadable).toEqual([
      {
        username: 'gone@acme.test',
        orgId: '',
        reason: 'the Salesforce CLI no longer holds this user',
        // Under a code as well, for the page to say it in its language.
        said: { text: 'the Salesforce CLI no longer holds this user', code: 'userGone' },
        why: 'notConnected',
      },
      {
        username: 'stale@acme.test',
        alias: 'stale',
        orgId: '00D000000000003AAA',
        reason: 'a scratch org that expired on 2026-11-01',
        said: {
          text: 'a scratch org that expired on 2026-11-01',
          code: 'scratchExpired',
          params: { date: '2026-11-01' },
        },
        why: 'notConnected',
      },
    ]);
  });

  it('finds four orgs at a time, every display answered by the stand-in CLI, the results in the order asked', async () => {
    const users = Array.from({ length: 6 }, (_, i) => `user${String(i + 1)}@acme.test`);
    let running = 0;
    let most = 0;
    const seen: string[] = [];
    vi.mocked(execFile).mockImplementation(((
      _file: string,
      args: string[],
      _options: unknown,
      callback: Callback,
    ) => {
      const username = args[3] ?? '';
      seen.push(username);
      running++;
      most = Math.max(most, running);
      const index = users.indexOf(username);
      // The later users answer first: the results still come back in order.
      setTimeout(
        () => {
          running--;
          callback(
            null,
            shown({
              id: `00D00000000000${String(index + 1)}AAA`,
              username,
              instanceUrl: `https://acme--u${String(index + 1)}.sandbox.my.salesforce.com`,
            }).stdout ?? '',
            '',
          );
        },
        (users.length - index) * 3,
      );
      return {
        pid: ANOTHER_PID,
        stdin: Object.assign(new EventEmitter(), { end: () => undefined }),
      };
    }) as never);

    const found = await new SfdxBridge(readToken, aSandbox).findOrgs(users);

    expect(most).toBe(4);
    // Every display reached the stand-in: none escaped to the real sf.
    expect([...seen].sort()).toEqual([...users].sort());
    expect(found.map((result) => result.org.username)).toEqual(users);
  });

  it('types an org that does not say what it is within 15 s as production, and its import goes on', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    displaysByUser({
      'quiet@acme.test': shown({
        id: '00D000000000001AAA',
        username: 'quiet@acme.test',
        instanceUrl: 'https://acme.my.salesforce.com',
      }),
    });
    const silent = vi.fn<OrgKindReader>(() => new Promise(() => undefined));

    const finding = new SfdxBridge(readToken, silent).findOrgs(['quiet@acme.test']);
    await vi.waitFor(() => expect(silent).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(15_000);
    const found = await finding;

    expect(found.map((result) => result.org.orgType)).toEqual(['Production']);
  });

  it('keeps one result per org when two of its users are asked', async () => {
    displaysByUser({
      'a@acme.test': shown({
        id: '00D000000000001AAA',
        username: 'a@acme.test',
        instanceUrl: 'https://acme--dev.sandbox.my.salesforce.com',
      }),
      'b@acme.test': shown({
        id: '00D000000000001AAA',
        username: 'b@acme.test',
        instanceUrl: 'https://acme--dev.sandbox.my.salesforce.com',
      }),
    });

    const found = await new SfdxBridge(readToken, aSandbox).findOrgs([
      'a@acme.test',
      'b@acme.test',
    ]);

    expect(found.map((result) => result.org.username)).toEqual(['a@acme.test']);
  });
});
