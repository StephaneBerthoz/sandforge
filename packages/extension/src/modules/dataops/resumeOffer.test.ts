import { describe, expect, it, vi } from 'vitest';

import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { MaskingCheckpointStore, maskingFingerprint } from './MaskingCheckpointStore.js';
import { offerResume, type ResumeAsked, type ResumeOfferReads } from './resumeOffer.js';

const RULES = [{ fieldPattern: 'Contact.Email', ruleType: 'fake' as const, description: '' }];
const ASKED: ResumeAsked = {
  orgId: 'org-1',
  templateId: 'tpl-1',
  rules: RULES,
  objects: ['Contact'],
};
const SAVED = '2026-12-01T10:00:00.000Z';

/** The checkpoints of a store where a run of `where` stopped, two records refused. */
function stoppedRun(where?: string): MaskingCheckpointStore {
  const config = new ConfigStore(new InMemoryConfigStoreBackend());
  config.initialize();
  const checkpoints = new MaskingCheckpointStore(config);
  checkpoints.save({
    id: 'run-1',
    orgId: 'org-1',
    templateId: 'tpl-1',
    fingerprint: maskingFingerprint(RULES, ['Contact'], where),
    savedAt: SAVED,
    snapshot: true,
    objects: [
      { objectApiName: 'Contact', done: true, refused: ['003000000000001', '003000000000002'] },
    ],
  });
  return checkpoints;
}

function reads(over: Partial<ResumeOfferReads> = {}): ResumeOfferReads {
  return {
    reading: { checkpoints: stoppedRun() },
    lost: async () => undefined,
    stopped: async () => undefined,
    countPast: async () => 0,
    heldOf: async () => 0,
    ...over,
  };
}

describe('what a coverage offers of the last run', () => {
  it('offers the run of the same rules, objects and filter, with what its resume does', async () => {
    expect(await offerResume(ASKED, reads())).toEqual({
      checkpoint: {
        id: 'run-1',
        savedAt: SAVED,
        objects: [{ objectApiName: 'Contact', done: true, toReadBack: 0, toRetry: 2 }],
      },
    });
  });

  it('names the run that stopped when the request is another than its own', async () => {
    const reading = { checkpoints: stoppedRun("LastName LIKE 'A%'") };
    expect(await offerResume(ASKED, reads({ reading }))).toEqual({
      stoppedRun: { id: 'run-1', savedAt: SAVED },
    });
  });

  it('offers nothing of an org with no run that stopped', async () => {
    const none = await offerResume({ ...ASKED, orgId: 'org-2' }, reads());
    expect(none).toEqual({});
  });

  it('says what the journal refuses, before anything else is read', async () => {
    const lost = vi.fn(async () => undefined);
    const reading = { checkpoints: stoppedRun(), refusal: 'Its journal does not read.' };
    expect(await offerResume(ASKED, reads({ reading, lost }))).toEqual({
      resumeRefused: 'Its journal does not read.',
      resumeRefusedCode: 'NOTHING_TO_RESUME',
    });
    expect(lost).not.toHaveBeenCalled();
  });

  it('says why the values it kept, or the org, stop it, each under its code', async () => {
    const gone = {
      code: 'NOTHING_TO_RESUME',
      message: 'Its snapshot is gone.',
      gone: true as const,
    };
    expect(await offerResume(ASKED, reads({ lost: async () => gone }))).toEqual({
      resumeRefused: 'Its snapshot is gone.',
      resumeRefusedCode: 'NOTHING_TO_RESUME',
      resumeGone: true,
      // What gives it up, among others that stopped.
      resumeRefusedRun: 'run-1',
    });
    const gaps = {
      fieldsNotFound: [{ objectApiName: 'Contact', fieldApiName: 'Email' }],
      objectsNotCovered: [],
    };
    const hidden = { code: 'MASKING_FIELDS_UNSEEN', message: 'Contact.Email is hidden.', gaps };
    const stopped = vi.fn(async () => hidden);
    expect(await offerResume(ASKED, reads({ stopped }))).toEqual({
      resumeRefused: 'Contact.Email is hidden.',
      resumeRefusedCode: 'MASKING_FIELDS_UNSEEN',
      resumeRefusedRun: 'run-1',
      resumeRefusedGaps: gaps,
    });
    // Asked of the objects its resume writes, over the plan its run began with.
    expect(stopped).toHaveBeenCalledWith(
      [expect.objectContaining({ objectApiName: 'Contact', toRetry: 2 })],
      ASKED.objects,
    );
  });

  it('offers the run that began with the objects the org gave then, and says what it leaves', async () => {
    const stopped = vi.fn(async () => undefined);
    const leaves = { recognizedSince: ['Account.PersonEmail'] };
    const otherwise = { objects: ASKED.objects, says: async () => ({ leaves }) };
    const asked = { ...ASKED, objects: [...ASKED.objects, 'Account'], otherwise };

    const offered = await offerResume(asked, reads({ stopped }));

    expect(offered.checkpoint).toMatchObject({ id: 'run-1', ...leaves });
    expect(stopped).toHaveBeenCalledWith(expect.anything(), ASKED.objects);
  });

  it('says why that run waits for the org to show again what it masks', async () => {
    const refused = { code: 'NOTHING_TO_RESUME', message: 'Not shown now.' };
    const otherwise = { objects: ASKED.objects, says: async () => ({ refused }) };

    expect(await offerResume({ ...ASKED, objects: ['Lead'], otherwise }, reads())).toEqual({
      resumeRefused: 'Not shown now.',
      resumeRefusedCode: 'NOTHING_TO_RESUME',
      resumeRefusedRun: 'run-1',
    });
  });
});
