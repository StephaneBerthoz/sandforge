/**
 * What a command lets out of the lines it relays of a script it runs, one
 * whole line at a time: a line rewritten, or held back.
 *
 * `sandforge env` relays every line its steps' scripts say on stderr into the
 * log of a CI job, which others read: an apply relayed the dry run's preview
 * of a masking, the Ids of the contacts it would mask in it, where its note
 * and its attestation hold none. Each record Id is relayed as a count.
 */

/** What a relay lets out of one line, without its line end: the line, rewritten, or nothing. */
export type RelayLine = (line: string) => string | undefined;

/** Text relayed a piece at a time, let out a whole line at a time. */
export interface LineRelay {
  /** A piece of what the script said: whole characters, a line cut anywhere. */
  write(text: string): void;
  /** The script ended: the last line, said without a line end, is let out too. */
  end(): void;
}

/**
 * Relay text to `out` one whole line at a time, each through `relay`: a
 * piece cut inside a record Id is held until its line is whole, so that the
 * Id is read whole.
 */
export function lineRelay(out: (text: string) => void, relay: RelayLine): LineRelay {
  let pending = '';
  const pass = (line: string, end: string): void => {
    const said = relay(line);
    if (said !== undefined) out(`${said}${end}`);
  };
  return {
    write(text) {
      pending += text;
      for (let at = pending.indexOf('\n'); at >= 0; at = pending.indexOf('\n')) {
        pass(pending.slice(0, at), '\n');
        pending = pending.slice(at + 1);
      }
    },
    end() {
      if (pending !== '') pass(pending, '');
      pending = '';
    },
  };
}

/** Each relay in turn, the first to hold a line back holding it back. */
export function bothRelays(first: RelayLine, then: RelayLine): RelayLine {
  return (line) => {
    const said = first(line);
    return said === undefined ? undefined : then(said);
  };
}

/**
 * A word that may be a record Id: fifteen or eighteen letters and digits —
 * a key prefix of three, then twelve, then the three of the 18-character
 * form —, nothing of a name next to it (an underscore, a letter, a digit).
 */
const ID_SHAPED = /(?<![A-Za-z0-9_])[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?(?![A-Za-z0-9_])/g;

/** Where a record Id was, until the Ids next to each other are counted. */
const HELD = '';

/** A run of record Ids next to each other, a comma, a semicolon or a space between them. */
const HELD_RUN = new RegExp(`${HELD}(?:[,; \\t]+${HELD})*`, 'g');

/**
 * Whether a word of that shape is a record Id: one with a digit in it. The
 * name of an object or a field of fifteen or eighteen letters
 * (`OtherPostalCode`, `HasOptedOutOfEmail`) has none, and a custom one has
 * an underscore. An Organization Id (`00D`) names the org, as this command's
 * own lines, its answer and its state do: it is let out.
 */
function isRecordId(word: string): boolean {
  return /\d/.test(word) && !word.startsWith('00D');
}

/**
 * A line with each record Id in it relayed as a count: `[1 record Id]`, and
 * Ids next to each other as one, `[5 record Ids]`. A line with none is let
 * out as it came.
 */
export function withoutRecordIds(line: string): string {
  let held = false;
  const marked = line.replace(ID_SHAPED, (word) => {
    if (!isRecordId(word)) return word;
    held = true;
    return HELD;
  });
  if (!held) return line;
  return marked.replace(HELD_RUN, (run) => {
    const count = run.split(HELD).length - 1;
    return count === 1 ? '[1 record Id]' : `[${count} record Ids]`;
  });
}
