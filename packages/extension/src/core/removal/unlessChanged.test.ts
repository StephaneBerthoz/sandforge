import { describe, expect, it, vi } from 'vitest';

import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../../test/memoryRemovalOrg.js';
import { OrgClock } from '../common/orgClock.js';
import { sentSince, takingChanged } from '../engine/sameSentTwice.js';
import type { BulkDeleteAnswer } from './deleteRecords.js';
import { NOT_LOOKED_AT } from '../common/changedSinceSent.js';
import { LEFT_AS_CHANGED, unlessChanged, type PassRead } from './unlessChanged.js';

const COLLEAGUE = '005000000000002AAA';
const PLATFORM = '005000000000009AAA';
const id = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const [A, B, C] = [id(1), id(2), id(3)];
const OLD = '2026-12-01T08:00:00.000Z';

/** An org of contacts, whose jobs take every record handed over. */
class JobOrg extends MemoryRemovalOrg {
  readonly jobs: string[][] = [];
  answers: BulkDeleteAnswer[] = [];
  async bulkDestroy(objectApiName: string, ids: readonly string[]): Promise<BulkDeleteAnswer> {
    this.jobs.push([...ids]);
    const answer = this.answers.shift();
    if (answer) return answer;
    for (const one of ids) this.trash(objectApiName, one);
    return { kind: 'answered', rows: ids.map(() => ({ success: true })), requests: 5 };
  }
}

function contacts(...ids: string[]): JobOrg {
  const org = new JobOrg();
  for (const Id of ids) org.add('Contact', { Id, LastModifiedById: MEMORY_ORG_USER }, OLD);
  org.add('User', { Id: COLLEAGUE, UserType: 'Standard' }, OLD);
  org.add('User', { Id: PLATFORM, UserType: 'CloudIntegrationUser' }, OLD);
  return org;
}

/** What a pass that began a minute ago knows, the date of each record among it. */
const readAMinuteAgo = (more: Partial<PassRead> = {}): PassRead => ({
  from: Date.now() - 60_000,
  dated: () => Date.parse(OLD),
  ...more,
});
/** The same, of a pass that kept no date. */
const UNDATED: Partial<PassRead> = { dated: () => undefined };

const ago = (seconds: number): string => new Date(Date.now() - seconds * 1_000).toISOString();
const changed = (org: MemoryRemovalOrg, one: string, by: string, seconds: number): void => {
  org.edit('Contact', one, {}, by);
  org.touch('Contact', one, ago(seconds));
};
/** What a delete answered of each record: deleted, or the code it was refused with. */
const answered = (rows: unknown): unknown[] =>
  (rows as Array<{ success: boolean; errors: Array<{ statusCode: string }> }>).map((row) =>
    row.success ? 'deleted' : row.errors[0].statusCode,
  );

describe('unlessChanged, over REST', () => {
  it('leaves a record someone changed, says when and who, and deletes the others', async () => {
    const org = contacts(A, B, C);
    changed(org, B, COLLEAGUE, 30);
    const at = Date.parse(String(org.all('Contact')[1].LastModifiedDate));
    const rows = await unlessChanged(org, readAMinuteAgo()).destroy('Contact', [A, B, C]);

    expect(org.deletes).toEqual([{ objectApiName: 'Contact', ids: [A, C] }]);
    expect(rows).toMatchObject([
      { id: A, success: true },
      {
        id: B,
        success: false,
        errors: [
          {
            statusCode: 'CHANGED_SINCE_SENT',
            message: LEFT_AS_CHANGED,
            changedAt: at,
            changedBy: COLLEAGUE,
          },
        ],
      },
      { id: C, success: true },
    ]);
  });

  it('sends nothing when every record stays, and one read alone when none changed', async () => {
    const org = contacts(A, B);
    const session = unlessChanged(org, readAMinuteAgo());
    changed(org, A, COLLEAGUE, 30);
    expect(answered(await session.destroy('Contact', [A]))).toEqual(['CHANGED_SINCE_SENT']);
    expect(org.deletes).toEqual([]);

    const query = vi.spyOn(org, 'query');
    expect(answered(await session.destroy('Contact', [B]))).toEqual(['deleted']);
    expect(query.mock.calls).toHaveLength(1);
  });

  it("tells its own user's change apart by date, until the pass writes", async () => {
    const org = contacts(A, B, C);
    const pass: { wroteFrom?: number } = {};
    const session = unlessChanged(org, readAMinuteAgo({ wroteFrom: () => pass.wroteFrom }));
    changed(org, A, MEMORY_ORG_USER, 40);
    expect(answered(await session.destroy('Contact', [A]))).toEqual(['CHANGED_SINCE_SENT']);

    // From then on, what dates a record may be what the pass deletes around it.
    pass.wroteFrom = Date.now() - 20_000;
    changed(org, B, MEMORY_ORG_USER, 10);
    changed(org, C, MEMORY_ORG_USER, 30);
    expect(answered(await session.destroy('Contact', [B, C]))).toEqual([
      'deleted',
      'CHANGED_SINCE_SENT',
    ]);
  });

  it('takes what its first delete dated anew, a change before it aside', async () => {
    const org = contacts(A, B, C);
    const session = unlessChanged(org, readAMinuteAgo());
    await session.destroy('Contact', [A]);
    org.edit('Contact', B, {}, MEMORY_ORG_USER);
    changed(org, C, MEMORY_ORG_USER, 30);
    expect(answered(await session.destroy('Contact', [B, C]))).toEqual([
      'deleted',
      'CHANGED_SINCE_SENT',
    ]);
  });

  it('takes a record the platform dated anew, and one its caller says the org did', async () => {
    const org = contacts(A, B, C);
    changed(org, A, PLATFORM, 30);
    changed(org, B, COLLEAGUE, 30);
    changed(org, C, COLLEAGUE, 30);
    const session = unlessChanged(
      org,
      readAMinuteAgo({ itsOwn: (object, key) => object === 'Contact' && B.startsWith(key) }),
    );
    expect(answered(await session.destroy('Contact', [A, B, C]))).toEqual([
      'deleted',
      'deleted',
      'CHANGED_SINCE_SENT',
    ]);
  });

  it('takes a user the org does not tell of for a person', async () => {
    const org = contacts(A);
    org.refuseRead.set('User', { errorCode: 'INVALID_TYPE', message: 'no' });
    changed(org, A, PLATFORM, 30);
    expect(answered(await unlessChanged(org, readAMinuteAgo()).destroy('Contact', [A]))).toEqual([
      'CHANGED_SINCE_SENT',
    ]);
  });

  it('reads what changed since the pass began where it kept no date', async () => {
    const org = contacts(A, B, C);
    changed(org, A, COLLEAGUE, 90);
    changed(org, B, COLLEAGUE, 30);
    changed(org, C, MEMORY_ORG_USER, 30);
    const session = unlessChanged(org, readAMinuteAgo(UNDATED));
    expect(answered(await session.destroy('Contact', [A, B, C]))).toEqual([
      'deleted',
      'CHANGED_SINCE_SENT',
      // Its own user: created by the run a moment before, maybe.
      'deleted',
    ]);
  });

  it("reads those dates by the org's clock, asked once and only of a recent one", async () => {
    let ahead = 0;
    const org = new JobOrg({}, { now: () => Date.now() + ahead });
    for (const Id of [A, B]) org.add('Contact', { Id, LastModifiedById: MEMORY_ORG_USER }, OLD);
    const session = unlessChanged(org, readAMinuteAgo({ ...UNDATED, clock: new OrgClock(org) }));
    await session.destroy('Contact', [A]);
    expect(org.soapCalls).toBe(0);

    // Changed a minute before the pass, on an org three minutes ahead.
    ahead = 180_000;
    org.add(
      'Contact',
      { Id: C, LastModifiedById: COLLEAGUE },
      new Date(Date.now() + 60_000).toISOString(),
    );
    expect(answered(await session.destroy('Contact', [B, C]))).toEqual(['deleted', 'deleted']);
  });

  it('reads an object that names nobody by its date, until the pass writes', async () => {
    const org = contacts(A, B, C);
    org.missingFields.set('Contact', new Set(['LastModifiedById']));
    changed(org, A, COLLEAGUE, 30);
    const session = unlessChanged(org, readAMinuteAgo());
    const query = vi.spyOn(org, 'query');
    expect(answered(await session.destroy('Contact', [A, B]))).toEqual([
      'CHANGED_SINCE_SENT',
      'deleted',
    ]);
    expect(query.mock.calls).toHaveLength(2);
    org.edit('Contact', C, {}, COLLEAGUE);
    // Nothing says whether the delete before dated it.
    expect(answered(await session.destroy('Contact', [C]))).toEqual(['deleted']);
    expect(query.mock.calls).toHaveLength(3);
  });

  it('reads an object by the column its dates were read from, and one that keeps none no more', async () => {
    const org = contacts(A, B);
    const query = vi.spyOn(org, 'query');
    changed(org, A, COLLEAGUE, 30);
    const stamped = unlessChanged(org, readAMinuteAgo({ datedBy: () => 'SystemModstamp' }));
    expect(answered(await stamped.destroy('Contact', [A]))).toEqual(['CHANGED_SINCE_SENT']);
    expect(query.mock.calls).toEqual([
      [`SELECT Id, SystemModstamp FROM Contact WHERE Id IN ('${A}')`],
    ]);

    org.missingFields.set('Contact', new Set(['LastModifiedDate', 'SystemModstamp']));
    query.mockClear();
    const undated = unlessChanged(org, readAMinuteAgo());
    expect(answered(await undated.destroy('Contact', [A]))).toEqual(['deleted']);
    expect(answered(await undated.destroy('Contact', [B]))).toEqual(['deleted']);
    expect(query.mock.calls).toHaveLength(3);
    // The org dates neither a change nor the removal of a file's link.
    query.mockClear();
    await undated.destroy('ContentDocumentLink', ['06A000000000001AAA']);
    expect(query).not.toHaveBeenCalled();
  });

  it('asks who its user is again when the org did not say, and holds what changed until it does', async () => {
    const org = contacts(A, B, C);
    changed(org, A, MEMORY_ORG_USER, 5);
    changed(org, C, PLATFORM, 5);
    const userId = org.userId.bind(org);
    org.userId = async () => {
      org.userId = userId;
      throw new Error('SERVER_UNAVAILABLE: the org did not answer');
    };
    const session = unlessChanged(org, readAMinuteAgo(UNDATED));
    const rows = await session.destroy('Contact', [A, B, C]);
    // Dated anew by the user the pass deletes as, maybe: not said to be someone's.
    expect(answered(rows)).toEqual([NOT_LOOKED_AT, 'deleted', 'deleted']);
    expect(rows).toMatchObject([
      {
        errors: [
          {
            message: expect.stringMatching(
              /^Not deleted: .* who it deletes as.*The org said: SERVER_UNAVAILABLE: the org did not answer$/,
            ),
          },
        ],
      },
      {},
      {},
    ]);
    expect(answered(await session.destroy('Contact', [A]))).toEqual(['deleted']);
  });

  it('ends as its delete would when the session ends as it asks who its user is', async () => {
    const org = contacts(A);
    changed(org, A, COLLEAGUE, 30);
    org.userId = async () => {
      throw Object.assign(new Error('expired'), { errorCode: 'INVALID_SESSION_ID' });
    };
    await expect(unlessChanged(org, readAMinuteAgo()).destroy('Contact', [A])).rejects.toThrow(
      'expired',
    );
    expect(org.deletes).toEqual([]);
  });

  it('sends no record the org does not tell of, and says why', async () => {
    const org = contacts(A, B);
    org.refuseRead.set('Contact', { errorCode: 'QUERY_TIMEOUT', message: 'too long' });
    const rows = await unlessChanged(org, readAMinuteAgo()).destroy('Contact', [A, B]);
    expect(answered(rows)).toEqual([NOT_LOOKED_AT, NOT_LOOKED_AT]);
    expect(rows).toMatchObject([
      { errors: [{ message: expect.stringMatching(/^Not deleted: .*The org said: .*too long$/) }] },
      {},
    ]);
    expect(org.deletes).toEqual([]);
  });

  it('looks at nothing where what changed is taken, nor at a call sent before', async () => {
    const org = contacts(A, B);
    for (const one of [A, B]) changed(org, one, COLLEAGUE, 30);
    const query = vi.spyOn(org, 'query');
    const session = unlessChanged(org, readAMinuteAgo());
    await takingChanged(() => session.destroy('Contact', [A]));
    await sentSince({ firstSentAt: Date.now() }, () => session.destroy('Contact', [B]));
    expect(org.all('Contact')).toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('reads with their dates what else is read of the records before a delete', async () => {
    const org = contacts(A, B);
    for (const row of org.all('Contact')) row.AccountId = '001000000000001AAA';
    const took = vi.fn();
    const query = vi.spyOn(org, 'query');
    const session = unlessChanged(
      org,
      readAMinuteAgo({ alongside: { fieldsOf: async () => ['AccountId'], took } }),
    );
    await session.destroy('Contact', [A]);
    expect(query.mock.calls.map(([soql]) => soql)).toEqual([
      `SELECT Id, LastModifiedDate, LastModifiedById, AccountId FROM Contact WHERE Id IN ('${A}')`,
    ]);
    expect(took).toHaveBeenCalledWith('Contact', [
      expect.objectContaining({ Id: A, AccountId: '001000000000001AAA' }),
    ]);

    // One of the fields the org will not read leaves the dates read alone.
    org.missingFields.set('Contact', new Set(['AccountId']));
    changed(org, B, COLLEAGUE, 30);
    expect(answered(await session.destroy('Contact', [B]))).toEqual(['CHANGED_SINCE_SENT']);
  });
});

describe('unlessChanged, by job', () => {
  it('leaves out of a job what someone changed, in its place, its read counted', async () => {
    const org = contacts(A, B, C);
    changed(org, B, COLLEAGUE, 30);
    const answer = await unlessChanged(org, readAMinuteAgo()).bulkDestroy('Contact', [A, B, C]);
    expect(org.jobs).toEqual([[A, C]]);
    expect(answer).toEqual({
      kind: 'answered',
      rows: [
        { success: true },
        {
          success: false,
          error: `CHANGED_SINCE_SENT:${LEFT_AS_CHANGED}`,
          changed: {
            at: Date.parse(String(org.all('Contact')[0].LastModifiedDate)),
            by: COLLEAGUE,
          },
        },
        { success: true },
      ],
      // The dates, who the user is, and the job's own five.
      requests: 7,
    });
  });

  it('opens no job for records that all stay', async () => {
    const org = contacts(A);
    changed(org, A, COLLEAGUE, 30);
    const answer = await unlessChanged(org, readAMinuteAgo()).bulkDestroy('Contact', [A]);
    expect(org.jobs).toEqual([]);
    expect(answer).toMatchObject({ kind: 'answered', rows: [{ success: false }] });
  });

  it('keeps what it found of a job the org took nothing of, for the calls that follow', async () => {
    const org = contacts(A, B);
    org.answers = [{ kind: 'untouched', reason: 'not a Bulk API object' }];
    changed(org, A, COLLEAGUE, 30);
    const session = unlessChanged(org, readAMinuteAgo());
    await session.bulkDestroy('Contact', [A, B]);
    const rows = await sentSince({ firstSentAt: Date.now() }, () =>
      session.destroy('Contact', [A, B]),
    );
    expect(answered(rows)).toEqual(['CHANGED_SINCE_SENT', 'deleted']);
  });

  it('reads what changed of many records by its date, a page at a time', async () => {
    const many = Array.from({ length: 10_000 }, (_, n) => id(n + 1));
    const org = contacts(...many);
    // As many changed by others as two pages hold, one of them of the job.
    for (let n = 0; n < 2_500; n++) {
      org.add(
        'Contact',
        { Id: `003Z${String(n).padStart(11, '0')}AAA`, LastModifiedById: COLLEAGUE },
        ago(20),
      );
    }
    changed(org, many[4_999], COLLEAGUE, 30);
    changed(org, many[5_000], MEMORY_ORG_USER, 5);
    const query = vi.spyOn(org, 'query');
    const session = unlessChanged(org, readAMinuteAgo({ wroteFrom: () => Date.now() - 10_000 }));
    const answer = await session.bulkDestroy('Contact', many);

    expect(org.jobs[0]).toHaveLength(9_999);
    expect(org.jobs[0]).not.toContain(many[4_999]);
    const asked = query.mock.calls.map(([soql]) => soql).filter((soql) => soql.includes('Contact'));
    expect(asked).toHaveLength(2);
    expect(asked[0]).toMatch(
      /^SELECT Id, LastModifiedDate, LastModifiedById FROM Contact WHERE SystemModstamp >= (\S+) AND LastModifiedDate >= \1 AND \(LastModifiedById != '005000000000001' OR LastModifiedDate < \S+\) ORDER BY Id LIMIT 2000$/,
    );
    expect(asked[1]).toMatch(/ AND Id > '003\w{15}' ORDER BY Id LIMIT 2000$/);
    expect(answer.requests).toBe(5 + 3);
  });

  it('reads them by their ids where the org will not be read by date', async () => {
    const many = Array.from({ length: 2_200 }, (_, n) => id(n + 1));
    const org = contacts(...many);
    changed(org, many[7], COLLEAGUE, 30);
    const query = org.query.bind(org);
    org.query = async (soql, options) => {
      if (soql.includes('SystemModstamp >=')) throw new Error('QUERY_TIMEOUT');
      return query(soql, options);
    };
    await unlessChanged(org, readAMinuteAgo()).bulkDestroy('Contact', many);
    expect(org.jobs[0]).toHaveLength(2_199);
  });
});
