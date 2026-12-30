import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { SalesforceOrg } from '@sandforge/shared';
import { OrgSafetyTier } from '@sandforge/shared';
import i18n from '../../../i18n';
import fr from '../../../i18n/locales/fr.json';
import en from '../../../i18n/locales/en.json';
import ja from '../../../i18n/locales/ja.json';

/** What the review asks the host directly: whether the target's user may assign permission sets. */
const posted = vi.hoisted(
  () => [] as Array<{ payload: { id: string; type: string; payload?: unknown } }>,
);
vi.mock('../../../hooks/useVSCodeApi', () => {
  const api = {
    postMessage: (message: unknown) =>
      posted.push(message as { payload: { id: string; type: string; payload?: unknown } }),
    getState: () => undefined,
    setState: () => undefined,
  };
  return { useVSCodeApi: () => api, getVscodeApi: () => api };
});

import { Step4Review } from './Step4_Review';
import { uiLocale } from '../../../utils/formatters';
import { useOrgStore } from '../../../stores/useOrgStore';
import { useAutopilotStore } from '../../../stores/useAutopilotStore';

/** An org as the store holds it. */
function org(overrides: Partial<SalesforceOrg>): SalesforceOrg {
  return {
    id: 'org-x',
    alias: 'an-org',
    username: 'admin@example.test',
    instanceUrl: 'https://example.my.salesforce.com',
    orgId: '00D000000000001AAA',
    orgType: 'Sandbox',
    authMethod: 'sfdx_import',
    safetyTier: OrgSafetyTier.MEDIUM,
    appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '62.0', edition: 'Enterprise Edition' },
    status: 'connected',
    lastConnected: '2026-09-01T08:00:00.000Z',
    tags: [],
    ...overrides,
  };
}

/** The two orgs of the review, keyed by the ids the store keeps. */
const SOURCE = org({
  id: 'org-1',
  alias: 'DevSandbox',
  instanceUrl: 'https://dev.example.my.salesforce.com',
});
const TARGET = org({
  id: 'org-2',
  alias: 'QASandbox',
  instanceUrl: 'https://qa.example.my.salesforce.com',
  staging: true,
});

beforeEach(() => {
  useOrgStore.setState({ orgs: [SOURCE, TARGET] });
});

afterEach(() => {
  useOrgStore.setState({ orgs: [] });
});

const defaultProps = {
  targetOrgId: 'org-2',
  selectedObjects: ['Account', 'Contact', 'Opportunity'],
  totalRecords: 20700,
  estimatedApiCalls: 414,
  estimatedDurationMin: 5,
  waves: 2,
  piiFields: 4,
  anonymizedFields: 3,
  complianceFramework: 'gdpr' as const,
  onFrameworkChange: vi.fn(),
  neutralizeContactPoints: true,
  onNeutralizeChange: vi.fn(),
  isExecuting: false,
  onExecute: vi.fn(),
};

describe('Step4_Review', () => {
  it('neutralizes emails and phone numbers unless the box is unticked', () => {
    const onNeutralizeChange = vi.fn();
    render(<Step4Review {...defaultProps} onNeutralizeChange={onNeutralizeChange} />);
    const toggle = screen.getByTestId('step4-contact-points-toggle') as HTMLInputElement;
    expect(toggle.checked).toBe(true);

    fireEvent.click(toggle);
    expect(onNeutralizeChange).toHaveBeenCalledWith(false);
  });

  it('offers, off, the box that mutes the target’s automation, read as the run starts', () => {
    const onChange = vi.fn();
    const { rerender } = render(<Step4Review {...defaultProps} />);
    expect(screen.queryByTestId('step4-mute')).toBeNull();

    rerender(
      <Step4Review {...defaultProps} mute={{ checked: false, onChange, org: 'QA-SANDBOX' }} />,
    );
    const toggle = screen.getByTestId('step4-mute-toggle') as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.getByTestId('step4-mute-at-start').textContent).toMatch(
      /^What it silences is read from QA-SANDBOX as the run starts/,
    );
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('offers no mute to a user the target says cannot assign permission sets, says why, and unticks it', () => {
    posted.length = 0;
    const onChange = vi.fn();
    render(<Step4Review {...defaultProps} mute={{ checked: true, onChange, org: 'QA-SANDBOX' }} />);
    const asked = posted.filter((envelope) => envelope.payload.type === 'org:assign-right');
    expect(asked.map((envelope) => envelope.payload.payload)).toEqual([{ orgId: 'org-2' }]);

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            id: 'host-right',
            type: 'org:assign-right:response',
            timestamp: Date.now(),
            correlationId: asked[0]?.payload.id,
            payload: { orgId: 'org-2', cannotAssign: true },
          },
        }),
      );
    });

    expect(screen.queryByTestId('step4-mute-toggle')).toBeNull();
    expect(screen.getByTestId('step4-mute-no-right').textContent).toMatch(
      /^Muting isn't offered: it assigns permission sets to the user the run writes as in QA-SANDBOX/,
    );
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('keeps the compliance framework behind an Advanced disclosure, which picks another', () => {
    const onFrameworkChange = vi.fn();
    render(<Step4Review {...defaultProps} onFrameworkChange={onFrameworkChange} />);
    const advanced = screen.getByTestId('step4-compliance-advanced') as HTMLDetailsElement;
    expect(advanced.open).toBe(false);

    fireEvent.click(screen.getByTestId('framework-hipaa'));
    expect(onFrameworkChange).toHaveBeenCalledWith('hipaa');
  });

  it('says, with no framework picked, that names go in as the source holds them and where to pick one', () => {
    // None is the default, as the store and the command line keep it: only
    // the emails and phone numbers are neutralized, and the picker that would
    // mask the names sits folded away.
    const { rerender } = render(<Step4Review {...defaultProps} complianceFramework="none" />);
    expect(screen.getByTestId('step4-no-framework').textContent).toBe(
      'No compliance framework is picked: names, addresses and the other personal fields are ' +
        'copied as the source holds them. Pick one under "Advanced: compliance framework" to ' +
        'anonymize those it covers.',
    );

    rerender(<Step4Review {...defaultProps} complianceFramework="gdpr" />);
    expect(screen.queryByTestId('step4-no-framework')).toBeNull();
  });

  it('says before Execute that this page deletes nothing of the run, and where the line that does is', () => {
    // It said SandForge could not, though the file of the run says what it created.
    render(<Step4Review {...defaultProps} />);

    const note = screen.getByTestId('step4-no-way-back');
    expect(note.textContent).toBe(
      'This page cannot delete what this run creates. Once it has ended, its result gives the ' +
        'command line that does, and so does the In this org tab of Reports. Try the run first ' +
        'on a scratch org or a sandbox you can refresh.',
    );
    expect(screen.getByTestId('execute-button').getAttribute('aria-describedby')).toBe(note.id);
  });

  it('says that nothing deletes what the run creates in an org that is no sandbox, scratch org or Developer Edition', () => {
    // The command line refuses to delete there, and no checkpoint is taken of
    // it: the line the note promised was one that deletes nothing.
    const kinds: Array<[Partial<SalesforceOrg>, boolean]> = [
      [{ orgType: 'Production' }, true],
      // Registered as a production org by a version before Developer Editions were told apart.
      [
        {
          orgType: 'Production',
          metadata: { apiVersion: '62.0', edition: 'Developer Edition' },
        },
        false,
      ],
      [{ orgType: 'Developer' }, false],
      [{ orgType: 'Scratch' }, false],
      [{ orgType: 'Sandbox' }, false],
    ];
    for (const [kind, stays] of kinds) {
      useOrgStore.setState({ orgs: [SOURCE, org({ id: 'org-2', alias: 'Live', ...kind })] });
      const { unmount } = render(<Step4Review {...defaultProps} />);

      const said = screen.getByTestId('step4-no-way-back').textContent;
      if (stays) {
        expect(said).toBe(
          'What this run creates in Live stays there until you delete it in the org itself: ' +
            'SandForge deletes records in a sandbox, a scratch org or a Developer Edition only. ' +
            'Try the run first on a scratch org or a sandbox you can refresh.',
        );
      } else {
        expect(said).toContain('gives the command line that does');
      }
      unmount();
    }
  });

  it("names before Run the target's validation rules the plan said, under the target's name", () => {
    // Run for real, a plan of six records said nothing of the rule that
    // refused its three accounts, and its run wrote none.
    const { rerender } = render(<Step4Review {...defaultProps} />);
    expect(screen.queryByTestId('step4-validation-rules')).toBeNull();

    act(() =>
      useAutopilotStore.getState().setValidationRules({
        rules: [
          {
            objectApiName: 'Account',
            name: 'Partner_Only',
            message: 'Only partners may be edited.',
            liftedBy: ['Account_Bypass'],
          },
        ],
      }),
    );
    rerender(<Step4Review {...defaultProps} />);

    const section = screen.getByTestId('step4-validation-rules');
    expect(section.textContent).toContain('Validation rules of QASandbox');
    expect(section.textContent).toContain('Partner_Only');
    act(() => useAutopilotStore.getState().setValidationRules(null));
  });

  it('holds Execute while the plan is built again', () => {
    render(<Step4Review {...defaultProps} planning />);
    expect(screen.getByTestId('step4-planning')).toBeDefined();
    expect((screen.getByTestId('execute-button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('should render without crashing', () => {
    render(<Step4Review {...defaultProps} />);
    expect(screen.getByTestId('step4-review')).toBeDefined();
  });

  it('should display stat cards', () => {
    render(<Step4Review {...defaultProps} />);
    expect(screen.getByTestId('stat-objects')).toBeDefined();
    expect(screen.getByTestId('stat-records')).toBeDefined();
    expect(screen.getByTestId('stat-duration')).toBeDefined();
    expect(screen.getByTestId('stat-api-calls')).toBeDefined();
    expect(screen.getByTestId('stat-personal-data')).toBeDefined();
  });

  it('should show object count', () => {
    render(<Step4Review {...defaultProps} />);
    expect(screen.getByTestId('stat-objects').textContent).toContain('3');
  });

  it('names the target it writes into on the button that starts the run', () => {
    render(<Step4Review {...defaultProps} />);
    expect(screen.getByTestId('execute-button').textContent).toBe('Copy into QASandbox');
  });

  it('draws the step’s footer: its Back beside the button that starts the run', () => {
    // The wizard's footer is not drawn under the review: its Confirm started
    // the run as Copy into the target did.
    const onBack = vi.fn();
    const { rerender } = render(<Step4Review {...defaultProps} onBack={onBack} />);

    const back = screen.getByTestId('step4-back');
    expect(back.textContent).toBe('Back');
    expect(back.parentElement).toBe(screen.getByTestId('execute-button').parentElement);
    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledTimes(1);

    // Held while the plan is built, as the wizard's Back was, and still
    // where the keyboard is.
    rerender(<Step4Review {...defaultProps} onBack={onBack} canGoBack={false} />);
    expect(screen.getByTestId('step4-back').getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByTestId('step4-back'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('says what becomes of the personal data from both choices, in one tile', () => {
    // The tile followed the framework alone: "No anonymization" under the
    // ticked box that neutralizes every email and phone number.
    const tile = (): string | null =>
      screen.getByTestId('stat-personal-data').querySelector('span:last-child')?.textContent ??
      null;
    const { rerender } = render(
      <Step4Review {...defaultProps} complianceFramework="none" neutralizeContactPoints />,
    );
    expect(tile()).toBe('Emails and phones neutralized');

    rerender(<Step4Review {...defaultProps} complianceFramework="gdpr" neutralizeContactPoints />);
    expect(tile()).toBe('GDPR + emails and phones');

    rerender(
      <Step4Review {...defaultProps} complianceFramework="gdpr" neutralizeContactPoints={false} />,
    );
    expect(tile()).toBe('GDPR');

    rerender(
      <Step4Review {...defaultProps} complianceFramework="none" neutralizeContactPoints={false} />,
    );
    expect(tile()).toBe('None: copied as in the source');
    expect(screen.queryByTestId('stat-compliance')).toBeNull();
    expect(screen.queryByTestId('stat-anonymization')).toBeNull();
  });

  it('writes the estimated duration in the language the panel is set to', async () => {
    // "~5 min" was written in the code, the same in all six.
    i18n.addResourceBundle('ja', 'translation', ja, true, true);
    await i18n.changeLanguage('ja');
    try {
      render(<Step4Review {...defaultProps} />);
      expect(screen.getByTestId('stat-duration').textContent).toContain('約 5 分');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('should show selected objects as badges', () => {
    render(<Step4Review {...defaultProps} />);
    expect(screen.getByText('Account')).toBeDefined();
    expect(screen.getByText('Contact')).toBeDefined();
    expect(screen.getByText('Opportunity')).toBeDefined();
  });

  it('should display plan stat cards', () => {
    render(<Step4Review {...defaultProps} />);
    expect(screen.getByTestId('stat-waves').textContent).toContain('2');
    expect(screen.getByTestId('stat-pii-fields').textContent).toContain('4');
    expect(screen.getByTestId('stat-anonymized-fields').textContent).toContain('3');
  });

  it('should show an error banner when an execution error is present', () => {
    render(<Step4Review {...defaultProps} error="Operation cancelled by user" />);
    expect(screen.getByTestId('autopilot-execute-error')).toBeDefined();
  });

  it('should show execute button', () => {
    render(<Step4Review {...defaultProps} />);
    expect(screen.getByTestId('execute-button')).toBeDefined();
  });

  it('should call onExecute when execute button clicked', () => {
    const onExecute = vi.fn();
    render(<Step4Review {...defaultProps} onExecute={onExecute} />);
    fireEvent.click(screen.getByTestId('execute-button'));
    expect(onExecute).toHaveBeenCalled();
  });

  it('should disable execute button when executing', () => {
    render(<Step4Review {...defaultProps} isExecuting />);
    expect(screen.getByTestId('execute-button').getAttribute('aria-disabled')).toBe('true');
  });

  it('says what the plan copies of each object, and every lookup it leaves empty with why', () => {
    // A plan for two objects held six hundred, and nothing on the page said
    // which tables it would copy whole.
    render(
      <Step4Review
        {...defaultProps}
        scope={{
          maxDepth: 5,
          maxObjects: 50,
          selected: ['Lead', 'Visit__c'],
          parents: [{ objectApiName: 'PostalCode__c', records: 4 }],
          leftEmpty: [
            {
              objectApiName: 'Visit__c',
              fieldApiName: 'Case__c',
              target: 'Case',
              reason: 'standard',
            },
            {
              objectApiName: 'Visit__c',
              fieldApiName: 'Region__c',
              target: 'Region__c',
              reason: 'objects',
              required: true,
            },
          ],
          standardNeeded: [{ objectApiName: 'Account', neededBy: 'Visit__c.Account__c' }],
        }}
      />,
    );

    const scope = screen.getByTestId('step4-scope');
    expect(scope.textContent).toContain(
      i18n.t('autopilot.step4.scope.selected', { objects: 'Lead, Visit__c' }),
    );
    expect(screen.getByTestId('step4-scope-parents').textContent).toContain('PostalCode__c: 4');
    const leftEmpty = screen.getByTestId('step4-scope-left-empty').textContent ?? '';
    expect(leftEmpty).toContain(
      `Visit__c.Case__c → Case: ${i18n.t('autopilot.step4.scope.reasonStandard')}`,
    );
    expect(leftEmpty).toContain(i18n.t('autopilot.step4.scope.required'));
    expect(scope.textContent).toContain(
      i18n.t('autopilot.step4.scope.standardNeeded', {
        object: 'Account',
        field: 'Visit__c.Account__c',
      }),
    );
  });

  it('says what the run does with the relations the target makes of contacts, of a plan that copies some', () => {
    const scope = {
      maxDepth: 5,
      maxObjects: 50,
      selected: ['Contact', 'AccountContactRelation'],
      parents: [{ objectApiName: 'Account', records: 20 }],
      leftEmpty: [],
      standardNeeded: [],
    };
    const { rerender } = render(<Step4Review {...defaultProps} scope={scope} />);
    expect(screen.getByTestId('step4-scope-direct-relations').textContent).toBe(
      en.runResults.directRelations.plan,
    );

    rerender(<Step4Review {...defaultProps} scope={{ ...scope, selected: ['Contact'] }} />);
    expect(screen.queryByTestId('step4-scope-direct-relations')).toBeNull();
  });

  it('says which prices the run links and does not write, and that the total counts them, of a plan that copies some', () => {
    const scope = {
      maxDepth: 5,
      maxObjects: 50,
      selected: ['Order'],
      parents: [{ objectApiName: 'PricebookEntry', records: 20 }],
      leftEmpty: [],
      standardNeeded: [],
    };
    const { rerender } = render(<Step4Review {...defaultProps} scope={scope} />);
    expect(screen.getByTestId('step4-scope-prices').textContent).toBe(
      en.autopilot.step4.scope.prices,
    );
    expect(en.autopilot.step4.scope.prices).toContain('The total of records above counts it');

    rerender(<Step4Review {...defaultProps} scope={{ ...scope, parents: [] }} />);
    expect(screen.queryByTestId('step4-scope-prices')).toBeNull();
  });

  it('says the currencies the target does not hold active, the one their records go in and the objects whose amounts are converted', () => {
    render(
      <Step4Review
        {...defaultProps}
        scope={{
          maxDepth: 5,
          maxObjects: 50,
          selected: ['Opportunity'],
          parents: [{ objectApiName: 'Account', records: 20 }],
          leftEmpty: [],
          standardNeeded: [],
          currencies: {
            notInTarget: ['GBP'],
            writtenIn: 'USD',
            objects: ['Account', 'Opportunity'],
          },
        }}
      />,
    );

    expect(screen.getByTestId('step4-scope-currencies').textContent).toBe(
      i18n.t('autopilot.step4.scope.currencies', {
        currencies: 'GBP',
        writtenIn: 'USD',
        objects: 'Account, Opportunity',
      }),
    );
  });

  it('says which standard parents the plan followed by default, and through which lookups', () => {
    render(
      <Step4Review
        {...defaultProps}
        scope={{
          maxDepth: 5,
          maxObjects: 50,
          selected: ['Opportunity', 'Contact'],
          parents: [{ objectApiName: 'Account', records: 20 }],
          leftEmpty: [],
          standardNeeded: [],
          followedByDefault: [
            {
              objectApiName: 'Account',
              referencedBy: ['Opportunity.AccountId', 'Contact.AccountId'],
            },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('step4-scope-followed-by-default').textContent).toBe(
      i18n.t('autopilot.step4.scope.followedByDefault', {
        object: 'Account',
        fields: 'Opportunity.AccountId, Contact.AccountId',
      }),
    );
  });

  it('says a selected table is copied from its first records by Id, of how many, and not among those copied whole', () => {
    // Said in the log alone, the plan showed 50 000 beside a count of millions.
    render(
      <Step4Review
        {...defaultProps}
        scope={{
          maxDepth: 5,
          maxObjects: 50,
          selected: ['Account', 'Lead', 'Case'],
          parents: [],
          leftEmpty: [],
          standardNeeded: [],
          cutShort: [
            { objectApiName: 'Account', copied: 50_000, total: 2_000_000 },
            { objectApiName: 'Case', copied: 50_000 },
          ],
        }}
      />,
    );

    const fmt = (n: number): string => n.toLocaleString(uiLocale());
    const lines = screen.getAllByTestId('step4-scope-cut-short').map((line) => line.textContent);
    expect(lines).toEqual([
      i18n.t('autopilot.step4.scope.cutShort', {
        object: 'Account',
        copied: fmt(50_000),
        total: fmt(2_000_000),
      }),
      i18n.t('autopilot.step4.scope.cutShortUncounted', { object: 'Case', copied: fmt(50_000) }),
    ]);
    // "A run copies no more" named no way to more: the setting raises the
    // bound, and Forge copies a sample of the whole org that fits.
    for (const line of lines) {
      expect(line).toContain('raise sandforge.forge.maxRecordsPerObject in Settings');
      expect(line).toContain('with Forge: Depth ALL');
    }
    expect(screen.getByTestId('step4-scope').textContent).toContain(
      i18n.t('autopilot.step4.scope.selected', { objects: 'Lead' }),
    );
  });

  it('warns of a person object whose names, emails or phones no rule anonymizes', () => {
    render(
      <Step4Review
        {...defaultProps}
        notCovered={[{ objectApiName: 'Lead', missing: ['email'] }]}
      />,
    );

    expect(screen.getByTestId('step4-not-covered').textContent).toBe(
      i18n.t('autopilot.step4.notCovered', {
        object: 'Lead',
        missing: i18n.t('autopilot.step4.personal.email'),
      }),
    );
  });

  it('names the checkboxes that say something of a person and are copied, with the framework that unticks them', () => {
    const { rerender } = render(<Step4Review {...defaultProps} />);
    expect(screen.queryByTestId('step4-checkboxes-copied')).toBeNull();

    rerender(
      <Step4Review
        {...defaultProps}
        copiedCheckboxes={[
          { objectApiName: 'Contact', fieldApiName: 'Disability__c' },
          { objectApiName: 'Lead', fieldApiName: 'Religious__c' },
        ]}
      />,
    );

    expect(screen.getByTestId('step4-checkboxes-copied').textContent).toBe(
      'Checkboxes that say something of a person, copied as the source holds them: ' +
        'Contact.Disability__c, Lead.Religious__c. With Recognized personal fields, they are unticked.',
    );
    expect(screen.queryByTestId('step4-opt-outs-copied')).toBeNull();
  });

  it('names the opt-outs apart, which no framework unticks', () => {
    render(
      <Step4Review
        {...defaultProps}
        complianceFramework="every_personal_field"
        copiedCheckboxes={[
          { objectApiName: 'Contact', fieldApiName: 'HasOptedOutOfEmail', optOut: true },
        ]}
      />,
    );

    expect(screen.queryByTestId('step4-checkboxes-copied')).toBeNull();
    expect(screen.getByTestId('step4-opt-outs-copied').textContent).toBe(
      'Checkboxes that say what a person chose (an opt-out, a refusal or a consent), copied as the source holds them whatever the framework: Contact.HasOptedOutOfEmail.',
    );
  });

  it('names the objects whose Name is replaced as a person’s', () => {
    const { rerender } = render(<Step4Review {...defaultProps} />);
    expect(screen.queryByTestId('step4-person-objects')).toBeNull();

    rerender(<Step4Review {...defaultProps} personObjects={['Patient__c']} />);
    expect(screen.getByTestId('step4-person-objects').textContent).toMatch(
      /^Replaced as a person's name: Patient__c\.Name\. /,
    );
  });

  it('says the fields only the source org classifies are anonymized too, and the objects it refused to say', () => {
    render(
      <Step4Review
        {...defaultProps}
        orgClassification={{
          fields: 2,
          refused: [{ objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' }],
        }}
      />,
    );

    expect(screen.getByTestId('step4-org-classification').textContent).toContain(
      '2 fields the source org classifies as personal in Setup are anonymized too',
    );
    expect(screen.getByTestId('step4-org-classification-refused').textContent).toContain(
      'Lead could not be read',
    );
  });

  it('says in its language that the source org listed no field of an object', async () => {
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      render(
        <Step4Review
          {...defaultProps}
          orgClassification={{
            fields: 0,
            refused: [{ objectApiName: 'Lead', message: 'the org listed no field there' }],
          }}
        />,
      );
      await waitFor(() => {
        expect(screen.getByTestId('step4-org-classification-refused').textContent).toContain(
          fr.refusals.noFieldListed,
        );
      });
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('names the classified fields the source user cannot see: not read, not copied', () => {
    render(
      <Step4Review
        {...defaultProps}
        orgClassification={{
          fields: 0,
          refused: [],
          hidden: [{ objectApiName: 'Contact', fieldApiName: 'Secret__c' }],
        }}
      />,
    );

    expect(screen.getByTestId('step4-org-classification-hidden').textContent).toBe(
      '1 field the source org classifies is hidden from you: not read, not copied (Contact.Secret__c). ' +
        'Give Read access to it (field-level security) to copy it anonymized.',
    );
  });

  it('says nothing of a classification that added nothing and refused nothing', () => {
    render(<Step4Review {...defaultProps} />);
    expect(screen.queryByTestId('step4-org-classification')).toBeNull();
  });

  it('names a custom framework and no framework in the language the panel is set to', async () => {
    // Both read "Custom" and "None" in all six languages.
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      const tile = (): string => screen.getByTestId('stat-personal-data').textContent ?? '';
      const { rerender } = render(<Step4Review {...defaultProps} complianceFramework="custom" />);
      expect(tile()).toContain('Personnalisé + e-mails et téléphones');
      rerender(
        <Step4Review
          {...defaultProps}
          complianceFramework="none"
          neutralizeContactPoints={false}
        />,
      );
      expect(tile()).toContain('Aucune : copiées telles que dans la source');
      expect(tile()).not.toMatch(/None|Custom/);
      rerender(
        <Step4Review
          {...defaultProps}
          complianceFramework="pci_dss"
          neutralizeContactPoints={false}
        />,
      );
      expect(tile()).toContain('PCI-DSS');
      expect(screen.getByTestId('execute-button').textContent).toBe('Copier dans QASandbox');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('shows neither note for a plan that says nothing of them', () => {
    render(<Step4Review {...defaultProps} />);

    expect(screen.queryByTestId('step4-scope')).toBeNull();
    expect(screen.queryByTestId('step4-not-covered')).toBeNull();
  });

  describe('the checkpoint first', () => {
    beforeEach(() => {
      useAutopilotStore.setState({ checkpointFirst: false });
    });

    it('is off, recommended, and says where its cost is said', () => {
      render(<Step4Review {...defaultProps} />);

      const toggle = screen.getByTestId('step4-checkpoint-first-toggle') as HTMLInputElement;
      expect(toggle.checked).toBe(false);
      expect(screen.getByTestId('step4-checkpoint-first-recommended').textContent).toBe(
        'An Autopilot run cannot be removed from this page afterwards: tick Checkpoint first to be able to rewind it.',
      );
      expect(screen.getByTestId('step4-checkpoint-first-cost-said').textContent).toContain(
        'is said in the question before the first write',
      );
      expect(screen.getByTestId('step4-no-way-back').textContent).toBe(
        'This page cannot delete what this run creates. Once it has ended, its result gives the ' +
          'command line that does, and so does the In this org tab of Reports. Try the run first ' +
          'on a scratch org or a sandbox you can refresh.',
      );
    });

    it('says what became of the checkpoint of a run its error ended, beside why', () => {
      useAutopilotStore.setState({
        runEnd: {
          orgId: 'org-2',
          startedAt: '2026-11-01T10:15:00.000Z',
          endedAt: '2026-11-01T10:16:00.000Z',
          objects: ['Account'],
          checkpoint: { state: 'deleted', deleted: 'nothingWritten' },
        },
      });
      const { rerender } = render(<Step4Review {...defaultProps} error="The mute was refused." />);
      expect(screen.getByTestId('step4-checkpoint-deleted').textContent).toBe(
        'The checkpoint taken before the run was deleted: the run wrote nothing.',
      );

      // The last run's, once nothing went wrong since: not this review's to say.
      rerender(<Step4Review {...defaultProps} />);
      expect(screen.queryByTestId('step4-checkpoint-deleted')).toBeNull();
      useAutopilotStore.setState({ runEnd: null });
    });

    it('ticked, keeps it for the run, and says the way back there is', () => {
      render(<Step4Review {...defaultProps} />);

      fireEvent.click(screen.getByTestId('step4-checkpoint-first-toggle'));

      expect(useAutopilotStore.getState().checkpointFirst).toBe(true);
      expect(screen.queryByTestId('step4-checkpoint-first-recommended')).toBeNull();
      expect(screen.getByTestId('step4-no-way-back').textContent).toBe(
        'This page cannot delete what this run creates. The checkpoint taken first is the way back ' +
          'to before it; once it has ended, its result also gives the command line that deletes ' +
          'only what it created.',
      );
    });
  });
});
