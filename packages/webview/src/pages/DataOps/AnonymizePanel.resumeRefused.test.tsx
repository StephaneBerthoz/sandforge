import { afterEach, describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { AnonymizePanel } from './AnonymizePanel';
import type {
  DataOpsAnonymizeCoverageResponse,
  ListedAnonymizationTemplate,
} from '@sandforge/shared';

const template: ListedAnonymizationTemplate = {
  id: 'tpl-1',
  name: 'GDPR Template',
  description: '',
  complianceFramework: 'gdpr',
  rules: [{ fieldPattern: 'Contact.Email', ruleType: 'mask', description: '' }],
};

const REASON =
  'No resume carries on the last masking run of tpl-1 on org-1: its journal was not read ' +
  '(EACCES), so where it stopped is not known. The resume masked nothing; Apply masks every ' +
  'record of its objects again.';

/** The panel on a run that stopped, whose resume the host refuses for `REASON`. */
function panel(more: {
  isApplying?: boolean;
  resumeRefused?: string;
  resumeRefusedGaps?: DataOpsAnonymizeCoverageResponse['payload']['resumeRefusedGaps'];
}) {
  const { resumeRefused, resumeRefusedGaps, ...props } = more;
  return (
    <AnonymizePanel
      orgName="dev1"
      templates={[template]}
      selectedTemplateId="tpl-1"
      coverage={{
        templateId: 'tpl-1',
        objects: [{ objectApiName: 'Contact', count: 5, backedUp: 5, truncated: false }],
        ...(resumeRefused !== undefined ? { resumeRefused } : {}),
        ...(resumeRefusedGaps ? { resumeRefusedGaps } : {}),
      }}
      onResume={() => undefined}
      {...props}
    />
  );
}

describe('AnonymizePanel, a run no resume carries on', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says why Resume is not offered, beside Apply, which stays', () => {
    render(panel({ resumeRefused: REASON }));

    const notice = screen.getByTestId('resume-refused');
    expect(notice.textContent).toBe(
      'Resume is not offered for the last run of this template. Its journal was not read ' +
        '(EACCES), so where it stopped is not known. Apply masks every record of its objects again.',
    );
    expect(screen.queryByTestId('resume-btn')).toBeNull();
    expect((screen.getByTestId('apply-btn') as HTMLButtonElement).disabled).toBe(false);
    expect(
      notice.compareDocumentPosition(screen.getByTestId('apply-btn')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('says it in the language of the interface, and names the fields the org hides', async () => {
    i18n.addResourceBundle('fr', 'translation', fr);
    await i18n.changeLanguage('fr');
    const { rerender } = render(panel({ resumeRefused: REASON }));
    expect(screen.getByTestId('resume-refused').textContent).toBe(
      "« Reprendre » n’est pas proposé pour la dernière exécution de ce modèle. Son journal n'a pas " +
        "été lu (EACCES) : on ne sait donc pas où elle s'est arrêtée. « Appliquer » masque de " +
        'nouveau chaque enregistrement de ses objets.',
    );

    rerender(
      panel({
        resumeRefused: 'The template "GDPR Template" masks Contact.Email, which the org does not…',
        resumeRefusedGaps: {
          fieldsNotFound: [{ objectApiName: 'Contact', fieldApiName: 'Email' }],
          objectsNotCovered: [],
        },
      }),
    );
    expect(screen.getByTestId('resume-refused').textContent).toContain(
      "Ce modèle masque Contact.Email, que l'org ne montre pas",
    );
  });

  it('says nothing of it while the run goes on this page, nor when nothing is refused', () => {
    const { rerender } = render(panel({ resumeRefused: REASON, isApplying: true }));
    expect(screen.queryByTestId('resume-refused')).toBeNull();
    rerender(panel({}));
    expect(screen.queryByTestId('resume-refused')).toBeNull();
  });
});
