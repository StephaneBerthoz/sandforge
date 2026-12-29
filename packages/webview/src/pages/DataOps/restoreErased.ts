import { dateTimeFormat, formatStoredDate } from '../../utils/formatters';
import { listWords } from '../../utils/listWords';

/**
 * A restore refused because DataOps erased a person since its backup was
 * kept, in the interface language: from which objects and when, whether that
 * came after the list accepted, that nothing was written, and the box that
 * lets it through, by the label it has in the restore's question. The
 * extension's sentence is English, and names it by its English one.
 * Undefined of any other refusal.
 */
export function restoreErasedWords(
  code: string | null,
  payload: Record<string, unknown>,
  t: (key: string, options?: Record<string, unknown>) => string,
): string | undefined {
  if (code !== 'RESTORE_PREDATES_ERASURE') return undefined;
  const { objects, at } = (payload.erasedSince ?? {}) as { objects?: unknown; at?: unknown };
  if (!Array.isArray(objects) || typeof at !== 'string') return undefined;
  const moment = formatStoredDate(at, (d) =>
    dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(d),
  );
  return [
    t('dataops.refused.restoreErased', {
      objects: listWords(objects.map(String), t),
      at: moment ?? t('common.dateUnknown'),
    }),
    ...(payload.afterList === true ? [t('common.refusal.afterList')] : []),
    t('dataops.refused.restoreAgain', { box: t('dataops.restoreConfirm.erasedSince.accept') }),
  ].join(' ');
}
