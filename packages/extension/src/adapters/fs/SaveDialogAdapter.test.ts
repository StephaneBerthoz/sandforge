import { mkdtemp, readFile, readdir, rm, writeFile as writeDiskFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import * as path from 'node:path';

import { afterEach, describe, it, expect, vi } from 'vitest';
import * as vscode from 'vscode';

// The adapter imports `vscode` for its default host. Every case but those of
// the file written on disk injects a host; the module still has to resolve.
vi.mock('vscode', () => ({
  window: { showSaveDialog: vi.fn() },
  workspace: { fs: { writeFile: vi.fn() }, workspaceFolders: undefined },
  Uri: {
    file: (fsPath: string) => ({ scheme: 'file', fsPath }),
    joinPath: (folder: { fsPath: string }, name: string) => ({
      scheme: 'file',
      fsPath: `${folder.fsPath}/${name}`,
    }),
  },
  l10n: { t: (text: string) => `${text}, in the window's language` },
}));

import { SaveDialogAdapter, type SaveDialogHost } from './SaveDialogAdapter.js';

/** A stand-in for the VS Code calls the adapter makes. */
function makeHost(overrides?: Partial<SaveDialogHost>): {
  host: SaveDialogHost;
  showSaveDialog: ReturnType<typeof vi.fn>;
  writeFile: ReturnType<typeof vi.fn>;
} {
  const showSaveDialog = vi.fn().mockResolvedValue({ fsPath: '/home/u/limits.csv' });
  const writeFile = vi.fn().mockResolvedValue(undefined);
  const host = {
    showSaveDialog,
    writeFile,
    fileUri: (fsPath: string) => ({ fsPath }) as vscode.Uri,
    ...overrides,
  } as unknown as SaveDialogHost;
  return { host, showSaveDialog, writeFile };
}

describe('SaveDialogAdapter', () => {
  it('writes what the user chose and reports the path', async () => {
    // The path is the whole point: the exports it replaces reported success
    // and never said where the file went, in a sandbox where it usually went
    // nowhere at all.
    const { host, writeFile } = makeHost();

    const outcome = await new SaveDialogAdapter(host).save('limits.csv', 'Id,Name\n001,Acme\n');

    expect(outcome).toEqual({ status: 'saved', path: '/home/u/limits.csv' });
    const [uri, bytes] = writeFile.mock.calls[0];
    expect(uri.fsPath).toBe('/home/u/limits.csv');
    expect(new TextDecoder().decode(bytes as Uint8Array)).toBe('Id,Name\n001,Acme\n');
  });

  it('treats a dismissed dialog as cancelled, not as a failure', async () => {
    const { host, writeFile } = makeHost({
      showSaveDialog: vi.fn().mockResolvedValue(undefined),
    });

    const outcome = await new SaveDialogAdapter(host).save('limits.csv', 'x');

    expect(outcome).toEqual({ status: 'cancelled' });
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('picks a place and writes nothing there', async () => {
    const picked = path.join(path.sep, 'project', 'classes', 'CaseTestSetup.cls');
    const { host, writeFile } = makeHost({
      showSaveDialog: vi.fn().mockResolvedValue({ scheme: 'file', fsPath: picked }),
    });

    expect(await new SaveDialogAdapter(host).pick(picked)).toEqual({
      status: 'picked',
      path: picked,
    });

    expect(host.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({ defaultUri: { fsPath: picked }, filters: { CLS: ['cls'] } }),
    );
    expect(writeFile).not.toHaveBeenCalled();
  });

  it.each([
    ['a dismissed dialog', undefined, { status: 'cancelled' }],
    [
      'a place no path reaches',
      { scheme: 'vscode-vfs', fsPath: '/repo/CaseTestSetup.cls' },
      {
        status: 'error',
        message: 'Pick a folder on the disk: nothing was written.',
        why: 'notOnDisk',
        path: '/repo/CaseTestSetup.cls',
      },
    ],
  ])('says %s apart when only picking', async (_what, uri, outcome) => {
    const { host } = makeHost({ showSaveDialog: vi.fn().mockResolvedValue(uri) });
    expect(await new SaveDialogAdapter(host).pick('CaseTestSetup.cls')).toEqual(outcome);
  });

  it('reports a write failure instead of claiming a save', async () => {
    const { host } = makeHost({
      writeFile: vi.fn().mockRejectedValue(new Error('EACCES: permission denied')),
    });

    const outcome = await new SaveDialogAdapter(host).save('limits.csv', 'x');

    expect(outcome).toEqual({
      status: 'error',
      message: 'EACCES: permission denied',
      why: 'denied',
      path: '/home/u/limits.csv',
    });
  });

  describe('where its dialog opens', () => {
    /** The options the real dialog was opened with. */
    const opened = () => vi.mocked(vscode.window.showSaveDialog).mock.calls.at(-1)?.[0];
    const inWindow = (folder: string | undefined): void => {
      vi.mocked(vscode.window.showSaveDialog).mockResolvedValue(undefined);
      Object.assign(vscode.workspace, {
        workspaceFolders: folder === undefined ? undefined : [{ uri: { fsPath: folder } }],
      });
    };
    afterEach(() => inWindow(undefined));

    it('opens in the folder open in the window, its button in the window’s language', async () => {
      inWindow('/work/project');
      await new SaveDialogAdapter().save('limits.csv', 'x');
      expect(opened()?.defaultUri?.fsPath).toBe('/work/project/limits.csv');
      expect(opened()?.saveLabel).toBe("Save, in the window's language");
    });

    it('opens in the home folder when no folder is open, never at the root of the disk', async () => {
      inWindow(undefined);
      await new SaveDialogAdapter().save('limits.csv', 'x');
      expect(opened()?.defaultUri?.fsPath).toBe(path.join(homedir(), 'limits.csv'));
    });

    it('opens in the home folder whatever is open, for a file that holds records of an org', async () => {
      inWindow('/work/project');
      await new SaveDialogAdapter(null, 'home').saveStream('backup.json', async () => 1);
      expect(opened()?.defaultUri?.fsPath).toBe(path.join(homedir(), 'backup.json'));
    });

    it('opens in the folder of a whole path', async () => {
      inWindow('/work/project');
      const whole = path.resolve(path.sep, 'elsewhere', 'nightly.sh');
      await new SaveDialogAdapter().save(whole, 'x');
      expect(opened()?.defaultUri?.fsPath).toBe(whole);
    });
  });

  it('offers the explicit extension filter when one is given', async () => {
    const { host, showSaveDialog } = makeHost();

    await new SaveDialogAdapter(host).save('report.json', '{}', ['json']);

    expect(showSaveDialog.mock.calls[0][0].filters).toEqual({ JSON: ['json'] });
  });

  it('falls back to the suffix of the suggested name', async () => {
    const { host, showSaveDialog } = makeHost();

    await new SaveDialogAdapter(host).save('sandforge-limits-2026-09-09.csv', 'x');

    expect(showSaveDialog.mock.calls[0][0].filters).toEqual({ CSV: ['csv'] });
    expect(showSaveDialog.mock.calls[0][0].defaultUri.fsPath).toBe(
      path.join(homedir(), 'sandforge-limits-2026-09-09.csv'),
    );
  });

  it('omits the filter entirely for a name with no extension', async () => {
    const { host, showSaveDialog } = makeHost();

    await new SaveDialogAdapter(host).save('export', 'x');

    expect(showSaveDialog.mock.calls[0][0].filters).toBeUndefined();
  });
});

describe('SaveDialogAdapter.saveStream', () => {
  /** A file opened at the place picked: each piece written to it, and how it ended. */
  function openedFile() {
    const pieces: string[] = [];
    return {
      pieces,
      write: vi.fn(async (text: string) => {
        pieces.push(text);
      }),
      close: vi.fn(async () => undefined),
      abort: vi.fn(async () => undefined),
    };
  }

  it('writes the pieces handed over to the file picked, and reports where with what the writing returned', async () => {
    const file = openedFile();
    const openFile = vi.fn().mockResolvedValue(file);
    const { host } = makeHost({ openFile });

    const outcome = await new SaveDialogAdapter(host).saveStream(
      'backup.json',
      async (append) => {
        await append('{"a":');
        await append('1}');
        return 2;
      },
      ['json'],
    );

    expect(outcome).toEqual({ status: 'saved', path: '/home/u/limits.csv', result: 2 });
    expect(openFile.mock.calls[0][0].fsPath).toBe('/home/u/limits.csv');
    expect(file.pieces).toEqual(['{"a":', '1}']);
    expect(file.close).toHaveBeenCalledTimes(1);
    expect(file.abort).not.toHaveBeenCalled();
  });

  it('opens nothing and writes nothing when the dialog is dismissed', async () => {
    const openFile = vi.fn();
    const write = vi.fn();
    const { host } = makeHost({ showSaveDialog: vi.fn().mockResolvedValue(undefined), openFile });

    const outcome = await new SaveDialogAdapter(host).saveStream('backup.json', write);

    expect(outcome).toEqual({ status: 'cancelled' });
    expect(openFile).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('tells what the disk refused apart from what the writing threw of its own', async () => {
    const file = openedFile();
    file.write.mockRejectedValueOnce(new Error('ENOSPC: no space left on device, write'));
    const { host } = makeHost({ openFile: vi.fn().mockResolvedValue(file) });

    const outcome = await new SaveDialogAdapter(host).saveStream('backup.json', (append) =>
      append('{"a":'),
    );

    expect(outcome).toEqual({
      status: 'error',
      message: 'ENOSPC: no space left on device, write',
      why: 'full',
      path: '/home/u/limits.csv',
    });
    expect(file.abort).toHaveBeenCalledTimes(1);
  });

  it('abandons the file, and says why, when the writing fails part-way', async () => {
    const file = openedFile();
    const { host } = makeHost({ openFile: vi.fn().mockResolvedValue(file) });

    const outcome = await new SaveDialogAdapter(host).saveStream('backup.json', async (append) => {
      await append('{"a":');
      throw new Error('The backup of Contact is damaged at line 2 of its file');
    });

    expect(outcome).toEqual({
      status: 'error',
      message: 'The backup of Contact is damaged at line 2 of its file',
    });
    expect(file.abort).toHaveBeenCalledTimes(1);
    expect(file.close).not.toHaveBeenCalled();
  });

  describe('on disk', () => {
    let dir: string | undefined;

    afterEach(async () => {
      if (dir) await rm(dir, { recursive: true, force: true });
      dir = undefined;
    });

    /** The real dialog, answering `picked` as a file on disk. */
    function pick(picked: string): void {
      vi.mocked(vscode.window.showSaveDialog).mockResolvedValue({
        scheme: 'file',
        fsPath: picked,
      } as vscode.Uri);
    }

    it('writes the file piece by piece and leaves nothing else beside it', async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'sandforge-save-'));
      const target = path.join(dir, 'backup.json');
      pick(target);
      const big = 'x'.repeat(1_000_000);

      const outcome = await new SaveDialogAdapter().saveStream('backup.json', async (append) => {
        await append('{"pieces":["');
        await append(big);
        await append('"]}\n');
        return 'done';
      });

      expect(outcome).toEqual({ status: 'saved', path: target, result: 'done' });
      expect(await readFile(target, 'utf8')).toBe(`{"pieces":["${big}"]}\n`);
      expect(await readdir(dir)).toEqual(['backup.json']);
    });

    it('writes a file saved whole there too, and says the folder that is not there', async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'sandforge-save-'));
      const target = path.join(dir, 'limits.csv');
      pick(target);
      expect(await new SaveDialogAdapter().save('limits.csv', 'é,1')).toEqual({
        status: 'saved',
        path: target,
      });
      expect(await readFile(target, 'utf8')).toBe('é,1');
      expect(await readdir(dir)).toEqual(['limits.csv']);

      const gone = path.join(dir, 'gone', 'limits.csv');
      pick(gone);
      expect(await new SaveDialogAdapter().save('limits.csv', 'x')).toMatchObject({
        status: 'error',
        why: 'missing',
        path: gone,
      });
    });

    it('leaves the file picked as it was when the writing fails part-way', async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'sandforge-save-'));
      const target = path.join(dir, 'backup.json');
      await writeDiskFile(target, 'the export of yesterday', 'utf8');
      pick(target);

      const outcome = await new SaveDialogAdapter().saveStream('backup.json', async (append) => {
        await append('{"half":');
        throw new Error('ENOSPC: no space left on device');
      });

      expect(outcome).toEqual({ status: 'error', message: 'ENOSPC: no space left on device' });
      expect(await readFile(target, 'utf8')).toBe('the export of yesterday');
      expect(await readdir(dir)).toEqual(['backup.json']);
    });
  });
});
