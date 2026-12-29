import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import type { AutopilotAnonymizationRule, AutopilotGraph } from '@sandforge/shared';
import i18n from '../../../i18n';
import fr from '../../../i18n/locales/fr.json';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';
import { AnonymizationPreview } from './AnonymizationPreview';

/** A rule of the plan on a field of the contacts. */
function ruleOf(
  fieldApiName: string,
  method: AutopilotAnonymizationRule['method'],
  piiCategory: AutopilotAnonymizationRule['piiCategory'],
): AutopilotAnonymizationRule {
  return {
    objectApiName: 'Contact',
    fieldApiName,
    method,
    piiCategory,
    aiConfidence: 1,
    userOverridden: false,
  };
}

/** Each line of the table: the field, how it is anonymized, what it holds. */
const lines = (): Array<Array<string | null>> =>
  within(screen.getByTestId('anonymization-preview'))
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent));

describe('AnonymizationPreview', () => {
  beforeEach(() => {
    const store = useAutopilotStore.getState();
    store.reset();
    store.setGraph({
      nodes: [
        {
          objectApiName: 'Contact',
          anonymizationRules: [
            ruleOf('LastName', 'fake', 'PII'),
            ruleOf('Birthdate', 'nullify', 'PHI'),
            ruleOf('Card__c', 'preserve_format', 'PCI'),
          ],
        },
        { objectApiName: 'Product2', anonymizationRules: [] },
      ],
      edges: [],
    } as unknown as AutopilotGraph);
  });
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('says in words, in the language of the panel, how each field is anonymized and what it holds', async () => {
    useAutopilotStore.getState().selectNode('Contact');
    render(<AnonymizationPreview />);
    expect(lines()).toEqual([
      ['LastName', 'Fake', 'Personal data'],
      ['Birthdate', 'Nullify', 'Health data'],
      ['Card__c', 'Preserve format', 'Payment card'],
    ]);

    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    expect(lines()).toEqual([
      ['LastName', 'Fictif', 'Donnée personnelle'],
      ['Birthdate', 'Vider le champ', 'Donnée de santé'],
      ['Card__c', 'Conserver le format', 'Carte de paiement'],
    ]);
  });

  it('is not drawn for an object with no field to anonymize, nor with none picked', () => {
    const { container } = render(<AnonymizationPreview />);
    expect(container.textContent).toBe('');

    act(() => useAutopilotStore.getState().selectNode('Product2'));
    expect(container.textContent).toBe('');
  });
});
