import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(__dirname, '..', '..', '..', '..');

/**
 * Write the webview's catalogues into `dir` as the package carries them, by the
 * script the webview's build runs.
 */
export function writePackagedLocales(dir: string): void {
  execFileSync(process.execPath, [
    '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
    resolve(root, 'scripts', 'copy-locales.mjs'),
    resolve(root, 'packages', 'webview', 'src', 'i18n', 'locales'),
    dir,
  ]);
}
