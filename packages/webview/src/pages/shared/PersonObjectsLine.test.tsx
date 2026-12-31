import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { PersonObjectsLine } from './PersonObjectsLine';

describe('PersonObjectsLine', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('names the object whose records are people by its fields, and why', () => {
    render(<PersonObjectsLine objects={['Patient__c']} testId="people" />);

    expect(screen.getByTestId('people').textContent).toBe(
      "Replaced as a person's name: Patient__c.Name. The object has a first or last name, a " +
        'birthdate or a personal email or phone, so its records are treated as people. A number ' +
        'typed there is replaced too.',
    );
  });

  it('names several', () => {
    render(<PersonObjectsLine objects={['Membre__c', 'Patient__c']} testId="people" />);

    expect(screen.getByTestId('people').textContent).toMatch(
      /^Replaced as people's names: Membre__c\.Name, Patient__c\.Name\. Each object has /,
    );
  });

  it('says nothing when there is none', () => {
    const { container } = render(<PersonObjectsLine objects={undefined} testId="people" />);

    expect(container.textContent).toBe('');
  });

  it("speaks the page's language", async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await act(async () => {
      await i18n.changeLanguage('fr');
    });
    render(<PersonObjectsLine objects={['Patient__c']} testId="people" />);

    expect(screen.getByTestId('people').textContent).toContain(
      "Remplacé comme le nom d'une personne : Patient__c.Name.",
    );
  });
});
