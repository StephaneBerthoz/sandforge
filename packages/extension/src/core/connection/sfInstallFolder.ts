import { existsSync } from 'node:fs';
import { win32 } from 'node:path';

/** A folder of a Windows PATH, as two spellings of the same one compare. */
function folderKey(entry: string): string {
  return win32.normalize(entry.trim().replace(/^"|"$/g, '')).replace(/\\+$/, '').toLowerCase();
}

/**
 * `env` with the folder Salesforce's Windows installer puts `sf` in, at the
 * end of its PATH, when that folder holds one and PATH does not name it.
 *
 * The installer adds the folder to the user's PATH, which a VS Code already
 * open never reads again: the person installed the CLI as asked, came back,
 * and was told once more that it is missing. Last on the PATH, so an `sf`
 * the user chose is still the one that runs. That folder alone is looked at,
 * never the workspace. Windows names the variable `Path` as often as `PATH`,
 * and a second one beside it would hide the first: the name found is kept.
 *
 * @param env - The environment an `sf` run starts with.
 * @param platform - The platform it runs on.
 * @param isThere - Whether a file exists.
 */
export function withInstalledSf(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  isThere: (path: string) => boolean = existsSync,
): NodeJS.ProcessEnv {
  if (platform !== 'win32') return env;
  const nameOf = (wanted: string): string | undefined =>
    Object.keys(env).find((name) => name.toUpperCase() === wanted);
  const programFiles = env[nameOf('PROGRAMW6432') ?? nameOf('PROGRAMFILES') ?? ''];
  if (!programFiles) return env;
  const folder = win32.join(programFiles, 'sf', 'bin');
  const pathName = nameOf('PATH') ?? 'Path';
  const path = env[pathName] ?? '';
  if (path.split(';').some((entry) => folderKey(entry) === folderKey(folder))) return env;
  if (!isThere(win32.join(folder, 'sf.cmd'))) return env;
  const kept = path.replace(/;+$/, '');
  return { ...env, [pathName]: kept === '' ? folder : `${kept};${folder}` };
}
