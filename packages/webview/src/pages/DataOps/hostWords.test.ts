import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** What an answer of the extension holds in words: the org's, or SandForge's in English. */
const SAID = '(?:message|error|unread|refusal)';
const OF_AN_ANSWER = `([A-Za-z_]+)(?:\\??\\.[A-Za-z_]+)*\\??\\.${SAID}`;

/** Printed as it is: `{object.message}`, or `t('…', { reason: object.unread })`; not a key, nor a code. */
const PRINTED = [
  new RegExp(`(?<!key=|\\$)\\{\\s*${OF_AN_ANSWER}\\s*\\}`, 'g'),
  new RegExp(`\\b(?!code:)[a-z]+: ${OF_AN_ANSWER}\\s*[,}]`, 'g'),
];

/** The requests of a file: their error comes worded (`useMessageResponse.ts`). */
const requestsOf = (source: string): Set<string> =>
  new Set(
    [...source.matchAll(/const (\w+) = useBridge(?:Mutation|Query)\b/g)].map(([, name]) => name),
  );

const FILES = readdirSync(__dirname, { recursive: true, encoding: 'utf8' }).filter(
  (file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'),
);

describe('what the pages of DataOps print of an answer', () => {
  it('goes through the words of the interface language: English of ours stood in it, whatever the panel spoke', () => {
    expect(FILES.length).toBeGreaterThan(30);
    const printed = FILES.flatMap((file) => {
      const source = readFileSync(path.join(__dirname, file), 'utf8');
      const requests = requestsOf(source);
      return PRINTED.flatMap((pattern) => [...source.matchAll(pattern)])
        .filter(([, from]) => !requests.has(from))
        .map(([whole]) => `${file}: ${whole.trim()}`);
    });
    expect(printed).toEqual([]);
  });
});
