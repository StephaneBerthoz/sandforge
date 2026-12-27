import { describe, expect, it, vi } from 'vitest';

import { orgError } from '../../test/memoryRemovalOrg.js';
import { VERSION_FILTER_REFUSAL } from '../../test/memoryKnowledgeOrg.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { articleSource, statusToGiveWords } from './articleSource.js';

const refused = () => orgError(VERSION_FILTER_REFUSAL.errorCode, VERSION_FILTER_REFUSAL.message);

describe('articleSource', () => {
  it('says which filter to give the object where the source reads one status at a time, and reads no other', async () => {
    const query = vi.fn(async (_soql: string): Promise<unknown> => Promise.reject(refused()));

    const read = articleSource(query)('SELECT COUNT() FROM Knowledge__kav');

    await expect(read).rejects.toMatchObject({
      errorCode: 'MALFORMED_QUERY',
      message: statusToGiveWords('Knowledge__kav'),
    });
    expect(statusToGiveWords('Knowledge__kav')).toContain(
      `--where "Knowledge__kav=PublishStatus = 'Online'"`,
    );
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('gives the answer of any read the org takes, and any other refusal, as they came', async () => {
    const answer = { records: [], totalSize: 0, done: true };
    await expect(
      articleSource(async (_soql: string) => answer)('SELECT Id FROM Knowledge__kav'),
    ).resolves.toBe(answer);
    const down = orgError('REQUEST_LIMIT_EXCEEDED', 'TotalRequests Limit exceeded.');
    const fails = articleSource(async (_soql: string) => Promise.reject(down));
    await expect(fails('SELECT Id FROM Knowledge__kav')).rejects.toBe(down);
    const account = articleSource(async (_soql: string) => Promise.reject(refused()));
    await expect(account('SELECT Id FROM Account').catch(extractErrorMessage)).resolves.toContain(
      'Implementation restriction',
    );
  });
});
