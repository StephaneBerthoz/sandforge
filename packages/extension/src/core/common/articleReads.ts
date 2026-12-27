/**
 * Reading the article versions of a Knowledge base (`Knowledge__kav`) where
 * the org refuses a statement that names neither their ids nor one status.
 *
 * Some orgs answer such a statement with the latest version of each article;
 * others refuse it, a count included: `MALFORMED_QUERY: Implementation
 * restriction: When querying or searching the Knowledge__kav object, you must
 * filter using the following syntax: Id = [single ID], Id IN [list of ID's] or
 * PublishStatus = [status]. In addition PublishStatus is only permitted in a
 * top-level AND condition.` A backup, a masking and a search then ended on
 * those words, with no record read.
 *
 * So a statement on article versions goes as it is written, and once the org
 * refuses it for that, a status at a time, the answers put together: what the
 * org reads as it is reads what it read before.
 */
import { extractErrorMessage } from './extractErrorMessage.js';

/** An article version object of Lightning Knowledge (`Knowledge__kav`), or of an article type. */
const ARTICLE_VERSION = /__kav$/i;

/** Whether the records of `objectApiName` are article versions. */
export function isArticleVersionObject(objectApiName: string): boolean {
  return ARTICLE_VERSION.test(objectApiName);
}

/**
 * The statuses of a version, in the order it goes through them: a version
 * published, or archived, while they are read is read twice, never missed.
 */
const STATUSES = ['Draft', 'Online', 'Archived'] as const;

/** Whether the org refused a statement on article versions for naming neither ids nor one status. */
export function isArticleFilterRefusal(err: unknown): boolean {
  const message = extractErrorMessage(err);
  return (
    /implementation restriction/i.test(message) &&
    /\bPublishStatus\b/i.test(message) &&
    !/\bIsLatestVersion\b/i.test(message)
  );
}

type Row = Record<string, unknown>;

/** A page of an answer, as much of it as is read here. */
interface Page {
  totalSize?: number;
  done?: boolean;
  nextRecordsUrl?: string;
  records: Row[];
}

/** A read of the org and its next pages, whatever its options. */
interface Reads {
  query(soql: string, ...options: unknown[]): PromiseLike<Page>;
  queryMore?(locator: string, ...options: unknown[]): PromiseLike<Page>;
}

/** The statement of a read of article versions, in the parts a status is put between. */
interface ArticleStatement {
  counts: boolean;
  /** `SELECT … FROM Knowledge__kav`. */
  head: string;
  /** Its `WHERE`, without the word. */
  condition?: string;
  /** Its `ORDER BY` and `LIMIT`, as written. */
  tail: string;
  order?: { field: string; descending: boolean };
  limit?: number;
}

const HEAD = /^SELECT (COUNT\(\)|[\w., ]+) FROM \w+__kav(?= |$)/i;
const WHERE = ' WHERE ';
const ORDER_AND_LIMIT = / ORDER BY (\w+)( ASC| DESC)? LIMIT (\d+)$/i;
const LIMIT_ALONE = / LIMIT (\d+)$/i;

/**
 * The parts of `soql`, when it reads article versions in a way that can be
 * put back together: fields or `COUNT()`, a condition, and an order that a
 * limit cuts. Undefined for any other statement, which goes as it is.
 */
function articleStatementOf(soql: string): ArticleStatement | undefined {
  const head = HEAD.exec(soql);
  if (head === null) return undefined;
  const rest = soql.slice(head[0].length);
  const ordered = ORDER_AND_LIMIT.exec(rest);
  const cut = ordered ?? LIMIT_ALONE.exec(rest);
  const condition = cut === null ? rest : rest.slice(0, cut.index);
  if (condition !== '' && !condition.toUpperCase().startsWith(WHERE)) return undefined;
  if (/ (?:ORDER|GROUP) BY /i.test(condition)) return undefined;
  return {
    counts: /^COUNT\(\)$/i.test(head[1]),
    head: head[0],
    ...(condition === '' ? {} : { condition: condition.slice(WHERE.length) }),
    tail: cut?.[0] ?? '',
    ...(ordered
      ? { order: { field: ordered[1], descending: / DESC$/i.test(ordered[2] ?? '') } }
      : {}),
    ...(cut ? { limit: Number(ordered ? ordered[3] : cut[1]) } : {}),
  };
}

/** A condition that may name what such an org asks for: sent as it is written, whatever it refused. */
const NAMES_ONE = /\bPublishStatus\b|\bId (?:=|IN)/i;

/** `statement` on one status: at the top of its condition, where alone the org takes it. */
function onStatus({ head, condition, tail }: ArticleStatement, status: string): string {
  const own = condition === undefined ? '' : ` AND (${condition})`;
  return `${head} WHERE PublishStatus = '${status}'${own}${tail}`;
}

/** Rows in the order of a field the org gives as text: an id, a date. */
function byField({ field, descending }: { field: string; descending: boolean }) {
  return (a: Row, b: Row): number => {
    const [left, right] = [String(a[field] ?? ''), String(b[field] ?? '')];
    const order = left < right ? -1 : left > right ? 1 : 0;
    return descending ? -order : order;
  };
}

/** A read under way a status at a time. */
class ReadByStatus {
  /** The ids handed out: a version that changed status since is not handed out twice. */
  private readonly ids = new Set<string>();

  constructor(
    /** The first page of each status that has a row. */
    readonly pages: readonly Page[],
    /** The rows of every status, when the org counted them. */
    readonly total: { totalSize?: number },
  ) {}

  /** Of `rows`, those not handed out before. */
  fresh(rows: readonly Row[]): Row[] {
    return rows.filter(({ Id: id }) => {
      if (typeof id !== 'string') return true;
      const known = this.ids.has(id);
      this.ids.add(id);
      return !known;
    });
  }
}

/** The connections whose org refused a statement for want of a status: it is not asked again. */
const REFUSING = new WeakSet<object>();

/** What names the first page of a next status, kept here: the start of no locator of an org's. */
const NEXT_STATUS = 'article-status:';

/**
 * `conn`, for reads that may name article versions by neither their ids nor
 * one status: see the module's comment. The pages of an answer are followed
 * through the object that gave it, which knows where the next status starts.
 */
function readsByStatus(conn: Reads): Required<Reads> {
  /** Where each page still to come belongs, by its locator. */
  const toCome = new Map<string, { read: ReadByStatus; at: number }>();
  let handedOut = 0;

  const nextPage = async (locator: string, options: unknown[]): Promise<Page> => {
    if (conn.queryMore === undefined) throw new Error('This read takes no next page.');
    return conn.queryMore(locator, ...options);
  };

  /** `page` of the status `at` of a read, followed by the org's next page or by the next status. */
  const handed = (page: Page, read: ReadByStatus, at: number): Page => {
    const own = { ...page, ...read.total, records: read.fresh(page.records) };
    if (page.done === false) {
      if (page.nextRecordsUrl !== undefined) toCome.set(page.nextRecordsUrl, { read, at });
      return own;
    }
    if (at + 1 >= read.pages.length) return { ...own, done: true };
    const next = `${NEXT_STATUS}${++handedOut}`;
    toCome.set(next, { read, at: at + 1 });
    return { ...own, done: false, nextRecordsUrl: next };
  };

  const byStatus = async (statement: ArticleStatement, options: unknown[]): Promise<Page> => {
    const first: Page[] = [];
    for (const status of STATUSES) {
      first.push(await conn.query(onStatus(statement, status), ...options));
    }
    const sizes = first.flatMap(({ totalSize }) => (totalSize === undefined ? [] : [totalSize]));
    const total =
      sizes.length < first.length ? {} : { totalSize: sizes.reduce((sum, size) => sum + size, 0) };
    if (statement.counts) return { ...first[0], ...total };
    // A status no article has is no page of its own.
    const pages = first.filter((page) => page.records.length > 0 || page.done === false);
    const read = new ReadByStatus(pages, total);
    if (pages.length === 0) return { ...first[0], ...total };
    if (statement.limit === undefined) return handed(pages[0], read, 0);
    // An order and its limit hold over the statuses together: each is read
    // to the limit, then the rows cut at it.
    const rows: Row[] = [];
    for (let page of pages) {
      for (;;) {
        for (const row of read.fresh(page.records)) rows.push(row);
        if (page.done !== false || page.nextRecordsUrl === undefined) break;
        page = await nextPage(page.nextRecordsUrl, options);
      }
    }
    if (statement.order) rows.sort(byField(statement.order));
    const records = rows.slice(0, statement.limit);
    const answer: Page = { ...pages[0], totalSize: records.length, done: true, records };
    delete answer.nextRecordsUrl;
    return answer;
  };

  return {
    query: async (soql, ...options) => {
      const statement = articleStatementOf(soql);
      if (statement === undefined) return conn.query(soql, ...options);
      if (REFUSING.has(conn) && !NAMES_ONE.test(statement.condition ?? '')) {
        return byStatus(statement, options);
      }
      try {
        return await conn.query(soql, ...options);
      } catch (err: unknown) {
        if (!isArticleFilterRefusal(err)) throw err;
        const answer = await byStatus(statement, options);
        REFUSING.add(conn);
        return answer;
      }
    },
    queryMore: async (locator, ...options) => {
      const place = toCome.get(locator);
      if (place === undefined) return nextPage(locator, options);
      const page = locator.startsWith(NEXT_STATUS)
        ? place.read.pages[place.at]
        : await nextPage(locator, options);
      // Forgotten once its page came: a page asked again after a failure is the same page.
      toCome.delete(locator);
      return handed(page, place.read, place.at);
    },
  };
}

/** See the module's comment: `conn`'s reads, for any object, article versions among them. */
export function articleReads<C extends { query: unknown }>(
  conn: C,
): Pick<C, keyof C & ('query' | 'queryMore')> {
  return readsByStatus(conn as unknown as Reads) as unknown as Pick<
    C,
    keyof C & ('query' | 'queryMore')
  >;
}
