/**
 * What a run that anonymizes leaves as the source holds it, since a write
 * finds the target's records by it: said before the first write, at its end,
 * under `--json`, in the panel and by its verification. A field that is
 * personal is named by the rules that name every other
 * (`SyncObjectAnonymization.matchedAsRead`, `keysAsRead`). A text no rule names
 * is personal by what it holds: it is read as the others are, and named with
 * the records whose value the run would have replaced something in, were it no
 * key — an opportunity's name a configuration matches on, an External ID made
 * of someone's name.
 *
 * Names of objects and fields, and counts: no value.
 */

import type { SyncAnonymizationReport, SyncRunVerification } from '@sandforge/shared';

/** Fields by object, by API name. */
export type FieldsByObject = Readonly<Record<string, readonly string[]>>;

/** What a run leaves as read whatever it holds, told before its first write. */
export interface KeysToLeave {
  /** The fields the write of each object finds its record by. */
  matched: FieldsByObject;
  /** The texts earlier runs of the configuration did, and this one does not. */
  matchedBefore: FieldsByObject;
  /** The personal fields the target holds unique that the run writes. */
  unique: FieldsByObject;
}

/** Each field under its object's name: `Opportunity.Name`. */
export function namedFields(fields: FieldsByObject): string[] {
  return Object.entries(fields).flatMap(([object, names]) =>
    names.map((name) => `${object}.${name}`),
  );
}

/**
 * Every field a run left as read that is personal, or that holds personal
 * data, by object, each once: what it matched on, the keys of the target, and
 * the texts earlier runs matched on.
 *
 * @param report - The run's report, as its summary or its history entry keeps it.
 * @returns Nothing when it left none.
 */
export function leftAsReadOf(
  report:
    | Pick<SyncAnonymizationReport, 'matchedAsRead' | 'keysAsRead'>
    | Readonly<Record<string, unknown>>
    | undefined,
): Record<string, string[]> | undefined {
  const left = new Map<string, Set<string>>();
  for (const kept of [report?.matchedAsRead, report?.keysAsRead]) {
    if (kept === null || typeof kept !== 'object') continue;
    for (const [object, names] of Object.entries(kept as Record<string, unknown>)) {
      const named = left.get(object) ?? new Set<string>();
      for (const name of [names].flat()) if (typeof name === 'string') named.add(name);
      if (named.size > 0) left.set(object, named);
    }
  }
  return left.size > 0
    ? Object.fromEntries([...left].map(([object, names]) => [object, [...names].sort()]))
    : undefined;
}

/**
 * What a run that anonymizes says before its first write of the fields it
 * leaves as read: they are not read yet, and may hold a name or not. A field
 * that is personal by its name is said as it is at the end.
 */
export function keysToLeaveLines({ matched, matchedBefore, unique }: KeysToLeave): string[] {
  const line = (fields: FieldsByObject, why: string): string[] => {
    const names = namedFields(fields);
    return names.length === 0
      ? []
      : [
          `written as read, whatever ${names.length === 1 ? 'it holds' : 'they hold'} of a person: ` +
            `${names.join(', ')}: ${why}`,
        ];
  };
  return [
    ...line(matched, "the write finds the target's records by it"),
    ...line(matchedBefore, 'an earlier run of this configuration matched on it'),
    ...keysAsReadLines({ keysAsRead: unique }),
  ];
}

/**
 * What a run says at its end, and a simulation, of what it left as read: one
 * line per object of the fields that are personal, one per text that holds
 * personal data, with why it is left.
 */
export function keysAsReadLines(
  report: Pick<SyncAnonymizationReport, 'matchedAsRead' | 'matchedBefore' | 'heldInKeys'> & {
    keysAsRead?: FieldsByObject;
  },
): string[] {
  const lines: string[] = [];
  const say = (
    kept: Readonly<Record<string, string | readonly string[]>> | undefined,
    personal: (one: boolean) => string,
    holding: (object: string, name: string) => string,
  ): void => {
    for (const [object, names] of Object.entries(kept ?? {})) {
      const held = report.heldInKeys?.[object] ?? {};
      const fields = [names].flat();
      const byRule = fields.filter((name) => held[name] === undefined);
      if (byRule.length > 0) {
        lines.push(
          `${byRule.map((name) => `${object}.${name}`).join(', ')}: personal, written as read: ` +
            personal(byRule.length === 1),
        );
      }
      for (const name of fields) {
        const records = held[name];
        if (records === undefined) continue;
        lines.push(
          `${object}.${name}: holds personal data on ${records} record(s), written as read: ` +
            holding(object, name),
        );
      }
    }
  };
  say(
    report.matchedAsRead,
    (one) => `the write matches the target's records on ${one ? 'it' : 'them'}`,
    () => "the write matches the target's records on it",
  );
  say(
    report.keysAsRead,
    (one) =>
      `the target holds ${one ? 'it' : 'them'} unique, ${one ? 'a key' : 'keys'} a write may ` +
      'match on',
    (object, name) =>
      report.matchedBefore?.[object]?.includes(name) === true
        ? 'an earlier run of this configuration matched on it; a new configuration that matches ' +
          'on another field replaces it'
        : 'an External ID of the target, or a field it holds unique, a key a write may match on',
  );
  return lines;
}

/**
 * A verification that says what the run left as read: its verdict counts the
 * records and compares their fields with the source, and a name copied as the
 * source holds it compares the same.
 *
 * @param left - What the run left, from its report or its file; none, the
 *   verification itself.
 */
export function withLeftAsRead(
  verification: SyncRunVerification,
  left: FieldsByObject | undefined,
): SyncRunVerification {
  if (!left || namedFields(left).length === 0) return verification;
  return {
    ...verification,
    leftAsRead: Object.fromEntries(
      Object.entries(left).map(([object, names]) => [object, [...names]]),
    ),
  };
}

/** The line of a verification that names what the run left as read; none when it left none. */
export function leftAsReadLines(verification: Pick<SyncRunVerification, 'leftAsRead'>): string[] {
  const names = namedFields(verification.leftAsRead ?? {});
  return names.length === 0
    ? []
    : [
        `left as read: ${names.length} field(s) that are personal or hold personal data, as the ` +
          `source holds them, since a write finds records by them: ${names.join(', ')}`,
      ];
}
