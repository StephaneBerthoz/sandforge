import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Every request of a page waits on an answer the extension sends.
 *
 * `useBridgeQuery` and `useBridgeMutation` wait on `<request>:response` unless
 * they are told another type. A handler that answers on another one left the
 * request to run out of time: thirty seconds after its backups were deleted,
 * an org was said to have them still on the machine. The channel was declared
 * and its request routed, so nothing else here saw it.
 *
 * The extension's sources are read as text: loading them would bring `vscode`
 * and the whole host into a page's test.
 */
const PAGES = join(__dirname, '..');
const HOST = join(__dirname, '../../../extension/src');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** The hooks that send a request and wait for its answer, their page wrappers with them. */
const ASKED = /\buse(?:BridgeQuery|BridgeMutation|FrozenMutation|ReplayRequest)\b/g;

/** Where the bracket opened at `from` closes; an arrow's `>` closes none. */
function closing(source: string, from: number, open: string, close: string): number {
  let depth = 0;
  for (let at = from; at < source.length; at++) {
    if (source[at] === open) depth++;
    else if (source[at] === close && source[at - 1] !== '=') depth--;
    if (depth === 0) return at;
  }
  return source.length;
}

/** Each request of a source sent by its literal type, with the answer type it waits on. */
function awaited(source: string): { request: string; answer: string }[] {
  return [...source.matchAll(ASKED)].flatMap((hook) => {
    let at = hook.index + hook[0].length;
    if (source[at] === '<') at = closing(source, at, '<', '>') + 1;
    if (source[at] !== '(') return [];
    const args = source.slice(at + 1, closing(source, at, '(', ')'));
    const request = /^\s*'([^']+)'/.exec(args)?.[1];
    if (request === undefined) return [];
    const answer = /\bresponseType:\s*'([^']+)'/.exec(args)?.[1] ?? `${request}:response`;
    return [{ request, answer }];
  });
}

/** What a host source sends: the types it writes whole, and those it fills in, any word in the gap. */
function sent(source: string): (answer: string) => boolean {
  const whole = new Set([...source.matchAll(/'([\w-]+(?::[\w-]+)+)'/g)].map(([, t]) => t));
  const filled = [...source.matchAll(/`([\w:-]+)\$\{\w+\}([\w:-]*)`/g)].map(
    ([, before, after]) => new RegExp(`^${before}[\\w-]+${after}$`),
  );
  return (answer) => whole.has(answer) || filled.some((type) => type.test(answer));
}

describe('the answer a request of a page waits on', () => {
  it('is one the extension sends', () => {
    const host = sources(HOST).map((path) => sent(readFileSync(path, 'utf8')));
    const requests = sources(PAGES).flatMap((path) =>
      awaited(readFileSync(path, 'utf8')).map((asked) => ({
        ...asked,
        from: relative(PAGES, path).split(sep).join('/'),
      })),
    );
    // A reading that finds no request would pass on nothing.
    expect(requests.length).toBeGreaterThan(100);

    const neverSent = requests
      .filter(({ answer }) => !host.some((sends) => sends(answer)))
      .map(({ from, request, answer }) => `${from}: ${request} waits on ${answer}`);

    expect(neverSent).toEqual([]);
  });

  it('is the type it names, or the request followed by response', () => {
    expect(
      awaited(`
        const read = useBridgeQuery<{ rows: Array<Row> }>('a:list');
        const gone = useBridgeMutation<{ deleted: string[] }>('a:delete', {
          errorType: 'b:error',
          responseType: 'a:delete:result',
        });
        const load = useFrozenMutation<(row: Row) => void>(
          'frozen:load',
        );
        const any = useBridgeMutation<T>(requestType, options);
      `),
    ).toEqual([
      { request: 'a:list', answer: 'a:list:response' },
      { request: 'a:delete', answer: 'a:delete:result' },
      { request: 'frozen:load', answer: 'frozen:load:response' },
    ]);
  });

  it('is told apart from one the extension never sends', () => {
    const sends = sent(`
      this.respond(msg, 'a:delete:result', { deleted });
      this.respond(msg, \`a:\${act}:done\`, { result });
    `);

    expect(sends('a:delete:result')).toBe(true);
    expect(sends('a:keep:done')).toBe(true);
    expect(sends('a:delete:response')).toBe(false);
  });
});
