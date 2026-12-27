import { describe, expect, it, vi } from 'vitest';
import { publishArticleVersion } from './articlePublication';

describe('publishArticleVersion', () => {
  it('asks the org to put the version online, by its id', async () => {
    const request = vi.fn(async () => undefined);
    await publishArticleVersion({ request }, 'ka0000000000001AAA');
    expect(request.mock.calls).toEqual([
      [
        {
          method: 'PATCH',
          url: '/knowledgeManagement/articleVersions/masterVersions/ka0000000000001AAA',
          body: '{"publishStatus":"Online"}',
          headers: { 'Content-Type': 'application/json' },
        },
      ],
    ]);
  });

  it.each(['', '../sobjects/Account', 'ka0000000000001AA', 'ka00000000000 1AAA'])(
    'sends nothing for %j, which is no record id',
    async (id) => {
      const request = vi.fn(async () => undefined);
      await expect(publishArticleVersion({ request }, id)).rejects.toThrow('is not a record id.');
      expect(request).not.toHaveBeenCalled();
    },
  );

  it('throws what the org refuses it for', async () => {
    const refused = new Error('INSUFFICIENT_ACCESS: you cannot publish articles');
    await expect(
      publishArticleVersion({ request: () => Promise.reject(refused) }, 'ka0000000000001AAA'),
    ).rejects.toBe(refused);
  });
});
