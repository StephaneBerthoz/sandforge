/**
 * The two files an Apex class is kept in, a `.cls` and its `-meta.xml`,
 * written where the project holds its classes and never over a file already
 * there: a class of that name may be the project's own.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ApexTestClassWritten } from './apexTestClass.js';

/** Where the default package of a Salesforce DX project keeps its classes. */
export const SFDX_CLASSES_DIR = ['force-app', 'main', 'default', 'classes'] as const;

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
 * Write the class and its `-meta.xml` into `dir`, made if missing.
 *
 * @throws When a file of the class is there: neither is written over.
 */
export function writeApexFiles(
  dir: string,
  written: Pick<ApexTestClassWritten, 'className' | 'cls' | 'meta'>,
): ApexFilePaths {
  const paths = apexPathsIn(dir, written.className);
  const there = apexFileThere(paths);
  if (there !== undefined) throw new Error(`${there} is there already. No class was written.`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(paths.cls, written.cls, { encoding: 'utf8', flag: 'wx' });
  writeFileSync(paths.meta, written.meta, { encoding: 'utf8', flag: 'wx' });
  return paths;
}
