/**
 * The last names a run wrote that someone of the run also has, and in place
 * of whose: what tells a verification a last name left in a text from one the
 * run wrote there.
 *
 * A source anonymized before holds last names drawn from the ones a run
 * writes. "Mme Hale et M. Roy", where Mr Roy is now Mr Hale and Mrs Hale is
 * now Mrs Lane, reads "Mme Lane et M. Hale": the text held "Hale" before and
 * holds it still, and no one's name is left. The words alone do not say which
 * of the two stands there, so such a text is for someone to read.
 *
 * Held for the time of a verification, never written, said nor logged.
 */

/** The last names given, each with the names they were given for, by the keys of `PeopleOfTheRun`. */
export class LastNamesGiven {
  private readonly over = new Map<string, Set<string>>();

  /**
   * Note the last name a run wrote on someone.
   *
   * @param names - What they were called: their two names together, and each alone.
   * @param given - The key of the last name written over theirs.
   */
  note(names: Iterable<string>, given: string): void {
    const over = this.over.get(given) ?? new Set<string>();
    for (const name of names) if (name !== given) over.add(name);
    this.over.set(given, over);
  }

  /** Whether a last name was given to someone called by one of the names gone from a text. */
  isGivenFor(last: string, gone: Iterable<string>): boolean {
    const over = this.over.get(last);
    if (!over) return false;
    for (const name of gone) if (over.has(name)) return true;
    return false;
  }
}
