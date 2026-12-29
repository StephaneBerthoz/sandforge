import i18n from 'i18next';
import { emptyingRefusalWords } from '@sandforge/shared';
import { refusalSentences, type Translate } from '../../../utils/refusalSentences';
import { checkpointRefusalWords } from '../../../utils/runCheckpoint';
import { alsoRefusedWords, dataOpsRefusedWords } from '../dataOpsRefusal';

/** What a refused checkpoint's own sentence ends on: its code is one the emptying's refusals have too. */
const NO_RECORD_READ = 'No record was read.';

/**
 * Why an emptying, its simulation or its undo is refused, in the interface
 * language: by its sentence; by the code of the checkpoint it was to take
 * first; or as any act of the page is. Undefined of one it does not know.
 */
export function emptyRefusedWords(
  refusal: { code?: unknown; message?: unknown },
  t: Translate,
): string | undefined {
  const said = typeof refusal.message === 'string' ? refusal.message : '';
  const words = emptyingRefusalWords(said);
  if (words) return refusalSentences(words, t);
  if (typeof refusal.code === 'string' && said.endsWith(NO_RECORD_READ)) {
    return [
      t('dataopsEmpty.refused.checkpoint', { reason: checkpointRefusalWords(refusal.code, t) }),
      t('dataopsEmpty.refused.nothingDeleted'),
    ].join(' ');
  }
  return dataOpsRefusedWords(refusal, t);
}

/**
 * An error of the emptying in the interface language, with every reason it
 * was refused for. Undefined of one it does not know, which the page says as
 * any other of its errors.
 */
export function emptyErrorWords(
  code: string | null,
  payload: Record<string, unknown>,
): string | undefined {
  if (!i18n.isInitialized) return undefined;
  const own = emptyRefusedWords({ code, message: payload.message }, (key, options) =>
    i18n.t(key, options),
  );
  return own === undefined ? undefined : [own, ...alsoRefusedWords(payload)].join(' ');
}
