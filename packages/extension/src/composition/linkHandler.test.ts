import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  handleUri: undefined as ((uri: { path: string; query: string }) => unknown) | undefined,
  registered: { dispose: () => undefined },
  executeCommand: vi.fn<(command: string, ...args: unknown[]) => Promise<unknown>>(),
  showInformationMessage: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock('vscode', () => ({
  window: {
    registerUriHandler: (handler: { handleUri: NonNullable<typeof host.handleUri> }) => {
      host.handleUri = (uri) => handler.handleUri(uri);
      return host.registered;
    },
    showInformationMessage: host.showInformationMessage,
  },
  commands: { executeCommand: host.executeCommand },
  l10n: { t: (message: string) => message },
}));

import { registerLinkHandler } from './linkHandler';

/** What a link holds that a log, a notification or a command must never repeat. */
const HOSTILE = '<img src=x onerror=alert(1)>[run](command:sandforge.openSeed)';

describe('registerLinkHandler', () => {
  const log = vi.fn<(line: string) => void>();
  /** The link as the editor hands it over. */
  const open = (path: string, query = ''): unknown => host.handleUri?.({ path, query });

  beforeEach(() => {
    vi.clearAllMocks();
    host.executeCommand.mockResolvedValue(undefined);
    host.showInformationMessage.mockResolvedValue(undefined);
    expect(registerLinkHandler(log)).toBe(host.registered);
  });

  it('is there for the link VS Code starts SandForge for', () => {
    const manifest = JSON.parse(
      readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8'),
    ) as { activationEvents: string[] };
    expect(manifest.activationEvents).toContain('onUri');
  });

  it('opens the page a link names, told only that a link asks for it, and says no word', () => {
    open('/checkpoint');

    expect(host.executeCommand.mock.calls).toEqual([
      ['sandforge.openCheckpoints', { fromLink: true }],
    ]);
    expect(host.showInformationMessage).not.toHaveBeenCalled();
  });

  it('opens Seed on the template a link names, the only thing it is handed', () => {
    open('/seed', 'template=prebuilt-crm-starter&targetOrgId=00DXX0000000001');

    expect(host.executeCommand.mock.calls).toEqual([
      ['sandforge.openSeed', { fromLink: true, seedTemplateId: 'prebuilt-crm-starter' }],
    ]);
    expect(host.showInformationMessage).not.toHaveBeenCalled();
  });

  it('opens the launcher on a page it does not have, and says it in one sentence', () => {
    open('/teleport');

    expect(host.executeCommand.mock.calls).toEqual([['workbench.view.extension.sandforge']]);
    expect(host.showInformationMessage.mock.calls).toEqual([
      [
        'SandForge: this link names a page this version does not have. Pick a page in the launcher, or update SandForge.',
      ],
    ]);
  });

  it('opens Seed on its gallery for a template it does not have, and says it in one sentence', () => {
    open('/seed', 'template=prebuilt-of-tomorrow');

    expect(host.executeCommand.mock.calls).toEqual([['sandforge.openSeed']]);
    expect(host.showInformationMessage.mock.calls).toEqual([
      [
        'SandForge: this link names a seed template this version does not have. Pick one in Seed, or update SandForge.',
      ],
    ]);
  });

  it('repeats nothing a link holds, in the log or on the screen', async () => {
    open(`/${HOSTILE}`, `template=${HOSTILE}`);
    open('/seed', `template=${HOSTILE}`);
    host.executeCommand.mockRejectedValueOnce(new Error('command not found'));
    open('/forge', HOSTILE);
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith(expect.stringContaining('command not found')),
    );

    const said = JSON.stringify([
      log.mock.calls,
      host.showInformationMessage.mock.calls,
      host.executeCommand.mock.calls,
    ]);
    for (const part of ['<img', 'onerror', '[run]', 'command:']) expect(said).not.toContain(part);
  });

  it('logs a page the editor would not open, and never throws to the editor', async () => {
    host.executeCommand.mockRejectedValueOnce(new Error('command not found'));

    expect(open('/forge')).toBeUndefined();

    await vi.waitFor(() =>
      expect(log).toHaveBeenLastCalledWith(
        '[link] Could not run sandforge.openForge: command not found',
      ),
    );
  });
});
