/**
 * Whether git leaves a folder out of a repository, read from the files that
 * say so: the `.gitignore` of each folder from the repository's root down to
 * it, its own included, and the repository's `.git/info/exclude`. A pattern a
 * person's own git configuration holds is not read: the folder is then said
 * to be committed when it is not, never the other way round.
 */

import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** One line of such a file. */
interface IgnoreRule {
  /** What the path is matched by, from the folder of the file. */
  matches: RegExp;
  /** `!`: puts back what a line before it left out. */
  puts: boolean;
  /** `/` at its end: folders alone. */
  foldersOnly: boolean;
}

/** The rules of the file at `path`, in its order; none when it is not there. */
function rulesOf(path: string): IgnoreRule[] {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return [];
  }
  return text.split(/\r?\n/).flatMap((line) => {
    // The spaces at the end are no part of it, but one a backslash keeps.
    let pattern = line.replace(/(?<!\\)\s+$/, '');
    if (pattern === '' || pattern.startsWith('#')) return [];
    const puts = pattern.startsWith('!');
    if (puts) pattern = pattern.slice(1);
    const foldersOnly = pattern.endsWith('/');
    if (foldersOnly) pattern = pattern.slice(0, -1);
    if (pattern === '') return [];
    // With a slash before its end, it is read from the file's folder; without
    // one, it names a file or a folder at any depth under it.
    const anchored = pattern.includes('/');
    const source = regexOf(pattern.replace(/^\//, ''));
    try {
      return [
        { matches: new RegExp(`^${anchored ? '' : '(?:.*/)?'}${source}$`), puts, foldersOnly },
      ];
    } catch {
      // A class git reads and a regular expression does not: matches nothing.
      return [];
    }
  });
}

/** A pattern of such a file as a regular expression reads it. */
function regexOf(pattern: string): string {
  let source = '';
  for (let at = 0; at < pattern.length; at++) {
    const rest = pattern.slice(at);
    const char = pattern[at];
    if (rest.startsWith('**/') && (at === 0 || pattern[at - 1] === '/')) {
      source += '(?:.*/)?';
      at += 2;
    } else if (rest === '**' && (at === 0 || pattern[at - 1] === '/')) {
      source += '.+';
      at += 1;
    } else if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else if (char === '[' && rest.indexOf(']', 2) > 0) {
      const end = at + rest.indexOf(']', 2);
      const held = pattern.slice(at + 1, end).replace(/^!/, '^');
      source += `[${held.replace(/[\\\]]/g, '\\$&')}]`;
      at = end;
    } else {
      if (char === '\\' && at + 1 < pattern.length) at += 1;
      source += pattern[at].replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
    }
  }
  return source;
}

/**
 * Whether git leaves out of the repository at `root` everything a step writes
 * in `folder`, a folder of it that may not be there yet. The last line that
 * matches a path decides, a file nearer to it after one farther up; a folder
 * left out leaves out what it holds, whatever a line under it puts back.
 */
export function leftOutByGit(root: string, folder: string): boolean {
  const parts = relative(root, folder).split(sep);
  if (parts[0] === '..' || parts[0] === '') return false;
  const files = [{ depth: 0, rules: rulesOf(join(root, '.git', 'info', 'exclude')) }];
  // The folders from the root down to it, then any file written in it.
  for (let depth = 0; depth <= parts.length; depth++) {
    files.push({ depth, rules: rulesOf(join(root, ...parts.slice(0, depth), '.gitignore')) });
    const path = [...parts.slice(0, depth), parts[depth] ?? 'kept'];
    const isFolder = depth < parts.length;
    const last = files
      .flatMap((file) => file.rules.map((rule) => ({ ...rule, depth: file.depth })))
      .filter(
        (rule) =>
          (isFolder || !rule.foldersOnly) && rule.matches.test(path.slice(rule.depth).join('/')),
      )
      .at(-1);
    if (last && !last.puts) return true;
  }
  return false;
}
