/**
 * `--accept-unread-classification <Object>[,<Object>]`: the objects a run that
 * anonymizes writes although the source org does not say how it classifies
 * their fields in Setup. By name, never all at once: what goes as read then is
 * the one field an admin took the care to mark.
 */

import { REPLAY_MAX_OBJECTS } from '@sandforge/shared';

import {
  ACCEPT_UNREAD_CLASSIFICATION,
  CLASSIFICATION_UNREAD,
  unreadNotAccepted,
  unreadRefusalOfAct,
} from '../src/core/precheck/unreadClassification.js';
import { notSaidToMasking, type MaskingNotSaid } from '../src/modules/dataops/maskingUnread.js';
import { refuseLineFor } from './commandLine.js';
import { envWords } from './relayWords.js';
import type { RunRefusal } from './runRefused.js';

/** SObject API name: letter-prefixed, alphanumeric and underscore. */
const API_NAME = /^[A-Za-z][A-Za-z0-9_]{0,79}$/;

/** What a line that takes the flag reads of it. Absent unless given. */
export interface AcceptUnreadClassificationArgs {
  acceptUnreadClassification?: string[];
}

/**
 * The objects a line accepts, the flag given once with several names or
 * repeated; a value that is no object's API name is refused, exit 2, before
 * any org is reached.
 */
export function acceptUnreadClassificationOf(
  args: readonly string[],
): AcceptUnreadClassificationArgs {
  const names = args.flatMap((word, at) =>
    word === ACCEPT_UNREAD_CLASSIFICATION ? (args[at + 1] ?? '').split(',') : [],
  );
  const objects = [...new Set(names.map((name) => name.trim()))];
  const wrong = objects.find((name) => !API_NAME.test(name));
  if (wrong !== undefined) {
    refuseLineFor(
      `${ACCEPT_UNREAD_CLASSIFICATION} takes the API names of objects, separated by commas, ` +
        `not "${wrong}".`,
    );
  }
  if (objects.length > REPLAY_MAX_OBJECTS) {
    refuseLineFor(
      `${ACCEPT_UNREAD_CLASSIFICATION} takes ${REPLAY_MAX_OBJECTS} objects at most, the most a ` +
        `replay writes, not ${objects.length}.`,
    );
  }
  return objects.length > 0 ? { acceptUnreadClassification: objects } : {};
}

/**
 * A refusal that names the flag, as its reader accepts the objects: with the
 * flag, or, relayed by an environment, with the key of its file that stands
 * for it.
 */
export function acceptedInTheResource(message: string): string {
  return message.replace(
    /--accept-unread-classification (\w+(?:,\w+)*)/,
    (flag: string, objects: string) =>
      envWords(
        flag,
        `accept: { unreadClassification: [${objects.split(',').join(', ')}] } in the resource`,
      ),
  );
}

/** `config` with the objects the line accepts beside those it accepts itself. */
export function acceptingUnread<T extends AcceptUnreadClassificationArgs>(
  config: T,
  { acceptUnreadClassification = [] }: AcceptUnreadClassificationArgs,
): T {
  if (acceptUnreadClassification.length === 0) return config;
  const accepted = [...(config.acceptUnreadClassification ?? []), ...acceptUnreadClassification];
  return { ...config, acceptUnreadClassification: [...new Set(accepted)] };
}

/**
 * Why a masking of recognized personal fields is refused, or none, for the
 * objects whose classification the org did not give and the line does not
 * accept, and for those a line that names none did not have searched for: in
 * a list, as the refusals of a line are kept.
 *
 * @param plan - The automatic template's plan; none for written rules.
 * @param counted - The records the masking reaches of each object.
 */
export function maskingUnreadRefusals(
  plan: MaskingNotSaid | undefined,
  counted: Parameters<typeof notSaidToMasking>[1],
  { org, acceptUnreadClassification }: AcceptUnreadClassificationArgs & { org: string },
): RunRefusal[] {
  const notSaid = notSaidToMasking(plan, counted);
  const unread = unreadNotAccepted(notSaid.unread, acceptUnreadClassification);
  if (unread.length === 0 && notSaid.search === undefined) return [];
  const message = unreadRefusalOfAct({ act: 'masking', org, ...notSaid, unread });
  return [{ code: CLASSIFICATION_UNREAD, message }];
}

/** What the help of a masking says of the flag. */
export const ACCEPT_UNREAD_OF_A_MASKING_HELP = `  ${ACCEPT_UNREAD_CLASSIFICATION} <Object>[,<Object>...]
                         of a run of the automatic template, mask these objects
                         although the org does not say how it classifies their
                         fields in Setup (Data Classification): a field that
                         classification alone names as personal keeps its value,
                         and the run says so. Without it the run is refused for
                         them (CLASSIFICATION_UNREAD), nothing masked, and a dry
                         run says it: the user needs the permission View Setup
                         and Configuration. A run without --object is refused so
                         too when the org does not say which of its other objects
                         hold a field it classifies, whatever is accepted here:
                         give the permission, or --object. Repeatable
`;

/** What the help of a run that anonymizes says of the flag. */
export const ACCEPT_UNREAD_CLASSIFICATION_HELP = `  ${ACCEPT_UNREAD_CLASSIFICATION} <Object>[,<Object>...]
                         of a run that anonymizes, write these objects
                         although the source org does not say how it
                         classifies their fields in Setup (Data
                         Classification): a field that classification alone
                         names as personal is then written as read, and the
                         run says so. Without it the run is refused for them
                         (CLASSIFICATION_UNREAD), nothing written: the user
                         the source is read as needs the permission View
                         Setup and Configuration. Repeatable
`;
