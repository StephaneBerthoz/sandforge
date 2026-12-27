/**
 * The extension, in the editor it ships for.
 *
 * Every other suite in this package runs against a mocked `vscode` module: it
 * proves the code behaves, not that VS Code will load it. This one downloads a
 * real VS Code, installs the built extension into it and asks the questions a
 * user's first minute answers — does it activate, are the commands in the
 * palette, does the panel open.
 *
 * It runs outside `pnpm validate`, since it needs a display and a download.
 *   pnpm --filter sandforge test:smoke
 */
import * as assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';

import { SfdxBridge } from '../../core/connection/SfdxBridge.js';
import { locateSf } from '../../core/connection/sfEnvironment.js';
import { askSf } from '../../core/connection/sfRun.js';
import { repositoryAbove, SasPathGuard } from '../../modules/frozendataset/SasPathGuard.js';

/** The identifier the manifest publishes under. */
const EXTENSION_ID = 'StephaneBerthoz.sandforge';

/** Commands the manifest contributes, read back from the installed extension. */
function contributedCommands(extension: vscode.Extension<unknown>): string[] {
  const contributes = extension.packageJSON.contributes as
    | { commands?: Array<{ command: string }> }
    | undefined;
  return (contributes?.commands ?? []).map((entry) => entry.command);
}

suite('SandForge in a real VS Code', () => {
  test('the extension is installed and activates', async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, `${EXTENSION_ID} is not installed in this VS Code`);

    await extension.activate();
    assert.equal(extension.isActive, true, 'activate() resolved but the extension is not active');
  });

  test('every command the manifest contributes is registered', async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension);
    await extension.activate();

    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = contributedCommands(extension).filter((id) => !registered.has(id));
    assert.deepEqual(missing, [], 'contributed commands the host never registered');
  });

  test('the command that shows the side panel at startup is one VS Code knows', async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension);
    await extension.activate();

    // VS Code generates it from the activity bar's `sandforge` container; a
    // renamed container would leave startup running a command that is not there.
    const registered = new Set(await vscode.commands.getCommands(true));
    assert.ok(
      registered.has('workbench.view.extension.sandforge'),
      'workbench.view.extension.sandforge is not registered',
    );
    await vscode.commands.executeCommand('workbench.view.extension.sandforge');
  });

  test('Frozen’s folder is taken from wherever the extension host works', () => {
    // On Windows that is the folder of the editor: no repository holds a
    // user's, and Frozen, In this org and After a refresh ended there on
    // "No repository root found".
    if (process.platform === 'win32' && process.env.RUNNER_TEMP) {
      assert.equal(
        repositoryAbove(process.cwd()),
        undefined,
        `the editor of this run works from ${process.cwd()}, inside a repository`,
      );
    }
    const sas = join(homedir(), '.sandforge-sas');
    assert.equal(new SasPathGuard().assertOutsideRepo(sas), sas);
  });

  test('the Salesforce CLI of the PATH answers the extension host, and lists no org', async function () {
    // On a runner alone, where the job installs the CLI and signs no org in:
    // on a person's machine this would read their own orgs.
    if (!process.env.RUNNER_TEMP) this.skip();
    // A start of the CLI can take ten seconds and more on Windows.
    this.timeout(240_000);

    const found = await locateSf();
    assert.ok(
      found.runs,
      `the editor was started with a PATH that holds no sf: ${found.failure ?? 'none is on it'}`,
    );
    // npm puts there a script cmd.exe cannot start, and `sf.cmd` beside it.
    if (process.platform === 'win32') assert.match(found.runs, /[\\/]sf\.cmd$/i);

    const bridge = new SfdxBridge();
    assert.equal(
      await bridge.isCliAvailable(),
      true,
      bridge.cliTimedOut() ? 'sf --version ran past its limit' : 'sf --version did not start',
    );
    assert.match(bridge.cliVersionLine() ?? '', /^@salesforce\/cli\/\d+\.\d+\.\d+/);

    // As sf says it, then as an import of its orgs reads it: that one takes an
    // answer that is an error for a list that is empty.
    const listed = await askSf(['org', 'list', '--json'], 120_000);
    assert.equal(listed.failure, undefined, listed.failure?.message);
    const { status, result } = JSON.parse(listed.stdout) as {
      status: number;
      result: Record<string, unknown[]>;
    };
    assert.equal(status, 0);
    assert.deepEqual(Object.values(result).flat(), [], 'an org is signed in on this runner');
    assert.deepEqual(await bridge.listOrgs(), []);
  });

  test('the panel opens on the page a command names', async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension);
    await extension.activate();

    // Each of these creates the panel if it is not there and navigates it.
    // They resolve once the webview exists, so a rejection here is a panel a
    // user could not open at all.
    for (const command of ['sandforge.openMonitor', 'sandforge.openSeed', 'sandforge.openHelp']) {
      await vscode.commands.executeCommand(command);
    }
  });

  test('a link reaches SandForge through VS Code, and opens Seed', async () => {
    // VS Code asks before it opens a link in an extension, unless its own
    // setting names the extension: nobody is there to answer here.
    await vscode.workspace
      .getConfiguration('extensions')
      .update(
        'confirmedUriHandlerExtensionIds',
        [EXTENSION_ID.toLowerCase()],
        vscode.ConfigurationTarget.Global,
      );
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const seedTabs = () =>
      vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .filter(
          (tab) =>
            tab.input instanceof vscode.TabInputWebview &&
            tab.input.viewType.endsWith('sandforge.seed'),
        );
    assert.equal(seedTabs().length, 0, 'a Seed panel is open before the link');

    // `asExternalUri` adds this window's id to the link, as a browser's sign-in
    // that comes back to it does: the link is answered here.
    const link = await vscode.env.asExternalUri(
      vscode.Uri.parse(
        `${vscode.env.uriScheme}://${EXTENSION_ID}/seed?template=prebuilt-crm-starter`,
      ),
    );
    assert.equal(await vscode.env.openExternal(link), true, 'VS Code took no such link');

    for (let waited = 0; seedTabs().length === 0 && waited < 20_000; waited += 200) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.equal(seedTabs().length, 1, 'the link opened no Seed panel');
  });
});
