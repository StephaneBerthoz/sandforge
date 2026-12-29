/**
 * What a request sent a second time is refused with — a second click, a page
 * that sent its message again —, so that what it writes is not written twice.
 * One module for every handler: a Sync, a backup and a restore said
 * "Duplicate operation:" and the internal id of the request, in English on
 * every page.
 */

/** The code beside the refusal, by which the page says it in its language. */
export const SENT_TWICE = 'SENT_TWICE';

/** The refusal of a Sync, a backup or a restore: no id in it. */
export const SENT_TWICE_MESSAGE =
  'The same request was sent twice, and the second was refused so that nothing is done twice: it ' +
  "wrote nothing. Monitor's Live Operations shows where the first one is; once it has ended, you " +
  'can run it again.';

/**
 * What a Forge run is refused with when it was sent twice. It wrote nothing.
 * Apart from the others: the same run is refused for a minute after it wrote.
 */
export const FORGE_SENT_TWICE_MESSAGE =
  'The same run was sent again while it was still under way, or within a minute of writing its ' +
  'records. It was refused so that they are not written twice: this one wrote nothing.';

/** The refusal as a handler's error, its code with it: `sendHandlerError` sends both. */
export class SentTwiceError extends Error {
  readonly code = SENT_TWICE;

  constructor() {
    super(SENT_TWICE_MESSAGE);
    this.name = 'SentTwiceError';
  }
}
