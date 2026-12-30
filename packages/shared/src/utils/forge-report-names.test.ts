import { describe, expect, it } from 'vitest';
import {
  FORGE_STEP_REPORTS,
  forgeReportName,
  isForgeStepReport,
  parentsNotCopiedBy,
} from './forge-report-names.js';

const report = (objectApiName: string, failedCount = 1) => ({
  objectApiName,
  failedCount,
  samples: [] as Array<{ recordSummary: string; messages: string[] }>,
});

describe('forgeReportName', () => {
  it('names an object by its API name, a custom one and one of a package among them', () => {
    for (const name of ['Contact', 'Invoice__c', 'acme__Invoice__c', 'Order_Paid__e']) {
      expect(forgeReportName(report(name))).toBe(name);
      expect(isForgeStepReport(report(name))).toBe(false);
    }
  });

  it('says every step of a run in words, no key of its own', () => {
    for (const key of [...Object.values(FORGE_STEP_REPORTS), '__aLaterStep__']) {
      expect(isForgeStepReport(report(key))).toBe(true);
      expect(forgeReportName(report(key))).toMatch(/^[A-Z][^_]+$/);
    }
  });

  it('names the objects of the parents it could not bring along', () => {
    const lost = report(FORGE_STEP_REPORTS.orphanParents);
    const of = (...objects: string[]) => ({
      ...lost,
      failedCount: objects.length,
      parentsNotCopied: objects.map((objectApiName) => ({ objectApiName, count: 1 })),
    });
    expect(forgeReportName(of('Contact'))).toBe('Contact, brought along as a missing parent');
    expect(forgeReportName({ ...of('Contact'), failedCount: 2 })).toBe(
      'Contact, brought along as missing parents',
    );
    expect(forgeReportName(of('Contact', 'Account'))).toBe(
      'Contact and Account, brought along as missing parents',
    );
    expect(forgeReportName(of('Contact', 'Account', 'Asset', 'Order'))).toBe(
      'Contact, Account and 2 more, brought along as missing parents',
    );
  });

  it('reads the objects of a run that did not count them from its samples', () => {
    const lost = {
      ...report(FORGE_STEP_REPORTS.orphanParents),
      samples: [{ recordSummary: 'Contact/003000000000001AAA', messages: ['refused'] }],
    };
    expect(forgeReportName(lost)).toBe('Contact, brought along as a missing parent');
    expect(parentsNotCopiedBy(lost)).toEqual([{ objectApiName: 'Contact', count: 1 }]);
    expect(forgeReportName(report(FORGE_STEP_REPORTS.orphanParents, 2))).toBe(
      'Records brought along as missing parents',
    );
  });
});
