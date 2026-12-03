import { describe, it, expect, vi } from 'vitest';
import { HealthCheck, bandedScore } from './HealthCheck';
import type { HealthSignal, HealthSignalProvider } from './HealthCheck';

function createSignal(overrides?: Partial<HealthSignal>): HealthSignal {
  return {
    name: 'test',
    status: 'ok',
    score: 100,
    message: 'All clear',
    ...overrides,
  };
}

describe('HealthCheck', () => {
  describe('computeHealth', () => {
    it('carries the score its status is drawn from, and none when no signal was read', async () => {
      // The Monitor's KPI tile, Home's health card and `sandforge monitor`
      // show this score; it was a second one, computed elsewhere, that read
      // 100 on an org nothing could be read of.
      const read = await new HealthCheck([
        vi
          .fn()
          .mockResolvedValue(createSignal({ name: 'apiLimits', score: 60, status: 'warning' })),
        vi.fn().mockResolvedValue(createSignal({ name: 'storage', score: 71 })),
        vi
          .fn()
          .mockResolvedValue(createSignal({ name: 'recentErrors', score: 0, status: 'unknown' })),
      ]).computeHealth('org-1');
      expect(read.score).toBe(66);
      expect(read.overall).toBe('degraded');

      const unread = await new HealthCheck([
        vi.fn().mockResolvedValue(createSignal({ name: 'apiLimits', score: 0, status: 'unknown' })),
      ]).computeHealth('org-1');
      expect(unread.score).toBeNull();
      expect(unread.overall).toBe('unknown');
    });

    it('should aggregate signals into an OrgHealthStatus', async () => {
      const providers: HealthSignalProvider[] = [
        vi.fn().mockResolvedValue(createSignal({ name: 'apiLimits', score: 90 })),
        vi.fn().mockResolvedValue(createSignal({ name: 'storage', score: 85 })),
      ];

      const health = new HealthCheck(providers);
      const result = await health.computeHealth('org-1');

      expect(result.orgId).toBe('org-1');
      expect(result.overall).toBe('healthy');
      expect(result.lastChecked).toBeDefined();
    });

    it('should reflect degraded status when average score is between 50 and 80', async () => {
      const providers: HealthSignalProvider[] = [
        vi
          .fn()
          .mockResolvedValue(createSignal({ name: 'apiLimits', score: 60, status: 'warning' })),
        vi.fn().mockResolvedValue(createSignal({ name: 'storage', score: 70, status: 'ok' })),
      ];

      const health = new HealthCheck(providers);
      const result = await health.computeHealth('org-1');

      expect(result.overall).toBe('degraded');
    });

    it('should reflect critical status when average score is below 50', async () => {
      const providers: HealthSignalProvider[] = [
        vi
          .fn()
          .mockResolvedValue(createSignal({ name: 'apiLimits', score: 20, status: 'critical' })),
        vi.fn().mockResolvedValue(createSignal({ name: 'storage', score: 30, status: 'critical' })),
      ];

      const health = new HealthCheck(providers);
      const result = await health.computeHealth('org-1');

      expect(result.overall).toBe('critical');
    });

    it('should map apiLimits signal status to apiLimitsStatus', async () => {
      const providers: HealthSignalProvider[] = [
        vi
          .fn()
          .mockResolvedValue(createSignal({ name: 'apiLimits', score: 60, status: 'warning' })),
      ];

      const health = new HealthCheck(providers);
      const result = await health.computeHealth('org-1');

      expect(result.apiLimitsStatus).toBe('warning');
    });

    it('should map storage signal status to storageStatus', async () => {
      const providers: HealthSignalProvider[] = [
        vi.fn().mockResolvedValue(createSignal({ name: 'storage', score: 30, status: 'critical' })),
      ];

      const health = new HealthCheck(providers);
      const result = await health.computeHealth('org-1');

      expect(result.storageStatus).toBe('critical');
    });

    it('reports the failed jobs and error logs the signals counted, not the points they lost', async () => {
      const providers: HealthSignalProvider[] = [
        vi
          .fn()
          .mockResolvedValue(
            createSignal({ name: 'activeJobs', score: 70, status: 'warning', count: 3 }),
          ),
        vi
          .fn()
          .mockResolvedValue(
            createSignal({ name: 'recentErrors', score: 80, status: 'warning', count: 4 }),
          ),
      ];

      const result = await new HealthCheck(providers).computeHealth('org-1');

      expect(result.failedJobs).toBe(3);
      expect(result.recentErrorLogs).toBe(4);
    });

    it('carries the number of jobs the failed ones were counted among', async () => {
      const providers: HealthSignalProvider[] = [
        vi
          .fn()
          .mockResolvedValue(
            createSignal({ name: 'activeJobs', score: 90, status: 'warning', count: 1, outOf: 50 }),
          ),
      ];

      const result = await new HealthCheck(providers).computeHealth('org-1');

      expect(result.failedJobs).toBe(1);
      expect(result.failedJobsOutOf).toBe(50);
    });

    it('reports no count for a signal whose data could not be read', async () => {
      // None read is not zero found.
      const providers: HealthSignalProvider[] = [
        vi
          .fn()
          .mockResolvedValue(createSignal({ name: 'activeJobs', status: 'unknown', score: 0 })),
      ];

      const result = await new HealthCheck(providers).computeHealth('org-1');

      expect(result.failedJobs).toBeNull();
      expect(result.recentErrorLogs).toBeNull();
    });

    it('says unknown for a signal no provider gave', async () => {
      const providers: HealthSignalProvider[] = [
        vi.fn().mockResolvedValue(createSignal({ name: 'other', score: 100 })),
      ];

      const result = await new HealthCheck(providers).computeHealth('org-1');

      expect(result.apiLimitsStatus).toBe('unknown');
      expect(result.storageStatus).toBe('unknown');
    });

    it('is unknown, not healthy, when nothing could be read', async () => {
      // An org the monitor could not read at all used to come out
      // "healthy, 100".
      const providers: HealthSignalProvider[] = [
        vi.fn().mockResolvedValue(createSignal({ name: 'apiLimits', status: 'unknown', score: 0 })),
        vi.fn().mockResolvedValue(createSignal({ name: 'storage', status: 'unknown', score: 0 })),
      ];

      expect((await new HealthCheck(providers).computeHealth('org-1')).overall).toBe('unknown');
      expect((await new HealthCheck([]).computeHealth('org-1')).overall).toBe('unknown');
    });

    it('judges the org on the signals that were read', async () => {
      const providers: HealthSignalProvider[] = [
        vi.fn().mockResolvedValue(createSignal({ name: 'apiLimits', score: 40 })),
        vi.fn().mockResolvedValue(createSignal({ name: 'storage', status: 'unknown', score: 0 })),
      ];

      expect((await new HealthCheck(providers).computeHealth('org-1')).overall).toBe('critical');
    });
  });

  describe('computeScore', () => {
    it('has no score when no signal was read', () => {
      expect(HealthCheck.computeScore([])).toBeNull();
      expect(HealthCheck.computeScore([createSignal({ status: 'unknown', score: 0 })])).toBeNull();
    });

    it('leaves out the signals that could not be read', () => {
      const signals = [createSignal({ score: 60 }), createSignal({ status: 'unknown', score: 0 })];
      expect(HealthCheck.computeScore(signals)).toBe(60);
    });

    it('should return the average score', () => {
      const signals = [createSignal({ score: 80 }), createSignal({ score: 60 })];
      expect(HealthCheck.computeScore(signals)).toBe(70);
    });

    it('should round the result', () => {
      const signals = [
        createSignal({ score: 33 }),
        createSignal({ score: 33 }),
        createSignal({ score: 34 }),
      ];
      expect(HealthCheck.computeScore(signals)).toBe(33);
    });

    it('should handle a single signal', () => {
      expect(HealthCheck.computeScore([createSignal({ score: 75 })])).toBe(75);
    });

    it('should handle all-zero scores', () => {
      const signals = [createSignal({ score: 0 }), createSignal({ score: 0 })];
      expect(HealthCheck.computeScore(signals)).toBe(0);
    });
  });

  describe('statusFromScore', () => {
    it('should return healthy for scores >= 80', () => {
      expect(HealthCheck.statusFromScore(80)).toBe('healthy');
      expect(HealthCheck.statusFromScore(100)).toBe('healthy');
      expect(HealthCheck.statusFromScore(95)).toBe('healthy');
    });

    it('should return degraded for scores >= 50 and < 80', () => {
      expect(HealthCheck.statusFromScore(50)).toBe('degraded');
      expect(HealthCheck.statusFromScore(79)).toBe('degraded');
      expect(HealthCheck.statusFromScore(65)).toBe('degraded');
    });

    it('should return critical for scores < 50', () => {
      expect(HealthCheck.statusFromScore(49)).toBe('critical');
      expect(HealthCheck.statusFromScore(0)).toBe('critical');
      expect(HealthCheck.statusFromScore(25)).toBe('critical');
    });
  });
});

describe('the score a signal and the org are given', () => {
  it('gives a signal 100 while it is OK, 50 to 100 through its warning band, under 50 once critical', () => {
    // An org at 55% of its API requests and 40% of its storage, no failed job
    // and no error, read Degraded 76 while its four badges said OK.
    expect(bandedScore(55, { okUpTo: 60, criticalAbove: 80, zeroAt: 100 })).toBe(100);
    expect(bandedScore(60, { okUpTo: 60, criticalAbove: 80, zeroAt: 100 })).toBe(100);
    expect(bandedScore(70, { okUpTo: 60, criticalAbove: 80, zeroAt: 100 })).toBe(75);
    expect(bandedScore(80, { okUpTo: 60, criticalAbove: 80, zeroAt: 100 })).toBe(50);
    expect(bandedScore(90, { okUpTo: 60, criticalAbove: 80, zeroAt: 100 })).toBe(25);
    expect(bandedScore(140, { okUpTo: 60, criticalAbove: 80, zeroAt: 100 })).toBe(0);
  });

  it('says the org healthy when every signal read is OK, and never better than its worst signal', async () => {
    const of = (...signals: HealthSignal[]) =>
      new HealthCheck(signals.map((s) => vi.fn().mockResolvedValue(s))).computeHealth('org-1');

    const allOk = await of(
      createSignal({ name: 'apiLimits' }),
      createSignal({ name: 'storage' }),
      createSignal({ name: 'activeJobs', count: 0 }),
      createSignal({ name: 'recentErrors', count: 0 }),
    );
    expect(allOk).toMatchObject({ overall: 'healthy', score: 100 });

    // One warning among three OK signals averages above 80: the org is still
    // degraded, as its badge says.
    const oneWarning = await of(
      createSignal({ name: 'apiLimits', status: 'warning', score: 90 }),
      createSignal({ name: 'storage' }),
      createSignal({ name: 'activeJobs', count: 0 }),
      createSignal({ name: 'recentErrors', count: 0 }),
    );
    expect(oneWarning).toMatchObject({ overall: 'degraded', score: 98 });

    const oneCritical = await of(
      createSignal({ name: 'apiLimits', status: 'critical', score: 40 }),
      createSignal({ name: 'storage' }),
      createSignal({ name: 'activeJobs', count: 0 }),
      createSignal({ name: 'recentErrors', count: 0 }),
    );
    expect(oneCritical).toMatchObject({ overall: 'critical', score: 85 });
  });
});
