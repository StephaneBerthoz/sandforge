import { describe, expect, it, vi } from 'vitest';
import { unreadClassificationStop } from './unreadClassificationStop.js';

const QUESTION = {
  act: 'masking',
  org: 'UAT',
  unread: [
    { objectApiName: 'Contact', message: 'QUERY_TIMEOUT' },
    { objectApiName: 'Lead', message: 'QUERY_TIMEOUT' },
  ],
} as const;

describe('unreadClassificationStop', () => {
  it('lets go an act whose org said it of each object, or whose request accepts the others by name', async () => {
    const confirmUnreadClassification = vi.fn(async () => false);
    const window = { confirmUnreadClassification };
    expect(
      await unreadClassificationStop({ ...QUESTION, unread: [] }, undefined, window),
    ).toBeUndefined();
    expect(await unreadClassificationStop(QUESTION, ['lead', 'Contact'], window)).toBeUndefined();
    expect(confirmUnreadClassification).not.toHaveBeenCalled();
  });

  it('refuses the act with nobody to ask, on the objects not accepted alone', async () => {
    expect(await unreadClassificationStop(QUESTION, ['Lead'], {})).toEqual({
      code: 'CLASSIFICATION_UNREAD',
      message: expect.stringMatching(
        /of Contact \(QUERY_TIMEOUT\)\..*: --accept-unread-classification Contact\. Nothing was masked\.$/,
      ),
      unread: ['Contact'],
    });
    const named = await unreadClassificationStop(QUESTION, undefined, undefined, ({ unread }) =>
      unread.map((o) => `[${o.objectApiName}]`).join(''),
    );
    expect(named?.message).toMatch(/left as it is: \[Contact\]\[Lead\]\. Nothing was masked\.$/);
  });

  it('stops the act for the objects the org did not search, whatever is accepted by name', async () => {
    const searched = { ...QUESTION, search: 'REQUEST_LIMIT_EXCEEDED' };
    const all = ['Contact', 'Lead'];
    expect(await unreadClassificationStop(searched, all, {})).toEqual({
      code: 'CLASSIFICATION_UNREAD',
      message: expect.stringMatching(
        /which of its other objects .* \(REQUEST_LIMIT_EXCEEDED\)\..*: --object <Object>\. Nothing was masked\.$/,
      ),
      unread: [],
    });
    const confirmUnreadClassification = vi.fn(async () => true);
    expect(
      await unreadClassificationStop(searched, all, { confirmUnreadClassification }),
    ).toBeUndefined();
    expect(confirmUnreadClassification).toHaveBeenCalledWith({ ...searched, unread: [] });
  });

  it('asks in the window on the objects not accepted alone, and stops the act once told no', async () => {
    const answers = [true, false];
    const confirmUnreadClassification = vi.fn(async () => answers.shift()!);
    const window = { confirmUnreadClassification };
    expect(await unreadClassificationStop(QUESTION, ['Lead'], window)).toBeUndefined();
    expect(confirmUnreadClassification).toHaveBeenCalledWith({
      ...QUESTION,
      unread: [QUESTION.unread[0]],
    });
    expect(await unreadClassificationStop(QUESTION, undefined, window)).toEqual({
      code: 'GUARD_DECLINED',
      message: 'Operation cancelled by user (confirmation declined).',
      unread: ['Contact', 'Lead'],
    });
  });
});
