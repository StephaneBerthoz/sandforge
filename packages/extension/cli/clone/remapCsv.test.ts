import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keepRemapCsv } from './remapCsv.js';

const TABLE = { '001000000000001AAA': '001000000000901AAA' };

describe('keepRemapCsv', () => {
  let dir: string;
  let said: string[];
  const say = (line: string): void => void said.push(line);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'remap-csv-'));
    said = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('leaves the path free for the run after a dry run, and says why', () => {
    const path = join(dir, 'ids.csv');

    expect(keepRemapCsv(path, {}, true, say)).toBeUndefined();

    expect(existsSync(path)).toBe(false);
    expect(said).toEqual([
      `remap-csv: a dry run gives no id, so ${path} was not written: the run writes it`,
    ]);
    expect(keepRemapCsv(path, TABLE, false, say)).toBeUndefined();
    expect(readFileSync(path, 'utf8')).toBe(
      'sourceId,targetId\n"001000000000001AAA","001000000000901AAA"\n',
    );
  });

  it('writes over no file, and says why it wrote none', () => {
    const path = join(dir, 'ids.csv');
    writeFileSync(path, 'theirs\n', 'utf8');

    expect(keepRemapCsv(path, TABLE, false, say)).toBe(
      `--remap-csv refuses to overwrite existing file: "${path}"`,
    );
    expect(readFileSync(path, 'utf8')).toBe('theirs\n');

    const nowhere = join(dir, 'missing', 'ids.csv');
    expect(keepRemapCsv(nowhere, TABLE, false, say)).toContain('could not be written: ENOENT');
    expect(said).toEqual([]);
  });
});
