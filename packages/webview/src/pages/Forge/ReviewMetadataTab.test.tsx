import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type { ForgeConfig, ForgeGraph } from '@sandforge/shared';
import { buildSyntheticForgeGraph } from '@sandforge/shared';
import i18n from '../../i18n';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import { keyboardWentOnTo, pressFromTheKeyboard } from '../../test/keyboardFocus';
import { ReviewMetadataTab } from './ReviewMetadataTab';
import type { MetadataDiffEntry } from '../../stores/useForgeStore';

/* ---- Mocks ---- */

let mockDiffs: MetadataDiffEntry[] = [];
let mockConfig: ForgeConfig | null = null;
let mockGraph: ForgeGraph | null = null;
const mockUpdateConfig = vi.fn();
const mockSetNodesIncluded = vi.fn();

vi.mock('../../stores/useForgeStore', () => {
  const store = Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) =>
      selector({
        get metadataDiffs() {
          return mockDiffs;
        },
        get config() {
          return mockConfig;
        },
        get graph() {
          return mockGraph;
        },
        updateConfig: mockUpdateConfig,
        setNodesIncluded: mockSetNodesIncluded,
      }),
    {
      getState: () => ({
        metadataDiffs: mockDiffs,
      }),
    },
  );
  return { useForgeStore: store };
});

/* ---- Tests ---- */

describe('ReviewMetadataTab', () => {
  it('should render with data-testid', () => {
    mockDiffs = [];
    render(<ReviewMetadataTab />);
    expect(screen.getByTestId('review-metadata-tab')).toBeDefined();
  });

  it('should show "no diffs" message when diffs list is empty', () => {
    mockDiffs = [];
    render(<ReviewMetadataTab />);
    expect(screen.getByTestId('no-diffs')).toBeDefined();
  });

  it('says in the interface language that Execute skips an object the target user may not create', () => {
    // Each field read "createable in source but not in target", in English.
    mockDiffs = [
      {
        objectApiName: 'Case',
        fieldApiName: '',
        issue: 'object_not_createable',
        severity: 'error',
        details: 'Case is in the target org, but the user the clone writes as may not create it',
      },
    ];
    render(<ReviewMetadataTab />);

    expect(screen.getByTestId('diff-0').textContent).toContain(
      'Case is in the target org, but the user the clone writes as may not create its records ' +
        'there: Execute skips it, after the objects written before it. Leave it out in Gaps, or ' +
        'give that user Create on it.',
    );
  });

  it('says of an object no user can create that none can, and never to give the user Create on it', () => {
    // The tab said of a report, which a scratch org's administrator holding
    // Modify All Data may not create either, to give that user Create on it.
    mockDiffs = [
      {
        objectApiName: 'Report',
        fieldApiName: '',
        issue: 'object_not_createable',
        severity: 'info',
        details: 'Report is in the target org, but no user can create its records there',
        notCreatableBy: 'setup',
      },
      {
        objectApiName: 'Invoice',
        fieldApiName: '',
        issue: 'object_not_createable',
        severity: 'error',
        details: 'Invoice is in the target org',
        notCreatableBy: 'feature',
      },
      {
        objectApiName: 'OpportunityLineItem',
        fieldApiName: '',
        issue: 'object_not_createable',
        severity: 'error',
        details: 'OpportunityLineItem is in the target org',
        notCreatableBy: 'parent',
      },
    ];
    render(<ReviewMetadataTab />);

    expect(screen.getByTestId('diff-0').textContent).toContain(
      'Report is in the target org, but no user can create its records there, not even one with ' +
        'Modify All Data: Execute skips it, and no grant would open it.',
    );
    expect(screen.getByTestId('diff-0-severity').textContent).toBe('Info');
    expect(screen.getByTestId('diff-1').textContent).toContain(
      'a feature or licence the target has not turned on keeps it closed',
    );
    expect(screen.getByTestId('diff-2').textContent).toContain(
      'no permission set gives Create on it: Edit on the records it hangs from may open it',
    );
    for (const at of [0, 1, 2]) {
      expect(screen.getByTestId(`diff-${at}`).textContent).not.toContain('give that user Create');
    }
  });

  it('should render diff entries with severity badges when diffs exist', () => {
    mockDiffs = [
      {
        objectApiName: 'Account',
        fieldApiName: 'CustomField__c',
        issue: 'missing',
        severity: 'error',
        details: 'Field does not exist in target org',
      },
      {
        objectApiName: 'Contact',
        fieldApiName: 'Phone',
        issue: 'type_mismatch',
        severity: 'warning',
        details: 'Field type differs: Text vs Number',
      },
      {
        objectApiName: 'Lead',
        fieldApiName: 'Status',
        issue: 'permission_denied',
        severity: 'info',
        details: 'Field is not createable in target',
      },
    ];
    render(<ReviewMetadataTab />);
    expect(screen.queryByTestId('no-diffs')).toBeNull();
    expect(screen.getByTestId('diff-0')).toBeDefined();
    expect(screen.getByTestId('diff-1')).toBeDefined();
    expect(screen.getByTestId('diff-2')).toBeDefined();
  });

  it('should display object and field names in diff entries', () => {
    mockDiffs = [
      {
        objectApiName: 'Account',
        fieldApiName: 'CustomField__c',
        issue: 'missing',
        severity: 'error',
        details: 'Field does not exist in target org',
      },
    ];
    render(<ReviewMetadataTab />);
    const diff0 = screen.getByTestId('diff-0');
    expect(diff0.textContent).toContain('Account.CustomField__c');
  });

  // An object the target lacks has no field to name: it read "Invoice__c.".
  it('names an object the target lacks by itself, with no field after it', () => {
    mockDiffs = [
      {
        objectApiName: 'Invoice__c',
        fieldApiName: '',
        issue: 'object_missing',
        severity: 'error',
        details: 'Invoice__c does not exist in the target org',
      },
    ];
    render(<ReviewMetadataTab />);
    const title = screen.getByTestId('diff-0').querySelector('span');
    expect(title?.textContent).toBe('Invoice__c');
  });

  it("says each difference's severity in the page's language, not as the code's English", async () => {
    const severities: Array<MetadataDiffEntry['severity']> = ['info', 'warning', 'error'];
    mockDiffs = severities.map((severity, i) => ({
      objectApiName: 'Account',
      fieldApiName: `Field${i}__c`,
      issue: 'missing',
      severity,
      details: 'Missing field',
    }));
    const { unmount } = render(<ReviewMetadataTab />);
    expect(severities.map((_, i) => screen.getByTestId(`diff-${i}-severity`).textContent)).toEqual([
      'Info',
      'Warning',
      'Error',
    ]);
    unmount();

    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    i18n.addResourceBundle('ja', 'translation', ja, true, true);
    try {
      await act(async () => {
        await i18n.changeLanguage('fr');
      });
      const french = render(<ReviewMetadataTab />);
      expect(
        severities.map((_, i) => screen.getByTestId(`diff-${i}-severity`).textContent),
      ).toEqual(['Info', 'Avertissement', 'Erreur']);
      french.unmount();

      await act(async () => {
        await i18n.changeLanguage('ja');
      });
      render(<ReviewMetadataTab />);
      expect(
        severities.map((_, i) => screen.getByTestId(`diff-${i}-severity`).textContent),
      ).toEqual(['情報', '警告', 'エラー']);
    } finally {
      await act(async () => {
        await i18n.changeLanguage('en');
      });
    }
  });

  it('should display diff count in summary text', () => {
    mockDiffs = [
      {
        objectApiName: 'Account',
        fieldApiName: 'A',
        issue: 'missing',
        severity: 'error',
        details: 'x',
      },
      {
        objectApiName: 'Contact',
        fieldApiName: 'B',
        issue: 'type_mismatch',
        severity: 'warning',
        details: 'y',
      },
    ];
    render(<ReviewMetadataTab />);
    const tab = screen.getByTestId('review-metadata-tab');
    expect(tab.textContent).toContain('2');
  });

  describe('what each difference asks, and what the page does about it', () => {
    const CONFIG: ForgeConfig = {
      inputMode: 'record',
      recordId: '001000000000001AAA',
      depth: 'direct',
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
    };

    beforeEach(() => {
      mockConfig = { ...CONFIG };
      mockGraph = buildSyntheticForgeGraph(['Account', 'Invoice__c']);
      mockUpdateConfig.mockClear();
      mockSetNodesIncluded.mockClear();
    });

    it("says each code in the page's words, with the types of both orgs and the org that would not describe", () => {
      // Each said what Execute does in the extension's English.
      mockDiffs = [
        {
          objectApiName: 'Contact',
          fieldApiName: 'Score__c',
          issue: 'type_mismatch',
          severity: 'warning',
          details: 'English of the host',
          sourceType: 'double',
          targetType: 'string',
        },
        {
          objectApiName: 'Case',
          fieldApiName: '',
          issue: 'unreadable',
          severity: 'warning',
          details: 'English of the host',
          unreadIn: 'target',
          orgError: 'REQUEST_LIMIT_EXCEEDED',
        },
      ];
      render(<ReviewMetadataTab />);

      const type = screen.getByTestId('diff-0').textContent ?? '';
      expect(type).toContain('double');
      expect(type).toContain('string');
      expect(type).not.toContain('English of the host');
      const unread = screen.getByTestId('diff-1').textContent ?? '';
      expect(unread).toContain('target org');
      expect(unread).toContain('REQUEST_LIMIT_EXCEEDED');
      expect(unread).not.toContain('English of the host');
    });

    it("leaves a field out of its object's rows, and keeps it again", () => {
      mockDiffs = [
        {
          objectApiName: 'Account',
          fieldApiName: 'Region__c',
          issue: 'missing',
          severity: 'error',
          details: 'x',
        },
      ];
      const { unmount } = render(<ReviewMetadataTab />);
      fireEvent.click(screen.getByTestId('diff-0-leave-field'));

      const change = mockUpdateConfig.mock.calls[0]?.[0] as (c: ForgeConfig) => ForgeConfig;
      expect(change(CONFIG).fieldExclusions).toEqual({ Account: ['Region__c'] });
      unmount();

      mockConfig = { ...CONFIG, fieldExclusions: { Account: ['Region__c'] } };
      render(<ReviewMetadataTab />);
      expect(screen.getByTestId('diff-0-left-out')).toBeDefined();
      fireEvent.click(screen.getByTestId('diff-0-leave-field'));
      const back = mockUpdateConfig.mock.calls[1]?.[0] as (c: ForgeConfig) => ForgeConfig;
      expect(back(mockConfig).fieldExclusions).toBeUndefined();
    });

    it('leaves out of the clone an object the target lacks', () => {
      mockDiffs = [
        {
          objectApiName: 'Invoice__c',
          fieldApiName: '',
          issue: 'object_missing',
          severity: 'error',
          details: 'x',
        },
      ];
      render(<ReviewMetadataTab />);

      expect(screen.getByTestId('diff-0').textContent).toContain('Deploy from Diff');
      fireEvent.click(screen.getByTestId('diff-0-leave-object'));
      expect(mockSetNodesIncluded).toHaveBeenCalledWith(['Invoice__c'], false);
    });

    it('compares again an object an org would not describe', () => {
      const again = vi.fn();
      mockDiffs = [
        {
          objectApiName: 'Case',
          fieldApiName: '',
          issue: 'unreadable',
          severity: 'warning',
          details: 'x',
          unreadIn: 'source',
          orgError: 'timeout',
        },
      ];
      render(<ReviewMetadataTab onCompareAgain={again} />);

      fireEvent.click(screen.getByTestId('diff-0-compare-again'));
      expect(again).toHaveBeenCalledTimes(1);
    });

    describe('hands the keyboard of Compare again', () => {
      const unreadable: MetadataDiffEntry = {
        objectApiName: 'Case',
        fieldApiName: '',
        issue: 'unreadable',
        severity: 'warning',
        details: 'x',
        unreadIn: 'source',
        orgError: 'timeout',
      };

      it.each<[string, MetadataDiffEntry[], string | null, string]>([
        ['that no difference is left', [], null, 'no-diffs'],
        ['why it failed', [], 'the org did not answer', 'metadata-error'],
        ['the object to compare again', [unreadable], null, 'diff-0-compare-again'],
      ])('to the line that says it compares, then to %s', async (_what, left, error, there) => {
        mockDiffs = [unreadable];
        const { rerender } = render(<ReviewMetadataTab onCompareAgain={vi.fn()} />);
        pressFromTheKeyboard(screen.getByTestId('diff-0-compare-again'));
        rerender(<ReviewMetadataTab onCompareAgain={vi.fn()} pending />);
        expect(await keyboardWentOnTo()).toBe('metadata-loading');

        mockDiffs = left;
        rerender(<ReviewMetadataTab onCompareAgain={vi.fn()} error={error} />);
        expect(await keyboardWentOnTo()).toBe(there);
      });
    });

    it("copies for the target's admin the grants the differences ask", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('navigator', { clipboard: { writeText } });
      mockDiffs = [
        {
          objectApiName: 'Lead',
          fieldApiName: 'Status',
          issue: 'permission_denied',
          severity: 'warning',
          details: 'x',
        },
        {
          objectApiName: 'Case',
          fieldApiName: '',
          issue: 'object_not_createable',
          severity: 'error',
          details: 'x',
        },
        {
          objectApiName: 'Report',
          fieldApiName: '',
          issue: 'object_not_createable',
          severity: 'info',
          details: 'x',
          notCreatableBy: 'setup',
        },
      ];
      try {
        render(<ReviewMetadataTab />);
        await act(async () => {
          fireEvent.click(screen.getByTestId('metadata-admin-copy'));
        });

        const copied = String(writeText.mock.calls[0]?.[0]);
        expect(copied).toContain('Edit on Status of Lead');
        expect(copied).toContain('Create on Case');
        // No user creates a report: no grant to ask.
        expect(copied).not.toContain('Report');
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe('a field the target’s describe leaves out, by what its FieldDefinition told', () => {
    const CONFIG: ForgeConfig = {
      inputMode: 'record',
      recordId: '001000000000001AAA',
      depth: 'direct',
      sourceOrgId: 'org-src',
      targetOrgId: 'org-tgt',
      anonymizePII: false,
      skipEmpty: false,
      batchSize: 'auto',
    };

    /** A difference of a field of Account. */
    const entry = (
      fieldApiName: string,
      issue: MetadataDiffEntry['issue'],
      extra: Partial<MetadataDiffEntry> = {},
    ): MetadataDiffEntry => ({
      objectApiName: 'Account',
      fieldApiName,
      issue,
      severity: issue === 'missing' ? 'error' : 'warning',
      details: 'English of the host',
      ...extra,
    });

    beforeEach(() => {
      mockConfig = { ...CONFIG };
      mockGraph = buildSyntheticForgeGraph(['Account']);
      mockUpdateConfig.mockClear();
    });

    // Metadata pushed to a scratch org without the permission set that grants
    // it: the tab said "Deploy it to the target" of a field already there.
    it('asks Edit on a field hidden by field-level security, never a deploy, and copies the grant for the admin', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal('navigator', { clipboard: { writeText } });
      mockDiffs = [entry('Region__c', 'hidden')];
      try {
        render(<ReviewMetadataTab />);

        const said = screen.getByTestId('diff-0').textContent ?? '';
        expect(said).toContain(
          'Region__c is in the target, but field-level security hides it from the user the ' +
            'clone writes as: Execute writes the rows without it. Have that user given Edit on ' +
            'it in the target, or leave it out.',
        );
        expect(said).not.toMatch(/deploy/i);
        expect(screen.getByTestId('diff-0-leave-field')).toBeDefined();
        await act(async () => {
          fireEvent.click(screen.getByTestId('metadata-admin-copy'));
        });
        expect(String(writeText.mock.calls[0]?.[0])).toContain('Edit on Region__c of Account');
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('asks a deploy of a custom field the target lacks, and the feature of a standard one', () => {
      mockDiffs = [entry('Legacy__c', 'missing'), entry('CurrencyIsoCode', 'missing')];
      render(<ReviewMetadataTab />);

      expect(screen.getByTestId('diff-0').textContent).toContain('Deploy it to the target');
      const standard = screen.getByTestId('diff-1').textContent ?? '';
      expect(standard).toContain(
        'CurrencyIsoCode is in the source and not in the target, which has no such field: the ' +
          'feature that gives it is off there',
      );
      expect(standard).not.toMatch(/deploy/i);
    });

    it('says a field FieldDefinition could not tell of hidden or missing, with the org’s words, and offers to leave it out', () => {
      mockDiffs = [
        entry('Tier__c', 'unclassified', { orgError: 'INSUFFICIENT_ACCESS: FieldDefinition' }),
        entry('Kind__c', 'unclassified'),
      ];
      render(<ReviewMetadataTab />);

      const refused = screen.getByTestId('diff-0').textContent ?? '';
      expect(refused).toContain('hidden there by field-level security or missing');
      expect(refused).toContain('(INSUFFICIENT_ACCESS: FieldDefinition)');
      expect(refused).not.toContain('English of the host');
      expect(screen.getByTestId('diff-1').textContent).not.toContain('()');
      expect(screen.getByTestId('diff-1-leave-field')).toBeDefined();
    });

    it('says a reason of SandForge in the page’s language, in each of the six, the org’s own words kept', async () => {
      // "not read within 40 s" went into the French sentence as it was.
      const late = entry('Tier__c', 'unclassified', {
        orgError: 'not read within 40 s',
        orgErrorCode: 'NOT_READ_WITHIN',
        orgErrorLimit: 40,
      });
      const refusedByTheOrg = entry('Kind__c', 'unclassified', {
        orgError: 'INSUFFICIENT_ACCESS: FieldDefinition',
      });
      mockDiffs = [late, refusedByTheOrg];
      const locales = { en, fr, de, es, 'pt-BR': ptBR, ja };
      try {
        for (const [lng, catalogue] of Object.entries(locales)) {
          await act(async () => {
            i18n.addResourceBundle(lng, 'translation', catalogue, true, true);
            await i18n.changeLanguage(lng);
          });
          const words = catalogue.forgeRun.review.metadata;
          const { unmount } = render(<ReviewMetadataTab />);
          const said = screen.getByTestId('diff-0').textContent ?? '';
          expect(said, lng).toContain(
            words.unclassifiedBecause
              .replace('{{field}}', 'Tier__c')
              .replace('{{error}}', words.notReadWithin.replace('{{limit}}', '40')),
          );
          if (lng !== 'en') expect(said, lng).not.toContain('not read within 40 s');
          expect(screen.getByTestId('diff-1').textContent, lng).toContain(
            words.unclassifiedBecause
              .replace('{{field}}', 'Kind__c')
              .replace('{{error}}', 'INSUFFICIENT_ACCESS: FieldDefinition'),
          );
          unmount();
        }
      } finally {
        await act(async () => {
          await i18n.changeLanguage('en');
        });
      }
    });

    it('says the stop, the bound of requests and an answer of several pages by their codes', async () => {
      mockDiffs = [
        entry('A__c', 'unclassified', {
          orgError: 'not read: the comparison was stopped',
          orgErrorCode: 'STOPPED',
        }),
        entry('B__c', 'unclassified', {
          orgError: 'not read: past the 40 requests a comparison sends FieldDefinition',
          orgErrorCode: 'PAST_THE_MOST',
          orgErrorLimit: 40,
        }),
        entry('C__c', 'unclassified', {
          orgError: 'FieldDefinition answered more than one page',
          orgErrorCode: 'MORE_PAGES',
        }),
        // Of the same object, in another statement: each says its own reason.
        entry('D__c', 'unclassified', {
          orgError: 'not read within 40 s',
          orgErrorCode: 'NOT_READ_WITHIN',
          orgErrorLimit: 40,
        }),
      ];
      try {
        await act(async () => {
          i18n.addResourceBundle('fr', 'translation', fr, true, true);
          await i18n.changeLanguage('fr');
        });
        render(<ReviewMetadataTab />);
        const words = fr.forgeRun.review.metadata;
        expect(screen.getByTestId('diff-0').textContent).toContain(`(${words.notReadStopped})`);
        expect(screen.getByTestId('diff-1').textContent).toContain(
          `(${words.notReadPastTheMost.replace('{{limit}}', '40')})`,
        );
        expect(screen.getByTestId('diff-2').textContent).toContain(`(${words.morePages})`);
        expect(screen.getByTestId('diff-3').textContent).toContain(
          `(${words.notReadWithin.replace('{{limit}}', '40')})`,
        );
      } finally {
        await act(async () => {
          await i18n.changeLanguage('en');
        });
      }
    });

    /*
     * Rows that name no field and a statement left unanswered went into the
     * page's sentence in English, "FieldDefinition gave no answer to its
     * statement" inside the French, German or Japanese around it.
     */
    it('says an answer whose rows name no field, and a statement left unanswered, by their codes, in each of the six', async () => {
      mockDiffs = [
        entry('A__c', 'unclassified', {
          orgError: 'FieldDefinition answered rows with no field name',
          orgErrorCode: 'UNNAMED_ROWS',
        }),
        entry('B__c', 'unclassified', {
          orgError: 'FieldDefinition gave no answer to its statement',
          orgErrorCode: 'UNANSWERED',
        }),
      ];
      const locales = { en, fr, de, es, 'pt-BR': ptBR, ja };
      try {
        for (const [lng, catalogue] of Object.entries(locales)) {
          await act(async () => {
            i18n.addResourceBundle(lng, 'translation', catalogue, true, true);
            await i18n.changeLanguage(lng);
          });
          const words = catalogue.forgeRun.review.metadata;
          const { unmount } = render(<ReviewMetadataTab />);
          const rows = screen.getByTestId('diff-0').textContent ?? '';
          const unanswered = screen.getByTestId('diff-1').textContent ?? '';
          expect(rows, lng).toContain(
            words.unclassifiedBecause
              .replace('{{field}}', 'A__c')
              .replace('{{error}}', words.unnamedRows),
          );
          expect(unanswered, lng).toContain(
            words.unclassifiedBecause
              .replace('{{field}}', 'B__c')
              .replace('{{error}}', words.unanswered),
          );
          if (lng !== 'en') {
            expect(rows, lng).not.toContain('answered rows with no field name');
            expect(unanswered, lng).not.toContain('gave no answer to its statement');
          }
          unmount();
        }
      } finally {
        await act(async () => {
          await i18n.changeLanguage('en');
        });
      }
    });

    it('says them in French and in Japanese', async () => {
      mockDiffs = [
        entry('Region__c', 'hidden'),
        entry('CurrencyIsoCode', 'missing'),
        entry('Tier__c', 'unclassified'),
      ];
      try {
        await act(async () => {
          i18n.addResourceBundle('fr', 'translation', fr, true, true);
          await i18n.changeLanguage('fr');
        });
        const { unmount } = render(<ReviewMetadataTab />);
        expect(screen.getByTestId('diff-0').textContent).toContain(
          fr.forgeRun.review.metadata.hidden.replace('{{field}}', 'Region__c'),
        );
        expect(screen.getByTestId('diff-1').textContent).toContain(
          fr.forgeRun.review.metadata.missingStandard.replace('{{field}}', 'CurrencyIsoCode'),
        );
        unmount();
        await act(async () => {
          i18n.addResourceBundle('ja', 'translation', ja, true, true);
          await i18n.changeLanguage('ja');
        });
        render(<ReviewMetadataTab />);
        expect(screen.getByTestId('diff-0').textContent).toContain('項目レベルセキュリティ');
        expect(screen.getByTestId('diff-2').textContent).toContain(
          ja.forgeRun.review.metadata.unclassified.replace('{{field}}', 'Tier__c'),
        );
      } finally {
        await act(async () => {
          await i18n.changeLanguage('en');
        });
      }
    });
  });

  describe('what the comparison sent beside the describes', () => {
    const SENT = { source: 1, target: 20 };
    const HIDDEN: MetadataDiffEntry = {
      objectApiName: 'Account',
      fieldApiName: 'Region__c',
      issue: 'hidden',
      severity: 'warning',
      details: 'x',
    };

    // Review read the target's FieldDefinition, up to one request an object,
    // and the source's View All Data at each comparison, and the Metadata row
    // said none of it, where Gaps and Automation each say their requests.
    it('says what it sent each org, with differences and without', () => {
      mockDiffs = [HIDDEN];
      const { unmount } = render(<ReviewMetadataTab requests={SENT} />);
      expect(screen.getByTestId('metadata-requests').textContent).toBe(
        'Sent 21 requests beside the describes: 20 to the target org, for the fields its describe leaves out (FieldDefinition) and who may create an object the user the clone writes as may not (EntityDefinition), and 1 to the source org, for View All Data.',
      );
      unmount();

      mockDiffs = [];
      render(<ReviewMetadataTab requests={{ source: 1, target: 0 }} />);
      expect(screen.getByTestId('no-diffs')).toBeDefined();
      expect(screen.getByTestId('metadata-requests').textContent).toBe(
        'Sent 1 request beside the describes: 0 to the target org, for the fields its describe leaves out (FieldDefinition) and who may create an object the user the clone writes as may not (EntityDefinition), and 1 to the source org, for View All Data.',
      );
    });

    it('says under the error of a comparison that failed or ran out of time what it had sent', () => {
      // Up to forty composites and a query had gone to the orgs, and the
      // error said none of it.
      mockDiffs = [HIDDEN];
      const failed = render(<ReviewMetadataTab error="Request timed out" requests={SENT} />);
      expect(screen.getByTestId('metadata-error').textContent).toBe('Request timed out');
      expect(screen.getByTestId('metadata-requests').textContent).toBe(
        'Sent 21 requests beside the describes: 20 to the target org, for the fields its describe leaves out (FieldDefinition) and who may create an object the user the clone writes as may not (EntityDefinition), and 1 to the source org, for View All Data.',
      );
      failed.unmount();

      render(<ReviewMetadataTab error="Metadata diff service not configured" />);
      expect(screen.queryByTestId('metadata-requests')).toBeNull();
    });

    it('says nothing of requests while the comparison runs, or of a comparison that sent none', () => {
      mockDiffs = [HIDDEN];
      const pending = render(<ReviewMetadataTab pending requests={SENT} />);
      expect(screen.queryByTestId('metadata-requests')).toBeNull();
      pending.unmount();

      const none = render(<ReviewMetadataTab requests={{ source: 0, target: 0 }} />);
      expect(screen.queryByTestId('metadata-requests')).toBeNull();
      none.unmount();

      render(<ReviewMetadataTab />);
      expect(screen.queryByTestId('metadata-requests')).toBeNull();
    });

    it('says it in the page’s language', async () => {
      mockDiffs = [HIDDEN];
      try {
        await act(async () => {
          i18n.addResourceBundle('fr', 'translation', fr, true, true);
          await i18n.changeLanguage('fr');
        });
        const french = render(<ReviewMetadataTab requests={SENT} />);
        expect(screen.getByTestId('metadata-requests').textContent).toBe(
          "21 requêtes envoyées en plus des descriptions d'objets (describe) : 20 vers l'org cible, pour les champs que sa description de l'objet omet (FieldDefinition) et pour qui peut créer un objet que l'utilisateur avec lequel le clonage écrit ne peut pas créer (EntityDefinition), et 1 vers l'org source, pour « Afficher toutes les données ».",
        );
        french.unmount();
        await act(async () => {
          i18n.addResourceBundle('ja', 'translation', ja, true, true);
          await i18n.changeLanguage('ja');
        });
        render(<ReviewMetadataTab requests={SENT} />);
        expect(screen.getByTestId('metadata-requests').textContent).toBe(
          '記述情報 (describe) の取得とは別に 21 件の要求を送信しました。ターゲット組織に 20 件（記述情報に含まれない項目を調べる FieldDefinition と、クローンが書き込みに使うユーザーが作成できないオブジェクトを作成できるユーザーを調べる EntityDefinition）、ソース組織に 1 件（「すべてのデータの参照」権限の確認）。',
        );
      } finally {
        await act(async () => {
          await i18n.changeLanguage('en');
        });
      }
    });
  });
});
