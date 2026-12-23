/**
 * The two files an Apex class is kept in, a `.cls` and its `-meta.xml`,
 * written where the project holds its classes, and over a file already there
 * only when told to: a class of that name may be the project's own.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ApexTestClassWritten } from './apexTestClass.js';

/** Where the default package of a Salesforce DX project keeps its classes. */
const SFDX_CLASSES_DIR = ['force-app', 'main', 'default', 'classes'] as const;

export interface ApexFilePaths {
  cls: string;
  meta: string;
}

/** The files of the class `className` in `dir`. */
export function apexPathsIn(dir: string, className: string): ApexFilePaths {
  const cls = join(dir, `${className}.cls`);
  return { cls, meta: `${cls}-meta.xml` };
}

/** The file of the class that is already there, or undefined when neither is. */
export function apexFileThere(paths: ApexFilePaths): string | undefined {
  return [paths.cls, paths.meta].find((path) => existsSync(path));
}

/**
 * Where a Salesforce DX project keeps its classes, as a dialog can open on it:
 * `force-app/main/default/classes`, or the nearest folder above it that is
 * there when the project has none yet.
 */
export function apexClassesFolderOf(project: string): string {
  for (let depth = SFDX_CLASSES_DIR.length; depth > 0; depth--) {
    const folder = join(project, ...SFDX_CLASSES_DIR.slice(0, depth));
    if (existsSync(folder)) return folder;
  }
  return project;
}

/**
 * Write the class and its `-meta.xml` into `dir`, made if missing.
 *
 * @param replace - The files there are written over: said by the person whose
 *   files they are, never assumed.
 * @throws When a file of the class is there and `replace` was not said:
 *   neither is written over.
 */
export function writeApexFiles(
  dir: string,
  written: Pick<ApexTestClassWritten, 'className' | 'cls' | 'meta'>,
  replace = false,
): ApexFilePaths {
  const paths = apexPathsIn(dir, written.className);
  const there = replace ? undefined : apexFileThere(paths);
  if (there !== undefined) throw new Error(`${there} is there already. No class was written.`);
  mkdirSync(dir, { recursive: true });
  const options = { encoding: 'utf8', flag: replace ? 'w' : 'wx' } as const;
  writeFileSync(paths.cls, written.cls, options);
  writeFileSync(paths.meta, written.meta, options);
  return paths;
}
