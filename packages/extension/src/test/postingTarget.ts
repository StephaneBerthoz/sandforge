/**
 * {@link EmailTarget} that follows its cases as a real org does: as it takes a
 * case it posts its creation to its feed, and as it takes an email on a case, a
 * post of it there. An account gets none. A feed item sent is one more beside.
 *
 * Read so of a scratch org after a clone of cases: six posts of emails under a
 * case of three emails, half the run's own, half these.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import { EmailTarget, madeAt, type Inserted } from './emailTarget.js';
import type { FakeRow } from './fakeSoql.js';

/** The posts of an object the target makes as it takes a record, by the field that names what it is under. */
const POSTS: Readonly<Record<string, { type: string; under: string }>> = {
  Case: { type: 'CreateRecordEvent', under: 'Id' },
  EmailMessage: { type: 'EmailMessageEvent', under: 'ParentId' },
};

export class PostingTarget extends EmailTarget {
  /** What it answers a read of its feed, when it answers none. */
  feedRefusedWith: string | undefined;
  /** Whether it follows its cases: one that does not posts nothing. */
  follows = true;
  private posted = 0;
  /** The record each post it made tells of, by the post's id. */
  private readonly told = new Map<string, { objectApiName: string; id: string }>();

  constructor() {
    super();
    this.tables['FeedItem'] = [];
    this.tables['FeedComment'] = [];
  }

  override query(soql: string): FakeRow[] {
    if (this.feedRefusedWith !== undefined && / FROM FeedItem /.test(soql)) {
      throw new Error(this.feedRefusedWith);
    }
    return super.query(soql);
  }

  /** The posts it holds, as `Type` of the ones it made and `Type sent` of the others, by name. */
  feed(): string[] {
    return this.tables['FeedItem']
      .map(({ Id: id, Type: type }) => (this.isItsOwn(id) ? String(type) : `${type} sent`))
      .sort();
  }

  /** Whether a post is one it made itself. */
  isItsOwn(id: unknown): boolean {
    return typeof id === 'string' && id.startsWith('0D5TGTOWN');
  }

  /** What a post it made itself tells of, by its subject: the email, or the case it says the creation of. */
  tellsOf(post: unknown): string | undefined {
    const told = this.told.get(String(post));
    const record = this.tables[told?.objectApiName ?? '']?.find(({ Id: id }) => id === told?.id);
    return record && String(record['Subject']);
  }

  protected override add(objectApiName: string, row: Readonly<Record<string, unknown>>): Inserted {
    const answer = super.add(objectApiName, row);
    const post = POSTS[objectApiName];
    const under = post?.under === 'Id' ? answer.id : row[post?.under ?? ''];
    if (this.follows && post && answer.success && typeof under === 'string' && under !== '') {
      this.posted++;
      const id = `0D5TGTOWN${String(this.posted).padStart(6, '0')}AAA`;
      this.told.set(id, { objectApiName, id: answer.id });
      this.tables['FeedItem'].push({
        Id: id,
        Type: post.type,
        ParentId: under,
        Body: null,
        ...madeAt(new Date().toISOString().replace('Z', '+0000')),
      });
    }
    return answer;
  }
}
