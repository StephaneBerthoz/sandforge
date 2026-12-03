import { describe, it, expect } from 'vitest';

import {
  DEVELOPER_PRO_DATA_STORAGE_MB,
  DEVELOPER_SANDBOX_DATA_STORAGE_MB,
  PARTIAL_COPY_DATA_STORAGE_MB,
  copiesProductionData,
  holdsProductionCopy,
  sandboxTypeOfLicense,
  sandboxTypeOfStorage,
} from './sandbox-type.js';

describe('the data storage of each sandbox license', () => {
  it('is the storage Salesforce documents: 200 MB, 1 GB and 5 GB', () => {
    expect(DEVELOPER_SANDBOX_DATA_STORAGE_MB).toBe(200);
    expect(DEVELOPER_PRO_DATA_STORAGE_MB).toBe(1024);
    expect(PARTIAL_COPY_DATA_STORAGE_MB).toBe(5120);
  });
});

describe('sandboxTypeOfStorage', () => {
  it('reads a sandbox of a Developer storage or less as a Developer sandbox', () => {
    expect(sandboxTypeOfStorage(200)).toBe('Developer');
    expect(sandboxTypeOfStorage(5)).toBe('Developer');
  });

  it('reads one past it, up to a Developer Pro storage, as a Developer Pro sandbox', () => {
    expect(sandboxTypeOfStorage(201)).toBe('DeveloperPro');
    expect(sandboxTypeOfStorage(1024)).toBe('DeveloperPro');
  });

  it('reads one past a Developer Pro storage, up to 5 GB, as a Partial Copy', () => {
    expect(sandboxTypeOfStorage(1025)).toBe('Partial');
    expect(sandboxTypeOfStorage(5120)).toBe('Partial');
  });

  it('reads one past 5 GB as a Full sandbox, which has its production org storage', () => {
    expect(sandboxTypeOfStorage(5121)).toBe('Full');
    expect(sandboxTypeOfStorage(10_240 + 20 * 150)).toBe('Full');
  });
});

describe('copiesProductionData', () => {
  it('is past a Developer Pro storage alone: the bound the copy guards read', () => {
    expect(copiesProductionData(DEVELOPER_PRO_DATA_STORAGE_MB)).toBe(false);
    expect(copiesProductionData(DEVELOPER_PRO_DATA_STORAGE_MB + 1)).toBe(true);
    expect(copiesProductionData(200)).toBe(false);
  });

  it('agrees with the kind read from the same storage', () => {
    for (const mb of [1, 200, 500, 1024, 1025, 5120, 5121, 40_000]) {
      const kind = sandboxTypeOfStorage(mb);
      expect(copiesProductionData(mb), `${mb} MB`).toBe(kind === 'Partial' || kind === 'Full');
    }
  });
});

describe('sandboxTypeOfLicense', () => {
  it('reads the license types a production org lists its sandboxes with', () => {
    expect(sandboxTypeOfLicense('DEVELOPER')).toBe('Developer');
    expect(sandboxTypeOfLicense('DEVELOPER_PRO')).toBe('DeveloperPro');
    expect(sandboxTypeOfLicense('PARTIAL')).toBe('Partial');
    expect(sandboxTypeOfLicense('FULL')).toBe('Full');
  });

  it('reads them whatever their case, and Developer Pro with a space or none', () => {
    expect(sandboxTypeOfLicense('Developer Pro')).toBe('DeveloperPro');
    expect(sandboxTypeOfLicense('developerpro')).toBe('DeveloperPro');
    expect(sandboxTypeOfLicense(' Full ')).toBe('Full');
  });

  it('reads nothing of a license it does not know, or of no string', () => {
    expect(sandboxTypeOfLicense('PREMIUM')).toBeUndefined();
    expect(sandboxTypeOfLicense('')).toBeUndefined();
    expect(sandboxTypeOfLicense(null)).toBeUndefined();
    expect(sandboxTypeOfLicense(3)).toBeUndefined();
  });
});

describe('holdsProductionCopy', () => {
  const sandbox = { orgType: 'Sandbox', metadata: { edition: 'Enterprise Edition' } };

  it('holds a copy of production in a Partial Copy or a Full sandbox', () => {
    expect(holdsProductionCopy({ ...sandbox, sandboxType: 'Partial' })).toBe(true);
    expect(holdsProductionCopy({ ...sandbox, sandboxType: 'Full' })).toBe(true);
  });

  it('holds one in a sandbox marked Staging, whatever its kind', () => {
    expect(holdsProductionCopy({ ...sandbox, staging: true })).toBe(true);
    expect(holdsProductionCopy({ ...sandbox, staging: true, sandboxType: 'Developer' })).toBe(true);
  });

  it('holds none in a Developer or Developer Pro sandbox, or one of no known kind', () => {
    expect(holdsProductionCopy({ ...sandbox, sandboxType: 'Developer' })).toBe(false);
    expect(holdsProductionCopy({ ...sandbox, sandboxType: 'DeveloperPro' })).toBe(false);
    expect(holdsProductionCopy(sandbox)).toBe(false);
  });

  it('reads the kind of a sandbox alone: a production, scratch or Developer Edition org is none', () => {
    expect(holdsProductionCopy({ orgType: 'Production', sandboxType: 'Full' })).toBe(false);
    expect(holdsProductionCopy({ orgType: 'Scratch', sandboxType: 'Full', staging: true })).toBe(
      false,
    );
    expect(
      holdsProductionCopy({
        orgType: 'Production',
        metadata: { edition: 'Developer Edition' },
        sandboxType: 'Partial',
      }),
    ).toBe(false);
    expect(holdsProductionCopy(undefined)).toBe(false);
  });
});
