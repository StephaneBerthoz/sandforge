import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonKeptAt } from './jsonKeptAt.js';
import { sayUnreadThrough } from './unreadKept.js';

const said = vi.fn<(line: string) => void>();
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sf-json-'));
  said.mockClear();
  sayUnreadThrough(said);
});
afterEach(() => {
  sayUnreadThrough();
  rmSync(dir, { recursive: true, force: true });
});

describe('jsonKeptAt', () => {
  it('gives what the file holds, and nothing, unsaid, of a file that is not there', () => {
    const file = join(dir, 'kept.json');
    expect(jsonKeptAt(file)).toBeUndefined();
    expect(jsonKeptAt(join(dir, 'none', 'kept.json'))).toBeUndefined();
    writeFileSync(file, '{"rows":2}');
    expect(jsonKeptAt(file)).toEqual({ rows: 2 });
    expect(said).not.toHaveBeenCalled();
  });

  it('says a file that is no JSON without a word of what it holds, and one it cannot read', () => {
    const file = join(dir, 'kept.json');
    writeFileSync(file, 'Someone Real');
    mkdirSync(join(dir, 'folder.json'));
    expect(jsonKeptAt(file)).toBeUndefined();
    expect(jsonKeptAt(join(dir, 'folder.json'))).toBeUndefined();
    const [first, second] = said.mock.calls.flat();
    expect(first).toBe(
      `The file ${file} is kept, and does not read: it is not JSON. It is left out.`,
    );
    expect(second).toContain('folder.json is kept, and does not read: ');
  });
});
