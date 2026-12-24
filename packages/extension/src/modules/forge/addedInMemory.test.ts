import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileLines } from '../../core/common/fileLines.js';
import { addedInMemory, type JournalFiles } from './addedInMemory.js';
import { nodeRunFile } from './ForgeRunStore.js';

describe('addedInMemory', () => {
  let dir: string;
  let path: string;
  const disk: JournalFiles = {
    appendFile: (filePath, content) => appendFile(filePath, content, 'utf8'),
    readLines: (filePath) => fileLines(filePath),
    openRunFile: (filePath) => nodeRunFile(filePath),
    lastWrittenAt: (filePath) => statSync(filePath).mtime,
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-added-in-memory-'));
    path = join(dir, 'run.ndjson');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Add `text` to the file at `filePath` through `files`, as a reconciliation does. */
  function add(files: JournalFiles, filePath: string, text: string): void {
    const file = files.openRunFile(filePath);
    file.append(text);
    file.close();
  }

  /** The lines of the file at `filePath`, and its whole text read `length` bytes at a time. */
  async function readOf(files: JournalFiles, filePath: string, length: number) {
    const lines: string[] = [];
    for await (const line of files.readLines(filePath)) lines.push(line);
    const file = files.openRunFile(filePath);
    const pieces: Buffer[] = [];
    for (let at = 0; at < file.size(); at += length) pieces.push(file.read(at, length));
    const past = file.read(file.size(), 10);
    file.close();
    return { lines, text: Buffer.concat(pieces).toString('utf8'), past: past.length };
  }

  it.each([
    ['whole lines', '["c",1]\n["x",2]\n'],
    ['a last line cut short as the process was killed', '["c",1]\n["x",2'],
    ['a text of several bytes a character', '["c","é€𝄞"]\n'],
    ['nothing', ''],
  ])(
    'reads what was added after %s as the disk would have held it, and writes none of it',
    async (_what, held) => {
      writeFileSync(path, held, 'utf8');
      const files = addedInMemory(disk, path);

      add(files, path, '["c","é"]\n');
      // Under another writing of the same path, by the journal's other way of adding.
      await files.appendFile(relative(process.cwd(), path), '["a",3]\n');

      expect(readFileSync(path, 'utf8')).toBe(held);
      expect(readdirSync(dir)).toEqual(['run.ndjson']);
      const text = `${held}["c","é"]\n["a",3]\n`;
      const lines = text.split('\n').slice(0, -1);
      for (const length of [1, 7, 1000]) {
        expect(await readOf(files, path, length)).toEqual({ lines, text, past: 0 });
      }
    },
  );

  it('reads a journal longer than what is read of it at a time, whatever falls on the edge', async () => {
    const line = `["c","${'é'.repeat(1000)}"]`;
    const held = `${`${line}\n`.repeat(100)}`;
    writeFileSync(path, held, 'utf8');
    const files = addedInMemory(disk, path);

    add(files, path, `${line}\n`);

    expect(await readOf(files, path, 65_536)).toEqual({
      lines: Array.from({ length: 101 }, () => line),
      text: `${held}${line}\n`,
      past: 0,
    });
  });

  it('dates the file as the write would have, and leaves its date as it is until something is added', () => {
    writeFileSync(path, 'one\n', 'utf8');
    const written = new Date('2026-10-01T10:00:00.000Z');
    utimesSync(path, written, written);
    const files = addedInMemory(disk, path);

    expect(files.lastWrittenAt?.(path)).toEqual(written);
    add(files, path, 'two\n');
    const asked = Date.now();

    expect(files.lastWrittenAt?.(path).getTime()).toBeGreaterThanOrEqual(asked);
    expect(statSync(path).mtime).toEqual(written);
  });

  it('writes to every other file as before', async () => {
    writeFileSync(path, 'one\n', 'utf8');
    const other = join(dir, 'other.ndjson');
    const files = addedInMemory(disk, path);

    add(files, other, 'two\n');
    await files.appendFile(other, 'three\n');

    expect(readFileSync(other, 'utf8')).toBe('two\nthree\n');
    expect(await readOf(files, path, 10)).toMatchObject({ lines: ['one'] });
    expect(await readOf(files, other, 10)).toMatchObject({ lines: ['two', 'three'] });
  });
});
