import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apexFileThere, apexPathsIn, writeApexFiles } from './apexFiles.js';

const CLASS = { className: 'CaseTestSetup', cls: '@IsTest\n', meta: '<ApexClass/>\n' };

describe('the files of an Apex class', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'apex-files-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('writes the class and its -meta.xml, in a folder it makes', () => {
    const dir = join(root, 'force-app', 'classes');
    const paths = writeApexFiles(dir, CLASS);
    expect(paths).toEqual({
      cls: join(dir, 'CaseTestSetup.cls'),
      meta: join(dir, 'CaseTestSetup.cls-meta.xml'),
    });
    expect(readFileSync(paths.cls, 'utf8')).toBe(CLASS.cls);
    expect(readFileSync(paths.meta, 'utf8')).toBe(CLASS.meta);
  });

  it.each(['CaseTestSetup.cls', 'CaseTestSetup.cls-meta.xml'])(
    'writes neither file over a %s already there',
    (name) => {
      writeFileSync(join(root, name), 'the project’s own');
      expect(apexFileThere(apexPathsIn(root, 'CaseTestSetup'))).toBe(join(root, name));
      expect(() => writeApexFiles(root, CLASS)).toThrow('No class was written.');
      expect(readFileSync(join(root, name), 'utf8')).toBe('the project’s own');
      const other = name.endsWith('.cls') ? `${name}-meta.xml` : 'CaseTestSetup.cls';
      expect(existsSync(join(root, other))).toBe(false);
    },
  );
});
