import { describe, it, expect, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import type { CompareContentCoverage } from '@sandforge/shared';
import { ContentCoverage } from './ContentCoverage';

const budget = { components: 500, seconds: 90 };

function coverage(notCompared: Partial<CompareContentCoverage['notCompared']>, compared = 522) {
  return {
    compared,
    notCompared: { unreadable: 0, read_failed: 0, over_budget: 0, ...notCompared },
    budget,
  };
}

describe('ContentCoverage', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says how many of the components both orgs hold were compared by content', () => {
    render(<ContentCoverage coverage={coverage({ over_budget: 24900, unreadable: 8 })} />);

    expect(screen.getByTestId('compare-coverage-compared').textContent).toBe(
      'Content compared for 522 of the 25,430 components both orgs hold.',
    );
  });

  it('says why the rest were not, with the bound one run reads within', () => {
    render(
      <ContentCoverage
        coverage={coverage({ over_budget: 24900, unreadable: 8, read_failed: 2 })}
      />,
    );

    expect(screen.getByTestId('compare-coverage-over-budget').textContent).toBe(
      'Beyond what one run reads (500 per org, 90 s): 24,900',
    );
    expect(screen.getByTestId('compare-coverage-unreadable').textContent).toBe(
      'Content that cannot be read, such as Apex from a managed package: 8',
    );
    expect(screen.getByTestId('compare-coverage-read-failed').textContent).toBe('Read failed: 2');
    expect(screen.getByTestId('compare-coverage-left-out').textContent).toContain(
      'the risk score leaves it out',
    );
  });

  it('lists under the count what failed the reads, in the org’s words, and how many more reasons there were', () => {
    const readFailures = [
      'CustomField in the source: INVALID_SESSION_ID: Session expired or invalid',
      'Layout in the target: listed, but not returned',
    ];
    const { rerender } = render(
      <ContentCoverage
        coverage={{ ...coverage({ read_failed: 40 }), readFailures, readFailuresLeftOut: 1 }}
      />,
    );

    const said = () =>
      Array.from(screen.getByTestId('compare-coverage-read-failures').children).map(
        (line) => line.textContent,
      );
    expect(screen.getByTestId('compare-coverage-read-failed').textContent).toMatch(
      /^Read failed: 40/,
    );
    expect(said()).toEqual([...readFailures, 'and 1 more']);

    // It gave them all: nothing more is announced.
    rerender(<ContentCoverage coverage={{ ...coverage({ read_failed: 40 }), readFailures }} />);
    expect(said()).toEqual(readFailures);

    // A result kept from before it said why has the count alone.
    rerender(<ContentCoverage coverage={coverage({ read_failed: 40 })} />);
    expect(screen.queryByTestId('compare-coverage-read-failures')).toBeNull();
  });

  it('names only the reasons that apply', () => {
    render(<ContentCoverage coverage={coverage({ read_failed: 1 })} />);

    expect(screen.getByTestId('compare-coverage-read-failed')).toBeDefined();
    expect(screen.queryByTestId('compare-coverage-over-budget')).toBeNull();
    expect(screen.queryByTestId('compare-coverage-unreadable')).toBeNull();
  });

  it('says nothing of what was not compared when everything was', () => {
    render(<ContentCoverage coverage={coverage({}, 40)} />);

    expect(screen.getByTestId('compare-coverage-compared').textContent).toBe(
      'Content compared for 40 of the 40 components both orgs hold.',
    );
    expect(screen.queryByTestId('compare-coverage-left-out')).toBeNull();
  });

  it('says how many components a managed package installed the run left out, as asked', () => {
    render(<ContentCoverage coverage={{ ...coverage({}, 14), managedLeftOut: 8 }} />);

    expect(screen.getByTestId('compare-coverage-managed-left-out').textContent).toBe(
      'Installed by a managed package, left out as asked: 8',
    );
  });

  it('says nothing of managed packages when the run compared them', () => {
    render(<ContentCoverage coverage={coverage({}, 14)} />);

    expect(screen.queryByTestId('compare-coverage-managed-left-out')).toBeNull();
  });

  it('names the API version both orgs were listed and read at, when the result says it', () => {
    render(<ContentCoverage coverage={{ ...coverage({}, 14), apiVersion: '66.0' }} />);

    expect(screen.getByTestId('compare-coverage-api-version').textContent).toBe(
      'Both orgs were read at API version 66.0.',
    );
  });

  it('names no API version for a result that does not say one', () => {
    render(<ContentCoverage coverage={coverage({}, 14)} />);

    expect(screen.queryByTestId('compare-coverage-api-version')).toBeNull();
  });

  it('shows nothing for a result that does not say what it read', () => {
    const { container } = render(<ContentCoverage coverage={undefined} />);

    expect(container.innerHTML).toBe('');
  });

  it('speaks the language the panel is set to', async () => {
    // The panel receives a language's strings from the extension; here, the file itself.
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');

    render(<ContentCoverage coverage={coverage({ unreadable: 3 })} />);

    expect(screen.getByTestId('compare-coverage-unreadable').textContent).toBe(
      "Contenu illisible, comme l'Apex d'un package géré : 3",
    );
  });
});
