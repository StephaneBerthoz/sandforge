import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Every write a page asks for says when it failed.
 *
 * `useBridgeMutation` hands back the refusal of the extension, or a wait that
 * ran out, as `error`. A page that reads the answer alone goes back to rest
 * as if nothing had been asked: Generate on a persona came back with the AI
 * off, an export of a configuration wrote no file, an org came back on its
 * card, and nothing said why.
 */
const SRC = join(__dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const DECLARED = /(?:const|let)\s+(\{[^}]*\}|\w+)\s*=\s*useBridgeMutation\b/g;

/** The mutations of a source whose error it neither reads nor hands on with the mutation itself. */
function unread(source: string): string[] {
  // In a list of what an effect depends on, a mutation is named, not read.
  const code = source.replace(/\[[^[\]]*\]\s*,?\s*\)/g, ')');
  return [...source.matchAll(DECLARED)]
    .map(([, name]) => name)
    .filter((name) => {
      if (name.startsWith('{')) return !/\berror\b/.test(name);
      if (new RegExp(`\\b${name}\\.error\\b`).test(code)) return false;
      const whole = [...code.matchAll(new RegExp(`(?<![\\w.'])${name}(?![\\w.':])`, 'g'))];
      // The declaration is one of them; an `import` or a comment names no mutation.
      return whole.length <= 1;
    });
}

describe('the error of a write a page asks for', () => {
  it('is read by the page, or handed on with the mutation', () => {
    const silent = sources(SRC)
      .filter((path) => !path.endsWith(join('hooks', 'useBridgeMutation.ts')))
      .flatMap((path) =>
        unread(readFileSync(path, 'utf8')).map(
          (name) => `${relative(SRC, path).split(sep).join('/')}: ${name}`,
        ),
      );

    expect(silent).toEqual([]);
  });

  it('is found missing where only the answer is read', () => {
    expect(
      unread(`
        const kept = useBridgeMutation<Answer>('checkpoint:keep');
        useEffect(() => { if (kept.data) refetch(); }, [kept, refetch]);
      `),
    ).toEqual(['kept']);
    expect(unread(`const { mutate, data } = useBridgeMutation('a:b');`)).toEqual([
      '{ mutate, data }',
    ]);
    expect(unread(`const read = useBridgeMutation('a:b'); return <Box read={read} />;`)).toEqual(
      [],
    );
    expect(unread(`const saved = useBridgeMutation('a:b'); say(saved.error);`)).toEqual([]);
  });
});
