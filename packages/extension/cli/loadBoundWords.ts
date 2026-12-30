/**
 * What a load, or a replay of a checkpoint, refused for the records it would
 * create says (`MAX_RECORDS`). The loader compares two numbers and knows
 * neither where its bound comes from nor what was counted before: a bound
 * typed too low was answered that the dataset or the target had changed, when
 * nothing had. A change is named only where a count taken before is known —
 * a replay's own dry run, the plan of an environment — and was lower.
 */

/** The records such a refusal gives, or undefined when it words them otherwise. */
function recordsOf(message: string): { records: number; bound: number } | undefined {
  const said = /insert (\d+) record\(s\), more than the (\d+)/.exec(message);
  return said ? { records: Number(said[1]), bound: Number(said[2]) } : undefined;
}

/** What a refusal for a count says, and the count before it that was lower, when one is known. */
export interface PastItsBound {
  records: number;
  bound: number;
  /** What was counted before, less than it finds now: something changed since. */
  countedBefore?: number;
}

/**
 * The numbers of a refusal for its count.
 *
 * @param message - The loader's words (`loadRecordsRefusal`).
 * @param countedBefore - What a dry run or a plan counted before it, when one is known.
 */
export function pastItsBoundOf(message: string, countedBefore?: number): PastItsBound | undefined {
  const said = recordsOf(message);
  if (!said) return undefined;
  const grew = countedBefore !== undefined && countedBefore < said.records;
  return { ...said, ...(grew ? { countedBefore } : {}) };
}

/**
 * A load's refusal for its count, as the reader of the plan it was held to
 * takes it: an environment's apply gives the load its plan's count, and
 * offers no bound to raise. The loader's own words otherwise.
 */
export function loadPastItsBound(message: string, countedBefore?: number): string {
  const past = pastItsBoundOf(message, countedBefore);
  if (past?.countedBefore === undefined) return message;
  return (
    `This load would insert ${past.records} record(s), more than the ${past.countedBefore} its ` +
    'plan counted: nothing was written. The dataset or the target changed since. Plan again.'
  );
}

/**
 * A replay's refusal for its count, in a replay's words; undefined when the
 * loader's give no count.
 *
 * @param target - The other org, as the line names it.
 * @param count - A number as the replay's lines write it.
 */
export function replayPastItsBound(
  message: string,
  target: string,
  count: (records: number) => string,
  countedBefore?: number,
): string | undefined {
  const past = pastItsBoundOf(message, countedBefore);
  if (!past) return undefined;
  const would = `This replay would create ${count(past.records)} record(s), more than the `;
  return past.countedBefore === undefined
    ? `${would}${count(past.bound)} it may: nothing was written. Its dry run counts them per ` +
        'object: to create them all, give a bound that holds them (--max-records).'
    : `${would}${count(past.countedBefore)} its dry run counted: nothing was written. The ` +
        `checkpoint's records or ${target} changed since: run its dry run again, and replay with ` +
        'the count it gives (--max-records).';
}
