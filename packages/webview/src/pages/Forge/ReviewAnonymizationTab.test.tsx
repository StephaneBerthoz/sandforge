import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import '../../i18n';
import { ReviewAnonymizationTab } from './ReviewAnonymizationTab';
import type { ForgeAnonymizationCategory, AnonymizationMethod } from '@sandforge/shared';
import { findForgeAnonymizationPreset } from '@sandforge/shared';

/* ---- Mocks ---- */

const mockSetAnonymizationRule = vi.fn();
const mockSetPresetId = vi.fn();
const mockApplyPreset = vi.fn();
const mockDropTemplateChoice = vi.fn();
/** The preset the store holds; a template may have brought it back. */
const mockPreset = vi.hoisted(() => ({ id: '' }));
/** Whether the run anonymizes, as its config says. */
const mockAnonymize = vi.hoisted(() => ({
  on: true,
  everything: false,
  wholeOrg: false,
  owners: undefined as 'same' | 'me' | undefined,
}));
/** The fields the run leaves out of its rows, by object, as its config says. */
const mockLeftOut = vi.hoisted(() => ({
  fields: undefined as Record<string, string[]> | undefined,
}));
const mockSetAnonymizePII = vi.fn();
/** A graph a test puts in place of the default one: one read for the org's classification. */
const mockGraphOverride = vi.hoisted(() => ({ graph: undefined as unknown }));

const defaultRules: Record<ForgeAnonymizationCategory, AnonymizationMethod> = {
  email: 'fake',
  phone: 'mask',
  name: 'fake',
  address: 'fake',
  ssn_id: 'redact',
  financial: 'hash',
  other: 'nullify',
};

const mockGraph = {
  nodes: [
    {
      objectApiName: 'Account',
      recordCount: 100,
      fieldCount: 20,
      status: 'idle',
      progress: 0,
      included: true,
      piiFields: ['Email', 'Phone'],
      anonymizeFields: ['Email', 'Phone'],
      level: 0,
      successCount: 0,
      failureCount: 0,
      errors: [],
      createableFieldCount: 0,
      estimatedSizeMB: 0,
      estimatedApiCalls: 0,
      batchStrategy: 'auto' as const,
    },
    {
      objectApiName: 'Contact',
      recordCount: 200,
      fieldCount: 15,
      status: 'idle',
      progress: 0,
      included: true,
      piiFields: ['FirstName'],
      anonymizeFields: ['FirstName'],
      level: 1,
      successCount: 0,
      failureCount: 0,
      errors: [],
      createableFieldCount: 0,
      estimatedSizeMB: 0,
      estimatedApiCalls: 0,
      batchStrategy: 'auto' as const,
    },
  ],
  edges: [],
  totalRecords: 300,
  estimatedSizeMB: 2,
  estimatedDurationSeconds: 10,
};

vi.mock('../../stores/useForgeStore', () => {
  const store = Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) =>
      selector({
        anonymizationRules: defaultRules,
        setAnonymizationRule: mockSetAnonymizationRule,
        graph: mockGraphOverride.graph ?? mockGraph,
        anonymizationPresetId: mockPreset.id,
        setAnonymizationPresetId: mockSetPresetId,
        applyAnonymizationPreset: mockApplyPreset,
        dropTemplateChoice: mockDropTemplateChoice,
        anonymizeChoicesFrom: null,
        templateSetAside: null,
        fileCopy: { enabled: false, maxFileSizeMB: 10, acceptedAsIs: false },
        config: {
          ...(mockAnonymize.wholeOrg
            ? { inputMode: 'org', depth: 'all' }
            : { inputMode: 'record', recordId: '001000000000001AAA' }),
          anonymizePII: mockAnonymize.on,
          ...(mockAnonymize.everything ? { anonymizationMode: 'everything' } : {}),
          ...(mockAnonymize.owners ? { owners: mockAnonymize.owners } : {}),
          ...(mockLeftOut.fields ? { fieldExclusions: mockLeftOut.fields } : {}),
        },
        setAnonymizePII: mockSetAnonymizePII,
      }),
    {
      getState: () => ({
        anonymizationRules: defaultRules,
        setAnonymizationRule: mockSetAnonymizationRule,
        graph: mockGraph,
      }),
    },
  );
  return { useForgeStore: store };
});

/* ---- Tests ---- */

describe('ReviewAnonymizationTab', () => {
  describe("the org's classification", () => {
    const classifiedGraph = {
      ...mockGraph,
      nodes: [
        {
          ...mockGraph.nodes[1],
          piiFields: ['FirstName', 'Reference__c'],
          anonymizeFields: ['FirstName', 'Reference__c'],
          orgClassified: {
            Reference__c: { complianceGroups: ['GDPR'], classification: 'PII' },
          },
        },
      ],
      classification: {
        requests: 2,
        refused: [{ objectApiName: 'Account', message: 'INSUFFICIENT_ACCESS' }],
      },
    };

    it('names each field the org classifies, "classified by the org", with its groups, the requests and the refusals', () => {
      mockGraphOverride.graph = classifiedGraph;
      try {
        render(<ReviewAnonymizationTab classification={{ pending: false, error: null }} />);

        expect(
          screen.getByTestId('anonymization-classified-Contact.Reference__c').textContent,
        ).toBe('Contact.Reference__c classified by the org: GDPR');
        const said = screen.getByTestId('anonymization-classification').textContent;
        expect(said).toContain('1 field classified by the org in Setup');
        expect(said).toContain('Read in 2 Tooling requests.');
        expect(screen.getByTestId('anonymization-classification-refused').textContent).toBe(
          'Not read for Account: INSUFFICIENT_ACCESS. Their fields stand as discovery found them: one the source org alone classifies as personal is written as the source holds it. Give the user the source is read as the View Setup and Configuration permission to have it anonymized.',
        );
      } finally {
        mockGraphOverride.graph = undefined;
      }
    });

    it('names apart the classified fields the source user cannot see: not read, not copied', () => {
      mockGraphOverride.graph = {
        ...classifiedGraph,
        classification: {
          requests: 1,
          refused: [],
          hidden: [
            {
              objectApiName: 'Contact',
              fieldApiName: 'Secret__c',
              classification: { complianceGroups: ['GDPR'], classification: 'PII' },
            },
          ],
        },
      };
      try {
        render(<ReviewAnonymizationTab classification={{ pending: false, error: null }} />);
        const hidden = screen.getByTestId('anonymization-classification-hidden');
        expect(hidden.textContent).toContain(
          'Classified by the org, hidden from you: not read, not copied: Contact.Secret__c (GDPR).',
        );
        expect(hidden.textContent).toContain('Read access');
      } finally {
        mockGraphOverride.graph = undefined;
      }
    });

    it('names apart the classified checkboxes, opt-outs and times the run copies as they are, and why, but for one it leaves out', () => {
      const copied = [
        ['Flag_3__c', 'checkbox'],
        ['Is_Insured__c', 'checkbox'],
        ['Newsletter_Opt_Out__c', 'optOut'],
        ['Rounds_At__c', 'time'],
      ].map(([fieldApiName, kind]) => ({
        objectApiName: 'Contact',
        fieldApiName,
        classification: { complianceGroups: ['GDPR'], classification: 'PII' },
        kind,
      }));
      mockGraphOverride.graph = {
        ...classifiedGraph,
        classification: { requests: 1, refused: [], copied },
      };
      mockLeftOut.fields = { Contact: ['Is_Insured__c'] };
      try {
        const { rerender } = render(
          <ReviewAnonymizationTab classification={{ pending: false, error: null }} />,
        );
        const wayOut = "to keep one out of the copy, leave the field out of its object's rows.";
        expect(screen.getByTestId('anonymization-classification-copied-checkbox').textContent).toBe(
          'Checkboxes classified by the org, copied as the source holds them: ' +
            `Contact.Flag_3__c (GDPR). Anonymize everything unticks them; ${wayOut}`,
        );
        expect(screen.getByTestId('anonymization-classification-copied-opt-out').textContent).toBe(
          'Checkboxes that say what a person chose (an opt-out, a refusal or a consent), copied as the source holds them: ' +
            'Contact.Newsletter_Opt_Out__c (GDPR). Unticked, the copy would say they chose otherwise; ' +
            wayOut,
        );
        expect(screen.getByTestId('anonymization-classification-copied').textContent).toBe(
          'Classified by the org, copied as the source holds them: Contact.Rounds_At__c (GDPR). ' +
            `No method replaces a time: ${wayOut}`,
        );

        mockLeftOut.fields = { Contact: copied.map((c) => c.fieldApiName) };
        rerender(<ReviewAnonymizationTab classification={{ pending: false, error: null }} />);
        expect(screen.queryAllByTestId(/^anonymization-classification-copied/)).toHaveLength(0);
      } finally {
        mockGraphOverride.graph = undefined;
        mockLeftOut.fields = undefined;
      }
    });

    it('says the read is under way, then why it could not be made', () => {
      const { rerender } = render(
        <ReviewAnonymizationTab classification={{ pending: true, error: null }} />,
      );
      expect(screen.getByTestId('anonymization-classification-reading')).toBeTruthy();

      rerender(<ReviewAnonymizationTab classification={{ pending: false, error: 'TIMEOUT' }} />);
      expect(screen.getByTestId('anonymization-classification-error').textContent).toContain(
        'TIMEOUT',
      );
    });

    it('says nothing of a classification never read', () => {
      render(<ReviewAnonymizationTab classification={{ pending: false, error: null }} />);
      expect(screen.queryByTestId('anonymization-classification')).toBeNull();
    });
  });

  it('opens on the switch, and says of a run that does not anonymize that its fields go as read', () => {
    mockAnonymize.on = false;
    try {
      render(<ReviewAnonymizationTab />);

      const toggle = screen.getByTestId('anonymization-switch');
      expect(toggle).toHaveProperty('checked', false);
      expect(screen.getByTestId('anonymization-off').textContent).toBe(
        'Off: the run writes these fields as the source holds them. Email addresses and phone numbers are neutralized all the same, unless the form keeps them.',
      );
      expect(screen.queryByTestId('anonymization-preset-select')).toBeNull();
      fireEvent.click(toggle);
      expect(mockSetAnonymizePII).toHaveBeenCalledWith(true);
    } finally {
      mockAnonymize.on = true;
    }
  });

  it('says, of a run that anonymizes everything, what it anonymizes besides the fields named personal', () => {
    expect(render(<ReviewAnonymizationTab />).queryByTestId('anonymization-everything')).toBeNull();
    cleanup();
    mockAnonymize.everything = true;
    try {
      render(<ReviewAnonymizationTab />);
      const said = screen.getByTestId('anonymization-everything').textContent;
      expect(said).toContain(
        'account and company names, an assistant’s name, websites, the rest of most addresses, a ' +
          'person’s number in a Number field such as Mobile__c, a birthdate under a name such as Born_On__c and texts',
      );
      expect(said).toContain(
        'The first or last name alone of someone the record is not about (but for a last name ' +
          'after a title such as Mrs), the name of someone the clone does not copy and none of ' +
          'its records points at, a postal ' +
          'address and any field SandForge does not recognize stay',
      );
    } finally {
      mockAnonymize.everything = false;
    }
  });

  it('says of a clone of whole tables that the names of records it does not copy are replaced too', () => {
    // It said the name of someone the clone does not copy stays, and the run
    // read those names in the source and replaced them.
    mockAnonymize.everything = true;
    mockAnonymize.wholeOrg = true;
    try {
      render(<ReviewAnonymizationTab />);
      const said = screen.getByTestId('anonymization-everything').textContent;
      expect(said).toContain(
        'the full names of the people the clone reads in the source, those of records it does ' +
          'not copy included, and the company',
      );
      expect(said).toContain('a name the clone does not read, a postal address');
      expect(said).not.toContain('someone the clone does not copy');
    } finally {
      mockAnonymize.everything = false;
      mockAnonymize.wholeOrg = false;
    }
  });

  it.each([
    ['of whole tables, by default', { wholeOrg: true, owners: undefined }, true],
    ['of whole tables, given to the user it writes as', { wholeOrg: true, owners: 'me' }, false],
    ['of a record, by default', { wholeOrg: false, owners: undefined }, false],
    ['of a record that keeps its owners', { wholeOrg: false, owners: 'same' }, true],
  ] as const)(
    'says whether the names of the users stay in the texts of a clone %s',
    (_what, { wholeOrg, owners }, stay) => {
      Object.assign(mockAnonymize, { everything: true, wholeOrg, owners });
      try {
        render(<ReviewAnonymizationTab />);
        const said = screen.queryByTestId('anonymization-owners-kept');
        if (!stay) {
          expect(said).toBeNull();
          return;
        }
        expect(said?.textContent).toBe(
          'The names of the users the records point at stay in the texts: the run keeps the same ' +
            'owners. To have them replaced too, choose “Give the records to the user the run ' +
            'writes as” for the owners.',
        );
      } finally {
        Object.assign(mockAnonymize, { everything: false, wholeOrg: false, owners: undefined });
      }
    },
  );

  it('says nothing of the users to a run that does not anonymize everything', () => {
    Object.assign(mockAnonymize, { owners: 'same' });
    try {
      render(<ReviewAnonymizationTab />);
      expect(screen.queryByTestId('anonymization-owners-kept')).toBeNull();
    } finally {
      Object.assign(mockAnonymize, { owners: undefined });
    }
  });

  it('shows the methods of a run that anonymizes, and turns it off from the switch', () => {
    render(<ReviewAnonymizationTab />);

    expect(screen.queryByTestId('anonymization-off')).toBeNull();
    expect(screen.getByTestId('anonymization-preset-select')).toBeDefined();
    fireEvent.click(screen.getByTestId('anonymization-switch'));
    expect(mockSetAnonymizePII).toHaveBeenCalledWith(false);
  });

  it('names no count where discovery found no personal field', () => {
    mockGraphOverride.graph = {
      ...mockGraph,
      nodes: mockGraph.nodes.map((node) => ({ ...node, piiFields: [], anonymizeFields: [] })),
    };
    try {
      render(<ReviewAnonymizationTab />);
      expect(screen.getByTestId('anonymization-switch').parentElement?.textContent).toBe(
        'Anonymize the personal fields of these objects',
      );
    } finally {
      mockGraphOverride.graph = undefined;
    }
  });

  it('shows the preset the store holds, which a template may have brought back', () => {
    mockPreset.id = 'preset:gdpr-default';
    render(<ReviewAnonymizationTab />);

    const select = screen.getByTestId('anonymization-preset-select') as HTMLSelectElement;
    expect(select.value).toBe('preset:gdpr-default');
    expect(screen.getByTestId('anonymization-preset-description').textContent).toBe(
      findForgeAnonymizationPreset('preset:gdpr-default')?.description,
    );
    mockPreset.id = '';
  });

  it("keeps the preset picked in the store, so the run's results can save it", () => {
    render(<ReviewAnonymizationTab />);

    fireEvent.change(screen.getByTestId('anonymization-preset-select'), {
      target: { value: 'preset:gdpr-default' },
    });

    expect(mockSetPresetId).toHaveBeenCalledWith('preset:gdpr-default');
    expect(mockApplyPreset).toHaveBeenCalledWith(
      findForgeAnonymizationPreset('preset:gdpr-default')?.rules,
    );
  });

  it('should render with data-testid', () => {
    render(<ReviewAnonymizationTab />);
    expect(screen.getByTestId('review-anonymization-tab')).toBeDefined();
  });

  it('should render 7 category rows', () => {
    render(<ReviewAnonymizationTab />);
    const categories = ['email', 'phone', 'name', 'address', 'ssn_id', 'financial', 'other'];
    for (const cat of categories) {
      expect(screen.getByTestId(`anon-row-${cat}`)).toBeDefined();
    }
  });

  it('should render a select dropdown for each category', () => {
    render(<ReviewAnonymizationTab />);
    expect(screen.getByTestId('anon-select-email')).toBeDefined();
    expect(screen.getByTestId('anon-select-phone')).toBeDefined();
    expect(screen.getByTestId('anon-select-name')).toBeDefined();
  });

  it('should show default values matching store rules', () => {
    render(<ReviewAnonymizationTab />);
    const emailSelect = screen.getByTestId('anon-select-email') as HTMLSelectElement;
    expect(emailSelect.value).toBe('fake');
    const phoneSelect = screen.getByTestId('anon-select-phone') as HTMLSelectElement;
    expect(phoneSelect.value).toBe('mask');
    const ssnSelect = screen.getByTestId('anon-select-ssn_id') as HTMLSelectElement;
    expect(ssnSelect.value).toBe('redact');
  });

  it('should call setAnonymizationRule when dropdown changes', () => {
    render(<ReviewAnonymizationTab />);
    const emailSelect = screen.getByTestId('anon-select-email');
    fireEvent.change(emailSelect, { target: { value: 'hash' } });
    expect(mockSetAnonymizationRule).toHaveBeenCalledWith('email', 'hash');
  });

  it('names each method select after the category of its row', () => {
    // Seven identical selects in a table, each named only by the cell to its
    // left, which a screen reader does not read as a label.
    render(<ReviewAnonymizationTab />);
    expect(screen.getByTestId('anon-select-email').getAttribute('aria-label')).toContain('Email');
  });

  it('should display PII field count from graph', () => {
    render(<ReviewAnonymizationTab />);
    const tab = screen.getByTestId('review-anonymization-tab');
    // 2 PII fields from Account + 1 from Contact = 3
    expect(tab.textContent).toContain('3');
  });
});
