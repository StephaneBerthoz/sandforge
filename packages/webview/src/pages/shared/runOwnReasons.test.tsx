import { act, render, screen, waitFor } from '@testing-library/react';
import type { SeedObjectResult, SyncObjectResult } from '@sandforge/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LinkedWithoutLines } from '../../components/ui/LinkedWithoutLines';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { ForgeDirectRelations } from '../Forge/ForgeDirectRelations';
import { SeedWrittenByThePlatformLine } from '../Seed/SeedObjectBadge';
import { SeedObjectsTable, SeedRefusals } from '../Seed/SeedOutcome';
import { SyncWrittenLines } from '../Sync/SyncWrittenLines';

/** A seed's object as the run answers it, with what the case is about. */
const seeded = (over: Partial<SeedObjectResult>): SeedObjectResult => ({
  objectApiName: 'OpportunityContactRole',
  recordsCreated: 0,
  recordsFailed: 0,
  createdIds: [],
  errors: [],
  ...over,
});

/** What the page draws in French once `said` is in it, and that no English of the run is left. */
async function saysInFrench(node: React.ReactElement, said: RegExp, english: RegExp) {
  const { container } = render(node);
  await waitFor(() => expect(container.textContent).toMatch(said));
  expect(container.textContent).not.toMatch(english);
}

describe('a reason of the run’s own, where a page quotes what refused a record', () => {
  beforeEach(async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(() => i18n.changeLanguage('fr'));
  });
  afterEach(async () => {
    await act(() => i18n.changeLanguage('en'));
  });

  it('is said in the language of the page of the relations a clone gave their fields', async () => {
    await saysInFrench(
      <ForgeDirectRelations
        said={{
          records: 6,
          given: 3,
          refusal: 'the run was cancelled before it was updated',
          without: {
            records: 1,
            fields: ['StartDate'],
            refusal:
              'the platform created the relation, and no update sets a field of its creation',
          },
        }}
      />,
      /l'exécution a été arrêtée avant de leur donner les champs/,
      /was cancelled|no update sets/,
    );
  });

  it('is said so of the roles and the relations a seed linked', async () => {
    await saysInFrench(
      <SeedWrittenByThePlatformLine
        testId="line"
        result={seeded({
          writtenByThePlatform: { records: 3, given: 0, refusal: 'The org gave no answer for it.' },
        })}
      />,
      /L'org n'a rien répondu pour cet enregistrement/,
      /gave no answer/,
    );
  });

  it('is said so of the records a run linked without a field', async () => {
    await saysInFrench(
      <LinkedWithoutLines
        left={[
          {
            objectApiName: 'EventRelation',
            field: 'Status',
            records: 2,
            why: 'refused',
            refusal: 'No result returned for the record',
          },
        ]}
      />,
      /L'org n'a rien répondu pour cet enregistrement/,
      /No result returned/,
    );
  });

  it('is said so of the relations a Sync gave their fields', async () => {
    await saysInFrench(
      <SyncWrittenLines
        testId="lines"
        result={
          {
            objectApiName: 'AccountContactRelation',
            operation: 'insert',
            total: 2,
            success: 0,
            failed: 0,
            skipped: 2,
            errors: [],
            directRelations: {
              records: 2,
              given: 0,
              refusal: 'the run was stopped before they were updated',
            },
          } as unknown as SyncObjectResult
        }
      />,
      /l'exécution a été arrêtée avant de leur donner les champs/,
      /was stopped/,
    );
  });

  it('leaves what the target said as it came', async () => {
    render(
      <ForgeDirectRelations
        said={{ records: 6, given: 3, refusal: 'FIELD_INTEGRITY_EXCEPTION: Roles' }}
      />,
    );
    expect(await screen.findByText('FIELD_INTEGRITY_EXCEPTION: Roles')).toBeTruthy();
  });

  it('is said so of a template refused before the first record, under the name of what it refuses', async () => {
    const refused = [
      seeded({
        objectApiName: 'validation',
        errors: [
          'Account.Rating: Picklist rule requires at least one value',
          'Faker method "phone.nope" of Account.Phone is not implemented: choose a method ' +
            'SandForge generates. No record was written.',
        ],
      }),
    ];
    await saysInFrench(
      <>
        <SeedRefusals results={refused} />
        <SeedObjectsTable
          results={refused}
          testIds={{
            table: 'objects',
            notes: (name) => `notes-${name}`,
            writtenByThePlatform: (name) => `platform-${name}`,
          }}
        />
      </>,
      /Account\.Rating : une règle Liste de sélection aléatoire doit contenir au moins une valeur.*SandForge ne génère pas la méthode Faker « phone\.nope » de Account\.Phone.*Aucun enregistrement n'a été écrit/s,
      /validation|requires|not implemented|No record was written/,
    );
    expect(screen.getAllByText('Le modèle')).toHaveLength(2);
  });
});
