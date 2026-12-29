/**
 * Where a masking run says the values it wrote over are kept, for its
 * verification to read: its snapshot, its set of slices, or, of a resume, the
 * snapshot of the run it carries on.
 *
 * Only the run knows. A resume takes no snapshot, and the one of the run it
 * carries on is there only when that run was asked to keep the values: the
 * page named it from that run's id all the same, and offered, after the resume
 * of a run that kept none, a verification that could only be refused.
 */

/** What a masking run holds of the values it wrote over, once it ended. */
export interface HeldValues {
  /** The snapshot it took itself. */
  own?: string;
  /** Its set of slices. */
  setId?: string;
  /** The snapshot it held its rows to: its own, or the one of the run it carries on. */
  heldTo?: string;
}

/** The backup or the set a verification of the run reads; null of a run that kept no value. */
export function valuesKeptIn({ own, setId, heldTo }: HeldValues): string | null {
  return setId ?? own ?? heldTo ?? null;
}

/**
 * What the audit trail keeps of it, beside the run: a masking that kept no
 * value is said so wherever it is read again, where nothing can verify it.
 */
export function keptNoValuesDetail(keptIn: string | null): { keptNoValues?: true } {
  return keptIn === null ? { keptNoValues: true } : {};
}
