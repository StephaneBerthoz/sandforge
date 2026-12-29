// Type-only: a value import here would make every module that transitively
// reaches ExtensionHandlers fail to load outside the VS Code host, tests
// included. The real API is fetched lazily in `defaultHost()`, the same way
// AnthropicAdapter defers its SDK.
import type * as vscode from 'vscode';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import type { SaveRefused } from '@sandforge/shared';

import { SaveRefusedError, saveRefusalOf } from './saveRefusal.js';

/** What a save attempt produced, mirroring the `file:save:response` payload. */
export type SaveOutcome = { status: 'saved'; path: string } | { status: 'cancelled' } | SaveRefused;

/** What a save written a piece at a time produced: as {@link SaveOutcome}, with what the writing returned. */
export type StreamedSaveOutcome<T> =
  | { status: 'saved'; path: string; result: T }
  | { status: 'cancelled' }
  | SaveRefused;

/** Where the user would save a file whose content is not known yet. */
export type PickOutcome =
  | { status: 'picked'; path: string }
  | { status: 'cancelled' }
  | SaveRefused;

/**
 * The folder a dialog opens in: the project's, or the home folder. A file
 * that holds records of an org opens in the home folder whatever is open: one
 * saved in a repository is one commit away from going wherever it goes.
 */
export type OpensIn = 'project' | 'home';

/** A file being written a piece at a time, at the place the user picked. */
export interface SaveFileWriter {
  /** Add text to the end of the file. */
  write(text: string | Uint8Array): Promise<void>;
  /** The file is whole: it is now at the place picked. */
  close(): Promise<void>;
  /** The file is not whole: nothing of it is left at the place picked. */
  abort(): Promise<void>;
}

/** The slice of the VS Code API this needs, so tests do not need the real one. */
export interface SaveDialogHost {
  showSaveDialog(options: vscode.SaveDialogOptions): Thenable<vscode.Uri | undefined>;
  writeFile(uri: vscode.Uri, content: Uint8Array): Thenable<void>;
  fileUri(fsPath: string): vscode.Uri;
  /** `name` in the first folder of the window, or undefined when none is open. */
  inProject?(name: string): vscode.Uri | undefined;
  /** What the dialog's button says, in the language of the window. */
  saveLabel?: string;
  /** Open a file to write a piece at a time, at the place picked. */
  openFile(uri: vscode.Uri): Promise<SaveFileWriter>;
}

/**
 * A file on disk written a piece at a time: into a file of its own beside
 * the place picked, moved there once whole. A write that fails part-way
 * leaves whatever the place held as it was, rather than a document cut off
 * in the middle under the name the user gave.
 */
async function openDiskFile(fsPath: string): Promise<SaveFileWriter> {
  const { open, rename, rm } = await import('node:fs/promises');
  const { randomBytes } = await import('node:crypto');
  const partial = `${fsPath}.${randomBytes(4).toString('hex')}.partial`;
  const handle = await open(partial, 'w');
  let closed = false;
  return {
    write: async (text) => {
      const bytes = typeof text === 'string' ? Buffer.from(text, 'utf8') : text;
      // A write may take fewer bytes than it was handed.
      for (let offset = 0; offset < bytes.length;) {
        const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset, null);
        offset += bytesWritten;
      }
    },
    close: async () => {
      closed = true;
      await handle.close();
      await rename(partial, fsPath);
    },
    abort: async () => {
      if (!closed) await handle.close().catch(() => undefined);
      closed = true;
      await rm(partial, { force: true });
    },
  };
}

/**
 * A file outside the disk the extension reaches — a virtual file system the
 * dialog offered — has no way to be added to: what is written is held, and
 * handed to VS Code whole once the writing ends.
 */
function heldFile(write: (content: Uint8Array) => Thenable<void>): SaveFileWriter {
  const pieces: Uint8Array[] = [];
  return {
    write: async (text) => {
      pieces.push(typeof text === 'string' ? Buffer.from(text, 'utf8') : text);
    },
    close: async () => {
      await write(Buffer.concat(pieces));
    },
    abort: async () => {
      pieces.length = 0;
    },
  };
}

/**
 * Writes a file to a location the user picks.
 *
 * Deliberately NOT {@link FsAdapter}, which confines every write inside the
 * workspace root: an export is the one case where the destination is the
 * user's to choose, and confining it would be the wrong safety property. The
 * safety here comes from the dialog itself — the host never invents a path,
 * it only writes where the user pointed.
 *
 * This exists because the webview cannot save anything. Every export in the
 * product built a Blob, clicked a detached `<a>`, and toasted "downloaded
 * successfully" with no branch and nothing to branch on — inside a sandbox
 * without `allow-downloads`, where the click frequently saved nothing at all.
 */
export class SaveDialogAdapter {
  private readonly host: SaveDialogHost | null;

  /**
   * @param host - Injected for tests; the real VS Code dialog when left out.
   * @param opensIn - Where its dialogs open: see {@link OpensIn}.
   */
  constructor(
    host?: SaveDialogHost | null,
    private readonly opensIn: OpensIn = 'project',
  ) {
    this.host = host ?? null;
  }

  /** The real VS Code dialog, resolved on first use. */
  private async defaultHost(): Promise<SaveDialogHost> {
    const vscode = await import('vscode');
    return {
      showSaveDialog: (options) => vscode.window.showSaveDialog(options),
      writeFile: async (uri, content) => {
        if (uri.scheme !== 'file') return vscode.workspace.fs.writeFile(uri, content);
        // Whole or not at all: a disk that fills up part way left a file cut
        // off under the name given, over whatever it held before.
        const file = await openDiskFile(uri.fsPath);
        try {
          await file.write(content);
          await file.close();
        } catch (err: unknown) {
          await file.abort().catch(() => undefined);
          throw err;
        }
      },
      fileUri: (fsPath) => vscode.Uri.file(fsPath),
      inProject: (name) => {
        const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
        return folder && vscode.Uri.joinPath(folder, name);
      },
      saveLabel: vscode.l10n.t('Save'),
      openFile: async (uri) =>
        uri.scheme === 'file'
          ? openDiskFile(uri.fsPath)
          : heldFile((content) => vscode.workspace.fs.writeFile(uri, content)),
    };
  }

  /** The dialog's filter: the extensions given, or else the one of the suggested name. */
  private static filtersOf(
    suggestedName: string,
    extensions?: string[],
  ): Record<string, string[]> | undefined {
    const suffix = suggestedName.includes('.') ? suggestedName.split('.').pop() : undefined;
    return extensions?.length
      ? { [extensions.join('/').toUpperCase()]: extensions }
      : suffix
        ? { [suffix.toUpperCase()]: [suffix] }
        : undefined;
  }

  /**
   * Ask where to save: the place picked, or undefined when the dialog was
   * dismissed. A name alone opened the dialog at the root of the disk, where
   * VS Code's own simple dialog, the one of WSL, SSH and Codespaces, then
   * saved it: refused, or written where nobody looks.
   */
  private ask(
    host: SaveDialogHost,
    suggestedName: string,
    extensions?: string[],
  ): Thenable<vscode.Uri | undefined> {
    const filters = SaveDialogAdapter.filtersOf(suggestedName, extensions);
    const inProject =
      this.opensIn === 'project' && !isAbsolute(suggestedName)
        ? host.inProject?.(suggestedName)
        : undefined;
    return host.showSaveDialog({
      saveLabel: host.saveLabel ?? 'Save',
      defaultUri:
        inProject ??
        host.fileUri(isAbsolute(suggestedName) ? suggestedName : join(homedir(), suggestedName)),
      ...(filters ? { filters } : {}),
    });
  }

  /**
   * Ask where to save, and write nothing: for a file whose content depends on
   * the name it is given, an Apex class, or that goes with a second one beside
   * it. A place no path reaches — a virtual file system the dialog offered —
   * is an error: the caller writes on the disk.
   *
   * @param suggestedName - The name pre-filled, or a whole path to open the
   *   dialog in its folder.
   * @param extensions - As for {@link save}.
   */
  async pick(suggestedName: string, extensions?: string[]): Promise<PickOutcome> {
    const host = this.host ?? (await this.defaultHost());
    try {
      const uri = await this.ask(host, suggestedName, extensions);
      if (!uri) return { status: 'cancelled' };
      if (uri.scheme !== 'file') {
        return {
          status: 'error',
          message: 'Pick a folder on the disk: nothing was written.',
          why: 'notOnDisk',
          path: uri.fsPath,
        };
      }
      return { status: 'picked', path: uri.fsPath };
    } catch (err) {
      return { status: 'error', message: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Ask where to save, then write there.
   *
   * @param suggestedName - As for {@link pick}.
   * @param content - UTF-8 text to write.
   * @param extensions - Extensions offered by the filter, without the dot.
   *   Falls back to the one in `suggestedName`.
   * @returns Where it landed, that the user cancelled, or why it failed.
   *   Cancelling is not an error: dismissing the dialog is a normal action,
   *   and reporting it as a failure is the same lie in the other direction.
   */
  async save(suggestedName: string, content: string, extensions?: string[]): Promise<SaveOutcome> {
    const host = this.host ?? (await this.defaultHost());
    try {
      const uri = await this.ask(host, suggestedName, extensions);
      if (!uri) return { status: 'cancelled' };

      try {
        await host.writeFile(uri, new TextEncoder().encode(content));
      } catch (err: unknown) {
        return saveRefusalOf(err, uri.fsPath);
      }
      return { status: 'saved', path: uri.fsPath };
    } catch (err) {
      return { status: 'error', message: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Ask where to save, then write there a piece at a time, as `write` hands
   * the pieces over: for an export too large to build as one string, such as
   * a backup of up to a million records per object.
   *
   * @param suggestedName - Pre-filled name in the dialog.
   * @param write - Writes the file through the function it is given; called
   *   once a place is picked, never when the dialog is dismissed. What it
   *   returns comes back with the outcome; what it throws fails the save.
   * @param extensions - As for {@link save}.
   * @returns Where it landed and what `write` returned, that the user
   *   cancelled, or why it failed. A save that fails leaves nothing of the
   *   file at the place picked.
   */
  async saveStream<T>(
    suggestedName: string,
    write: (append: (text: string) => Promise<void>) => Promise<T>,
    extensions?: string[],
  ): Promise<StreamedSaveOutcome<T>> {
    const host = this.host ?? (await this.defaultHost());
    let file: SaveFileWriter | undefined;
    try {
      const uri = await this.ask(host, suggestedName, extensions);
      if (!uri) return { status: 'cancelled' };

      // What the disk refuses is told apart from what `write` throws of its
      // own, a backup damaged: only the first is lifted by another place.
      const refusedBy = (err: unknown): never => {
        throw new SaveRefusedError(saveRefusalOf(err, uri.fsPath));
      };
      const opened = await host.openFile(uri).catch(refusedBy);
      file = opened;
      const result = await write((text) => opened.write(text).catch(refusedBy));
      await opened.close().catch(refusedBy);
      file = undefined;
      return { status: 'saved', path: uri.fsPath, result };
    } catch (err) {
      await file?.abort().catch(() => undefined);
      if (err instanceof SaveRefusedError) return err.refused;
      return { status: 'error', message: err instanceof Error ? err.message : String(err) };
    }
  }
}
