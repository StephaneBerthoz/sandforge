/**
 * The texts a masking writes back without the personal data they held, over
 * records someone may have changed since they were read.
 *
 * Every masking method but one writes a value of its own over whatever the
 * field holds: that is what is asked, of a value typed a moment before too.
 * `redact` alone writes the text it read, less what it found in it. Written
 * over a text someone has reworked since, in the seconds a page of 2,000
 * records takes, it took their work back.
 *
 * So an update that holds such a text is held to the read the text comes from
 * (`updateUnlessChanged`): the org refuses a record changed since, alone, and
 * it is read again and masked again from what it holds now. An update that
 * holds none goes as it always did.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { monotonicNow } from '../../core/common/monotonic.js';
import { OrgClock, ORG_SECOND_MS, secondOf } from '../../core/common/orgClock.js';
import { whatTheWriteLeft } from '../../core/common/thrownWrite.js';
import { mayHoldWhatWasSent } from '../../core/common/changedSinceSent.js';
import type { HeldUpdate } from '../../core/connection/updateWithoutPost.js';
import {
  CHANGED_EACH_TIME,
  CHANGED_SINCE_REFUSAL,
  readFrom,
  updateUnlessChanged,
  type RecordsRead,
  type WriteCondition,
} from '../../core/common/updateUnlessChanged.js';
import type { UpdateAnswer } from './maskedContactPoints.js';
import { isFilledValue } from './personalDataFields.js';

type Row = Record<string, unknown>;

/** The rule of one field, as far as this needs it. */
interface FieldRule {
  fieldApiName: string;
  method: string;
}

/** A record as it stands, and as the run masks it now. */
export interface MaskedAgain {
  held: Row;
  masked: Row;
  rules: readonly FieldRule[];
}

/** What {@link MaskedTexts} is given of a run, for one object. */
export interface MaskedTextsOf {
  /** The rules of the object. */
  rules: readonly FieldRule[];
  /** The clock of the org, asked once for a run. */
  clock: OrgClock;
  /**
   * Reads records again by their ids, `LastModifiedDate` beside what is
   * masked, and masks them; undefined when the run is stopped, or may not
   * send that and the update after it.
   */
  again: (ids: readonly string[]) => Promise<MaskedAgain[] | undefined>;
  /**
   * Told of the texts the org took in a call of their own, by record: a record
   * whose other values it refused is read again with them, by this very run.
   */
  tookTexts?: (rows: readonly Row[]) => void;
}

/** The clock of the org of `conn`, asked once at most, and only while the run may still ask. */
export function clockUnless(
  spent: () => boolean,
  conn: { soap: { getServerTimestamp(): Promise<{ timestamp: string }> } },
): OrgClock {
  return new OrgClock({
    serverTime: async () => {
      if (spent()) throw new Error('The run may send no request more.');
      return (await conn.soap.getServerTimestamp()).timestamp;
    },
  });
}

/** Why a record is left with its text, when the run stopped before it was masked again. */
const STOPPED_BEFORE =
  'It was changed after it was read, and the run stopped before it was masked again.';

export class MaskedTexts {
  /** The fields whose text goes back without what it held of people. */
  private readonly texts: ReadonlySet<string>;
  /** When the read of the rows about to be written began, by this machine's measure of time. */
  private read: number | undefined;
  /** The records whose texts were written in a call of their own, and whose other values the org did not take since. */
  private readonly textsAlone = new Set<string>();

  constructor(private readonly deps: MaskedTextsOf) {
    this.texts = new Set(
      deps.rules.filter(({ method }) => method === 'redact').map((rule) => rule.fieldApiName),
    );
  }

  /** What an update of `rows` held to `condition` is held for: its texts alone, every other value the run's own. */
  held(condition: WriteCondition | undefined, rows: readonly Row[]): HeldUpdate | undefined {
    return (
      condition && {
        condition,
        fields: this.texts,
        written: (ids) => {
          for (const id of ids) this.textsAlone.add(id);
          this.deps.tookTexts?.(
            rows.filter(({ Id }) => ids.includes(String(Id))).map((row) => this.textsOf(row)),
          );
        },
      }
    );
  }

  /** The Id of a row, and the texts it holds. */
  private textsOf(row: Row): Row {
    return Object.fromEntries(
      Object.entries(row).filter(([field]) => field === 'Id' || this.texts.has(field)),
    );
  }

  /**
   * Whether the record holds its texts as the run writes them, and its other
   * values as they were: the org took the first in a call of their own, then
   * refused the rest, or never answered.
   */
  holdsTextsAlone(id: unknown): boolean {
    return this.textsAlone.has(String(id));
  }

  /** A read of rows begins: those written from now on are its. */
  reading(): void {
    this.read = monotonicNow();
  }

  /**
   * Send one update of `rows`, held to their read when it holds a text the run
   * redacted, and give the org's answer of each, in their order. A row masked
   * again holds, once this returns, what was last sent of it.
   *
   * @param sending - Sends one update, held to the condition it is given.
   * @throws What a call threw that may have written, or that answered none of the rows.
   */
  async send(
    rows: Row[],
    sending: (rows: Row[], condition?: WriteCondition) => Promise<UpdateAnswer[]>,
  ): Promise<UpdateAnswer[]> {
    const call = async (some: Row[], condition?: WriteCondition): Promise<UpdateAnswer[]> => {
      const answers = await sending(some, condition);
      answers.forEach(({ success, errors }, at) => {
        // Taken, or it may have been: the texts are no longer known to be there alone.
        if (success || mayHoldWhatWasSent(errors)) this.textsAlone.delete(String(some[at]?.Id));
      });
      return answers;
    };
    if (!rows.some((row) => Object.keys(row).some((field) => this.texts.has(field)))) {
      return call(rows);
    }
    const since = await this.since();
    const outcomes = await updateUnlessChanged<Row, UpdateAnswer, never>({
      rows,
      clock: this.deps.clock,
      ...(since === undefined
        ? {}
        : {
            read: { began: monotonicNow(), of: new Map(), since } satisfies RecordsRead<Row, never>,
          }),
      readAgain: (changed) => readFrom(() => this.maskAgain(changed)),
      send: (some, condition) => call([...some], condition),
    });
    const threw = [...outcomes.values()].flatMap((one) => ('failed' in one ? [one.failed] : []));
    const answered = [...outcomes.values()].some((one) => 'answer' in one);
    if (threw.length > 0 && (!answered || whatTheWriteLeft(threw[0]) === 'may-have-written')) {
      throw threw[0];
    }
    return rows.map((row): UpdateAnswer => {
      const outcome = outcomes.get(row);
      if (outcome !== undefined && 'answer' in outcome) return outcome.answer;
      const message =
        outcome === undefined || 'theirs' in outcome
          ? STOPPED_BEFORE
          : 'changing' in outcome
            ? CHANGED_EACH_TIME
            : extractErrorMessage('failed' in outcome ? outcome.failed : outcome.unread);
      const { statusCode } = CHANGED_SINCE_REFUSAL;
      return { success: false, id: String(row.Id), errors: [{ statusCode, message }] };
    });
  }

  /** The date an update of the rows read last is held to; undefined when nothing tells when they were. */
  private async since(): Promise<number | undefined> {
    const at = this.read === undefined ? undefined : await this.deps.clock.at(this.read);
    return at === undefined ? undefined : secondOf(at) - ORG_SECOND_MS;
  }

  /** Read `rows` again, and make of each what the run writes over what it holds now. */
  private async maskAgain(rows: readonly Row[]): Promise<Map<Row, { at: number }>> {
    const again = await this.deps.again(rows.map((row) => String(row.Id)));
    if (again === undefined) throw new Error(STOPPED_BEFORE);
    const byId = new Map(again.map((one) => [String(one.held.Id), one]));
    const dates = new Map<Row, { at: number }>();
    for (const row of rows) {
      const one = byId.get(String(row.Id));
      // Deleted since: the org says so of its update.
      if (!one) continue;
      this.rewrite(row, one);
      dates.set(row, { at: Date.parse(String(one.held.LastModifiedDate)) });
    }
    return dates;
  }

  /**
   * Set `row` to what the run writes over `one`: its texts, from what they say
   * now, and a value for a field filled in since. The other values stay as
   * they were to be sent, a number the org asked for in another layout among
   * them.
   */
  private rewrite(row: Row, { held, masked, rules }: MaskedAgain): void {
    for (const { fieldApiName: field } of rules) {
      const filled = isFilledValue(held[field]);
      if (this.texts.has(field)) {
        if (filled ? field in row || masked[field] !== held[field] : field in row) {
          row[field] = filled ? masked[field] : held[field];
        }
      } else if (filled && !(field in row)) row[field] = masked[field];
    }
  }
}
