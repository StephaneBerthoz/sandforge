import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { readMessageLines } from './messageLines.js';

/** What is read of `chunks`, each written on its own: the lines, and how many times the end was said. */
async function read(chunks: ReadonlyArray<string | Buffer>, how: 'end' | 'destroy' = 'end') {
  const input = new PassThrough();
  const lines: string[] = [];
  let ends = 0;
  const done = new Promise<void>((resolve) => {
    readMessageLines(
      input,
      (line) => lines.push(line),
      () => {
        ends++;
        resolve();
      },
    );
  });
  for (const chunk of chunks) {
    input.write(chunk);
    await new Promise((next) => setImmediate(next));
  }
  if (how === 'end') input.end();
  else input.destroy();
  await done;
  await new Promise((next) => setImmediate(next));
  return { lines, ends };
}

describe('the messages of a client, one a line', () => {
  it('ends a line at its line feed alone: a line or paragraph separator stays in its message', async () => {
    const message = JSON.stringify({ id: 1, name: 'a\u2028b\u2029c\u0085d' });

    expect(await read([`${message}\n{"id":2}\n`])).toEqual({
      lines: [message, '{"id":2}'],
      ends: 1,
    });
  });

  it('drops the carriage return before a line feed, and keeps any other', async () => {
    expect((await read(['a\rb\r\nc\n\r\n'])).lines).toEqual(['a\rb', 'c', '']);
  });

  it('joins a line that comes in pieces, a letter cut between two of them included', async () => {
    const bytes = Buffer.from('{"name":"Zoé 組織"}\n{"id":3}');
    const pieces = Array.from(bytes, (_, at) => bytes.subarray(at, at + 1));

    // What follows the last line feed is a line once the input has ended.
    expect((await read(pieces)).lines).toEqual(['{"name":"Zoé 組織"}', '{"id":3}']);
  });

  it('says the end once, of an input that ended and of one its client closed', async () => {
    expect(await read([])).toEqual({ lines: [], ends: 1 });
    expect(await read(['a\n'], 'destroy')).toEqual({ lines: ['a'], ends: 1 });
  });
});
