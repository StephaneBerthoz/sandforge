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

/** What an org answered, on one line. */
const onOneLine = (message: string): string => message.replace(/\s+/g, ' ').trim();

/** The objects by what the org answered for them, each answer once: `Contact, Case (…); Lead (…)`. */
export function unreadWithReasons(unread: readonly UnreadClassification[]): string {
  const byAnswer = new Map<string, string[]>();
  for (const { objectApiName, message } of unread) {
    const answer = onOneLine(message);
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
  /** Of an act that looks for its objects, what becomes of the records of one it did not find. */
  left?: string;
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
  return refusalIn(OF_A_RUN, { unread }, accepting);
}

/** What an org did not say of its classification: of the fields of some objects, of which others hold one, or both. */
type NotSaid = Pick<UnreadClassificationQuestion, 'unread' | 'search'>;

/** The way through a refusal: the objects accepted by name, or, of those not searched for, the one to mask named. */
function wayThrough({ unread, search }: NotSaid): string {
  if (search === undefined) return acceptUnreadFlag(unread);
  return `--object <Object>${unread.length > 0 ? ` ${ACCEPT_UNREAD_CLASSIFICATION} <Object>` : ''}`;
}

/** {@link classificationUnreadRefusal} in the words of one run. */
function refusalIn(
  { org, what, becomes, left, user, leaves, accepted }: UnreadRefusalWords,
  notSaid: NotSaid,
  accepting: string | undefined,
): string {
  const { unread, search } = notSaid;
  const them = unread.length === 1 ? unread[0].objectApiName : 'them';
  const fields = unread.length > 0;
  const missing = [
    ...(fields ? [`how it classifies in Setup the fields of ${unreadWithReasons(unread)}`] : []),
    ...(search !== undefined
      ? [
          `which of its other objects hold a field its admin alone classified as personal in Setup (${onOneLine(search)})`,
        ]
      : []),
  ];
  // What was not searched for is let through by no name: the object to mask is given instead.
  const ways = [
    ...(search !== undefined && (!fields || accepting === undefined)
      ? ['name the object to mask, one a run']
      : []),
    ...(fields ? [`accept that such a field is ${accepted}`] : []),
  ];
  return (
    `${org} did not say ${missing.join(', nor ')}. ${what}, and ` +
    (fields
      ? `a field that classification alone names as personal would be ${becomes}`
      : `the records of such an object would be ${left}`) +
    `. Give ${user} the permission ${ACCESS}, then run again; ` +
    (leaves ? `or leave ${them} out; ` : '') +
    `or ${ways.join(', and ')}: ${accepting ?? wayThrough(notSaid)}.`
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
  /**
   * Of a masking that names no object, what the org answered in place of the
   * others it classifies a field of: one its admin alone classified is left
   * whole, its name said nowhere. Absent when they were searched for.
   */
  search?: string;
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
    left: 'left as the org holds them',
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

/**
 * {@link classificationUnreadRefusal} of an act that is no run from one org
 * into another.
 *
 * @param accepting - What lets it through where it is asked, when it is no flag.
 */
export function unreadRefusalOfAct(
  { act, org, ...notSaid }: UnreadClassificationQuestion,
  accepting?: string,
): string {
  const { nothing, ...words } = OF_AN_ACT[act](org);
  const user = `the user SandForge connects to ${org} as`;
  return `${refusalIn({ ...words, user }, notSaid, accepting)} ${nothing}`;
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
