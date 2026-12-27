/**
 * The source's article versions (`Knowledge__kav`), as a sync reads them.
 *
 * Where the org reads versions by their ids or one status alone, a sync that
 * names no status is refused, on its count, before its first write. It is
 * not read a status at a time in its place, as a backup is: the target makes
 * a new draft of every version it is given, those archived in the source and
 * the drafts begun over a published article among them. The person says
 * which, and is told how.
 */
import { isArticleFilterRefusal } from '../../core/common/articleReads.js';

/** What a sync of an object of article versions with no status to read says, with the filter to give. */
export function statusToGiveWords(objectApiName: string): string {
  return (
    `the source reads ${objectApiName} by one status at a time, and the object is filtered on ` +
    "none. For the articles published there, give it the WHERE clause PublishStatus = 'Online' " +
    `on the Sync tab (sandforge sync: --where "${objectApiName}=PublishStatus = 'Online'"), ` +
    'beside its own if it has one (… AND …); the target receives them as drafts'
  );
}

/** A read of the source: the statement, then its answer. */
type Query = (soql: string) => PromiseLike<unknown>;

/** `query`, for the read of an object of the source: refused for want of a status, it says which to give. */
export function articleSource<Q extends Query>(query: Q): Q {
  return (async (soql: string) => {
    try {
      return await query(soql);
    } catch (err: unknown) {
      const object = / FROM (\w+__kav)\b/i.exec(soql)?.[1];
      if (object === undefined || !isArticleFilterRefusal(err)) throw err;
      throw Object.assign(new Error(statusToGiveWords(object), { cause: err }), {
        errorCode: 'MALFORMED_QUERY',
      });
    }
  }) as unknown as Q;
}
