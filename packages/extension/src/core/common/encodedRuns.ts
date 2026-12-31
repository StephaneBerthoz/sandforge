/**
 * Where a text writes bytes in letters and digits, in base64: a picture put
 * in a rich text (`data:image/png;base64,…`), an attachment of a raw email, a
 * certificate, the token of a link. Fifteen letters and digits between two of
 * its `/` or `+` are no record id, and a picture with one of them replaced
 * shows nothing any more.
 */

/** A letter, a digit, or a sign base64 writes, a link's own form of it and its escapes among them. */
const OF_BASE64 = /[A-Za-z0-9+/_%-]/;

/** The signs of base64 as a rich text may write them, `+`, `/` and `=` by their code. */
const SIGN_ENTITY = /&#(?:0*(?:43|47|61)|x0*(?:2b|2f|3d));/i;
const ENTITY_BEFORE = new RegExp(`${SIGN_ENTITY.source}$`, 'i');
const ENTITY_AFTER = new RegExp(`^${SIGN_ENTITY.source}`, 'i');
const ENTITY_REACH = 10;

/** What says right before it that base64 follows: a `data:` address, an encoded word of a header. */
const SAID_BEFORE = /(?:;base64,\s*|=\?[\w-]+\?b\?)$/i;
const SAID_REACH = 64;

/** The same in a `data:` address a link holds escaped, `data%3Aimage%2Fpng%3Bbase64%2C…`. */
const SAID_WITHIN = /%3bbase64%2c/i;

/** A line's end, and the margin of the next one. */
const LINE_BEFORE = /\r?\n[ \t]*$/;
const LINE_AFTER = /^\r?\n[ \t]*/;
const LINE_REACH = 16;

/** The fewest characters of a line of base64 that goes on on the next: a certificate has 64, an email 76. */
const FULL_LINE = 60;

/** What fills the last group of four of base64. */
const PADDING_AFTER = /^(?:=|%3d|&#61;){1,2}(?![A-Za-z0-9=])/i;
const PADDED_FROM = 20;

/** What stands between two pieces of a run that are letters and digits alone. */
const BETWEEN_PIECES = /&#\w+;|%[\da-f]{2}|[^A-Za-z0-9]+/i;

/** From how many characters the mix of a piece says something, and how often its neighbours differ in kind. */
const TOLD_FROM = 8;
const MIXED_FROM = 0.4;

/** The fewest characters of such pieces that tell base64 from a path or a code. */
const ENOUGH_MIXED = 24;

/** The lengths of a record id: what is asked about, and what a link may hold two of, says nothing of itself. */
const LENGTHS_OF_AN_ID: ReadonlySet<number> = new Set([15, 18]);

/** Whether a letter or a digit is a digit, a capital or a small letter. */
const kindOf = (code: number): number => (code < 65 ? 0 : code < 97 ? 1 : 2);

/** Whether capitals, small letters and digits take turns in a piece as they do in no word. */
function isMixed(piece: string): boolean {
  if (piece.length < TOLD_FROM || LENGTHS_OF_AN_ID.has(piece.length)) return false;
  let turns = 0;
  for (let at = 1; at < piece.length; at++) {
    if (kindOf(piece.charCodeAt(at)) !== kindOf(piece.charCodeAt(at - 1))) turns++;
  }
  return turns / (piece.length - 1) >= MIXED_FROM;
}

/** Whether a run is base64 by its own characters: what fills its last group, or letters mixed as in no word. */
function readsAsBase64(run: string, isPadded: boolean): boolean {
  if (isPadded && run.length >= PADDED_FROM) return true;
  let mixed = 0;
  for (const piece of run.split(BETWEEN_PIECES)) {
    if (isMixed(piece)) mixed += piece.length;
    if (mixed >= ENOUGH_MIXED) return true;
  }
  return false;
}

/** A run of the characters of base64: where it stands, and from where on it is said or looks to be some. */
interface Run {
  start: number;
  end: number;
  /** Past its end, where what comes before it says so; never, otherwise. */
  saidFrom: number;
  looks: boolean;
}

/**
 * The base64 of one text. A run is read once for all that is asked of it, in
 * the order of the text: a picture holds a thousand pieces.
 */
export class EncodedRuns {
  private last: Run | undefined;

  constructor(private readonly text: string) {}

  /**
   * How letters and digits stand in the text: in base64 it says is some, in
   * what `looks` like base64, or neither.
   */
  around(start: number, end: number): 'said' | 'looks' | undefined {
    if (this.last === undefined || start < this.last.start || end > this.last.end) {
      this.last = this.runAround(start, end);
    }
    if (start >= this.last.saidFrom) return 'said';
    return this.last.looks ? 'looks' : undefined;
  }

  private runAround(at: number, upTo: number): Run {
    const start = this.startOf(at);
    const end = Math.max(this.endOf(start), upTo);
    const run = this.text.slice(start, end);
    const within = SAID_WITHIN.exec(run);
    const isSaid = SAID_BEFORE.test(this.text.slice(Math.max(0, start - SAID_REACH), start));
    const isPadded = PADDING_AFTER.test(this.text.slice(end, end + 2 * ENTITY_REACH));
    return {
      start,
      end,
      saidFrom: isSaid ? start : within ? start + within.index + within[0].length : Infinity,
      looks: readsAsBase64(run, isPadded),
    };
  }

  private isOfBase64(at: number): boolean {
    return at >= 0 && at < this.text.length && OF_BASE64.test(this.text[at]);
  }

  /** Where the run that holds `at` starts, the full lines before it with it. */
  private startOf(at: number): number {
    let start = at;
    for (;;) {
      while (this.isOfBase64(start - 1)) start--;
      const before = this.text.slice(Math.max(0, start - LINE_REACH), start);
      const entity = ENTITY_BEFORE.exec(before);
      if (entity) {
        start -= entity[0].length;
        continue;
      }
      const line = LINE_BEFORE.exec(before);
      if (!line) return start;
      const end = start - line[0].length;
      let from = end;
      while (this.isOfBase64(from - 1)) from--;
      if (end - from < FULL_LINE) return start;
      start = from;
    }
  }

  /** Where the run that starts there ends, the lines a full one goes on with among it. */
  private endOf(start: number): number {
    let line = start;
    let end = start;
    for (;;) {
      while (this.isOfBase64(end)) end++;
      const after = this.text.slice(end, end + LINE_REACH);
      const entity = ENTITY_AFTER.exec(after);
      if (entity) {
        end += entity[0].length;
        continue;
      }
      const next = LINE_AFTER.exec(after);
      if (!next || end - line < FULL_LINE || !this.isOfBase64(end + next[0].length)) return end;
      end += next[0].length;
      line = end;
    }
  }
}
