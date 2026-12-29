/**
 * What a resume of the automatic masking leaves as it is: the fields personal
 * in the org since the run it carries on began. A resume masks with the rules
 * that run began with, which name none of them. It was said before the resume
 * alone: its end said that no value was left, and its attestation that
 * everything recognized as personal was replaced, with those fields in clear.
 *
 * Its end says them, and they are kept with the values the run wrote over —
 * its snapshot, or its set of slices —, where the verification that attests
 * the masking reads them.
 */

/** What a resume leaves that a run would mask today, or why it could not be told. */
export interface RecognizedSince {
  /** The fields, each `Object.Field`; absent when there are none. */
  recognizedSince?: string[];
  recognizedSinceUnread?: string;
}

/** The same, as it is kept and attested: why it is not known is the org's words, and stays out. */
export interface RecognizedSinceKept {
  recognizedSince?: string[];
  recognizedSinceUnread?: true;
}

/**
 * Keep with a run what its last resume left. One that could not be told adds
 * to what the resumes before it left, and takes nothing off.
 */
export function keepRecognizedSince(kept: RecognizedSinceKept, since: RecognizedSince): void {
  const known = since.recognizedSince ?? [];
  const unread = since.recognizedSinceUnread !== undefined;
  const fields = unread ? [...new Set([...(kept.recognizedSince ?? []), ...known])] : known;
  delete kept.recognizedSince;
  delete kept.recognizedSinceUnread;
  if (fields.length > 0) kept.recognizedSince = [...fields];
  if (unread) kept.recognizedSinceUnread = true;
}

/** What is kept of it, and nothing else of what holds it. */
export function recognizedSinceKept(of: RecognizedSinceKept): RecognizedSinceKept {
  return {
    ...(of.recognizedSince?.length ? { recognizedSince: [...of.recognizedSince] } : {}),
    ...(of.recognizedSinceUnread ? { recognizedSinceUnread: true } : {}),
  };
}

/**
 * What the end of a resume says it left. Empty when it left none, and begun
 * with a space.
 *
 * @param apply - How the run that masks them too is asked for, by whoever reads it.
 */
export function recognizedSinceSentence(since: RecognizedSince | undefined, apply: string): string {
  const fields = since?.recognizedSince ?? [];
  const unread = since?.recognizedSinceUnread;
  return (
    (fields.length > 0
      ? ` Not masked, as a resume keeps to the rules its run began with: ${fields.join(', ')}, ` +
        `personal in the org since. ${apply[0]!.toUpperCase()}${apply.slice(1)} masks them, on ` +
        'every record.'
      : '') +
    (unread !== undefined
      ? ` Whether the org has ${fields.length > 0 ? 'other' : 'any'} personal fields since that ` +
        `run began is not known (${unread}): a resume leaves them as they are.`
      : '')
  );
}

/** What a verification and its attestation say of it, a sentence each; none when it left none. */
export function recognizedSinceWords(kept: RecognizedSinceKept): string[] {
  const fields = kept.recognizedSince ?? [];
  return [
    ...(fields.length > 0
      ? [
          `${fields.join(', ')}: personal in the org since the run began, and not masked. The ` +
            'run was resumed with the rules it began with, and these fields keep their values',
        ]
      : []),
    ...(kept.recognizedSinceUnread
      ? [
          `whether the org had ${fields.length > 0 ? 'other' : 'any'} personal fields since the ` +
            'run began is not known. The run was resumed with the rules it began with, and any ' +
            'such field keeps its values',
        ]
      : []),
  ];
}
