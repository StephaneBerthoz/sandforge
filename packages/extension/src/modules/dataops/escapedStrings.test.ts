import { describe, expect, it } from 'vitest';
import { stringEscapesRead } from './escapedStrings.js';
import { changed } from './textReading.js';

/** What a text reads as; itself where it holds no escape. */
const read = (text: string): string => stringEscapesRead(text)?.text ?? text;

/** A text once `name` in what it reads is replaced. */
const replaced = (text: string, name: string, by: string): string => {
  const reading = stringEscapesRead(text);
  const start = reading?.text.indexOf(name) ?? -1;
  const change = { start, end: start + name.length, replacement: by };
  return start < 0 ? text : changed(text, reading?.back([change]) ?? []);
};

describe('stringEscapesRead', () => {
  it.each([
    [String.raw`{"body":"Hello,\n\tRobert \"Bob\""}`, '{"body":"Hello,\n\tRobert "Bob""}'],
    [String.raw`{"by":"\u00c9lo\u00EFse"}`, '{"by":"Éloïse"}'],
    [String.raw`{"path":"C:\\temp\\robert"}`, String.raw`{"path":"C:\temp\robert"}`],
    [String.raw`{"url":"https:\/\/acme.example"}`, '{"url":"https://acme.example"}'],
    [String.raw`ok \ud83d\ude00`, 'ok \u{1f600}'],
    [String.raw`Sinead O\'Brien`, 'Sinead O\u2019Brien'],
    [String.raw`Hello,\nrobert`, 'Hello,\nrobert'],
    [String.raw`called\nRobert`, 'called\nRobert'],
  ])('reads what a payload escapes: %s', (text, expected) => {
    expect(read(text)).toBe(expected);
  });

  it.each([
    String.raw`C:\temp\robert`,
    String.raw`C:\new folder\robert.pdf`,
    String.raw`\\nas\robert\notes`,
    String.raw`ACME\nathan`,
    String.raw`a \d+ pattern, \x and \u12`,
    String.raw`a control \u0007 sign`,
    'no backslash at all',
  ])('leaves a path, a login and any other backslash: %s', (text) => {
    expect(read(text)).toBe(text);
  });

  it('writes what takes the place of a stretch escaped as the stretch was', () => {
    expect(replaced(String.raw`{"by":"\u00c9lo\u00efse","at":1}`, 'Éloïse', 'Zoé')).toBe(
      String.raw`{"by":"Zo\u00e9","at":1}`,
    );
    expect(
      replaced(String.raw`{"by":"Robert\nKesselring"}`, 'Robert\nKesselring', 'Zoé\nBell'),
    ).toBe(String.raw`{"by":"Zoé\nBell"}`);
    expect(replaced(String.raw`{"by":"Robert","at":"\u00e9t\u00e9"}`, 'Robert', 'Zoé')).toBe(
      String.raw`{"by":"Zoé","at":"\u00e9t\u00e9"}`,
    );
  });

  it('reads a long text in one pass', () => {
    const text = String.raw`{"body":"${String.raw`line\n`.repeat(20_000)}"}`;
    expect(read(text)).toContain('line\nline');
  });
});
