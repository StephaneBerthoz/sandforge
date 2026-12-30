/**
 * Why a price that uses the standard one goes in at its own amount: the words
 * the results of every module that writes prices and the notes of a Sync share
 * (`result-notes.ts`, `sync-notes.ts`). In a file of its own, a page that says
 * the notes of a Sync alone loads none of the other results' words.
 */

import { wording } from './wordings.js';

/** The last words are the org's: asked after every other sentence, as it takes in whatever follows. */
export const STANDARD_PRICES_UNREAD = wording(
  'runResults.prices.standardUnread',
  'The standard prices the target holds could not be read, so a price that uses one ' +
    '(UseStandardPrice) goes at its own amount, which the target refuses where its standard ' +
    'price has another. {{why}}',
);
