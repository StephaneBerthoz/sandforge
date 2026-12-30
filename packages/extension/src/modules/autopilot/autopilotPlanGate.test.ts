import { describe, it, expect } from 'vitest';
import { autopilotAuditFitOf, expectedRequestsOf, planWriteGateOf } from './autopilotPlanGate.js';

describe('planWriteGateOf', () => {
  it('says the storage and the requests a plan would meet, from one read of the limits', () => {
    expect(
      planWriteGateOf(
        { totalRows: 32_982 },
        { verdict: 'exceeds', estimateMB: 64.5, remainingMB: 22, maxMB: 200 },
        { verdict: 'near', estimate: 4_000, remaining: 5_000, max: 15_000 },
      ),
    ).toEqual({
      records: 32_982,
      estimateMB: 64.5,
      remainingMB: 22,
      maxMB: 200,
      verdict: 'exceeds',
      apiRequests: { estimate: 4_000, remaining: 5_000, max: 15_000, verdict: 'near' },
    });
  });

  it('says why the target did not say, and names no room it was not told', () => {
    const gate = planWriteGateOf(
      { totalRows: 10 },
      { verdict: 'unread', estimateMB: 0.02, unread: 'REQUEST_LIMIT_EXCEEDED' },
      { verdict: 'unread', estimate: 2, unread: 'REQUEST_LIMIT_EXCEEDED' },
    );

    expect(gate).toEqual({
      records: 10,
      estimateMB: 0.02,
      verdict: 'unread',
      unread: 'REQUEST_LIMIT_EXCEEDED',
    });
  });
});

describe('expectedRequestsOf', () => {
  const gate = planWriteGateOf(
    { totalRows: 400 },
    { verdict: 'fits', estimateMB: 0.8, remainingMB: 150, maxMB: 200 },
    { verdict: 'fits', estimate: 11, remaining: 14_000, max: 15_000 },
    { org: 'SRC', check: { verdict: 'fits', estimate: 7, remaining: 14_000, max: 15_000 } },
  );

  it('adds what the gate counts of the target and of the source', () => {
    expect(expectedRequestsOf({ estimatedApiCalls: 6 }, gate)).toBe(18);
  });

  it('keeps the plan’s own count when the orgs say less, or nothing', () => {
    expect(expectedRequestsOf({ estimatedApiCalls: 30 }, gate)).toBe(30);
    expect(expectedRequestsOf({ estimatedApiCalls: 6 }, undefined)).toBe(6);
  });
});

describe('planWriteGateOf, of the source', () => {
  // Review said nothing of the source, which the run reads every record of
  // and is often a production org, where the command line's --plan-only
  // said its figures and what the scan had read of it.
  it('says the plan’s reads of its source against what it has left, and what the scan and the fit read of it', () => {
    const gate = planWriteGateOf(
      { totalRows: 1_201 },
      { verdict: 'fits', estimateMB: 2.4, remainingMB: 150, maxMB: 200 },
      { verdict: 'fits', estimate: 7, remaining: 14_000, max: 15_000 },
      {
        org: 'PROD',
        check: { verdict: 'near', estimate: 7, remaining: 1_000, max: 15_000 },
        readBefore: { scan: 13, fit: 19 },
      },
    );

    expect(gate.source).toEqual({
      org: 'PROD',
      estimate: 7,
      verdict: 'near',
      remaining: 1_000,
      max: 15_000,
      readBefore: { scan: 13, fit: 19 },
    });
  });

  it('says why a source did not say what it has left, and nothing of reads none counted', () => {
    const gate = planWriteGateOf(
      { totalRows: 10 },
      { verdict: 'fits', estimateMB: 0.02, remainingMB: 150, maxMB: 200 },
      { verdict: 'fits', estimate: 1, remaining: 14_000, max: 15_000 },
      { org: 'PROD', check: { verdict: 'unread', estimate: 1, unread: 'INSUFFICIENT_ACCESS' } },
    );

    expect(gate.source).toEqual({
      org: 'PROD',
      estimate: 1,
      verdict: 'unread',
      unread: 'INSUFFICIENT_ACCESS',
    });
  });

  it('says nothing of a source it was not told of', () => {
    const gate = planWriteGateOf(
      { totalRows: 10 },
      { verdict: 'fits', estimateMB: 0.02, remainingMB: 150, maxMB: 200 },
      { verdict: 'fits', estimate: 1, remaining: 14_000, max: 15_000 },
    );

    expect(gate).not.toHaveProperty('source');
  });
});

describe('autopilotAuditFitOf', () => {
  it('keeps the share, the bound asked and the records, never an id', () => {
    expect(
      autopilotAuditFitOf({ mode: { share: true, withinMB: 16 }, share: 0.26 }, 8_585, 32_982),
    ).toEqual({ module: 'autopilot', share: 0.26, withinMB: 16, kept: 8_585, inSource: 32_982 });
  });

  it('says a plan was capped, per object or for every one, with no share of its own', () => {
    const inSource = 100;
    expect(autopilotAuditFitOf({ mode: { caps: { Contact: 10 } } }, 40, inSource)).toEqual({
      module: 'autopilot',
      capped: true,
      kept: 40,
      inSource,
    });
    expect(autopilotAuditFitOf({ mode: { all: 10 } }, 40, inSource)).toMatchObject({
      capped: true,
    });
    expect(autopilotAuditFitOf({ mode: { share: true }, share: 1 }, 40, 100)).not.toHaveProperty(
      'capped',
    );
  });
});
