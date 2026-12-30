import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { SeedAutomationPreview, SeedContactPointRules } from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import { SeedContactPointRulesNotice } from './SeedContactPointRulesNotice';

const RULES: SeedContactPointRules = {
  rules: [
    {
      objectApiName: 'Contact',
      name: 'Email_Format',
      message: 'Give a real address.',
      field: 'Email',
      reads: ['Email'],
    },
  ],
};
const CONTACTS = [{ objectApiName: 'Contact', fields: ['LastName', 'Email'] }];

const notice = (
  contactPointRules: SeedContactPointRules | undefined,
  written = CONTACTS,
  over: Partial<React.ComponentProps<typeof SeedContactPointRulesNotice>> = {},
) => (
  <SeedContactPointRulesNotice
    automation={{
      preview: { ...(contactPointRules ? { contactPointRules } : {}) } as SeedAutomationPreview,
    }}
    orgName="dev1"
    written={written}
    {...over}
  />
);

describe('SeedContactPointRulesNotice', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('names the rule, its words, the field it reads and what the run does when it refuses it, in the page’s language', async () => {
    const { rerender } = render(notice(RULES));
    const said = () => screen.getByTestId('seed-contact-rules').textContent;
    expect(said()).toContain('1 validation rule of dev1 may refuse an email or a phone number');
    expect(said()).toContain('Contact — Email_Format (Email) — Give a real address.');
    expect(said()).toContain('Reads Email, which the run writes unreachable');
    expect(said()).toContain('then without the field');

    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    rerender(notice({ ...RULES }));
    expect(said()).toContain('1 règle de validation de dev1 peut refuser un e-mail');
    expect(said()).toContain("Lit ce que l'exécution rend injoignable (Email)");
  });

  it('draws nothing for a run that meets no such rule, or before anything is read', () => {
    const { container, rerender } = render(notice({ rules: [] }));
    expect(container.innerHTML).toBe('');
    rerender(notice(undefined));
    expect(container.innerHTML).toBe('');
    rerender(notice(RULES, [{ objectApiName: 'Contact', fields: ['LastName'] }]));
    expect(container.innerHTML).toBe('');
  });

  it('names no rule the mute lifts once its box is ticked, and names it again unticked', () => {
    const automation = {
      preview: {
        contactPointRules: RULES,
        mute: {
          assign: [{ permissionSet: 'Quiet', label: 'Quiet', permissions: ['Skip_All'] }],
          silenced: [],
          stillRuns: [],
          alsoLifts: [
            {
              objectApiName: 'Contact',
              kind: 'validationRule',
              name: 'Email_Format',
              permission: 'Skip_Rules',
              permissionSet: 'Quiet',
            },
          ],
        },
      } as unknown as SeedAutomationPreview,
    };
    const { container, rerender } = render(notice(RULES, CONTACTS, { automation, muted: true }));
    expect(container.innerHTML).toBe('');

    rerender(notice(RULES, CONTACTS, { automation, muted: false }));
    expect(screen.getByTestId('seed-contact-rule-Contact-Email_Format')).toBeTruthy();
  });

  it('says a list the org refused to a run that writes an email, and nothing to one that writes none', () => {
    const unread: SeedContactPointRules = { rules: [], unread: 'INSUFFICIENT_ACCESS' };
    const { container, rerender } = render(notice(unread));
    expect(screen.getByTestId('seed-contact-rules-unread').textContent).toContain(
      'could not be listed (INSUFFICIENT_ACCESS)',
    );
    rerender(notice(unread, [{ objectApiName: 'Account', fields: ['Name'] }]));
    expect(container.innerHTML).toBe('');
  });
});
