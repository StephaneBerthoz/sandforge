import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { OrgSafetyTier } from '@sandforge/shared';
import type { SalesforceOrg, SeedExecutionResult, SeedTemplate } from '@sandforge/shared';
import { QuickSeedFlow } from './QuickSeedFlow';
import type { QuickSeedState } from './useQuickSeed';

/*
 * The card of an object on Quick Seed's results says how a limit made the
 * run cut its calls, as a note: kept among the errors, the note of a seed
 * that wrote every record was grouped as a refusal.
 */

const vscodeApi = { postMessage: vi.fn(), getState: () => undefined, setState: () => undefined };
vi.mock('../../hooks/useVSCodeApi', () => ({
  useVSCodeApi: () => vscodeApi,
  getVscodeApi: () => vscodeApi,
}));
vi.mock('./SeedRunRemoval', () => ({ SeedRunRemoval: () => null }));

const NOTE =
  'Contact: Ledger_Trigger hit Too many SOQL queries on a call of 150: sent 75 at a time, 3 calls more.';

const TEMPLATE: SeedTemplate = {
  id: 'prebuilt-minimal-demo',
  name: 'seed.templates.minimalDemo.name',
  description: 'seed.templates.minimalDemo.description',
  version: 1,
  strategy: 'faker',
  objects: [
    {
      objectApiName: 'Contact',
      recordCount: 150,
      fieldRules: [],
      excludedFields: [],
      insertOrder: 0,
      batchSize: 200,
    },
  ],
  tags: ['prebuilt'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const ORGS: SalesforceOrg[] = [
  {
    id: 'org-1',
    alias: 'dev1',
    username: 'user@example.com.test',
    instanceUrl: 'https://dev1.example.test',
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

const RESULT: SeedExecutionResult = {
  templateId: 'prebuilt-minimal-demo',
  operationId: 'op-1',
  status: 'success',
  objectResults: [
    {
      objectApiName: 'Contact',
      recordsCreated: 150,
      recordsFailed: 0,
      createdIds: [],
      errors: [],
      notes: [NOTE],
    },
  ],
  totalRecordsCreated: 150,
  totalRecordsFailed: 0,
  duration: 5000,
  timestamp: '2026-03-26T00:00:00Z',
};

const RESULTS: QuickSeedState = {
  phase: 'results',
  selectedTemplate: TEMPLATE,
  customizedCounts: {},
  selectedOrgId: 'org-1',
  locale: '',
  muteAutomation: false,
  checkpointFirst: false,
  keepContactPoints: false,
  contactPointsReplaced: [],
  stoppedCheckpoint: undefined,
  stoppedRunId: undefined,
  canSetUpAgain: false,
  isRunning: false,
  executionResult: RESULT,
  objectProgress: [],
  overallPercent: 100,
  elapsedMs: 0,
  error: null,
  operationId: null,
  fitProposal: null,
  fitApplied: null,
  startQuickSeed: vi.fn(),
  setCount: vi.fn(),
  selectOrg: vi.fn(),
  setLocale: vi.fn(),
  setMuteAutomation: vi.fn(),
  setCheckpointFirst: vi.fn(),
  setKeepContactPoints: vi.fn(),
  execute: vi.fn(),
  seedFitted: vi.fn(),
  cancel: vi.fn(),
  seedAgain: vi.fn(),
  backToConfirm: vi.fn(),
  reset: vi.fn(),
  setError: vi.fn(),
};

describe('QuickSeedFlow, the notes of an object', () => {
  it('says how a limit made the run cut its calls as a note of the card, never as a refusal', () => {
    render(<QuickSeedFlow quickSeed={RESULTS} orgs={ORGS} />);

    expect(screen.getByTestId('quick-seed-result-notes-Contact').textContent).toBe(NOTE);
    expect(screen.queryByTestId('seed-result-error-group-Contact-0')).toBeNull();
  });

  it('says what a limit cost the object in the page’s language', async () => {
    const [contact] = RESULT.objectResults;
    const limitCost = {
      automation: 'Ledger_Trigger',
      limit: 'Too many SOQL queries',
      from: 150,
      size: 75,
      extraCalls: 3,
      refusedAlone: 0,
      notTried: 0,
      allowed: 500,
    };
    const quickSeed: QuickSeedState = {
      ...RESULTS,
      executionResult: {
        ...RESULT,
        objectResults: [{ ...contact, notes: undefined, limitCost }],
      },
    };
    const { unmount } = render(<QuickSeedFlow quickSeed={quickSeed} orgs={ORGS} />);
    expect(screen.getByTestId('quick-seed-result-notes-Contact-limit').textContent).toContain(
      'sent them again 75 at a time, which took 3 more API requests',
    );
    unmount();

    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    render(<QuickSeedFlow quickSeed={quickSeed} orgs={ORGS} />);
    const said = screen.getByTestId('quick-seed-result-notes-Contact-limit').textContent;
    expect(said).toContain('Ledger_Trigger');
    expect(said).not.toContain('API requests');
    await i18n.changeLanguage('en');
  });
});
