/**
 * What stops an act that anonymizes before it reads or writes a record, while
 * the org does not say how it classifies the fields of some of its objects:
 * the class of a record, a replay, a masking or an erasure in place.
 */

import {
  acceptUnreadFlag,
  CLASSIFICATION_UNREAD,
  unreadNotAccepted,
  unreadRefusalOfAct,
  type UnreadClassificationQuestion,
} from '../../core/precheck/unreadClassification.js';
import { GUARD_REFUSAL, type InfraServices } from './HandlerTypes.js';

/** Why an act stopped: refused for want of anyone's word, or said no to. */
export interface UnreadClassificationStop {
  code: typeof CLASSIFICATION_UNREAD | typeof GUARD_REFUSAL.declined;
  message: string;
  /** The objects it stopped for, none of them accepted. */
  unread: string[];
}

/**
 * The stop of an act none of whose records was read or written yet; undefined
 * when it goes on: every object said, accepted by name, or accepted in the
 * window, which asks on the objects named.
 *
 * @param question - The act, its org, and the objects the org did not say it of.
 * @param accepted - The objects the request accepts by name.
 * @param window - What asks, where someone is there to answer.
 * @param accepting - What accepts them where nobody is asked: the flag unless given.
 */
export async function unreadClassificationStop(
  question: UnreadClassificationQuestion,
  accepted: readonly string[] | undefined,
  window: Pick<InfraServices, 'confirmUnreadClassification'> | undefined,
  accepting?: (unread: UnreadClassificationQuestion['unread']) => string,
): Promise<UnreadClassificationStop | undefined> {
  const unread = unreadNotAccepted(question.unread, accepted);
  if (unread.length === 0) return undefined;
  const asked = { ...question, unread };
  const names = unread.map((object) => object.objectApiName);
  if (window?.confirmUnreadClassification === undefined) {
    return {
      code: CLASSIFICATION_UNREAD,
      message: unreadRefusalOfAct(asked, (accepting ?? acceptUnreadFlag)(unread)),
      unread: names,
    };
  }
  return (await window.confirmUnreadClassification(asked))
    ? undefined
    : {
        code: GUARD_REFUSAL.declined,
        message: 'Operation cancelled by user (confirmation declined).',
        unread: names,
      };
}
