/**
 * Taking back the Knowledge articles a run wrote: how a removal deletes the
 * records of an article version object (`Knowledge__kav`), which a seed's
 * scenario writes and a Forge clone may copy.
 *
 * Salesforce deletes no article version through the API. On a Developer
 * Edition with Lightning Knowledge turned on, `DELETE /sobjects/Knowledge__kav/<id>`
 * answered `INSUFFICIENT_ACCESS_OR_READONLY: insufficient access rights on
 * object id` for a draft as for an online version, the version's describe
 * says `deletable: false`, and the profile of the user had every Knowledge
 * permission (P2, wave 44). What deletes is the article, `Knowledge__ka`, by
 * the `KnowledgeArticleId` of its version: it takes every version with it to
 * the recycle bin, under the article's id, even while it is online, and the
 * versions are then read nowhere, not even through `queryAll` (P2, P3). A
 * removal went by the version, as for any record: its describe made it ask
 * the user about records it said could not be deleted, then leave them all.
 *
 * Never by setting a version back to draft first, as the design had it: that
 * archives the version the run wrote and makes a new draft, under an id the
 * run never wrote, which a removal would then leave in the org (P2).
 *
 * So a removal, for an article version object, reads whether the user may
 * delete its articles, deletes each version by deleting its article, and
 * never sends a version by a Bulk API job, which has no such way. Since the
 * article takes every version with it, an article holding a version the run
 * did not write — a draft someone began on it, or a version published since,
 * the run's then archived — is kept, unless the removal takes what changed
 * since the run too: that version would go with it.
 */

import { isArticleVersionObject } from '../../core/common/articleReads.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { everyRowOf } from '../../core/removal/everyRowOf.js';
import { idLists } from '../dataops/RecordRemoval.js';
import type { BulkDeleteAnswer, RemovalOrg } from '../forge/ForgeRunRemoval.js';

/** The article object of an article version object: `Knowledge__ka` for `Knowledge__kav`. */
export function articleObjectOf(versionObject: string): string {
  return versionObject.replace(/v$/i, '');
}

/** Why an article is kept for a version the run did not write, as its object's result says it. */
export const OTHER_VERSIONS_KEPT =
  'Kept: its article holds a version the run did not write — a draft begun on it, or a version ' +
  'published since — which deleting the article would delete with it. A removal that deletes ' +
  'what changed since the run deletes it too.';

/** Why a cleanup leaves article versions, whose deletes the org would refuse one by one. */
export const ARTICLES_NOT_CLEANED =
  'Salesforce deletes an article version only with its article, which a cleanup does not. ' +
  'Delete what the run that wrote it created (--remove), or delete the article in Knowledge.';

/** What a removal is told of a version no longer in the org: gone with its article. */
const VERSION_GONE = {
  statusCode: 'ENTITY_IS_DELETED',
  message: 'The version is no longer in the org: it was deleted with its article.',
};

/** The filter that reads archived versions, which no other read shows: see {@link versionsOf}. */
const ARCHIVED = " AND IsLatestVersion = false AND PublishStatus = 'Archived'";

/** The filters that read the latest version of an article, one status each. */
const BY_STATUS: readonly string[] = ['Online', 'Draft', 'Archived'].map(
  (status) => ` AND PublishStatus = '${status}'`,
);

/**
 * The filters a read of `objectApiName` that names no record's id is sent
 * with, a statement each, its answers put together: a status of an article
 * version object's, which some orgs read by nothing else (`MALFORMED_QUERY …
 * you must filter using the following syntax: Id = [single ID], Id IN [list
 * of ID's] or PublishStatus = [status]`), and none for any other object.
 */
export function articleStatusFilters(objectApiName: string): readonly string[] {
  return isArticleVersionObject(objectApiName) ? BY_STATUS : [''];
}

/** Why a version is never sent by a Bulk API job. */
const NOT_BY_JOB = 'An article version is deleted through its article, over REST.';

/** A record's answer the org did not give, as a delete over REST words a refusal. */
type WriteRow = { success: false; errors: Array<{ statusCode?: string; message: string }> };

/** What a version is answered when the org gave its article no answer. */
const NO_ANSWER: WriteRow = { success: false, errors: [{ message: 'The org gave no reason.' }] };

/** The key a record is known by: its id's first fifteen characters. */
function keyOf(id: string): string {
  return id.slice(0, 15);
}

/** How {@link withArticleRemoval} goes. */
export interface ArticleRemovalOptions {
  /**
   * Whether the removal takes what changed since the run too: an article
   * holding a version the run did not write is then deleted, that version
   * with it.
   */
  includeChanged: boolean;
}

/**
 * The org a removal works on, its article versions deleted through their
 * articles: see the module's comment. Every other object goes to `org` as
 * it came.
 */
export function withArticleRemoval(org: RemovalOrg, options: ArticleRemovalOptions): RemovalOrg {
  const bulkDestroy = org.bulkDestroy?.bind(org);
  return {
    query: (...asked) => org.query(...asked),
    queryDeleted: (soql) => org.queryDeleted(soql),
    update: (objectApiName, records, condition) => org.update(objectApiName, records, condition),
    serverTime: () => org.serverTime(),
    userId: () => org.userId(),
    describeGlobal: () => org.describeGlobal(),
    describe: (objectApiName) =>
      isArticleVersionObject(objectApiName)
        ? describedAsItsArticle(org, objectApiName)
        : org.describe(objectApiName),
    destroy: (objectApiName, ids) =>
      isArticleVersionObject(objectApiName)
        ? destroyThroughArticles(org, objectApiName, ids, options)
        : org.destroy(objectApiName, ids),
    ...(bulkDestroy
      ? {
          bulkDestroy: (
            objectApiName: string,
            ids: readonly string[],
            signal?: AbortSignal,
          ): Promise<BulkDeleteAnswer> =>
            isArticleVersionObject(objectApiName)
              ? Promise.resolve({ kind: 'untouched', reason: NOT_BY_JOB, requests: 0 })
              : bulkDestroy(objectApiName, ids, signal),
        }
      : {}),
  };
}

/**
 * The version object's describe, saying of its records whether the user may
 * delete their articles: what deleting one of them asks. A describe of the
 * article that cannot be read says nothing of it, and the deletes answer.
 */
async function describedAsItsArticle(org: RemovalOrg, versionObject: string): Promise<unknown> {
  const described = await org.describe(versionObject);
  if (typeof described !== 'object' || described === null) return described;
  let deletable: unknown;
  try {
    deletable = ((await org.describe(articleObjectOf(versionObject))) as { deletable?: unknown })
      ?.deletable;
  } catch {
    deletable = undefined;
  }
  const own: Record<string, unknown> = { ...(described as Record<string, unknown>) };
  delete own.deletable;
  return typeof deletable === 'boolean' ? { ...own, deletable } : own;
}

/**
 * Of an article version object, the versions `ids` names and the article of
 * each, then every version of those articles: the latest, and the archived
 * ones, which only a read on `IsLatestVersion = false` gives (P2: a read by
 * the article and `PublishStatus = 'Archived'` gave none). The org takes
 * that filter only with a filter on `Id` or `KnowledgeArticleId` (P2) and on
 * `PublishStatus = 'Archived'`: without the second, `MALFORMED_QUERY`, every
 * version of the removal refused before any article was deleted (G-F2). By
 * the article, each status is read on its own: a scratch org refused the read
 * that names none, and its articles all stayed published.
 */
async function versionsOf(
  org: RemovalOrg,
  versionObject: string,
  ids: readonly string[],
): Promise<{ articleOf: Map<string, string>; versions: Map<string, Set<string>> }> {
  const object = assertSoqlIdentifier(versionObject);
  const articleOf = new Map<string, string>();
  const versions = new Map<string, Set<string>>();
  const keep = (records: readonly unknown[], named?: Map<string, string>): void => {
    for (const record of records) {
      const row = record as { Id?: unknown; KnowledgeArticleId?: unknown } | null;
      if (typeof row?.Id !== 'string' || typeof row.KnowledgeArticleId !== 'string') continue;
      named?.set(keyOf(row.Id), row.KnowledgeArticleId);
      const article = keyOf(row.KnowledgeArticleId);
      const held = versions.get(article) ?? new Set<string>();
      held.add(keyOf(row.Id));
      versions.set(article, held);
    }
  };
  // A version archived since the run is read by its id on `IsLatestVersion = false` alone.
  for (const latest of ['', ARCHIVED]) {
    for (const list of idLists(ids)) {
      const answer = await org.query(
        `SELECT Id, KnowledgeArticleId FROM ${object} WHERE Id IN (${list})${latest}`,
      );
      keep(answer.records, articleOf);
    }
  }
  const articles = [...new Set(articleOf.values())];
  for (const status of [...BY_STATUS, ARCHIVED]) {
    for (const list of idLists(articles)) {
      // All of them: one left unread goes with its article, unsaid.
      const found = await everyRowOf(
        (soql) => org.query(soql),
        `SELECT Id, KnowledgeArticleId FROM ${object} WHERE KnowledgeArticleId IN (${list})${status}`,
      );
      keep(found);
    }
  }
  return { articleOf, versions };
}

/**
 * The keys of the articles a removal sending the versions `ids` names keeps,
 * for a version of theirs none of `ids` names: see the module's comment.
 */
function articlesKeptOf(
  { articleOf, versions }: Awaited<ReturnType<typeof versionsOf>>,
  ids: readonly string[],
  options: ArticleRemovalOptions,
): Set<string> {
  if (options.includeChanged) return new Set();
  const sent = new Set(ids.map(keyOf));
  /** Whether the article holds a version none of `ids` names. */
  const holdsOthers = (article: string): boolean =>
    [...(versions.get(article) ?? [])].some((version) => !sent.has(version));
  return new Set([...articleOf.values()].map(keyOf).filter(holdsOthers));
}

/**
 * Of the versions `ids` names, the keys of those a removal sending them would
 * keep for their article, read and nothing deleted: what a preview says of
 * them. A read the org refuses throws, as it refuses every version of the
 * call in a removal.
 */
export async function versionsKeptOf(
  org: RemovalOrg,
  versionObject: string,
  ids: readonly string[],
  options: ArticleRemovalOptions,
): Promise<Set<string>> {
  const read = await versionsOf(org, versionObject, ids);
  const kept = articlesKeptOf(read, ids, options);
  return new Set(
    ids.map(keyOf).filter((id) => {
      const article = read.articleOf.get(id);
      return article !== undefined && kept.has(keyOf(article));
    }),
  );
}

/**
 * Delete the versions `ids` names by deleting their articles, and answer each
 * version as a delete over REST answers a record: deleted with its article,
 * already gone, or refused — in the org's words, or kept for a version the
 * run did not write. A read that fails throws, and every version of the call
 * is refused with why, as a call the org refuses whole.
 */
async function destroyThroughArticles(
  org: RemovalOrg,
  versionObject: string,
  ids: readonly string[],
  options: ArticleRemovalOptions,
): Promise<unknown[]> {
  const read = await versionsOf(org, versionObject, ids);
  const { articleOf } = read;
  const articles = [...new Set(articleOf.values())];
  const kept = articlesKeptOf(read, ids, options);
  const toDelete = articles.filter((article) => !kept.has(keyOf(article)));
  /** The org's answer for each article deleted, by its key, as it gave it: the delete reads it. */
  const answerOf = new Map<string, unknown>();
  if (toDelete.length > 0) {
    let answer: unknown;
    try {
      answer = await org.destroy(articleObjectOf(versionObject), toDelete);
    } catch (err: unknown) {
      const message = extractErrorMessage(err);
      answer = toDelete.map((): WriteRow => ({ success: false, errors: [{ message }] }));
    }
    const rows = Array.isArray(answer) ? answer : [answer];
    toDelete.forEach((article, at) => answerOf.set(keyOf(article), rows[at]));
  }
  return ids.map((id): unknown => {
    const article = articleOf.get(keyOf(id));
    if (article === undefined) return { success: false, errors: [VERSION_GONE] };
    if (kept.has(keyOf(article))) {
      return { success: false, errors: [{ message: OTHER_VERSIONS_KEPT }] };
    }
    return answerOf.get(keyOf(article)) ?? NO_ANSWER;
  });
}
