import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { buildFrozenManifest, serializeManifest, type FrozenManifest } from './manifest.js';
import { manifestInfoAt, sanitizeControlReport, toManifestInfo } from './manifestInfo.js';
import type { ControlViolation, NonReidentificationReport } from './NonReidentificationControl.js';
import { SasPathGuard } from './SasPathGuard.js';

const AT = new Date('2026-08-03T11:00:00Z');

const control = (violations: ControlViolation[] = []): NonReidentificationReport => ({
  passed: violations.length === 0,
  checks: (['substitution', 'clear-empty', 'formats', 'no-residual-id'] as const).map((name) => ({
    name,
    passed: violations.length === 0 || name !== 'clear-empty',
    violations: name === 'clear-empty' ? violations : [],
  })),
  author: 'qa-bot',
  checkedAt: AT.toISOString(),
});

const manifest: FrozenManifest = buildFrozenManifest({
  version: '1.4.0',
  source: { orgId: '00DXXXXXXXXXXXX', orgAlias: 'recette', decisionDate: '2026-08-01' },
  saltFingerprint: 'abcdef012345',
  rulesVersion: '1.0.0',
  volumetry: {
    budgetMax: 2500,
    measured: { EmailMessage: 1 },
    measuredAt: '2026-08-03T09:00:00.000Z',
  },
  nonReidentification: control(),
  author: 'qa-bot',
  now: () => AT,
});

describe('sanitizeControlReport', () => {
  it('gives fifty violations a check at most, each with a detail of a bounded length', () => {
    const violations = Array.from({ length: 60 }, (_, i) => ({
      check: 'clear-empty' as const,
      objectApiName: 'Case',
      referenceId: `Case-${i}`,
      field: 'Origin',
      detail: i === 0 ? 'x'.repeat(500) : 'a value its picklist does not list, kept without a rule',
    }));

    const report = sanitizeControlReport(control(violations));

    const [, cleared] = report.checks;
    expect(report.passed).toBe(false);
    expect(cleared.violations).toHaveLength(50);
    expect(cleared.violations[0].detail).toBe(`${'x'.repeat(200)}…`);
    expect(cleared.violations[1]).toEqual(violations[1]);
  });
});

describe('manifestInfoAt', () => {
  let dir: string;
  const guard = new SasPathGuard();

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-info-'));
    fs.mkdirSync(path.join(dir, 'data'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** One email frozen in `dir`, its sender's copy as an earlier version kept it. */
  function freeze(validated: string): void {
    fs.writeFileSync(path.join(dir, 'manifest.json'), serializeManifest(manifest));
    const fields = { FromAddress: 'made-up@example.invalid', ValidatedFromAddress: validated };
    fs.writeFileSync(
      path.join(dir, 'data', 'EmailMessage.json'),
      JSON.stringify({
        objectApiName: 'EmailMessage',
        records: [{ referenceId: 'EmailMessage-000001', fields }],
      }),
    );
  }

  it('is the manifest as the page shows it, with the real addresses the dataset holds', async () => {
    freeze('jane.doe@customer.example');

    expect(await manifestInfoAt(dir, guard)).toEqual({
      ...toManifestInfo(manifest),
      contactPointsKept: [{ field: 'EmailMessage.ValidatedFromAddress', kind: 'email', values: 1 }],
    });
  });

  it('says nothing of addresses when the dataset holds none that reach someone', async () => {
    freeze('made-up@example.invalid');

    expect(await manifestInfoAt(dir, guard)).toEqual(toManifestInfo(manifest));
  });

  it('is null with no dataset there, and with a manifest it cannot read', async () => {
    expect(await manifestInfoAt(dir, guard)).toBeNull();

    fs.writeFileSync(path.join(dir, 'manifest.json'), '{"version":');
    expect(await manifestInfoAt(dir, guard)).toBeNull();
  });
});
