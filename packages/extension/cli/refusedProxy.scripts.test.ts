import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  closedPort,
  companyProxy,
  ORG_HOST,
  refusalPage,
  type CompanyProxy,
} from '../src/test/companyProxy.js';
import { inspectingProxy } from '../src/test/inspectingProxy.js';
import { paced } from '../src/test/runnerPace.js';

/*
 * The commands behind a company proxy that refuses them, each in a process of
 * its own with --json, as a CI step runs it: what the last reader of an
 * error, the script's own, makes of it. The sf on the PATH is the test's, and
 * the proxy refuses the one host asked for: no org is reached.
 */

const EXTENSION = resolve(__dirname, '..');
/** A script started under tsx on a loaded runner, and jsforce's retries of a proxy that is down. */
const STARTS_WITHIN = paced(120_000);

let folder: string;
let bin: string;
let proxy: CompanyProxy;

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'sandforge-refused-proxy-'));
  mkdirSync(join(folder, 'home'));
  bin = join(folder, 'bin');
  mkdirSync(bin);
  const result = {
    id: '00D000000000001AAA',
    username: 'dev@example.test',
    alias: 'DEV',
    instanceUrl: `https://${ORG_HOST}`,
    connectedStatus: 'Connected',
    accessToken: '00D000000000001!test',
  };
  const list = {
    nonScratchOrgs: [{ ...result, orgId: result.id, isSandbox: true }],
    scratchOrgs: [],
  };
  // What sf holds in its files: a scratch org too, which its Dev Hub did not answer for.
  const held = [
    { username: result.username, isScratchOrg: false, isExpired: 'unknown' },
    { username: 'scratch@example.test', isScratchOrg: true, isExpired: false },
  ];
  writeFileSync(
    join(bin, 'sf'),
    [
      '#!/bin/sh',
      'case "$*" in',
      `  *--version*) echo '@salesforce/cli/2.162.7 linux-x64 node-v24.0.0' ;;`,
      `  *'org list auth'*) echo '${JSON.stringify({ status: 0, result: held })}' ;;`,
      `  *'org list'*) echo '${JSON.stringify({ status: 0, result: list })}' ;;`,
      `  *) echo '${JSON.stringify({ status: 0, result })}' ;;`,
      'esac',
      '',
    ].join('\n'),
  );
  chmodSync(join(bin, 'sf'), 0o755);
  proxy = await companyProxy([
    refusalPage(
      '407 Proxy Authentication Required',
      '<html><head><title>Access Denied</title></head><body><h1>Denied</h1></body></html>',
      'text/html;charset=utf-8',
    ),
  ]);
});

afterAll(() => {
  proxy.close();
  rmSync(folder, { recursive: true, force: true });
});

/** What `sandforge <args> --json` answers on stdout behind the proxy at `port`, and its whole output. */
async function answerBehind(
  port: number,
  args: readonly string[],
  user = 'jane:s3cret',
  set: NodeJS.ProcessEnv = {},
): Promise<{ code: number | null; answer: Record<string, unknown>; said: string }> {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!/^(?:https?_proxy|no_proxy|node_extra_ca_certs)$/i.test(name)) env[name] = value;
  }
  Object.assign(env, {
    PATH: bin,
    HOME: join(folder, 'home'),
    SANDFORGE_JOURNAL_DIR: join(folder, 'home', '.sandforge'),
    HTTPS_PROXY: `http://${user}@127.0.0.1:${port}`,
    ...set,
  });
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', join(__dirname, 'sandforge.ts'), ...args, '--json'],
    { cwd: EXTENSION, env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
  const code = await new Promise<number | null>((done, failed) => {
    child.once('error', failed);
    child.once('close', done);
  });
  expect(stdout, stderr).toMatch(/^\{/);
  return {
    code,
    answer: JSON.parse(stdout) as Record<string, unknown>,
    said: `${stdout}\n${stderr}`,
  };
}

// The test's sf is a shell script, which Windows does not run.
describe.skipIf(process.platform === 'win32')('a command behind a proxy that refuses it', () => {
  it(
    'says so with the HTTP code and what to do, from doctor, monitor and the dry run of a seed',
    async () => {
      const [doctor, monitor, seed] = await Promise.all([
        answerBehind(proxy.port, ['doctor', '--org', 'DEV']),
        answerBehind(proxy.port, ['monitor', '--org', 'DEV', '--op', 'api-usage']),
        answerBehind(proxy.port, ['seed', '--target', 'DEV', '--object', 'Account:5', '--dry-run']),
      ]);

      for (const { code, said } of [doctor, monitor, seed]) {
        expect(code, said).toBe(1);
        expect(said).not.toMatch(/<html|<\/|html content|\[a local path\]|jane|s3cret|\n\s+at /);
      }
      expect(doctor.answer['checks']).toContainEqual({
        check: 'org',
        status: 'fix',
        said:
          '<alias> was not reached. The proxy HTTPS_PROXY names, <url>, refused the call to ' +
          `${ORG_HOST}: it did not take the user and the password it was given (HTTP 407 Proxy ` +
          'Authentication Required).',
        fix: expect.stringMatching(/^Check the user and the password in HTTPS_PROXY/) as unknown,
      });
      expect(doctor.answer['orgs']).toMatchObject({ sandbox: 1, scratch: 0, scratchNotListed: 1 });
      const refusal = `The proxy HTTPS_PROXY names, http://127.0.0.1:${proxy.port}, refused the call`;
      expect(monitor.answer['refused']).toEqual({
        code: 'PROXY_REFUSED',
        message: expect.stringContaining(refusal) as unknown,
      });
      expect(seed.answer['refused']).toEqual({
        code: 'PROXY_REFUSED',
        message: expect.stringMatching(
          /^DEV was not reached, and sandforge seed writes to no org it cannot tell from a production one\. .* Nothing was written\.$/,
        ) as unknown,
      });
    },
    STARTS_WITHIN,
  );

  it(
    'says an address nothing can read, and none of the user nor the password Node would print of it',
    async () => {
      for (const user of ['jane.doe:s3#cret', 'jane.doe:50%cret']) {
        const { code, answer, said } = await answerBehind(
          proxy.port,
          ['monitor', '--org', 'DEV', '--op', 'api-usage'],
          user,
        );

        expect(code, said).toBe(1);
        expect(answer['refused']).toEqual({
          code: 'ORG_TEMPORARILY_UNREACHABLE',
          message: expect.stringMatching(
            /^The proxy HTTPS_PROXY names, .* was not called: the user or the password in its address/,
          ) as unknown,
        });
        expect(said).not.toMatch(/jane|doe|cret|DEP0170|URIError|\n\s+at /);
      }
    },
    STARTS_WITHIN,
  );

  it(
    'names the variable that has the certificate of an inspecting proxy taken, which it then is',
    async () => {
      const inspecting = await inspectingProxy({ trusted: false });
      try {
        const port = Number(new URL(inspecting.url).port);
        const ask = ['monitor', '--org', 'DEV', '--op', 'api-usage'];
        const { code, answer, said } = await answerBehind(port, ask);

        expect(code, said).toBe(1);
        expect(answer['refused']).toEqual({
          code: 'CERTIFICATE_NOT_TRUSTED',
          message: expect.stringMatching(
            /The certificate presented for .* is not recognized \(DEPTH_ZERO_SELF_SIGNED_CERT\): a company proxy or an antivirus probably opens the connection\. .*NODE_EXTRA_CA_CERTS variable of this machine, then run the command again/,
          ) as unknown,
        });
        // The option Node advises, and the address of the call it quotes.
        expect(said).not.toMatch(/use-system-ca|request to/);
        expect(await inspecting.served()).toBe(0);

        // Done as it says.
        const root = join(folder, 'root.pem');
        writeFileSync(root, inspecting.cert);
        const again = await answerBehind(port, ask, undefined, { NODE_EXTRA_CA_CERTS: root });
        expect(again.said).not.toMatch(/CERTIFICATE_NOT_TRUSTED|certificate/i);
        expect(await inspecting.served()).toBeGreaterThan(0);
      } finally {
        await inspecting.close();
      }
    },
    STARTS_WITHIN,
  );

  it(
    'names the proxy that does not answer under the code of an org not reached',
    async () => {
      const port = await closedPort();
      const { code, answer, said } = await answerBehind(port, [
        'monitor',
        '--org',
        'DEV',
        '--op',
        'api-usage',
      ]);

      expect(code, said).toBe(1);
      expect(answer['refused']).toEqual({
        code: 'ORG_TEMPORARILY_UNREACHABLE',
        message: expect.stringMatching(
          /^The proxy HTTPS_PROXY names, .* did not answer \(connect ECONNREFUSED .*\)\. Check that address/,
        ) as unknown,
      });
    },
    STARTS_WITHIN,
  );
});
