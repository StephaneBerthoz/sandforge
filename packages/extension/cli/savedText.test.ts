import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { savedText } from './savedText.js';

describe('savedText', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'saved-text-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const TEXT = '{ "name": "Société" }\n';
  const LITTLE = Buffer.from(`\uFEFF${TEXT}`, 'utf16le');

  it.each([
    ['UTF-8', Buffer.from(TEXT)],
    ['UTF-8 with its mark', Buffer.from(`\uFEFF${TEXT}`)],
    ['UTF-16, as Windows PowerShell 5.1 writes it', LITTLE],
    ['UTF-16, high byte first', Buffer.from(LITTLE).swap16()],
  ])('reads a file saved in %s', (_name, bytes) => {
    const path = join(dir, 'run.json');
    writeFileSync(path, bytes);

    expect(savedText(path)).toBe(TEXT);
  });

  it('reads an empty file as empty, and throws for one that is not there', () => {
    writeFileSync(join(dir, 'empty.json'), '');

    expect(savedText(join(dir, 'empty.json'))).toBe('');
    expect(() => savedText(join(dir, 'none.json'))).toThrow('ENOENT');
  });
});
