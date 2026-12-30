import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import '../../../i18n/index';
import { OrgSafetyTier } from '@sandforge/shared';
import type { SalesforceOrg } from '@sandforge/shared';
import { useOrgStore } from '../../../stores/useOrgStore';
import { CsvUploadWizard } from './CsvUploadWizard';

/* -------------------------------------------------------------------------- */
/* Mocks                                                                       */
/* -------------------------------------------------------------------------- */

vi.mock('papaparse', () => ({
  default: {
    parse: vi.fn((input: string, opts?: { preview?: number }) => {
      const lines = input
        .replace(/^\uFEFF/, '')
        .split('\n')
        .filter(Boolean);
      const fields = (lines[0] ?? '').split(',');
      const dataLines = lines.slice(1);
      const limited = opts?.preview ? dataLines.slice(0, opts.preview) : dataLines;
      const data = limited.map((line) => {
        const values = line.split(',');
        const row: Record<string, string> = {};
        fields.forEach((f, i) => {
          row[f] = values[i] ?? '';
        });
        return row;
      });
      return { data, meta: { fields } };
    }),
  },
}));

/** The objects of the org, as `seed:describe-global` answers them. */
const OBJECTS_READ = {
  data: {
    objects: [
      { apiName: 'Account', label: 'Account' },
      { apiName: 'Contact', label: 'Contact' },
    ],
  } as { objects: Array<{ apiName: string; label: string }> } | null,
  loading: false,
  error: null as string | null,
  errorCode: null as string | null,
  refetch: vi.fn(),
};
let objectsRead = OBJECTS_READ;

vi.mock('../../../hooks/useBridgeQuery', () => ({
  useBridgeQuery: () => objectsRead,
}));

vi.mock('../../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: () => ({
    mutate: vi.fn(),
    data: null,
    loading: false,
    error: null,
    reset: vi.fn(),
  }),
}));

const mockOrgs: SalesforceOrg[] = [
  {
    id: 'org-1',
    alias: 'dev1',
    username: 'user@dev1.com',
    instanceUrl: 'https://dev1.sf.com',
    orgId: '00D000000000001',
    orgType: 'Sandbox',
    authMethod: 'oauth_web',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#0070d2', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '59.0', edition: 'Developer Edition' },
    status: 'connected',
    lastConnected: '2024-01-01T00:00:00Z',
    tags: [],
  },
];

describe('CsvUploadWizard', () => {
  const onBack = vi.fn();

  beforeEach(() => {
    onBack.mockClear();
    objectsRead = OBJECTS_READ;
    useOrgStore.setState({ orgs: mockOrgs });
  });

  it('should render 4-step wizard with step indicator', () => {
    render(<CsvUploadWizard onBack={onBack} />);
    expect(screen.getByTestId('csv-upload-wizard')).toBeDefined();
    expect(screen.getByTestId('csv-step-indicator')).toBeDefined();
    expect(screen.getByTestId('csv-indicator-upload')).toBeDefined();
    expect(screen.getByTestId('csv-indicator-map')).toBeDefined();
    expect(screen.getByTestId('csv-indicator-validate')).toBeDefined();
    expect(screen.getByTestId('csv-indicator-execute')).toBeDefined();
  });

  it('should show FileDropZone and org/object selectors on first step', () => {
    render(<CsvUploadWizard onBack={onBack} />);
    expect(screen.getByTestId('csv-step-upload')).toBeDefined();
    expect(screen.getByTestId('csv-org-selector')).toBeDefined();
    expect(screen.getByTestId('file-drop-zone')).toBeDefined();
  });

  it('offers each org under the type the org badges give it, a scratch org as one', () => {
    // Every org but a production one used to be offered as [SBX].
    const scratch: SalesforceOrg = {
      ...mockOrgs[0],
      id: 'org-2',
      alias: 'feature',
      orgType: 'Scratch',
    };
    useOrgStore.setState({ orgs: [...mockOrgs, scratch] });

    render(<CsvUploadWizard onBack={onBack} />);

    expect(screen.getByRole('option', { name: 'dev1 [SANDBOX]' })).toBeDefined();
    expect(screen.getByRole('option', { name: 'feature [SCRATCH]' })).toBeDefined();
    expect(screen.queryByText(/\[SBX\]/)).toBeNull();
  });

  it('should show object selector after org is selected', () => {
    render(<CsvUploadWizard onBack={onBack} />);
    const orgSelect = screen.getByTestId('csv-org-selector');
    fireEvent.change(orgSelect, { target: { value: 'org-1' } });
    expect(screen.getByTestId('csv-object-selector')).toBeDefined();
  });

  it('says the objects of the org are being read, until they can be picked from', () => {
    objectsRead = { ...OBJECTS_READ, data: null, loading: true };
    render(<CsvUploadWizard onBack={onBack} />);
    // No org, nothing to read.
    expect(screen.queryByTestId('csv-objects-reading')).toBeNull();

    fireEvent.change(screen.getByTestId('csv-org-selector'), { target: { value: 'org-1' } });
    expect(screen.getByTestId('csv-objects-reading').textContent).toBe(
      'Reading the objects of dev1…',
    );
    expect(screen.queryByTestId('csv-object-selector')).toBeNull();
  });

  it('says why the objects could not be read in place of an empty picker, and reads them again on Retry', () => {
    const refetch = vi.fn();
    objectsRead = {
      ...OBJECTS_READ,
      data: null,
      error: 'INVALID_SESSION_ID: Session expired or invalid',
      errorCode: 'INVALID_SESSION_ID',
      refetch,
    };
    render(<CsvUploadWizard onBack={onBack} />);
    fireEvent.change(screen.getByTestId('csv-org-selector'), { target: { value: 'org-1' } });

    expect(screen.getByTestId('csv-objects-error').textContent).toContain(
      'INVALID_SESSION_ID: Session expired or invalid',
    );
    expect(screen.queryByTestId('csv-object-selector')).toBeNull();
    fireEvent.click(screen.getByTestId('csv-objects-retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('names its org and object pickers as Quick Seed names its org picker, in sentence case', () => {
    // "Select Target Org" here, "Select target org" on Quick Seed.
    render(<CsvUploadWizard onBack={onBack} />);
    expect(screen.getByLabelText('Select target org')).toBe(screen.getByTestId('csv-org-selector'));
    fireEvent.change(screen.getByTestId('csv-org-selector'), { target: { value: 'org-1' } });
    expect(screen.getByLabelText('Select target object')).toBe(
      screen.getByTestId('csv-object-selector'),
    );
  });

  it('should call onBack when cancel button is clicked', () => {
    render(<CsvUploadWizard onBack={onBack} />);
    fireEvent.click(screen.getByTestId('csv-cancel-button'));
    expect(onBack).toHaveBeenCalled();
  });

  it('should have next button disabled when no file or org selected', () => {
    render(<CsvUploadWizard onBack={onBack} />);
    const nextBtn = screen.getByTestId('csv-next-button');
    expect(nextBtn).toHaveProperty('disabled', true);
  });
});
