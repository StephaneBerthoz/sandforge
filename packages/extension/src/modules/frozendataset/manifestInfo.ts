/**
 * A dataset's manifest as the page shows it: the control's report cut to a
 * bounded length before it crosses the bridge, and, of a dataset frozen by a
 * version that kept them, the real addresses and numbers it holds.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { FrozenControlReport, FrozenManifestInfo } from '@sandforge/shared';
import { contactPointsKeptAt } from './contactPointsKept.js';
import { parseManifest, type FrozenManifest } from './manifest.js';
import type { ControlViolation, NonReidentificationReport } from './NonReidentificationControl.js';
import type { SasPathGuard } from './SasPathGuard.js';

/** Violations per check sent to the webview (cap + see sanitizeViolationDetail). */
const MAX_VIOLATIONS_PER_CHECK = 50;

/** One control violation's detail, which names no value, cut to a bounded length for the bridge. */
function sanitizeViolationDetail(violation: ControlViolation): string {
  return violation.detail.length > 200 ? `${violation.detail.slice(0, 200)}…` : violation.detail;
}

/** Sanitize + cap a gate report before it crosses the bridge. */
export function sanitizeControlReport(report: NonReidentificationReport): FrozenControlReport {
  return {
    passed: report.passed,
    author: report.author,
    checkedAt: report.checkedAt,
    checks: report.checks.map((check) => ({
      name: check.name,
      passed: check.passed,
      violations: check.violations.slice(0, MAX_VIOLATIONS_PER_CHECK).map((v) => ({
        check: v.check,
        objectApiName: v.objectApiName,
        referenceId: v.referenceId,
        field: v.field,
        detail: sanitizeViolationDetail(v),
      })),
    })),
  };
}

/** Map an engine manifest to its bridge DTO (control report sanitized). */
export function toManifestInfo(manifest: FrozenManifest): FrozenManifestInfo {
  return {
    version: manifest.version,
    status: manifest.status,
    frozenAt: manifest.frozenAt,
    source: manifest.source,
    saltFingerprint: manifest.saltFingerprint,
    rulesVersion: manifest.rulesVersion,
    volumetry: manifest.volumetry,
    controls: {
      nonReidentification: sanitizeControlReport(manifest.controls.nonReidentification),
      dryRunLoad: manifest.controls.dryRunLoad,
      author: manifest.controls.author,
      date: manifest.controls.date,
    },
    ...(manifest.coverage ? { coverage: manifest.coverage } : {}),
  };
}

/** The manifest of the dataset frozen in `datasetDir`, or null when there is none it can read. */
export async function manifestInfoAt(
  datasetDir: string,
  guard: SasPathGuard,
): Promise<FrozenManifestInfo | null> {
  try {
    const file = guard.assertOutsideRepo(path.join(datasetDir, 'manifest.json'));
    const manifest = parseManifest(JSON.parse(await fs.readFile(file, 'utf8')));
    return {
      ...toManifestInfo(manifest),
      ...(await contactPointsKeptAt(datasetDir, manifest, guard)),
    };
  } catch {
    return null;
  }
}
