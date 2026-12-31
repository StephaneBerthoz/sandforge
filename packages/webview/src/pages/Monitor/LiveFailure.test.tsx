import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { LiveFailure } from './LiveFailure';

const REFUSED = 'A SandForge run is writing to UAT: empty it once it has ended.';

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('LiveFailure', () => {
  it('shows a refusal as it was written in English, the interface in English', () => {
    const { container } = render(<LiveFailure text={REFUSED} />);
    expect(container.textContent).toBe(REFUSED);
  });

  it('shows it as it came until its words are in, then in the language of the page', async () => {
    // A registry of its own: the words come once for as long as one lasts.
    vi.resetModules();
    const { LiveFailure: FirstFailure } = await import('./LiveFailure');
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    const { container } = render(<FirstFailure text={REFUSED} />);

    expect(container.textContent).toBe(REFUSED);
    expect(await screen.findByText(/Une exécution de SandForge écrit dans UAT/)).toBeTruthy();
  });

  it('counts the records an org refused in the language of the page', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    const { container } = render(<LiveFailure text="The org refused the 1200 record(s)" />);
    await waitFor(() =>
      expect(container.textContent).toBe(
        `L'org a refusé tous les enregistrements envoyés : ${(1200).toLocaleString('fr')}.`,
      ),
    );
  });
});
