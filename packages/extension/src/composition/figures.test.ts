import { beforeEach, describe, expect, it, vi } from 'vitest';

const editor = vi.hoisted(() => ({ language: 'en' as string | undefined }));

vi.mock('vscode', () => ({
  env: {
    get language() {
      return editor.language;
    },
  },
}));

import { dayAndTime, figure, figuresOf } from './figures';

/** A text with its no-break spaces made plain. */
const plain = (text: string): string => text.replace(/\s/gu, ' ');

describe('figure', () => {
  beforeEach(() => {
    editor.language = 'en';
  });

  it('writes a figure as the language of the sentence does', () => {
    expect(figure(31919)).toBe('31,919');
    expect(figure(0.05)).toBe('0.05');
    editor.language = 'fr';
    expect(plain(figure(31919))).toBe('31 919');
    expect(figure(0.05)).toBe('0,05');
    editor.language = 'pt-br';
    expect(figure(1234.5)).toBe('1.234,5');
  });

  it('writes it in English where SandForge ships no words for the editor language', () => {
    editor.language = 'it';
    expect(figure(1234.5)).toBe('1,234.5');
    editor.language = undefined;
    expect(figure(1234.5)).toBe('1,234.5');
  });
});

describe('figuresOf', () => {
  it('writes the counts of a text, and leaves its names and positions as they are', () => {
    editor.language = 'fr';
    const said = figuresOf({ object: 'Lead', count: 1200, replayId: '8014406' });
    expect(plain(said.count)).toBe('1 200');
    expect(said).toMatchObject({ object: 'Lead', replayId: '8014406' });
  });
});

describe('dayAndTime', () => {
  it('writes a kept date for a reader, and one it cannot read as kept', () => {
    editor.language = 'fr';
    expect(plain(dayAndTime('2026-11-18T10:00:00.000Z'))).toMatch(/^18 nov\. 2026/);
    expect(dayAndTime('unknown')).toBe('unknown');
  });
});
