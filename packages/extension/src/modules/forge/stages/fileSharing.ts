/**
 * How a copied Salesforce File is shared on the record it was published on.
 *
 * The target makes that link by itself with the file's version, and gives it
 * its own defaults: who sees the file from the record (`Visibility`), and what
 * they may do with it (`ShareType`). Left so, a file the source kept from the
 * users of a site could be shown to them, and one its record's editors could
 * bring up to date be theirs to read only.
 */

import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { sanitizeSoqlValue } from '../../../core/common/soqlValidator.js';
import type { UpdateResult } from '../ForgeExecutor.js';

/** Who a link shows its file to, by its `Visibility`. */
const SEEN_BY: Record<string, string> = {
  AllUsers: 'everyone who can see the record, the users of a site included',
  InternalUsers: 'internal users only, no user of a site',
  SharedUsers: 'those who can see the feed it was posted to',
};

/** What a link lets them do with the file, by its `ShareType`. */
const MAY_DO: Record<string, string> = {
  V: 'view it',
  C: 'view and edit it',
  I: 'do with it what they may do with the record',
};

/**
 * How the target refuses to change what a link lets do, whatever the record of
 * that object it hangs on: "The sharing type cannot be updated because updates
 * are not currently supported for the linked Entity type." In another language
 * than English it is only asked again of the next file.
 */
const REFUSED_FOR_ITS_KIND = /sharing type cannot be updated/i;

/**
 * What to do of a file shared otherwise than in the source: not said of an
 * access Salesforce changes on no link to a record of that object.
 */
const BY_HAND = 'To change it in the target, open the file there, then Share.';

/** `reason`, closed by one full stop. */
const sentence = (reason: string): string => `${reason.trim().replace(/\.+$/, '')}.`;

/** How a link shares its file. */
export interface FileSharing {
  /** The link's permission: V, C or I. */
  shareType?: string;
  /** Who the link shows the file to. */
  visibility?: string;
}

/** Inputs for {@link shareAsTheSource}. */
export interface ShareAsTheSourceInput {
  /** The document the target made of the file. */
  documentId: string;
  /** The target record it was published on. */
  publishedOn: string;
  /** How the source shares it on that record. */
  source: FileSharing;
  /** Read records of the target. */
  query: (soql: string) => Promise<Record<string, unknown>[]>;
  /** Update links of the target. */
  update: (records: Record<string, unknown>[]) => Promise<UpdateResult[]>;
  /**
   * By the key prefix of a record, why the target refused to change what a
   * link to it lets do: it refuses that of every link to such a record — an
   * account's among them — so it is not asked again of the next file.
   */
  refusedAccess: Map<string, string>;
}

/**
 * Share the file on the record it was published on as the source does there.
 *
 * Who sees it and what they may do go in calls of their own: the target
 * refuses a change of the second on a link to some objects, and one call
 * would lose the first with it.
 *
 * @returns What stays otherwise, in words: nothing when it is as the source has it.
 */
export async function shareAsTheSource(input: ShareAsTheSourceInput): Promise<string[]> {
  const { documentId, publishedOn, source, query, update, refusedAccess } = input;
  if (source.shareType === undefined && source.visibility === undefined) return [];
  let made: Record<string, unknown> | undefined;
  try {
    [made] = await query(
      'SELECT Id, ShareType, Visibility FROM ContentDocumentLink ' +
        `WHERE ContentDocumentId = '${sanitizeSoqlValue(documentId)}' ` +
        `AND LinkedEntityId = '${sanitizeSoqlValue(publishedOn)}'`,
    );
  } catch (err) {
    return [
      'How it is shared on the record it was published on could not be read back, so it may differ ' +
        `from the source: ${sentence(extractErrorMessage(err))} ${BY_HAND}`,
    ];
  }
  if (!made) return [];
  const linkId = made['Id'];
  /** Set `field` of the link, and say why the target did not. */
  const set = async (field: string, value: string): Promise<string | undefined> => {
    try {
      const [result] = await update([{ Id: linkId, [field]: value }]);
      if (result?.success) return undefined;
      return result?.errors.join('; ') || 'The target gave no reason.';
    } catch (err) {
      return extractErrorMessage(err);
    }
  };
  const said: string[] = [];

  const seenBy = made['Visibility'];
  if (
    source.visibility !== undefined &&
    typeof seenBy === 'string' &&
    seenBy !== source.visibility
  ) {
    const why = await set('Visibility', source.visibility);
    if (why !== undefined) {
      said.push(
        `Seen, from the record it was published on, by ${SEEN_BY[seenBy] ?? seenBy}, where the ` +
          `source shows it to ${SEEN_BY[source.visibility] ?? source.visibility}: ` +
          `${sentence(why)} ${BY_HAND}`,
      );
    }
  }

  const mayDo = made['ShareType'];
  if (source.shareType !== undefined && typeof mayDo === 'string' && mayDo !== source.shareType) {
    const kind = publishedOn.slice(0, 3);
    const why = refusedAccess.get(kind) ?? (await set('ShareType', source.shareType));
    if (why !== undefined) {
      const forItsKind = REFUSED_FOR_ITS_KIND.test(why);
      if (forItsKind) refusedAccess.set(kind, why);
      said.push(
        `Those who see it from the record it was published on may ${MAY_DO[mayDo] ?? mayDo}, ` +
          `where the source lets them ${MAY_DO[source.shareType] ?? source.shareType}: ` +
          sentence(why) +
          (forItsKind ? '' : ` ${BY_HAND}`),
      );
    }
  }
  return said;
}
