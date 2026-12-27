/**
 * Publishing a Knowledge article a run wrote.
 *
 * An article written through the API is a draft, whatever the row says: its
 * `PublishStatus` is set by no insert and no update. As a Developer Edition
 * with Lightning Knowledge turned on answered, it is published by
 * `PATCH …/knowledgeManagement/articleVersions/masterVersions/<versionId>`
 * with `{"publishStatus":"Online"}`, one version a call, which answers no body
 * and keeps the version's id: a removal of the run still finds it.
 */

/** What a published article version answers as its `PublishStatus`. */
export const PUBLISHED = 'Online';

/** What a draft of one answers. */
export const ARTICLE_DRAFT = 'Draft';

/** The part of a connection a publication needs: a request of the REST API, its address under the API's version. */
export interface PublishingOrg {
  request(request: {
    method: 'PATCH';
    url: string;
    body?: string;
    headers?: Record<string, string>;
  }): PromiseLike<unknown>;
}

/** A record id, as one goes into an address: letters and digits, 15 or 18 of them. */
export const RECORD_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * Publish the article version `versionId`: online, its channels as its row
 * closed them. Throws what the org refuses it for, and, nothing sent, for
 * what is no record id.
 */
export async function publishArticleVersion(org: PublishingOrg, versionId: string): Promise<void> {
  if (!RECORD_ID.test(versionId)) throw new Error(`${versionId} is not a record id.`);
  await org.request({
    method: 'PATCH',
    url: `/knowledgeManagement/articleVersions/masterVersions/${versionId}`,
    body: JSON.stringify({ publishStatus: PUBLISHED }),
    headers: { 'Content-Type': 'application/json' },
  });
}
