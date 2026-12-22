import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectionSymptomsOf } from '@sandforge/shared';
import { SfdxBridge } from './SfdxBridge.js';

/**
 * A real process of an `sf` that ends well and prints nothing, which is how
 * the CLI came through to the extension on two Windows laptops. The page
 * reads the sign in the message the bridge writes, for its report.
 */
describe('an sf that prints nothing', () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'blank-sf-'));
    writeFileSync(join(folder, 'sf.cmd'), '@exit /b 0\r\n');
    writeFileSync(join(folder, 'sf'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(folder, 'sf'), 0o755);
    vi.stubEnv('PATH', `${folder}${delimiter}${process.env.PATH ?? ''}`);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });

  it('is said by the org list in words the report reads', async () => {
    const bridge = new SfdxBridge();

    expect(await bridge.isCliAvailable()).toBe(true);
    expect(bridge.cliVersionLine()).toBe('');
    const failure = await bridge.listOrgs().then(
      () => '',
      (err: unknown) => (err as Error).message,
    );
    expect(connectionSymptomsOf(failure, 'SFDX_IMPORT_FAILED')).toEqual({
      noOutput: true,
      timeLimit: false,
    });
  }, 30_000);

  it('is said by the browser sign-in in words the report reads', async () => {
    const failure = await new SfdxBridge().loginWeb('dev', 'https://test.salesforce.com').then(
      () => '',
      (err: unknown) => (err as Error).message,
    );
    expect(connectionSymptomsOf(failure, 'OAUTH_WEB_FAILED').noOutput).toBe(true);
  }, 30_000);
});
