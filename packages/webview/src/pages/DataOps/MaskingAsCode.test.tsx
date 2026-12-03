import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '../../i18n';
import type { ListedAnonymizationTemplate, SalesforceOrg } from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import { MaskingAsCode } from './MaskingAsCode';

const SHIPPED: ListedAnonymizationTemplate = {
  id: 'tpl-gdpr-standard',
  name: 'GDPR Standard',
  description: '',
  complianceFramework: 'gdpr',
  rules: [{ fieldPattern: 'Contact.Email', ruleType: 'fake', description: '' }],
};

beforeEach(() => {
  useOrgStore.setState({
    orgs: [{ id: 'org-uat', alias: 'uat', tags: [] } as unknown as SalesforceOrg],
  });
});

describe('MaskingAsCode', () => {
  it('gives the line that masks the org again by its alias, with the template that ships', () => {
    render(<MaskingAsCode template={SHIPPED} orgId="org-uat" />);
    expect(screen.getByTestId('anonymize-result-code-text').textContent).toBe(
      'npx sandforge dataops anonymize --dry-run --org uat --template tpl-gdpr-standard',
    );
    expect(screen.queryByTestId('anonymize-result-code-yaml')).not.toBeNull();
  });

  it('names an org with no alias of its own <alias>, says how to give it one, and never shows the username', () => {
    useOrgStore.setState({
      orgs: [
        {
          id: 'org-uat',
          alias: 'someone@example.com',
          username: 'someone@example.com',
          orgId: '00D000000000001AAA',
          tags: [],
        } as unknown as SalesforceOrg,
      ],
    });
    const { container } = render(<MaskingAsCode template={SHIPPED} orgId="org-uat" />);
    expect(screen.getByTestId('anonymize-result-code-text').textContent).toBe(
      'npx sandforge dataops anonymize --dry-run --org "<alias>" --template tpl-gdpr-standard',
    );
    expect(screen.getByTestId('anonymize-result-code-no-alias').textContent).toContain(
      '00D000000000001AAA',
    );
    expect(container.textContent).not.toContain('someone@example.com');
  });

  it("reads a template of the user's from the file Export writes, and says so", () => {
    render(
      <MaskingAsCode
        template={{ ...SHIPPED, id: 'u-1', name: 'Team', saved: true }}
        orgId="org-uat"
      />,
    );
    expect(screen.getByTestId('anonymize-result-code-text').textContent).toContain(
      '--rules team.masking.json',
    );
    expect(screen.getByTestId('anonymize-result-code-hint').textContent).toContain(
      'team.masking.json',
    );
  });

  it('gives every personal field its flag, and no resource', () => {
    render(
      <MaskingAsCode
        template={{ ...SHIPPED, id: 'tpl-auto-personal', automatic: true, rules: [] }}
        orgId="org-uat"
      />,
    );
    expect(screen.getByTestId('anonymize-result-code-text').textContent).toContain(
      '--anonymize-everything',
    );
    expect(screen.queryByTestId('anonymize-result-code-yaml')).toBeNull();
  });

  it('gives nothing for an org this machine no longer holds', () => {
    const { container } = render(<MaskingAsCode template={SHIPPED} orgId="org-gone" />);
    expect(container.textContent).toBe('');
  });
});
