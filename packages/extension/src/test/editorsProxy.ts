/**
 * VS Code's own way to a proxy, as a call of an extension meets it.
 *
 * VS Code gives each call of an extension an agent of its own, whichever one
 * the call came with (`@vscode/proxy-agent` 0.47.0, `createHttpPatch` and
 * `PacProxyAgent.connect`). That agent asks the proxy for a tunnel, and says
 * on the call what became of it, by a `proxy` event. An answer other than 200
 * is played to the call as if the org had sent it. Any other failure, whatever
 * it was, fails the call with the one sentence written here, and no code.
 */

import https from 'node:https';
import { connect, Socket } from 'node:net';
import tls from 'node:tls';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { vi } from 'vitest';

/** The tunnel a proxy opened to `host`, or what it answered in its place. */
async function tunnelled(proxy: Socket, host: string): Promise<{ open: boolean; said: Buffer }> {
  let said = Buffer.alloc(0);
  proxy.write(`CONNECT ${host} HTTP/1.1\r\nHost: ${host}\r\nProxy-Connection: close\r\n\r\n`);
  const head = await new Promise<string>((resolve, reject) => {
    // As the agent does, it leaves nothing of its own on the connection once it knows.
    const settle = (told: () => void): void => {
      proxy.off('end', ended);
      proxy.off('error', failed);
      proxy.off('readable', read);
      told();
    };
    const ended = (): void =>
      settle(() => {
        reject(new Error('Proxy connection ended before receiving CONNECT response'));
      });
    const failed = (err: Error): void =>
      settle(() => {
        reject(err);
      });
    const read = (): void => {
      const part = proxy.read() as Buffer | null;
      if (part) said = Buffer.concat([said, part]);
      const end = said.indexOf('\r\n\r\n');
      if (end === -1) {
        proxy.once('readable', read);
        return;
      }
      settle(() => {
        resolve(said.subarray(0, end).toString('ascii'));
      });
    };
    proxy.on('error', failed);
    proxy.on('end', ended);
    read();
  });
  return { open: / 200(?: |$)/.test(head.split('\r\n')[0]), said };
}

/** The agent VS Code gives a call, through the proxy `at` names. */
class EditorsAgent extends https.Agent {
  constructor(private readonly at: URL) {
    super();
  }

  /** Called by Node with each call this agent is given. */
  addRequest(request: ClientRequest, options: RequestOptions): void {
    const proxy = `PROXY ${this.at.host}`;
    this.reach(request, options).then(
      (socket) => {
        request.emit('proxy', { proxy, socket });
        request.onSocket(socket);
      },
      (error: unknown) => {
        request.emit('proxy', { proxy, error });
        const said = new Error(`Failed to establish a socket connection to proxies: ${proxy}`);
        const { onSocket } = request as unknown as {
          onSocket: (socket: null, err: Error) => void;
        };
        onSocket.call(request, null, said);
      },
    );
  }

  private async reach(request: ClientRequest, options: RequestOptions): Promise<Socket> {
    const { host = '', port } = options;
    const to = { host: this.at.hostname, port: Number(this.at.port) };
    const proxy =
      this.at.protocol === 'https:'
        ? tls.connect({ ...to, ALPNProtocols: ['http/1.1'] })
        : connect(to);
    const { open, said } = await tunnelled(proxy, `${host}:${port ?? 443}`);
    if (open) {
      request.once('socket', (socket) => void socket.resume());
      return tls.connect({ socket: proxy, servername: String(host) });
    }
    proxy.destroy();
    const played = new Socket();
    request.once('socket', () => {
      played.push(said);
      played.push(null);
    });
    return played;
  }
}

/**
 * Have the calls of this process go as those of an extension do in VS Code,
 * until the mocks are restored.
 *
 * @param proxyOf - The address of the proxy the nth of them goes to, from 0.
 */
export function throughTheEditorsProxy(proxyOf: (nth: number) => string): { asked: () => number } {
  let sent = 0;
  const { request } = https;
  vi.spyOn(https, 'request').mockImplementation(((
    options: RequestOptions,
    answered?: (response: IncomingMessage) => void,
  ) =>
    request(
      { ...options, agent: new EditorsAgent(new URL(proxyOf(sent++))) },
      answered,
    )) as typeof request);
  return { asked: () => sent };
}
