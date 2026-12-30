import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closedPort } from '../../test/companyProxy.js';
import { inspectingProxy } from '../../test/inspectingProxy.js';
import type { CliCredentials } from './ConnectionHelper.js';
import { askTheOrg, HeldSessionError, sessionTheOrgTakes } from './heldSession.js';

const REFUSED = '[{"message":"Session expired or invalid","errorCode":"INVALID_SESSION_ID"}]';

let server: Server;
/** What the org answers. */
let answer: { status: number; type: string; body: string };
/** Each call the org had, with the session it was made with. */
let asked: string[];
let held: { instanceUrl: string; accessToken: string; apiVersion: string; scratch?: true };

beforeEach(async () => {
  for (const name of ['http_proxy', 'https_proxy', 'no_proxy']) {
    vi.stubEnv(name, undefined);
    vi.stubEnv(name.toUpperCase(), undefined);
  }
  answer = { status: 200, type: 'application/json', body: '{"sobjects":"/sobjects"}' };
  asked = [];
  server = createServer((request, response) => {
    asked.push(`${request.url} ${request.headers.authorization}`);
    response.writeHead(answer.status, { 'content-type': answer.type });
    response.end(answer.body);
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const { port } = server.address() as AddressInfo;
  held = {
    instanceUrl: `http://127.0.0.1:${port}`,
    accessToken: 'stored-token',
    apiVersion: '66.0',
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  server.closeAllConnections();
  server.close();
});

/** Why the session was not taken. */
async function refusal(readAgain: () => Promise<CliCredentials>): Promise<HeldSessionError> {
  const err = await sessionTheOrgTakes(held, readAgain, askTheOrg).catch(
    (thrown: unknown) => thrown,
  );
  expect(err).toBeInstanceOf(HeldSessionError);
  return err as HeldSessionError;
}

describe('sessionTheOrgTakes', () => {
  it('asks the org once, with the session held, and gives it back when the org takes it', async () => {
    const readAgain = vi.fn<() => Promise<CliCredentials>>();

    expect(await sessionTheOrgTakes(held, readAgain, askTheOrg)).toEqual({
      accessToken: 'stored-token',
      instanceUrl: held.instanceUrl,
    });
    expect(asked).toEqual(['/services/data/v66.0 Bearer stored-token']);
    expect(readAgain).not.toHaveBeenCalled();
  });

  it('says the login ended once the org refused the session and the CLI could not renew it again', async () => {
    answer = { ...answer, status: 401, body: REFUSED };

    const err = await refusal(async () => ({ accessToken: 'stored-token', notRenewed: true }));

    expect(err.words.reason).toMatchObject({ code: 'loginEnded' });
    expect(asked).toHaveLength(1);
  });

  it('gives the session the CLI renewed on its second read, a network that failed it being back', async () => {
    answer = { ...answer, status: 401, body: REFUSED };

    expect(
      await sessionTheOrgTakes(held, async () => ({ accessToken: 'renewed' }), askTheOrg),
    ).toEqual({ accessToken: 'renewed' });
  });

  it('says a scratch org was deleted, and of another org that its address holds none, at HTTP 420', async () => {
    answer = { status: 420, type: 'text/html', body: '<html><body>Gone</body></html>' };
    const readAgain = vi.fn<() => Promise<CliCredentials>>();

    expect((await refusal(readAgain)).words.reason).toEqual({
      text: 'Salesforce says no org is at this address any more',
      code: 'orgGone',
    });
    held = { ...held, scratch: true };
    expect((await refusal(readAgain)).words.reason).toEqual({
      text: 'Salesforce says this scratch org was deleted',
      code: 'scratchGone',
    });
    // No session the CLI could renew opens an org that is gone.
    expect(readAgain).not.toHaveBeenCalled();
  });

  it('says what the org answered when it is neither a yes nor a refusal, its page in one sentence', async () => {
    answer = { status: 503, type: 'text/html', body: '<html><body>Down</body></html>' };

    const { words } = await refusal(vi.fn());

    expect(words.reason).toMatchObject({ code: 'orgAnswered' });
    expect(words.reason?.params?.said).toMatch(/HTTP 503/);
    expect(words.reason?.params?.said).not.toMatch(/<html>/);
  });

  it('blames the network, and no login, where nothing answers at the address of the org', async () => {
    held = { ...held, instanceUrl: `http://127.0.0.1:${await closedPort()}` };
    const readAgain = vi.fn<() => Promise<CliCredentials>>();

    const { words } = await refusal(readAgain);

    expect(words.reason).toMatchObject({ code: 'notReached', params: { why: 'ECONNREFUSED' } });
    expect(readAgain).not.toHaveBeenCalled();
  });

  it('says the certificate is not recognized, and asks for no login, where a proxy opens the connection', async () => {
    const proxy = await inspectingProxy({ trusted: false });
    try {
      vi.stubEnv('HTTPS_PROXY', proxy.url);
      held = { ...held, instanceUrl: 'https://acme.example.test' };
      const readAgain = vi.fn<() => Promise<CliCredentials>>();

      const { words } = await refusal(readAgain);

      expect(words.reason).toEqual({
        text: 'the certificate presented is not recognized, DEPTH_ZERO_SELF_SIGNED_CERT',
        code: 'certificateNotTrusted',
      });
      expect(readAgain).not.toHaveBeenCalled();
    } finally {
      await proxy.close();
    }
  });

  it('blames the proxy sf goes through where SandForge goes past it, NO_PROXY naming the org', async () => {
    answer = { ...answer, status: 401, body: REFUSED };
    vi.stubEnv('HTTP_PROXY', `http://127.0.0.1:${await closedPort()}`);
    vi.stubEnv('NO_PROXY', '127.0.0.1');

    const { words } = await refusal(async () => ({
      accessToken: 'stored-token',
      notRenewed: true,
    }));

    expect(words.reason).toMatchObject({ code: 'notReached' });
    expect(words.reason?.text).not.toMatch(/ended/);
  });

  it('leaves a second read that got no answer from sf as it is', async () => {
    answer = { ...answer, status: 401, body: REFUSED };
    const late = new Error('sf did not say');

    await expect(sessionTheOrgTakes(held, () => Promise.reject(late), askTheOrg)).rejects.toBe(
      late,
    );
  });
});
