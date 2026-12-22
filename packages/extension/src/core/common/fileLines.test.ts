import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fileLines, linesOfText } from './fileLines.js';

async function* pieces(...text: string[]): AsyncGenerator<string> {
  yield* text;
}

async function all(lines: AsyncIterable<string>): Promise<string[]> {
  const read: string[] = [];
  for await (const line of lines) read.push(line);
  return read;
}

describe('linesOfText', () => {
  it('ends a line at its line feed alone, not at the separators a pasted text may hold', async () => {
    const line = JSON.stringify({ Street: '12 rue\u2028Example\u2029\u0085\u000b\u000c' });
    expect(await all(linesOfText(pieces(`${line}\n${line}\n`)))).toEqual([line, line]);
  });

  it('gives a line back whole however it was cut, and the one a file ends without a line feed', async () => {
    const cut = pieces('fir', 'st', '\nsec', 'ond\r', '\n\n', 'last');
    expect(await all(linesOfText(cut))).toEqual(['first', 'second', '', 'last']);
  });

  it('gives no line of an empty text', async () => {
    expect(await all(linesOfText(pieces()))).toEqual([]);
    expect(await all(linesOfText(pieces('')))).toEqual([]);
  });
});

describe('fileLines', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'sandforge-lines-'));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('reads a file past one chunk, its accents and separators whole', async () => {
    const file = join(dir, 'rows.ndjson');
    const lines = Array.from({ length: 3_000 }, (_, i) =>
      JSON.stringify({ n: i, text: `é\u2028ü${'x'.repeat(i % 90)}` }),
    );
    await writeFile(file, `${lines.join('\n')}\n`);
    expect(await all(fileLines(file))).toEqual(lines);
  });

  it('closes the file when its reader stops before the end', async () => {
    const file = join(dir, 'rows.ndjson');
    await writeFile(file, 'a\nb\n');
    for await (const line of fileLines(file)) {
      expect(line).toBe('a');
      break;
    }
    await rm(file);
  });

  it('throws for a file that is not there', async () => {
    await expect(all(fileLines(join(dir, 'none')))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
