import { expect, it, vi } from 'vitest';

it('waits for what a busy machine takes more than a second over, and no longer than a wait says', async () => {
  let come = false;
  setTimeout(() => (come = true), 1_200);

  await expect(vi.waitFor(() => expect(come).toBe(true), { timeout: 50 })).rejects.toThrow();
  await expect(vi.waitUntil(() => come, 50)).rejects.toThrow('Timed out');
  await vi.waitFor(() => expect(come).toBe(true));
  await expect(vi.waitUntil(() => come)).resolves.toBe(true);
});
