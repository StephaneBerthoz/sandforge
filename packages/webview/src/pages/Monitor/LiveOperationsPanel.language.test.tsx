import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import type { LiveOperationSnapshot } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { LiveOperationsPanel } from './LiveOperationsPanel';

const operation = (overrides: Partial<LiveOperationSnapshot>): LiveOperationSnapshot => ({
  operationId: 'op-1',
  module: 'sync',
  description: 'Sync 2 object(s)',
  status: 'running',
  percentage: 50,
  processedRecords: 250,
  totalRecords: 500,
  currentStep: 'Bulk insert Contact',
  startedAt: new Date().toISOString(),
  elapsedMs: 15000,
  recordsPerSecond: 17,
  ...overrides,
});

describe('LiveOperationsPanel, in the language of the panel', () => {
  beforeAll(() => {
    i18n.addResourceBundle('fr', 'translation', fr);
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says a Sync, its bar and its step in the language of the panel', async () => {
    await i18n.changeLanguage('fr');
    render(<LiveOperationsPanel operations={[operation({})]} />);

    const row = within(screen.getByTestId('live-op-op-1'));
    expect(row.getByText('Synchronisation de 2 objets')).toBeTruthy();
    expect(row.getByRole('progressbar', { name: 'Synchronisation de 2 objets' })).toBeTruthy();
    expect(row.getByText('Insertion des enregistrements de Contact')).toBeTruthy();
    expect(row.queryByText(/object\(s\)|Bulk/)).toBeNull();
  });

  it('says in the language of the panel how a run ended, what it went through and its last step', async () => {
    await i18n.changeLanguage('fr');
    render(
      <LiveOperationsPanel
        operations={[operation({ status: 'cancelled', atEnd: { records: 250, of: 500 } })]}
      />,
    );

    const row = within(screen.getByTestId('live-op-op-1'));
    expect(row.getByText('Annulée')).toBeTruthy();
    expect(row.getByText('250 sur 500 enregistrements traités')).toBeTruthy();
    expect(row.getByText('Dernière étape : Insertion des enregistrements de Contact')).toBeTruthy();
    expect(row.queryByText(/enr\/s/)).toBeNull();
  });

  it('says a simulation without a plural in brackets, in English too', () => {
    const description = 'Simulation of a sync of 1 object(s), writing nothing';
    render(
      <LiveOperationsPanel
        operations={[operation({ description, currentStep: 'Simulating Account' })]}
      />,
    );

    expect(screen.getByText('Simulation of a sync of 1 object, writing nothing')).toBeTruthy();
    expect(screen.getByText('Simulating Account')).toBeTruthy();
  });

  it('shows as it came the name of a run it has no words for', async () => {
    await i18n.changeLanguage('fr');
    render(
      <LiveOperationsPanel
        operations={[
          operation({
            module: 'forge',
            description: 'Simulating forge operation',
            currentStep: 'Reading 3 objects',
          }),
        ]}
      />,
    );

    expect(screen.getByText('Simulating forge operation')).toBeTruthy();
    expect(screen.getByText('Reading 3 objects')).toBeTruthy();
  });
});
