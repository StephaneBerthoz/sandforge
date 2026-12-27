import { describe, expect, it, vi } from 'vitest';
import type { ExecutionObjectError, ForgeProgressEvent } from '../ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile } from '../ForgeRunStore.js';
import { IdRemapper } from '../IdRemapper.js';
import { ArticlePublisher, type ArticlesOrg, type ArticlesRun } from './ArticlePublisher.js';
import { WrittenBefore } from './ForgeStageConfig.js';

const ARTICLE = 'Knowledge__kav';
const src = (n: number): string => `ka0S${String(n).padStart(11, '0')}AAA`;
const tgt = (n: number): string => `ka0T${String(n).padStart(11, '0')}AAA`;

/** What the orgs hold of the articles, by id: their `PublishStatus`. */
type Statuses = Record<string, string>;

/** The ids a statement asks for. */
const idsOf = (soql: string): string[] => [...soql.matchAll(/'(\w+)'/g)].map(([, id]) => id);

/** A run that wrote the articles `1…written`, and what it said and asked. */
function runOf(
  written: number,
  statuses: Statuses,
  {
    dryRun = false,
    graph = [ARTICLE],
    before = {},
    org = {},
    store,
    refuse,
  }: {
    dryRun?: boolean;
    graph?: string[];
    before?: Record<string, string>;
    org?: Partial<ArticlesOrg>;
    store?: ForgeRunStore;
    refuse?: { org: string; why: string };
  } = {},
) {
  const remapper = new IdRemapper(store);
  for (let n = 1; n <= written; n++) remapper.add(src(n), tgt(n), ARTICLE);
  const errors: ExecutionObjectError[] = [];
  const events: ForgeProgressEvent[] = [];
  const run: ArticlesRun = {
    sourceOrgId: 'src',
    targetOrgId: 'tgt',
    graph: { nodes: graph.map((objectApiName) => ({ objectApiName, included: true })) },
    config: { dryRun, writtenBefore: new WrittenBefore(new Map(Object.entries(before)), store) },
    remapper,
    ...(store ? { store } : {}),
    errors,
    onProgress: (event) => events.push(event),
  };
  const publishArticle = vi.fn<NonNullable<ArticlesOrg['publishArticle']>>(async () => {});
  const queryRecords = vi.fn(async (orgId: string, soql: string) => {
    if (refuse?.org === orgId) throw new Error(refuse.why);
    return idsOf(soql)
      .filter((id) => id in statuses)
      .map((Id) => ({ Id, PublishStatus: statuses[Id] }));
  });
  const orgs: ArticlesOrg = {
    queryRecords,
    publishArticle,
    stopped: () => false,
    targetGone: () => false,
    ...org,
  };
  const published = (): string[] => publishArticle.mock.calls.map(([, , { Id }]) => Id);
  return { run, orgs, errors, events, published, queryRecords };
}

describe('ArticlePublisher', () => {
  it('publishes each article the source holds published that is a draft in the target', async () => {
    const { run, orgs, published, events } = runOf(3, {
      [src(1)]: 'Online',
      [src(2)]: 'Draft',
      [src(3)]: 'Online',
      [tgt(1)]: 'Draft',
      [tgt(2)]: 'Draft',
      [tgt(3)]: 'Online',
    });
    const publisher = new ArticlePublisher();
    await publisher.publish(run, orgs);

    expect(published()).toEqual([tgt(1)]);
    expect(publisher.summary()).toEqual({
      articles: [{ objectApiName: ARTICLE, published: 1, asInSource: 1 }],
    });
    expect(orgs.publishArticle).toHaveBeenCalledWith('tgt', ARTICLE, { Id: tgt(1) });
    expect(events).toMatchObject([{ objectName: ARTICLE, status: 'done' }]);
  });

  it('asks nothing of a run that wrote no article', async () => {
    const { run, orgs, errors, queryRecords } = runOf(0, {}, { graph: ['Account'] });
    const publisher = new ArticlePublisher();
    await publisher.publish(run, orgs);

    expect(queryRecords).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
    expect(publisher.summary()).toEqual({});
  });

  it('publishes an article brought as a parent from outside the graph', async () => {
    const { run, orgs, published } = runOf(1, { [src(1)]: 'Online' }, { graph: ['Account'] });
    await new ArticlePublisher().publish(run, orgs);

    // Not shown by the target either: asked all the same, its answer says why not.
    expect(published()).toEqual([tgt(1)]);
  });

  it('publishes none of a rehearsal, which writes to neither org', async () => {
    const { run, orgs, errors, queryRecords } = runOf(
      1,
      { [src(1)]: 'Online' },
      { org: { publishArticle: undefined } },
    );
    await new ArticlePublisher().publish(run, orgs);

    expect(queryRecords).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
  });

  it('leaves drafts those the source would not tell of, and says why', async () => {
    const { run, orgs, errors, published } = runOf(
      2,
      {},
      { refuse: { org: 'src', why: 'INVALID_FIELD: no such column' } },
    );
    await new ArticlePublisher().publish(run, orgs);

    expect(published()).toEqual([]);
    expect(errors).toMatchObject([{ leftDraft: true, failedCount: 2, attemptedCount: 2 }]);
    expect(errors[0]).not.toHaveProperty('perhapsDraft');
    expect(errors[0].samples[0].messages[0]).toBe(
      'The source did not say whether it is published (INVALID_FIELD: no such column): it stays a draft.',
    );
  });

  it('publishes none the target would not tell of, which may be published', async () => {
    const { run, orgs, errors, published } = runOf(
      1,
      { [src(1)]: 'Online' },
      { refuse: { org: 'tgt', why: 'SERVER_UNAVAILABLE' } },
    );
    await new ArticlePublisher().publish(run, orgs);

    expect(published()).toEqual([]);
    expect(errors).toMatchObject([{ leftDraft: true, failedCount: 1, perhapsDraft: 1 }]);
  });

  it('counts apart one whose call lost its answer: published, or still a draft', async () => {
    const lost = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const { run, orgs, errors } = runOf(
      2,
      { [src(1)]: 'Online', [src(2)]: 'Online' },
      {
        org: {
          publishArticle: async (_org, _object, { Id }) => {
            if (Id === tgt(1)) throw lost;
            throw new Error('INSUFFICIENT_ACCESS: no');
          },
        },
      },
    );
    await new ArticlePublisher().publish(run, orgs);

    expect(errors).toMatchObject([{ leftDraft: true, failedCount: 2, perhapsDraft: 1 }]);
    const [perhaps, refused] = errors[0].samples;
    expect(perhaps.messages[1]).toContain('it is published, or still a draft');
    expect(refused.messages[1]).toContain('It stays a draft. Once the target lets it,');
  });

  it('sends nothing more once its target is gone', async () => {
    let sent = 0;
    const { run, orgs, errors } = runOf(
      3,
      { [src(1)]: 'Online', [src(2)]: 'Online', [src(3)]: 'Online' },
      {
        org: {
          publishArticle: async () => {
            sent++;
          },
          targetGone: () => sent > 0,
        },
      },
    );
    await new ArticlePublisher().publish(run, orgs);

    expect(sent).toBe(1);
    expect(errors).toMatchObject([{ leftDraft: true, failedCount: 2, attemptedCount: 3 }]);
  });

  it('says of a dry run what the source would not tell, and reads the target of none it made up', async () => {
    const { run, orgs, errors, queryRecords, published } = runOf(
      1,
      {},
      { dryRun: true, refuse: { org: 'src', why: 'busy' } },
    );
    const publisher = new ArticlePublisher();
    await publisher.publish(run, orgs);

    expect(published()).toEqual([]);
    expect(queryRecords.mock.calls.every(([orgId]) => orgId === 'src')).toBe(true);
    expect(errors).toEqual([]);
    expect(publisher.summary().articles).toEqual([
      {
        objectApiName: ARTICLE,
        published: 0,
        asInSource: 0,
        untold: { count: 1, reason: 'busy' },
      },
    ]);
  });

  it('counts, of a dry run of a retry, the drafts the run retried left and not those published since', async () => {
    const { run, orgs } = runOf(
      0,
      { [src(1)]: 'Online', [src(2)]: 'Online', [tgt(1)]: 'Draft', [tgt(2)]: 'Online' },
      { dryRun: true, before: { [src(1)]: tgt(1), [src(2)]: tgt(2) } },
    );
    const publisher = new ArticlePublisher();
    await publisher.publish(run, orgs);

    expect(publisher.summary().articles).toEqual([
      { objectApiName: ARTICLE, published: 1, asInSource: 0 },
    ]);
  });

  it('publishes those an earlier part of the run wrote, and of a retry taken up, those handed over', async () => {
    const file = memoryRunFile();
    const first = ForgeRunStore.open(file);
    first.setMapping('created', src(1), tgt(1), ARTICLE);
    // Handed over by the run retried: kept without its object.
    first.setMapping('existing', src(2), tgt(2));
    // Linked to: the target held it before.
    first.setMapping('existing', src(3), tgt(3), ARTICLE);
    first.close();
    const store = ForgeRunStore.open(file);
    const { run, orgs, published } = runOf(
      0,
      { [src(1)]: 'Online', [src(2)]: 'Online', [src(3)]: 'Online' },
      { store },
    );
    await new ArticlePublisher().publish(run, orgs);
    store.close();

    expect(published()).toEqual([tgt(1), tgt(2)]);
  });

  it('says of a stop before it began that the articles are drafts, and nothing once it had', async () => {
    const { run, orgs, errors } = runOf(4, { [src(1)]: 'Online' });
    const stopped = new ArticlePublisher();
    const [left] = stopped.leftAtAStop(run);
    expect(left).toMatchObject({ leftDraft: true, failedCount: 4, attemptedCount: 4 });
    expect(left.samples).toHaveLength(3);
    expect(left.samples[0].recordSummary).toBe(`Knowledge__kav ${tgt(1)}`);
    expect(stopped.leftAtAStop(run)).toEqual([]);

    const done = new ArticlePublisher();
    await done.publish(run, orgs);
    expect(done.leftAtAStop(run)).toEqual([]);
    expect(errors).toEqual([]);
  });
});
