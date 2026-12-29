import type { CheckpointRefusalReason } from '@sandforge/shared';
import { dateTimeFormat, formatStoredDate } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';
import type { RunKind } from './RewindResult';

/** What each reason says, of a rewind and of its undo, as the boxes that lift it do. */
const REASON_KEYS: Readonly<
  Record<RunKind, Partial<Record<CheckpointRefusalReason['code'], string>>>
> = {
  rewind: {
    maskedSince: 'checkpoint.changedSince.rewindMasked',
    maskedAfterPreview: 'checkpoint.changedSince.maskedAfterPreview',
    erasedSince: 'checkpoint.preview.erasedSince.line',
  },
  undo: {
    maskedSince: 'checkpoint.undo.maskedSince',
    maskedOutside: 'checkpoint.undo.maskedOutside',
    erasedSince: 'checkpoint.undo.erasedSince',
  },
};

/** The reasons a refusal came with, when each is one this page words; undefined otherwise. */
function reasonsOf(payload: Record<string, unknown> | null): CheckpointRefusalReason[] | undefined {
  const reasons = payload?.reasons;
  return Array.isArray(reasons) && reasons.length > 0
    ? (reasons as CheckpointRefusalReason[])
    : undefined;
}

/**
 * A rewind or its undo refused for what DataOps masked or erased since, in
 * the interface's language: what it was and when, whether it came after the
 * list that was accepted, that nothing was written, and where the new list
 * is. The extension's own sentence is English, and says the way out of a
 * command line. Undefined of any other refusal, shown as it came.
 *
 * What else refused it goes beside, as the extension says it (`alsoRefused`).
 */
export function sinceRefusalWords(
  kind: RunKind,
  payload: Record<string, unknown> | null,
  t: (key: string, options?: Record<string, unknown>) => string,
): string | undefined {
  const reasons = reasonsOf(payload);
  if (payload?.code !== 'REWIND_PREDATES_ERASURE' || reasons === undefined) return undefined;
  const said: string[] = [];
  // What the list accepted did not say comes last, said to be so once.
  for (const { code, names, at } of [
    ...reasons.filter((reason) => reason.afterList !== true),
    ...reasons.filter((reason) => reason.afterList === true),
  ]) {
    const key = REASON_KEYS[kind][code];
    if (key === undefined) return undefined;
    const listed = listWords(names, t);
    said.push(t(key, { fields: listed, objects: listed, at: momentWords(at, t) }));
  }
  if (reasons.some((reason) => reason.afterList === true)) {
    said.push(t('common.refusal.afterList'));
  }
  said.push(
    t(
      kind === 'rewind'
        ? 'checkpoint.changedSince.rewindAgain'
        : 'checkpoint.changedSince.undoAgain',
    ),
  );
  const also = Array.isArray(payload.alsoRefused)
    ? (payload.alsoRefused as Array<{ message?: unknown }>)
    : [];
  for (const { message } of also) if (typeof message === 'string') said.push(message);
  return said.join(' ');
}

function momentWords(at: string, t: (key: string) => string): string {
  return (
    formatStoredDate(at, (d) =>
      dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(d),
    ) ?? t('common.dateUnknown')
  );
}
