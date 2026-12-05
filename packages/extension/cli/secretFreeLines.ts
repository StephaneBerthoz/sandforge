/**
 * What a runner lets out of what a script says on stderr, as it says it
 * (`scriptRunner.ts`): the MCP client's log, a CI job's log, the lines
 * `run_status` shows. A piece of the pipe may end inside a secret, and the
 * part of it the next piece holds would be let out unread: what is let out
 * is a whole line, a whole redraw of a line a carriage return ends, or the
 * last line once the script has ended, each without its secrets
 * (`withoutSecrets`) and through the relay of the command, when one is given.
 *
 * A line that never ends is held up to {@link MOST_HELD} characters, then let
 * out but for its last {@link KEPT_AT_A_CUT}, never cut inside a secret: a
 * progress a script redraws without a carriage return does not grow what is
 * held without end.
 */

import { secretSpans, withoutSecrets } from '../src/core/common/withoutSecrets.js';
import type { LineRelay, RelayLine } from './relayedLines.js';

/** The most of a line with no end yet that is held before part of it is let out. */
export const MOST_HELD = 64 * 1024;

/**
 * What is held back of such a line where part of it is let out: longer than
 * any secret `withoutSecrets` replaces — a header's JWT runs to a few
 * thousand characters —, so that one begun before the cut is held whole.
 */
export const KEPT_AT_A_CUT = 8 * 1024;

/**
 * A line end, or a carriage return that redraws the line: one followed by
 * anything but a line feed. One the text ends on waits for what follows it.
 */
const SEGMENT_END = /\n|\r(?=[^\n])/;

/**
 * Relay what a script says to `out` as {@link secretFreeLines} says, each
 * line or redraw through `relay` once its secrets are replaced.
 */
export function secretFreeLines(out: (text: string) => void, relay?: RelayLine): LineRelay {
  let held = '';
  const pass = (text: string, end: string): void => {
    const freed = withoutSecrets(text);
    const said = relay === undefined ? freed : relay(freed);
    if (said !== undefined) out(`${said}${end}`);
  };
  return {
    write(text) {
      held += text;
      for (let found = SEGMENT_END.exec(held); found !== null; found = SEGMENT_END.exec(held)) {
        pass(held.slice(0, found.index), found[0]);
        held = held.slice(found.index + 1);
      }
      if (held.length <= MOST_HELD) return;
      const spans = secretSpans(held);
      const straddling = (at: number) => spans.find(([start, end]) => start < at && at < end);
      let cut = held.length - KEPT_AT_A_CUT;
      for (let inside = straddling(cut); inside !== undefined; inside = straddling(cut)) {
        cut = inside[0];
      }
      if (cut === 0) return;
      pass(held.slice(0, cut), '');
      held = held.slice(cut);
    },
    end() {
      if (held !== '') pass(held, '');
      held = '';
    },
  };
}
