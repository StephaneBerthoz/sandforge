import type { TFunction } from 'i18next';

/**
 * What a run says of the encrypted fields it left out of the records it wrote:
 * the user the source is read as lacks View Encrypted Data, or, `unread` in
 * the org's words, the org would not say whether it has it.
 */
export function encryptedLeftOutText(
  t: TFunction,
  fields: readonly string[],
  unread: string | undefined,
): string {
  const named = fields.join(', ');
  return unread === undefined
    ? t('runResults.encryptedLeftOut', { fields: named })
    : t('runResults.encryptedLeftOutUnread', { fields: named, reason: unread });
}
