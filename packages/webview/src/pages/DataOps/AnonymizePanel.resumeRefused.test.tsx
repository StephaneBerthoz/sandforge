import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import { AnonymizePanel } from './AnonymizePanel';
import type { ListedAnonymizationTemplate } from '@sandforge/shared';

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
function panel(more: { isApplying?: boolean; resumeRefused?: string }) {
  const { resumeRefused, ...props } = more;
  return (
    <AnonymizePanel
      orgName="dev1"
      templates={[template]}
      selectedTemplateId="tpl-1"
      coverage={{
        templateId: 'tpl-1',
        objects: [{ objectApiName: 'Contact', count: 5, backedUp: 5, truncated: false }],
        ...(resumeRefused !== undefined ? { resumeRefused } : {}),
      }}
      onResume={() => undefined}
      {...props}
    />
  );
}

describe('AnonymizePanel, a run no resume carries on', () => {
  it('says why Resume is not offered, beside Apply, which stays', () => {
    render(panel({ resumeRefused: REASON }));

    const notice = screen.getByTestId('resume-refused');
    expect(notice.textContent).toBe(
      `Resume is not offered for the last run of this template. ${REASON}`,
    );
    expect(screen.queryByTestId('resume-btn')).toBeNull();
    expect((screen.getByTestId('apply-btn') as HTMLButtonElement).disabled).toBe(false);
    expect(
      notice.compareDocumentPosition(screen.getByTestId('apply-btn')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('says nothing of it while the run goes on this page, nor when nothing is refused', () => {
    const { rerender } = render(panel({ resumeRefused: REASON, isApplying: true }));
    expect(screen.queryByTestId('resume-refused')).toBeNull();
    rerender(panel({}));
    expect(screen.queryByTestId('resume-refused')).toBeNull();
  });
});
