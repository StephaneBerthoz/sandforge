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

/** Names one flag takes on a command line: an argument of 128 KB, some 1,600 of the longest, is refused by Linux. */
const NAMES_PER_FLAG = 1_000;

/** The words of a command line that accept `objects`, the flag repeated past the names one takes. */
export function acceptUnreadWords(objects: readonly string[]): string[] {
  const words: string[] = [];
  for (let at = 0; at < objects.length; at += NAMES_PER_FLAG) {
    words.push(ACCEPT_UNREAD_CLASSIFICATION, objects.slice(at, at + NAMES_PER_FLAG).join(','));
  }
  return words;
}

/** What a refusal says of one run, where the run is no write into an org of what another holds. */
interface UnreadRefusalWords {
  /** The org asked, as the message opens on it: `The source org`. */
  org: string;
  /** What the run does of the personal fields: `This run anonymizes`. */
  what: string;
  /** What becomes of a field that classification alone names: `written as the source holds it`. */
  becomes: string;
  /** Whom to give the access to: `the user the source is read as`. */
  user: string;
  /** Whether the objects can be left out of the run. */
  leaves: boolean;
  /** What is accepted of such a field: `written as read`. */
  accepted: string;
}

/** The words of a run that writes into one org what another holds. */
const OF_A_RUN: UnreadRefusalWords = {
  org: 'The source org',
  what: 'This run anonymizes',
  becomes: 'written as the source holds it',
  user: 'the user the source is read as',
  leaves: true,
  accepted: 'written as read',
};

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
  return refusalIn(OF_A_RUN, unread, accepting);
}

/** {@link classificationUnreadRefusal} in the words of one run. */
function refusalIn(
  { org, what, becomes, user, leaves, accepted }: UnreadRefusalWords,
  unread: readonly UnreadClassification[],
  accepting: string,
): string {
  const them = unread.length === 1 ? unread[0].objectApiName : 'them';
  return (
    `${org} did not say how it classifies in Setup the fields of ${unreadWithReasons(unread)}. ` +
    `${what}, and a field that classification alone names as personal would be ${becomes}. ` +
    `Give ${user} the permission ${ACCESS}, then run again; ` +
    (leaves ? `or leave ${them} out; ` : '') +
    `or accept that such a field is ${accepted}: ${accepting}.`
  );
}

/**
 * What an act that is no run from one org into another asks, or is refused
 * for, before it goes on without the classification of some objects.
 */
export interface UnreadClassificationQuestion {
  /** What it does: the class of a record, a replay, a masking or an erasure in place. */
  act: 'apexClass' | 'replay' | 'masking' | 'erasure';
  /** The org asked, as the user knows it. */
  org: string;
  /** The objects, and what the org answered for each. */
  unread: readonly UnreadClassification[];
}

/** The words of each act, and what it says it did not do. */
const OF_AN_ACT: Readonly<
  Record<
    UnreadClassificationQuestion['act'],
    (org: string) => Omit<UnreadRefusalWords, 'user'> & { nothing: string }
  >
> = {
  apexClass: (org) => ({
    org,
    what: 'The class is anonymized',
    becomes: 'written in it as the org holds it',
    leaves: false,
    accepted: 'written as read',
    nothing: 'No class was written.',
  }),
  replay: (org) => ({
    org: `The checkpoint keeps no classification of these objects, and ${org}`,
    what: 'This replay masks',
    becomes: 'written as the checkpoint holds it',
    leaves: true,
    accepted: 'written as the checkpoint holds it',
    nothing: 'Nothing was written.',
  }),
  masking: (org) => ({
    org,
    what: 'This masking writes over personal fields',
    becomes: 'left as the org holds it',
    leaves: false,
    accepted: 'left as it is',
    nothing: 'Nothing was masked.',
  }),
  erasure: (org) => ({
    org,
    what: 'This erasure writes over personal fields',
    becomes: 'left as the org holds it',
    leaves: false,
    accepted: 'left as it is',
    nothing: 'Nothing was erased.',
  }),
};

/** {@link classificationUnreadRefusal} of an act that is no run from one org into another. */
export function unreadRefusalOfAct(
  { act, org, unread }: UnreadClassificationQuestion,
  accepting: string = acceptUnreadFlag(unread),
): string {
  const { nothing, ...words } = OF_AN_ACT[act](org);
  const user = `the user SandForge connects to ${org} as`;
  return `${refusalIn({ ...words, user }, unread, accepting)} ${nothing}`;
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
