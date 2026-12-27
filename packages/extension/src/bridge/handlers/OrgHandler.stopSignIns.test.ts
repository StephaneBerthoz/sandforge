import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SfdxBridge } from '../../core/connection/SfdxBridge.js';
import { inboundRequest } from '../../test/mockFactories.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { OrgHandler } from './OrgHandler.js';

/*
 * A real process, as in `sfBrowserLogin.test.ts`: the stand-in of `sf` answers
 * its version, then holds a port, as the CLI does while someone signs in.
 */
let folder: string;
let portFile: string;

const isHeld = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'stop-sign-ins-'));
  portFile = join(folder, 'port');
  writeFileSync(
    join(folder, 'sf.cjs'),
    `if (process.argv.includes('--version')) {
      console.log('@salesforce/cli/2.154.4 linux-x64 node-v24.0.0');
    } else {
      // Ends by itself where the test did not end it: none is left on the machine.
      setTimeout(() => process.exit(1), 60_000);
      const server = require('node:net').createServer();
      server.listen(0, '127.0.0.1', () => {
        require('node:fs').writeFileSync(${JSON.stringify(portFile)}, String(server.address().port));
      });
    }`,
  );
  writeFileSync(join(folder, 'sf.cmd'), `@"${process.execPath}" "%~dp0sf.cjs" %*\r\n`);
  writeFileSync(
    join(folder, 'sf'),
    `#!/bin/sh\n"${process.execPath}" "${join(folder, 'sf.cjs')}" "$@"\nexit $?\n`,
  );
  chmodSync(join(folder, 'sf'), 0o755);
  vi.stubEnv('PATH', `${folder}${delimiter}${process.env.PATH ?? ''}`);
});

afterEach(() => {
  vi.unstubAllEnvs();
  // Windows lets a folder go a moment after the process that ran in it.
  rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('the sign-ins still waiting as the window closes or reloads', () => {
  it('are stopped with the sf they started, which frees the port of the next one', async () => {
    const postToWebview = vi.fn();
    const handler = new OrgHandler({
      log: vi.fn(),
      broker: { postToWebview },
      stateSync: { updateState: vi.fn() },
      orgManager: { getAllOrgs: () => [] },
      sfdxBridge: new SfdxBridge(),
      nextId: () => 'gen-id',
    } as unknown as HandlerDeps);
    const signIn = handler.handle(
      inboundRequest({
        id: 'req-connect',
        type: 'org:connect',
        timestamp: Date.now(),
        payload: { orgId: '', authMethod: 'oauth_web' },
      }),
    );
    await vi.waitFor(() => expect(existsSync(portFile)).toBe(true), { timeout: 20_000 });
    await vi.waitFor(() => expect(readFileSync(portFile, 'utf8')).not.toBe(''));
    const port = Number(readFileSync(portFile, 'utf8'));
    expect(await isHeld(port)).toBe(true);

    handler.stopSignIns();

    await vi.waitFor(async () => expect(await isHeld(port)).toBe(false), { timeout: 10_000 });
    await signIn;
    expect(postToWebview).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'org:error',
        payload: expect.objectContaining({ code: 'CANCELLED' }),
      }),
    );
  }, 60_000);

  it('are none once each ended: nothing is stopped twice', () => {
    const handler = new OrgHandler({ log: vi.fn() } as unknown as HandlerDeps);
    expect(() => handler.stopSignIns()).not.toThrow();
  });
});
