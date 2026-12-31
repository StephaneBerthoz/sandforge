/**
 * What is read of a value of a record, read once: the same values are looked
 * for in each of its texts, and the names of a company in those of every record
 * tied to it. A contact of seventy fields, fourteen of them texts, had each of
 * its values told a phone, a placeholder or some words fourteen times over.
 *
 * Kept by the value itself, for as long as something holds it.
 */

/** The most names a reader keeps its answer for: past it, it forgets them all and reads on. */
const NAMES_KEPT = 50_000;

/** `read`, asked once for each name: those of the fields of an object, met again in each of its records. */
export function onceOfEachName<T>(read: (name: string) => T): (name: string) => T {
  const kept = new Map<string, { read: T }>();
  return (name) => {
    let held = kept.get(name);
    if (!held) {
      held = { read: read(name) };
      if (kept.size >= NAMES_KEPT) kept.clear();
      kept.set(name, held);
    }
    return held.read;
  };
}

/** `read`, asked once for each value. */
export function onceOfEach<V extends object, T>(read: (value: V) => T): (value: V) => T {
  const kept = new WeakMap<V, { read: T }>();
  return (value) => {
    let held = kept.get(value);
    if (!held) {
      held = { read: read(value) };
      kept.set(value, held);
    }
    return held.read;
  };
}

/**
 * `read`, asked once for each value and each of the two ways a letter is
 * compared: by its accents alone, or folded whole, "ı" as "i"
 * (`lettersFolded.ts`), as a run that anonymizes everything compares it.
 */
export function inBothWays<V extends object, T>(
  read: (value: V, everyLetter: boolean) => T,
): (value: V, everyLetter: boolean) => T {
  const folded = onceOfEach((value: V) => read(value, true));
  const byAccents = onceOfEach((value: V) => read(value, false));
  return (value, everyLetter) => (everyLetter ? folded(value) : byAccents(value));
}
