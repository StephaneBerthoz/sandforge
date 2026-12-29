/**
 * Publishes the Knowledge articles a run wrote that the source holds published.
 *
 * The platform creates every article as a draft and takes its publication from
 * no insert and no update: cloned as any other record, the articles agents and
 * customers read in the source were drafts nobody saw in the target, and the
 * run, which had written each of them, ended a success without a word of it.
 *
 * Once everything is written, the source is asked which of the articles it
 * holds published, and the target which are still drafts; those that are both
 * are published, a request each. The others stay drafts, as the source holds
 * them, and the run says how many. One the target does not publish stays a
 * draft too: it is reported as an order left a draft is, with the reason, and
 * the run that takes this one up, or a retry, publishes it.
 */
import type { ForgeArticles } from '@sandforge/shared';
import { ARTICLE_DRAFT, PUBLISHED } from '../../../core/common/articlePublication.js';
import { isArticleVersionObject } from '../../../core/common/articleReads.js';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { whatTheWriteLeft } from '../../../core/common/thrownWrite.js';
import type {
  ExecutionErrorSample,
  ExecutionObjectError,
  ForgeExecutorDeps,
  ForgeProgressEvent,
} from '../ForgeExecutor.js';
import type { ForgeRunStore } from '../ForgeRunStore.js';
import type { IdRemapper } from '../IdRemapper.js';
import { leftDraft } from './DraftStatuses.js';
import type { WrittenBefore } from './ForgeStageConfig.js';
import { heldInTheTarget } from './RetriedRows.js';

/**
 * Publishes one article version of the target, by its id: throws what the
 * target refuses it for. Handed the version as the record an update names,
 * for what watches a run's writes to know it by its id.
 */
export type PublishArticle = (
  orgId: string,
  objectName: string,
  version: { Id: string },
) => Promise<void>;

/** What the publication of a run's articles needs of the run. */
export interface ArticlesRun {
  readonly sourceOrgId: string;
  readonly targetOrgId: string;
  readonly graph: { readonly nodes: ReadonlyArray<{ objectApiName: string; included: boolean }> };
  readonly config: { readonly dryRun: boolean; readonly writtenBefore: WrittenBefore };
  readonly remapper: Pick<IdRemapper, 'countsByObject' | 'createdByObject' | 'get'>;
  readonly store?: Pick<ForgeRunStore, 'mappings' | 'publishing' | 'gaveStatus' | 'notPublished'>;
  readonly errors: ExecutionObjectError[];
  readonly onProgress: (event: ForgeProgressEvent) => void;
}

/** Both orgs, as the articles are asked of them and published. */
export interface ArticlesOrg {
  queryRecords: ForgeExecutorDeps['queryRecords'];
  /** Absent of a rehearsal, whose records are taken back: it publishes none. */
  publishArticle?: PublishArticle;
  /** Whether the run was cancelled. */
  stopped(): boolean;
  /** Whether the target takes nothing more. */
  targetGone(): boolean;
}

/** An article written, by its id in each org. */
interface ArticleWritten {
  sourceId: string;
  id: string;
  /** Written by the run this one retries: the target may hold it published since. */
  before: boolean;
}

/** The first characters of the id of any article version, whatever its object. */
const ARTICLE_VERSION_ID = /^ka/;

/** Two ids of one record are the same whichever length they are written in. */
const keyOf = (id: string): string => id.slice(0, 15);

/** What publishes an article the run left a draft. */
const THEN =
  'The run that takes this one up, or a retry, publishes it; so does publishing it there by hand.';

/** Of an org that would not answer, and gave no words for it. */
const NO_REASON = 'no reason given';

/** The articles of one object left drafts, as the run's report of them counts them. */
class LeftDrafts {
  private failed = 0;
  private perhaps = 0;
  private readonly samples: ExecutionErrorSample[] = [];

  constructor(private readonly objectApiName: string) {}

  /**
   * Leave `ids` drafts, for `messages`.
   *
   * @param as - What is known of them: `owed`, the source holds each
   *   published; `perhaps`, so it does, and the target may too; `untold`, the
   *   source was not asked, or did not say.
   */
  leave(
    ids: readonly string[],
    messages: readonly string[],
    as: 'owed' | 'perhaps' | 'untold' = 'owed',
  ): void {
    this.failed += ids.length;
    if (as === 'perhaps') this.perhaps += ids.length;
    const status = as === 'untold' ? '' : ` PublishStatus=${PUBLISHED}`;
    for (const id of ids.slice(0, 3 - this.samples.length)) {
      this.samples.push({
        recordSummary: `${this.objectApiName} ${id}${status}`,
        messages: [...messages],
      });
    }
  }

  /** The report of them, `owed` being how many were to be published; none when every one was. */
  report(owed: number): ExecutionObjectError[] {
    if (this.failed === 0) return [];
    return [leftDraft(this.objectApiName, this.failed, owed, this.samples, this.perhaps)];
  }
}

/** Publishes a run's articles once, or says which a stop left drafts. */
export class ArticlePublisher {
  private begun = false;
  private readonly articles: ForgeArticles[] = [];

  /** What became of them, for the run's summary: nothing of a run that wrote none. */
  summary(): { articles?: ForgeArticles[] } {
    return this.articles.length > 0 ? { articles: this.articles } : {};
  }

  /** Publish the articles of `run` the source holds published; of a dry run, count them. */
  async publish(run: ArticlesRun, org: ArticlesOrg): Promise<void> {
    this.begun = true;
    if (!org.publishArticle) return;
    for (const [objectApiName, articles] of articlesWritten(run)) {
      if (articles.length === 0) continue;
      const said = await publishOf(run, org, org.publishArticle, objectApiName, articles);
      if (said.published + said.asInSource > 0 || said.untold) this.articles.push(said);
    }
  }

  /**
   * The reports of the articles a run that stops here leaves drafts: all it
   * created, which it asked neither org of yet. None once it began publishing
   * them, those it left then being reported already.
   */
  leftAtAStop(run: Pick<ArticlesRun, 'remapper' | 'config'>): ExecutionObjectError[] {
    if (this.begun || run.config.dryRun) return [];
    this.begun = true;
    if (!writesArticles(run)) return [];
    return run.remapper
      .createdByObject()
      .filter(({ objectApiName }) => isArticleVersionObject(objectApiName))
      .flatMap(({ objectApiName, sourceIds }) => {
        const left = new LeftDrafts(objectApiName);
        left.leave(
          sourceIds.map((sourceId) => run.remapper.get(sourceId) ?? sourceId),
          [
            'The run stopped before it published the articles the source holds published: it is a draft.',
            'The run that takes this one up, or a retry, publishes it if the source does; so does ' +
              'publishing it there by hand.',
          ],
          'untold',
        );
        return left.report(sourceIds.length);
      });
  }
}

/** Whether the run created articles: told from its counts, before its rows are gone through. */
function writesArticles({ remapper }: Pick<ArticlesRun, 'remapper'>): boolean {
  return remapper
    .countsByObject()
    .some(({ objectApiName, created }) => created > 0 && isArticleVersionObject(objectApiName));
}

/**
 * The articles the run is to look at, by object: those it created, the parts
 * before this one included, whose cancel or lost target may have come before
 * their publication; and those the run it retries wrote.
 */
function articlesWritten(run: ArticlesRun): Map<string, ArticleWritten[]> {
  const written = new Map<string, ArticleWritten[]>();
  const objects = run.graph.nodes
    .filter(({ included, objectApiName }) => included && isArticleVersionObject(objectApiName))
    .map(({ objectApiName }) => objectApiName);
  if (objects.length === 0 && !writesArticles(run)) return written;
  const add = (objectApiName: string, article: ArticleWritten): void => {
    const of = written.get(objectApiName) ?? [];
    written.set(objectApiName, of);
    of.push(article);
  };
  /** Of the run retried, whose map names no object: tried under each the run writes. */
  const retried = (sourceId: string, id: string): void => {
    if (!ARTICLE_VERSION_ID.test(sourceId) || !run.config.writtenBefore.byTheRunRetried(sourceId)) {
      return;
    }
    for (const objectApiName of objects) add(objectApiName, { sourceId, id, before: true });
  };
  if (run.store) {
    for (const { kind, sourceId, targetId, objectApiName } of run.store.mappings()) {
      if (kind === 'created' && objectApiName && isArticleVersionObject(objectApiName)) {
        add(objectApiName, { sourceId, id: targetId, before: false });
      } else if (kind === 'existing' && objectApiName === undefined) {
        retried(sourceId, targetId);
      }
    }
    return written;
  }
  for (const { objectApiName, sourceIds } of run.remapper.createdByObject()) {
    if (!isArticleVersionObject(objectApiName)) continue;
    for (const sourceId of sourceIds) {
      const id = run.remapper.get(sourceId);
      if (id !== undefined) add(objectApiName, { sourceId, id, before: false });
    }
  }
  for (const [sourceId, id] of run.config.writtenBefore) retried(sourceId, id);
  return written;
}

/** Per object, the articles a run looks at as it ends, and those of them it may publish, one call each. */
export type ArticlesLookedAt = ReadonlyMap<string, { asked: number; toPublish: number }>;

/** Of the articles written before `run` writes, those it looks at: what its gate counts for them. */
export function articlesLeftToPublish(
  run: ArticlesRun & { readonly store?: Pick<ForgeRunStore, 'statusGiven'> },
): ArticlesLookedAt {
  return new Map(
    [...articlesWritten(run)].map(([objectApiName, articles]) => [
      objectApiName,
      {
        asked: articles.length,
        toPublish: articles.filter(({ id }) => run.store?.statusGiven(id) !== true).length,
      },
    ]),
  );
}

/** Publish the articles of one object, and say what became of them. */
async function publishOf(
  run: ArticlesRun,
  { queryRecords, stopped, targetGone }: ArticlesOrg,
  publishArticle: PublishArticle,
  objectApiName: string,
  articles: readonly ArticleWritten[],
): Promise<ForgeArticles> {
  const { targetOrgId, store } = run;
  const left = new LeftDrafts(objectApiName);
  const source = await heldInTheTarget(
    { queryRecords, targetOrgId: run.sourceOrgId },
    objectApiName,
    articles.map(({ sourceId }) => sourceId),
    ['PublishStatus'],
  );
  const inSource = ({ sourceId }: ArticleWritten): unknown =>
    source.held.get(keyOf(sourceId))?.['PublishStatus'];
  const unsaid = articles.filter(({ sourceId }) => source.unread.has(keyOf(sourceId)));
  const published = articles.filter((article) => inSource(article) === PUBLISHED);
  /** Those the run wrote that stay drafts as the source holds them. */
  const asInSource = articles.filter(
    (article) =>
      !article.before &&
      !source.unread.has(keyOf(article.sourceId)) &&
      inSource(article) !== PUBLISHED,
  ).length;

  // A dry run wrote none of its own: only those of the run retried are there to ask about.
  const asked = run.config.dryRun ? published.filter(({ before }) => before) : published;
  const target = await heldInTheTarget(
    { queryRecords, targetOrgId },
    objectApiName,
    asked.map(({ id }) => id),
    ['PublishStatus'],
  );
  const notTold = asked.filter(({ id }) => target.unread.has(keyOf(id)));
  // One the target does not show is asked all the same: its answer says why.
  const drafts = published.filter(({ id }) => {
    if (target.unread.has(keyOf(id))) return false;
    const status = target.held.get(keyOf(id))?.['PublishStatus'];
    return status === undefined || status === ARTICLE_DRAFT;
  });

  if (run.config.dryRun) {
    const untold = { count: unsaid.length, reason: source.why ?? NO_REASON };
    return {
      objectApiName,
      published: drafts.length,
      asInSource,
      ...(unsaid.length > 0 ? { untold } : {}),
    };
  }

  left.leave(
    unsaid.map(({ id }) => id),
    [
      `The source did not say whether it is published (${source.why ?? NO_REASON}): it stays a draft.`,
      'The run that takes this one up, or a retry, looks again, and publishes it if the source ' +
        'does; so does publishing it there by hand.',
    ],
    'untold',
  );
  left.leave(
    notTold.map(({ id }) => id),
    [
      `The target did not say whether it is still a draft (${target.why ?? NO_REASON}): it was not published.`,
      THEN,
    ],
    'perhaps',
  );
  let done = 0;
  for (const { id } of drafts) {
    // Kept before it goes, for the removal of a run killed here to know the
    // article for the run's. A line the journal refuses stops the run.
    if (!stopped() && !targetGone()) store?.publishing(objectApiName, id);
    if (stopped() || targetGone()) {
      const why = stopped() ? 'The run stopped' : 'The target could no longer be written to';
      left.leave([id], [`${why} before it was published: it stays a draft.`, THEN]);
      continue;
    }
    try {
      await publishArticle(targetOrgId, objectApiName, { Id: id });
    } catch (err: unknown) {
      const lost = whatTheWriteLeft(err) === 'may-have-written';
      if (!lost) store?.notPublished(objectApiName, id);
      left.leave(
        [id],
        lost
          ? [
              extractErrorMessage(err),
              'The answer never came: it is published, or still a draft. The run that takes this ' +
                'one up, or a retry, looks at it in the target, and publishes it if it is one.',
            ]
          : [
              extractErrorMessage(err),
              'It stays a draft. Once the target lets it, the run that takes this one up, or a ' +
                'retry, publishes it; so does publishing it there by hand.',
            ],
        lost ? 'perhaps' : 'owed',
      );
      continue;
    }
    store?.gaveStatus(objectApiName, id);
    done++;
  }

  const owed = drafts.length + unsaid.length + notTold.length;
  const reports = left.report(owed);
  if (owed > 0) {
    run.onProgress({
      objectName: objectApiName,
      status: reports.length > 0 ? 'error' : 'done',
      progress: 100,
      message: `Published ${done}/${owed} ${objectApiName} articles written as drafts`,
    });
  }
  run.errors.push(...reports);
  return { objectApiName, published: done, asInSource };
}
