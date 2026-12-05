import { describe, it, expect, beforeEach, vi } from 'vitest';
import { OnboardingService } from './OnboardingService';

describe('OnboardingService', () => {
  let service: OnboardingService;
  let store: Map<string, string>;
  const mockUpdate = vi.fn<(key: string, value: string | undefined) => Promise<void>>();

  beforeEach(() => {
    store = new Map();
    mockUpdate.mockClear();
    mockUpdate.mockImplementation(async (key: string, value: string | undefined) => {
      if (value === undefined) store.delete(key);
      else store.set(key, value);
    });
    service = new OnboardingService({
      get: (key: string) => store.get(key),
      update: mockUpdate,
    });
  });

  describe('shouldShowWhatsNew', () => {
    it('should return false when no previous version is stored', () => {
      expect(service.shouldShowWhatsNew('1.0.0')).toBe(false);
    });

    it('should return false when version matches stored version', async () => {
      await service.markVersionSeen('1.0.0');
      expect(service.shouldShowWhatsNew('1.0.0')).toBe(false);
    });

    it('should return true when version differs from stored version', async () => {
      await service.markVersionSeen('0.9.0');
      expect(service.shouldShowWhatsNew('1.0.0')).toBe(true);
    });
  });

  describe('isFirstLaunch', () => {
    it('should return true when no version has ever been stored', () => {
      expect(service.isFirstLaunch()).toBe(true);
    });

    it('should return false after a version has been seen', async () => {
      await service.markVersionSeen('1.0.0');
      expect(service.isFirstLaunch()).toBe(false);
    });
  });

  describe('lastSeenVersion', () => {
    it("names the version last recorded, the one What's New lists the releases after", async () => {
      expect(service.lastSeenVersion()).toBeUndefined();
      await service.markVersionSeen('1.68.0');
      expect(service.lastSeenVersion()).toBe('1.68.0');
    });
  });

  describe('markVersionSeen', () => {
    it('should persist the version string', async () => {
      await service.markVersionSeen('2.1.0');
      expect(mockUpdate).toHaveBeenCalledWith('sandforge.lastVersion', '2.1.0');
    });
  });

  describe('claimReviewOffer', () => {
    it('answers yes the first time on the machine, and records it in the global state', async () => {
      expect(await service.claimReviewOffer('1.89.0')).toBe(true);
      expect(store.get('sandforge.reviewAsked')).toBe('1.89.0');
    });

    it('answers no once it was asked, by this window or by another', async () => {
      await service.claimReviewOffer('1.89.0');
      expect(await service.claimReviewOffer('1.89.0')).toBe(false);

      const another = new OnboardingService({
        get: (key: string) => store.get(key),
        update: mockUpdate,
      });
      expect(await another.claimReviewOffer('1.90.0')).toBe(false);
      expect(store.get('sandforge.reviewAsked')).toBe('1.89.0');
    });

    it('answers yes to one of two asks made at once, before the global state has kept the first', async () => {
      mockUpdate.mockImplementation(async (key: string, value: string | undefined) => {
        await Promise.resolve();
        if (value === undefined) store.delete(key);
        else store.set(key, value);
      });
      const answers = await Promise.all([
        service.claimReviewOffer('1.89.0'),
        service.claimReviewOffer('1.89.0'),
      ]);
      expect(answers.filter(Boolean)).toHaveLength(1);
    });

    it('answers no when the global state would not keep it, rather than ask again later', async () => {
      mockUpdate.mockRejectedValueOnce(new Error('storage closed'));
      expect(await service.claimReviewOffer('1.89.0')).toBe(false);
    });

    it('is kept when the retired state is dropped', async () => {
      await service.claimReviewOffer('1.89.0');
      store.set('sandforge.onboardingCompleted', 'true');
      await service.dropRetiredState();
      expect(store.get('sandforge.reviewAsked')).toBe('1.89.0');
    });
  });

  describe('dropRetiredState', () => {
    it('removes the finished tour flag an earlier version wrote, which nothing reads', async () => {
      store.set('sandforge.onboardingCompleted', 'true');

      await service.dropRetiredState();

      expect(store.has('sandforge.onboardingCompleted')).toBe(false);
      expect(mockUpdate).toHaveBeenCalledWith('sandforge.onboardingCompleted', undefined);
    });

    it('writes nothing when the flag is not there', async () => {
      await service.dropRetiredState();

      expect(mockUpdate).not.toHaveBeenCalled();
    });

    it('keeps the version What’s New is told from', async () => {
      store.set('sandforge.lastVersion', '1.0.0');
      store.set('sandforge.onboardingCompleted', 'true');

      await service.dropRetiredState();

      expect(store.get('sandforge.lastVersion')).toBe('1.0.0');
    });
  });
});
