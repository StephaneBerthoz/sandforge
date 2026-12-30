/**
 * The objects of a run that anonymizes whose classification in Setup the org
 * it reads refused to give.
 *
 * What the detector names by itself is anonymized all the same. What an admin
 * alone classified as personal, a `Dossier__c` or a `Badge__c`, cannot be told
 * from any other field: said in a line among others, the run wrote it as the
 * source holds it and ended a success. It is refused before its first write,
 * and goes through once the objects are accepted by name.
 */

/** An object whose classification was asked for, and what the org answered instead. */
export interface UnreadClassification {
  objectApiName: string;
  message: string;
}

/** The objects of a read of the classification the org refused, in the order they were asked. */
export function unreadClassificationsOf(
  read: { objects: ReadonlyMap<string, { refused?: string }> } | undefined,
): UnreadClassification[] {
  return [...(read?.objects ?? [])].flatMap(([objectApiName, { refused }]) =>
    refused === undefined ? [] : [{ objectApiName, message: refused }],
  );
}

/** The code a run is refused with. */
export const CLASSIFICATION_UNREAD = 'CLASSIFICATION_UNREAD';

/** The flag that accepts such objects, by name. */
export const ACCEPT_UNREAD_CLASSIFICATION = '--accept-unread-classification';

/** The permission `FieldDefinition` answers with, when an org refuses it for want of access. */
const ACCESS = 'View Setup and Configuration';

/**
 * Of `unread`, the objects `accepted` does not name, whatever the case of a
 * name: an org's own API names are typed by hand.
 */
export function unreadNotAccepted(
  unread: readonly UnreadClassification[],
  accepted: readonly string[] = [],
): UnreadClassification[] {
  const names = new Set(accepted.map((name) => name.trim().toLowerCase()));
  return unread.filter(({ objectApiName }) => !names.has(objectApiName.toLowerCase()));
}

/** The objects by what the org answered for them, each answer once: `Contact, Case (…); Lead (…)`. */
export function unreadWithReasons(unread: readonly UnreadClassification[]): string {
  const byAnswer = new Map<string, string[]>();
  for (const { objectApiName, message } of unread) {
    const answer = message.replace(/\s+/g, ' ').trim();
    byAnswer.set(answer, [...(byAnswer.get(answer) ?? []), objectApiName]);
  }
  return [...byAnswer]
    .map(([answer, objects]) => `${objects.join(', ')}${answer === '' ? '' : ` (${answer})`}`)
    .join('; ');
}

/** The flag that accepts these objects, as it is typed. */
export function acceptUnreadFlag(unread: readonly UnreadClassification[]): string {
  return `${ACCEPT_UNREAD_CLASSIFICATION} ${unread.map((o) => o.objectApiName).join(',')}`;
}

/**
 * Why a run that anonymizes is refused for these objects: the org's answer,
 * what the run would write as read, the access to give, and what lets it
 * through.
 *
 * @param unread - The objects no one accepted: one at least.
 * @param accepting - What accepts them where the run is asked, as it goes on
 *   from "or accept that it is": the flag, or the panel's box.
 */
export function classificationUnreadRefusal(
  unread: readonly UnreadClassification[],
  accepting: string = acceptUnreadFlag(unread),
): string {
  const them = unread.length === 1 ? unread[0].objectApiName : 'them';
  return (
    'The source org did not say how it classifies in Setup the fields of ' +
    `${unreadWithReasons(unread)}. This run anonymizes, and a field that classification alone ` +
    'names as personal would be written as the source holds it. Give the user the source is ' +
    `read as the permission ${ACCESS}, then run again; or leave ${them} out; or accept that such ` +
    `a field is written as read: ${accepting}.`
  );
}

/**
 * What a run that goes on without the classification of some objects, accepted
 * by name, says of them: the org's answer, what goes as read, the access that
 * changes it.
 */
export function unreadGoesAsReadWords(unread: readonly UnreadClassification[]): string {
  return (
    `classification not read for ${unreadWithReasons(unread)}: a field the source org alone ` +
    'classifies as personal in Setup is written as the source holds it. Give the user the ' +
    `source is read as the permission ${ACCESS} to have it anonymized`
  );
}
