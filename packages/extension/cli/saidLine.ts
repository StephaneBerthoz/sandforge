/**
 * A line a command prints, whatever the words of an org in it hold.
 *
 * What a trigger throws, a validation message and the refusal of a query come
 * on several lines, with tabs. Printed as they came, every line after the
 * first started in column 0 and read as the command's own, and a CI job took
 * one that starts with `::` for a command of its workflow: a message written
 * in an org told the runner what to do. Every command says its lines through
 * this file, which imports nothing. What `--json` writes on stdout does not
 * go through it: why a record was refused is on one line there too, folded as
 * it is read (`src/core/common/onOneLine.ts`), with its tabs as they came.
 */

/** A character that ends a line, moves the cursor or drives the terminal: a tab, an escape. */
const CONTROL = /[\p{Cc}\u2028\u2029]+/u;

/** `words` on one line: each run of such characters, and the blanks around it, as one space. */
function onOneLine(words: string): string {
  if (!CONTROL.test(words)) return words;
  const pieces = words.split(CONTROL);
  return pieces
    .map((piece, at) => (at === 0 ? piece.trimEnd() : piece.trim()))
    .filter((piece) => piece !== '')
    .join(' ');
}

/**
 * `line` with nothing in it a job reads as a command: GitHub Actions reads
 * `::name::` at the start of a line, past its indent, and both its older form
 * `##[name]` and `##vso[name]` of Azure Pipelines anywhere in it.
 */
function noCommand(line: string): string {
  return line.replace(/^(\s*)::/, '$1> ::').replace(/##(?=(?:vso)?\[)/g, '## ');
}

/** A line a command says, on one line, the blank lines it puts before it kept. */
export function saidLine(line: string): string {
  const blank = /^\n*/.exec(line)?.[0] ?? '';
  return `${blank}${noCommand(onOneLine(line.slice(blank.length)))}`;
}

/**
 * A text the command wrote on several lines itself, such as the faults of a
 * file: its lines kept, each said as {@link saidLine} says one.
 */
export function saidLines(text: string): string {
  return text.split('\n').map(saidLine).join('\n');
}

/** Where such a list starts its next thing: a line that starts with `- `. */
const NEXT_ITEM = /\n(?=- )/;

/**
 * Words that end on a list the command wrote, each thing on a line that starts
 * with `- `, such as the fields a load needs a value for: those lines kept,
 * any other line break, which an org's words may hold, one space.
 */
export function saidList(text: string): string {
  return text.split(NEXT_ITEM).map(saidLine).join('\n');
}

/** Where a run refused for several reasons starts the next: `refusedLine`, one per line. */
const NEXT_REFUSAL = /\n(?=refused \([A-Z][A-Z0-9_]*\): )/;

/**
 * What a command ends on, thrown out of its `main`: the error's words on one
 * line, each refusal of a run refused for several on its own.
 *
 * @param how.stack - The frames of its stack follow, a line each, as a fault's do.
 */
export function saidThrown(err: unknown, how: { stack?: boolean } = {}): string {
  const message = err instanceof Error ? err.message : String(err);
  const words = message.split(NEXT_REFUSAL).map(saidLine).join('\n');
  const stack = how.stack && err instanceof Error ? err.stack : undefined;
  if (stack === undefined) return words;
  const at = stack.indexOf(message);
  if (at < 0) return saidLines(stack);
  return `${stack.slice(0, at)}${words}${saidLines(stack.slice(at + message.length))}`;
}
