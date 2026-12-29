import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import { proxiedConnection } from './proxiedConnection.js';
import { withTokenFreeIdentity } from './tokenFreeIdentity.js';

/** Made up, and shaped so that no reader takes it for a real one: see withoutSecrets.test.ts. */
const FAKE_SESSION = '00Dxx0000000001!AQfake.session.for.tests_only';

/**
 * An org whose REST root names an identity address that does not speak HTTP:
 * the call fails on the network's side, at once, where a closed port is
 * tried again for fifteen seconds.
 */
async function orgWithoutIdentity(): Promise<{ url: string; close: () => void }> {
  const broken = createTcpServer((socket) => {
    socket.once('data', () => socket.end('not http\r\n\r\n'));
  });
  await new Promise<void>((resolve) => broken.listen(0, '127.0.0.1', resolve));
  const { port: brokenPort } = broken.address() as AddressInfo;
  const org = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ identity: `http://127.0.0.1:${brokenPort}/id/org/user` }));
  });
  await new Promise<void>((resolve) => org.listen(0, '127.0.0.1', resolve));
  const { port } = org.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => {
      org.closeAllConnections();
      org.close();
      broken.close();
    },
  };
}

describe('withTokenFreeIdentity', () => {
  it('fails a call that cannot reach the identity address without that address, nor the token it asked with', async () => {
    const org = await orgWithoutIdentity();
    try {
      const conn = await proxiedConnection(
        { instanceUrl: org.url, accessToken: FAKE_SESSION, version: '66.0' },
        {},
      );
      const err = await conn.identity().catch((e: unknown) => e);

      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(/^request to the org failed, reason: /);
      expect((err as Error).stack).not.toContain('AQfake');
    } finally {
      org.close();
    }
  });

  it('hands back the answer, and an error that quotes no token, as they were', async () => {
    const answered = withTokenFreeIdentity({
      identity: () => Promise.resolve({ user_id: '005' }),
    } as never) as { identity: () => Promise<unknown> };
    await expect(answered.identity()).resolves.toEqual({ user_id: '005' });

    const refusal = Object.assign(new Error('Session expired or invalid'), {
      errorCode: 'INVALID_SESSION_ID',
    });
    const refused = withTokenFreeIdentity({
      identity: () => Promise.reject(refusal),
    } as never) as { identity: () => Promise<unknown> };
    await expect(refused.identity()).rejects.toBe(refusal);
    expect(refusal.message).toBe('Session expired or invalid');
  });
});
