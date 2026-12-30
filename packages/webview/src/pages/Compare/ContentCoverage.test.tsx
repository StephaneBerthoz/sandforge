import { describe, it, expect, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import type { CompareContentCoverage, CompareReadFailure } from '@sandforge/shared';
import { ContentCoverage } from './ContentCoverage';

const budget = { components: 500, seconds: 90 };
const ORGS = { source: 'dev', target: 'uat' };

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
    render(
      <ContentCoverage
        orgNames={ORGS}
        coverage={coverage({ over_budget: 24900, unreadable: 8 })}
      />,
    );

    expect(screen.getByTestId('compare-coverage-compared').textContent).toBe(
      'Components both orgs hold whose content was compared: 522 of 25,430.',
    );
  });

  it('says why the rest were not, with the bound one run reads within', () => {
    render(
      <ContentCoverage
        orgNames={ORGS}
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

  it('says each read that failed in the language of the interface, the org by its name, with what to do', async () => {
    const readFailureCauses: CompareReadFailure[] = [
      { componentType: 'PermissionSet', side: 'target', cause: 'network', said: 'socket hang up' },
      { componentType: 'Flow', side: 'source', cause: 'session' },
      { componentType: 'Layout', side: 'target', cause: 'notReturned' },
      { componentType: 'Report', side: 'source', cause: 'proxy', said: 'HTTP 403' },
      { componentType: 'Profile', side: 'target', cause: 'refused', said: 'INSUFFICIENT_ACCESS' },
    ];
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(
        <ContentCoverage
          orgNames={ORGS}
          coverage={{
            ...coverage({ read_failed: 40 }),
            // The English lines of the command line, which the page leaves to it.
            readFailures: readFailureCauses.map(() => 'said in English'),
            readFailureCauses,
          }}
        />,
      );
      expect(
        Array.from(screen.getByTestId('compare-coverage-read-failures').children).map(
          (line) => line.textContent,
        ),
      ).toEqual([
        "PermissionSet dans uat : l'org n'a pas pu être jointe (socket hang up). Comparez de nouveau pour le lire.",
        "Flow dans dev : la session avec l'org a expiré. Reconnectez-la dans Organisations, puis comparez de nouveau.",
        "Layout dans uat : listé par l'org, mais non renvoyé.",
        "Report dans dev : le proxy de cette machine a refusé l'appel (HTTP 403).",
        'Profile dans uat : INSUFFICIENT_ACCESS',
      ]);
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('lists under the count what failed the reads as a result kept from before says it, and how many more reasons there were', () => {
    const readFailures = [
      'CustomField in the source: INVALID_SESSION_ID: Session expired or invalid',
      'Layout in the target: listed, but not returned',
    ];
    const { rerender } = render(
      <ContentCoverage
        orgNames={ORGS}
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
    rerender(
      <ContentCoverage
        orgNames={ORGS}
        coverage={{ ...coverage({ read_failed: 40 }), readFailures }}
      />,
    );
    expect(said()).toEqual(readFailures);

    // A result kept from before it said why has the count alone.
    rerender(<ContentCoverage orgNames={ORGS} coverage={coverage({ read_failed: 40 })} />);
    expect(screen.queryByTestId('compare-coverage-read-failures')).toBeNull();
  });

  it('names only the reasons that apply', () => {
    render(<ContentCoverage orgNames={ORGS} coverage={coverage({ read_failed: 1 })} />);

    expect(screen.getByTestId('compare-coverage-read-failed')).toBeDefined();
    expect(screen.queryByTestId('compare-coverage-over-budget')).toBeNull();
    expect(screen.queryByTestId('compare-coverage-unreadable')).toBeNull();
  });

  it('says nothing of what was not compared when everything was', () => {
    render(<ContentCoverage orgNames={ORGS} coverage={coverage({}, 40)} />);

    expect(screen.getByTestId('compare-coverage-compared').textContent).toBe(
      'Components both orgs hold whose content was compared: 40 of 40.',
    );
    expect(screen.queryByTestId('compare-coverage-left-out')).toBeNull();
  });

  it('says how many components a managed package installed the run left out, as asked', () => {
    render(
      <ContentCoverage orgNames={ORGS} coverage={{ ...coverage({}, 14), managedLeftOut: 8 }} />,
    );

    expect(screen.getByTestId('compare-coverage-managed-left-out').textContent).toBe(
      'Installed by a managed package, left out as asked: 8',
    );
  });

  it('says nothing of managed packages when the run compared them', () => {
    render(<ContentCoverage orgNames={ORGS} coverage={coverage({}, 14)} />);

    expect(screen.queryByTestId('compare-coverage-managed-left-out')).toBeNull();
  });

  it('names the API version both orgs were listed and read at, when the result says it', () => {
    render(
      <ContentCoverage orgNames={ORGS} coverage={{ ...coverage({}, 14), apiVersion: '66.0' }} />,
    );

    expect(screen.getByTestId('compare-coverage-api-version').textContent).toBe(
      'Both orgs were read at API version 66.0.',
    );
  });

  it('names no API version for a result that does not say one', () => {
    render(<ContentCoverage orgNames={ORGS} coverage={coverage({}, 14)} />);

    expect(screen.queryByTestId('compare-coverage-api-version')).toBeNull();
  });

  it('shows nothing for a result that does not say what it read', () => {
    const { container } = render(<ContentCoverage orgNames={ORGS} coverage={undefined} />);

    expect(container.innerHTML).toBe('');
  });

  it('speaks the language the panel is set to', async () => {
    // The panel receives a language's strings from the extension; here, the file itself.
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');

    render(<ContentCoverage orgNames={ORGS} coverage={coverage({ unreadable: 3 })} />);

    expect(screen.getByTestId('compare-coverage-unreadable').textContent).toBe(
      "Contenu illisible, comme l'Apex d'un package géré : 3",
    );
  });
});
