import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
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

  it.each([
    ['seed', 'Seed data generation', 'Account', 'Génération de données de test', 'Account'],
    [
      'csv',
      'CSV import 12 record(s) into Lead',
      'Lead',
      'Import CSV de 12 enregistrements dans Lead',
      'Lead',
    ],
    ['clone', 'Clone 3 object(s)', 'Cloning Case', 'Clonage de 3 objets', 'Clonage de Case'],
    ['autopilot', 'Autopilot run', 'Account', 'Exécution Autopilot', 'Account'],
    [
      'frozen',
      'Loading frozen dataset',
      'Reading the mapping of earlier loads',
      "Chargement d'un jeu de données figé",
      'Correspondances des chargements précédents',
    ],
    [
      'forge',
      'Executing forge operation',
      'Completed Account: 38 succeeded, 2 failed',
      'Clonage avec Forge',
      'Account terminé, écrits : 38, en échec : 2',
    ],
    [
      'forge',
      'Executing forge operation',
      'Completed Account: 38 succeeded, 1 linked to records already in the target, 12 failed',
      'Clonage avec Forge',
      'Account terminé, 38 écrits, 1 lié à un enregistrement que la cible contient, 12 en échec',
    ],
    [
      'frozen',
      'Loading frozen dataset',
      'Load completed-with-errors',
      "Chargement d'un jeu de données figé",
      'Chargement terminé avec des erreurs',
    ],
    [
      'checkpoint',
      'Taking a checkpoint of UAT',
      'Reading the objects of UAT',
      'Point de contrôle de UAT',
      'Lecture des objets de UAT',
    ],
    [
      'dataops',
      'Anonymizing with Contacts',
      'Anonymized Lead (401/831)',
      'Masquage avec Contacts',
      'Masquage de Lead, enregistrements : 401 sur 831',
    ],
  ])(
    'says a run of %s and its step in French',
    async (module, description, currentStep, run, step) => {
      await i18n.changeLanguage('fr');
      render(
        <LiveOperationsPanel operations={[operation({ module, description, currentStep })]} />,
      );

      const row = within(screen.getByTestId('live-op-op-1'));
      expect(row.getByText(run)).toBeTruthy();
      expect(row.getByText(step)).toBeTruthy();
    },
  );

  it('says why a run stopped as the page of the run does, and as it came what an org said', async () => {
    await i18n.changeLanguage('fr');
    const stopped = (operationId: string, error: string): LiveOperationSnapshot =>
      operation({ operationId, module: 'forge', status: 'failed', error });
    const certificate =
      'CERTIFICATE_NOT_TRUSTED: "UAT" was not reached. The certificate presented for UAT is not ' +
      'recognized (CERT_UNTRUSTED): a company proxy or an antivirus probably opens the ' +
      'connection. Ask whoever runs it for its root certificate, name that file (PEM) in the ' +
      'NODE_EXTRA_CA_CERTS variable of this machine, then run the command again, or start VS ' +
      'Code again.';
    render(
      <LiveOperationsPanel
        operations={[
          stopped('refused', certificate),
          stopped(
            'gone',
            `The target could no longer be written to (${certificate}), and the run stopped ` +
              'there: what it wrote is kept, and nothing after it was sent. Do that first. Then ' +
              'resume the run.',
          ),
          stopped('answered', 'INSUFFICIENT_ACCESS: no access to Lead'),
        ]}
      />,
    );

    const { certificateNotTrusted } = fr.errors;
    const said = [
      certificateNotTrusted.named.replace('{{org}}', 'UAT'),
      certificateNotTrusted.action,
    ].join(' ');
    expect(await screen.findByText(said, { exact: false })).toBeTruthy();
    const gone = screen.getByTestId('live-op-gone');
    // Quoted in brackets there, it gives up its own full stop.
    expect(gone).toHaveTextContent(`${said.replace(/\.$/, '')}), `);
    expect(gone).toHaveTextContent(fr.runNotes.connection.target.thenResume);
    expect(gone).not.toHaveTextContent('could no longer be written');
    expect(screen.getByText('INSUFFICIENT_ACCESS: no access to Lead')).toBeTruthy();
  });

  it('shows as it came the name of a run it has no words for', async () => {
    await i18n.changeLanguage('fr');
    render(
      <LiveOperationsPanel
        operations={[
          operation({
            module: 'forge',
            description: 'Refreshing the shelf',
            currentStep: 'Reading 3 objects',
          }),
        ]}
      />,
    );

    expect(screen.getByText('Refreshing the shelf')).toBeTruthy();
    expect(screen.getByText('Reading 3 objects')).toBeTruthy();
  });

  it.each([
    [
      'Nothing this run created could be deleted.',
      "Aucun enregistrement créé par cette exécution n'a pu être supprimé.",
    ],
    ['Forge execution finished with a failure status.', "Le clonage s'est terminé en échec."],
    [
      'Nothing the emptying set out to do went through: its result says why.',
      "Rien de ce que le vidage devait faire n'est passé : son résultat dit pourquoi.",
    ],
    ['INVALID_SESSION_ID: Session expired', 'INVALID_SESSION_ID: Session expired'],
  ])('says why a run failed in French: %s', async (error, said) => {
    await i18n.changeLanguage('fr');
    render(<LiveOperationsPanel operations={[operation({ status: 'failed', error })]} />);

    expect(await within(screen.getByTestId('live-op-op-1')).findByText(said)).toBeTruthy();
  });

  it.each([
    [
      'A SandForge run is writing to UAT: empty it once it has ended.',
      'Une exécution de SandForge écrit dans UAT',
    ],
    [
      'A rewind is writing to UAT (process 42 on build-01): rewind once it has ended.',
      'Un retour arrière écrit dans UAT (processus 42 sur build-01).',
    ],
  ])('says in French what an act was refused for: %s', async (error, said) => {
    await i18n.changeLanguage('fr');
    render(<LiveOperationsPanel operations={[operation({ status: 'failed', error })]} />);

    expect(await screen.findByText((text) => text.includes(said))).toBeTruthy();
  });
});
