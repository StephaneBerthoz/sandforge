import { describe, expect, it, vi } from 'vitest';
import { selectRows, type FakeRow } from '../../test/fakeSoql.js';
import { linkFeedPosts, writesFeedPosts } from './syncFeedPosts.js';
import { SyncRunLinks } from './syncRowPreparation.js';

const CASE = '500000000000001AAA';
const CASE_COPY = '500000000000901AAA';
const EMAIL = '02s000000000001AAA';
const EMAIL_COPY = '02s000000000901AAA';
const POST = '0D5000000000001AAA';
const POST_THERE = '0D5000000000901AAA';

const preparedOf = (...rows: Array<Record<string, unknown>>) => ({
  records: rows,
  sourceIds: rows.map(({ Id }) => String(Id)),
  sources: rows,
  unsettled: [],
});
const emailPost = (id = POST) => ({ Id: id, Type: 'EmailMessageEvent', ParentId: CASE });
/** The links of a run that wrote the case and its email. */
function links(): SyncRunLinks {
  const made = new SyncRunLinks();
  made.noteWritten(CASE, CASE_COPY);
  made.noteWritten(EMAIL, EMAIL_COPY);
  return made;
}
const holding = (...FeedItem: FakeRow[]) =>
  vi.fn(async (soql: string) =>
    selectRows({ FeedItem, EmailMessage: [{ Id: EMAIL_COPY, ParentId: CASE_COPY }] }, soql),
  );
/** The source, whose post tells of its email. */
const source = async (soql: string) =>
  selectRows(
    {
      FeedItem: [{ Id: POST, Type: 'EmailMessageEvent', ParentId: CASE }],
      EmailMessage: [{ Id: EMAIL, ParentId: CASE }],
    },
    soql,
  );
const there = (id = POST_THERE): FakeRow => ({
  Id: id,
  Type: 'EmailMessageEvent',
  ParentId: CASE_COPY,
  CreatedDate: '2026-05-04T08:09:01.000+0000',
});

describe('writesFeedPosts', () => {
  it('is for the writes that create one', () => {
    expect(writesFeedPosts({ objectApiName: 'FeedItem', operation: 'insert' })).toBe(true);
    expect(writesFeedPosts({ objectApiName: 'FeedItem', operation: 'upsert' })).toBe(true);
    expect(writesFeedPosts({ objectApiName: 'FeedItem', operation: 'update' })).toBe(false);
    expect(writesFeedPosts({ objectApiName: 'FeedComment', operation: 'insert' })).toBe(false);
  });
});

describe('linkFeedPosts', () => {
  it('links a post to the one the platform wrote, keeps the pair and does not send it', async () => {
    const run = links();
    const words = { Id: '0D5000000000002AAA', Type: 'TextPost', Body: 'Hello', ParentId: CASE };

    const { prepared, linked, said } = await linkFeedPosts({
      config: { operation: 'insert' },
      prepared: preparedOf(emailPost(), words),
      links: run,
      query: holding(there()),
      querySource: source,
    });

    // Its lookup is left as read: the write names the copy itself.
    expect(prepared.records).toEqual([words]);
    expect([...linked]).toEqual([[POST, POST_THERE]]);
    expect(run.targetOf(POST)).toBe(POST_THERE);
    expect(said).toEqual({
      linked: 1,
      notes: [
        '1 post of a feed written by the platform with the record or the email they tell of: ' +
          'linked to its own and not sent',
      ],
    });
  });

  it('sends the post, and says so, where it cannot ask the source which email it tells of', async () => {
    const { prepared, linked, said } = await linkFeedPosts({
      config: { operation: 'insert' },
      prepared: preparedOf(emailPost()),
      links: links(),
      query: holding(there()),
    });

    expect(prepared.records).toHaveLength(1);
    expect(linked.size).toBe(0);
    expect(said).toEqual({
      linked: 0,
      notes: [
        '1 went as read, with the comments left on them, and may stand beside the posts ' +
          'Salesforce wrote: which email, comment, activity or article each tells of could not be told',
      ],
    });
  });

  it('leaves to an upsert the post of its own id, which an insert links to', async () => {
    const own = async (operation: 'insert' | 'upsert') => {
      const { prepared, linked } = await linkFeedPosts({
        config: { operation },
        prepared: preparedOf(emailPost()),
        links: links(),
        query: holding(there(POST)),
      });
      return { sent: prepared.records.length, linked: [...linked] };
    };

    expect(await own('upsert')).toEqual({ sent: 1, linked: [] });
    expect(await own('insert')).toEqual({ sent: 0, linked: [[POST, POST]] });
  });

  it('counts an email an earlier run of the configuration wrote', async () => {
    const run = new SyncRunLinks(
      new Map([
        [CASE.slice(0, 15), CASE_COPY],
        [EMAIL.slice(0, 15), EMAIL_COPY],
      ]),
    );

    const { linked } = await linkFeedPosts({
      config: { operation: 'insert' },
      prepared: preparedOf(emailPost()),
      links: run,
      query: holding(there()),
      querySource: source,
    });

    expect([...linked]).toEqual([[POST, POST_THERE]]);
    // Linked, that post is the run's: another email's would not be taken for it.
    expect(run.isACopy(POST_THERE)).toBe(true);
  });

  it('asks nothing in a simulation, which says how many the platform may write', async () => {
    const query = holding(there());

    const { prepared, said } = await linkFeedPosts({
      config: { operation: 'insert' },
      prepared: preparedOf(emailPost()),
      links: links(),
      query,
      simulated: true,
    });

    expect(prepared.records).toHaveLength(1);
    expect(said).toEqual({
      linked: 0,
      notes: [expect.stringMatching(/^Up to 1 post of a feed the platform may write with /)],
    });
    expect(query).not.toHaveBeenCalled();
  });

  it('says nothing of a feed the platform writes nothing of', async () => {
    const words = { Id: POST, Type: 'TextPost', Body: 'Hello', ParentId: CASE };
    for (const simulated of [true, false]) {
      const { said } = await linkFeedPosts({
        config: { operation: 'insert' },
        prepared: preparedOf(words),
        links: links(),
        query: holding(),
        simulated,
      });
      expect(said).toBeUndefined();
    }
  });
});
