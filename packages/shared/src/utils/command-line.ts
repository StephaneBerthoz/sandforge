/**
 * The lines a page hands over to be typed in a terminal: the commands an
 * agent's tests are created and run with, and the `sandforge` command that
 * runs again what the panel ran.
 *
 * A panel's line names the command as the npm package runs it, `npx
 * sandforge <tool>`: the command line's own `commandOf` prints the script of
 * a checkout, which only the package's build rewrites, and the editor that
 * ran the panel has neither. A line that would write starts with `--dry-run`:
 * what is pasted says what it would do, and writes nothing until the flag is
 * taken off.
 */

/**
 * An org as a command line names it: its `sf` alias, or the username it stands
 * for, as `sf --target-org` takes either — `ci+dev@example.com` included. The
 * session, the cleanup and DataOps held to letters, digits, `_`, `.` and `-`,
 * and refused a username the MCP server and the emptying took. The word
 * reaches `sf`'s line, through `cmd.exe` on Windows: no space, no character a
 * shell acts on, and no `-` first, which `sf` would read as a flag. The panel
 * reads it too: a line it copies names only an org the command line takes.
 */
export const SF_ALIAS_RE = /^[A-Za-z0-9_][A-Za-z0-9_.@+-]{0,254}$/;

/**
 * A command's words as one line to copy: a word with anything but letters,
 * digits and `_./:@=+,-` double-quoted, its quotes and backslashes escaped,
 * which the shells of Windows, macOS and Linux read back whole.
 */
export function commandLineOf(argv: readonly string[]): string {
  return argv
    .map((word) =>
      /^[A-Za-z0-9_./:@=+,-]+$/.test(word) ? word : `"${word.replace(/(["\\])/g, '\\$1')}"`,
    )
    .join(' ');
}

/**
 * The line that runs `command` of the `sandforge` package as a dry run:
 * `npx sandforge <command…> --dry-run <words…>`.
 *
 * @param command - The tool and its step, as `['dataops', 'anonymize']`.
 * @param words - The flags and their values, the org's alias first.
 */
export function sandforgeDryRunLine(command: readonly string[], words: readonly string[]): string {
  return commandLineOf(['npx', 'sandforge', ...command, '--dry-run', ...words]);
}

/**
 * The name of a file a panel offers to write, from a name a person gave:
 * lower-case words, accents folded, 60 characters at most, then `suffix`;
 * `fallback` when the name has no letter or digit left.
 */
export function fileNameOf(name: string, suffix: string, fallback: string): string {
  const words = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    // Every run is one dash by now: a dash at either end is a single one.
    .replace(/^-/, '')
    .replace(/-$/, '')
    .slice(0, 60)
    .replace(/-$/, '');
  return `${words || fallback}${suffix}`;
}

/**
 * The name a resource of `sandforge.yaml` takes, from a name a person gave:
 * lower-case letters, digits and dashes, a letter first, 63 characters at
 * most, as the file's names are.
 */
export function envResourceNameOf(name: string, fallback: string): string {
  const words = fileNameOf(name, '', fallback);
  return (/^[a-z]/.test(words) ? words : `${fallback}-${words}`).slice(0, 63).replace(/-$/, '');
}
