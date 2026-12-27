import { describe, expect, it, vi } from 'vitest';
import { publishArticleVersion } from '../../core/common/articlePublication.js';
import { graphNode, graphOf, idField, textField } from '../../test/keptTargetOrg.js';
import { ARTICLE_VERSION, MemoryKnowledgeOrg } from '../../test/memoryKnowledgeOrg.js';
import { parseSoql, selectFrom } from '../../test/memorySoql.js';
import { ForgeExecutor } from './ForgeExecutor.js';
import type { ExecuteOptions, ExecutionSummary } from './ForgeExecutor.js';
import { ForgeRunStore, memoryRunFile } from './ForgeRunStore.js';
import { partialSummaryOf } from './interruptedRun.js';
import { finishedRunStatus } from './runResult.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The platform creates every Knowledge article as a draft: a clone of
 * published ones left drafts nobody reads, and ended a success without a word.
 */

const src = (n: number): string => `ka0S${String(n).padStart(11, '0')}AAA`;

/** `n` articles of the source, of the statuses given, in order. */
const articles = (...statuses: string[]) =>
  statuses.map((PublishStatus, at) => ({
    Id: src(at + 1),
    Title: `Article ${at + 1}`,
    UrlName: `article-${at + 1}`,
    PublishStatus,
  }));

const FIELDS = [
  idField,
  textField('Title'),
  textField('UrlName', { nillable: false }),
  textField('PublishStatus', { createable: false, updateable: false }),
];

interface Run {
  options?: ExecuteOptions;
  /** An account is cloned after the articles, and the target's session ends as it is written. */
  lostAtAccount?: boolean;
  /** Told of each article published, before it is. */
  onPublish?: (executor: ForgeExecutor, nth: number) => void;
}

/** Clone `rows` into `org`: its summary, whether it went to its end or stopped, and its lines. */
async function clone(
  org: MemoryKnowledgeOrg,
  rows: ReturnType<typeof articles>,
  { options, lostAtAccount = false, onPublish }: Run = {},
): Promise<{ summary: ExecutionSummary; said: string[]; stopped: boolean }> {
  const said: string[] = [];
  let nth = 0;
  const executor: ForgeExecutor = new ForgeExecutor({
    describeFields: async () => FIELDS,
    queryRecords: async (orgId, soql) => {
      if (orgId === 'tgt') return (await org.query(soql)).records as Record<string, unknown>[];
      const statement = parseSoql(soql);
      if (statement.object === ARTICLE_VERSION) return selectFrom([...rows], statement);
      const account = { Id: '001S00000000001AAA', Title: 'Acme' };
      return selectFrom(statement.object === 'Account' ? [account] : [], statement);
    },
    insertRecords: async (_org, object, list) => {
      if (object === 'Account') {
        throw Object.assign(new Error('Session expired or invalid'), {
          errorCode: 'INVALID_SESSION_ID',
        });
      }
      return (await org.sobject(object).create(list)).map((answer) =>
        answer.success
          ? { id: answer.id, success: true, errors: [] }
          : { id: '', success: false, errors: answer.errors.map(({ message }) => message) },
      );
    },
    publishArticle: async (_org, _object, { Id }) => {
      onPublish?.(executor, ++nth);
      await publishArticleVersion(org, Id);
    },
  });
  try {
    const summary = await executor.execute(
      graphOf(
        [graphNode(ARTICLE_VERSION, 0), ...(lostAtAccount ? [graphNode('Account', 1)] : [])],
        [],
      ),
      'src',
      'tgt',
      ({ status, message }) => said.push(`${status}: ${message ?? ''}`),
      options,
    );
    return { summary, said, stopped: false };
  } catch (err) {
    const summary = partialSummaryOf(err);
    if (!summary) throw err;
    return { summary, said, stopped: true };
  }
}

/** The titles the target holds published, and those it holds as drafts. */
const held = (org: MemoryKnowledgeOrg) => {
  const titles = (status: string): unknown[] =>
    org
      .all(ARTICLE_VERSION)
      .filter(({ PublishStatus }) => PublishStatus === status)
      .map(({ Title }) => Title);
  return { online: titles('Online'), drafts: titles('Draft') };
};

const leftDrafts = ({ errors }: ExecutionSummary) =>
  errors.filter(({ leftDraft }) => leftDraft === true);

describe('ForgeExecutor, the articles of a Knowledge base', () => {
  it('publishes those the source holds published, leaves the others drafts, and says both', async () => {
    const org = new MemoryKnowledgeOrg();
    const { summary, said } = await clone(org, articles('Online', 'Draft', 'Online', 'Archived'));

    expect(held(org)).toEqual({
      online: ['Article 1', 'Article 3'],
      drafts: ['Article 2', 'Article 4'],
    });
    expect(summary.successCount).toBe(4);
    expect(finishedRunStatus(summary)).toBe('success');
    expect(said).toContain('done: Published 2/2 Knowledge__kav articles written as drafts');
    expect(summary.errors).toEqual([]);
    expect(summary.articles).toEqual([
      { objectApiName: ARTICLE_VERSION, published: 2, asInSource: 2 },
    ]);
  });

  it('dates the run after its publications, for a removal not to read them as changes made since', async () => {
    let now = Date.parse('2026-12-27T10:00:00.000Z');
    const org = new MemoryKnowledgeOrg({}, { now: () => (now += 1_000) });
    const { summary } = await clone(org, articles('Online', 'Online'));

    const last = Math.max(
      ...org.all(ARTICLE_VERSION).map((row) => Date.parse(String(row['LastModifiedDate']))),
    );
    expect(Date.parse(summary.writtenBetween?.last ?? '')).toBe(last);
  });

  it('says of one the target refuses to publish that it stays a draft, and ends partial', async () => {
    const org = new MemoryKnowledgeOrg();
    const { summary } = await clone(org, articles('Online', 'Online'), {
      onPublish: (_executor, nth) => {
        if (nth !== 1) return;
        const [first] = org.all(ARTICLE_VERSION);
        org.refusePublication.set(first.Id, {
          errorCode: 'INSUFFICIENT_ACCESS',
          message: 'you cannot publish articles',
        });
      },
    });

    expect(held(org)).toEqual({ online: ['Article 2'], drafts: ['Article 1'] });
    expect(finishedRunStatus(summary)).toBe('partial');
    expect(leftDrafts(summary)).toMatchObject([
      { objectApiName: ARTICLE_VERSION, failedCount: 1, attemptedCount: 2 },
    ]);
    const [message, wayOut] = leftDrafts(summary)[0].samples[0].messages;
    expect(message).toContain('you cannot publish articles');
    expect(wayOut).toContain('the run that takes this one up, or a retry, publishes it');
  });

  it('publishes nothing in a dry run, and says what a run would', async () => {
    const org = new MemoryKnowledgeOrg();
    const { summary } = await clone(org, articles('Online', 'Draft'), {
      options: { dryRun: true },
    });

    expect(org.publications).toEqual([]);
    expect(org.all(ARTICLE_VERSION)).toEqual([]);
    expect(leftDrafts(summary)).toEqual([]);
    expect(summary.articles).toEqual([
      { objectApiName: ARTICLE_VERSION, published: 1, asInSource: 1 },
    ]);
  });

  it('publishes, once taken up, those a cancel left drafts, and none twice', async () => {
    const org = new MemoryKnowledgeOrg();
    const rows = articles('Online', 'Online', 'Draft');
    const journal = memoryRunFile();
    const store = ForgeRunStore.open(journal);
    const first = await clone(org, rows, {
      options: { stream: { store } },
      onPublish: (executor, nth) => {
        if (nth === 1) executor.abort();
      },
    });
    store.close();
    expect(held(org).online).toEqual(['Article 1']);
    expect(leftDrafts(first.summary)).toMatchObject([{ failedCount: 1, attemptedCount: 2 }]);

    const again = ForgeRunStore.open(journal);
    const { summary } = await clone(org, rows, { options: { stream: { store: again } } });
    again.close();
    expect(held(org)).toEqual({ online: ['Article 1', 'Article 2'], drafts: ['Article 3'] });
    expect(org.publications).toHaveLength(2);
    expect(leftDrafts(summary)).toEqual([]);
    expect(summary.successCount).toBe(0);
  });

  it('says of a run stopped before it published any that its articles are drafts', async () => {
    const org = new MemoryKnowledgeOrg();
    const { summary, stopped } = await clone(org, articles('Online', 'Draft'), {
      lostAtAccount: true,
    });

    expect(stopped).toBe(true);
    expect(org.publications).toEqual([]);
    expect(leftDrafts(summary)).toMatchObject([
      { objectApiName: ARTICLE_VERSION, failedCount: 2, attemptedCount: 2 },
    ]);
    expect(leftDrafts(summary)[0].samples[0].messages[0]).toBe(
      'The run stopped before it published the articles the source holds published: it is a draft.',
    );
  });

  it('publishes on a retry those the run retried left drafts', async () => {
    const org = new MemoryKnowledgeOrg();
    const rows = articles('Online', 'Draft');
    const [first, second] = await org
      .sobject(ARTICLE_VERSION)
      .create(rows.map(({ Title, UrlName }) => ({ Title, UrlName })));
    const id = (answer: typeof first): string => ('id' in answer ? answer.id : '');
    const { summary } = await clone(org, rows, {
      options: { writtenBefore: { [rows[0].Id]: id(first), [rows[1].Id]: id(second) } },
    });

    expect(held(org)).toEqual({ online: ['Article 1'], drafts: ['Article 2'] });
    expect(summary.successCount).toBe(0);
    expect(leftDrafts(summary)).toEqual([]);
  });
});
