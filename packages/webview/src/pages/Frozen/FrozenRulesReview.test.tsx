import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import type {
  FrozenRulesApproveResult,
  FrozenRulesDraftResult,
  FrozenRulesFileInfo,
  SalesforceOrg,
} from '@sandforge/shared';
import i18n from '../../i18n';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import type { BridgeMutationState } from '../../hooks/useBridgeMutation';
import { useOrgStore } from '../../stores/useOrgStore';
import { atTheClock } from '../../test/atTheClock';
import { FrozenRulesReview } from './FrozenRulesReview';

/** What each mutation answers, by its request, set by each test; `mutate` records what it is sent. */
const mutations = vi.hoisted(() => ({
  mutate: vi.fn(),
  state: {} as Record<
    string,
    Partial<Pick<BridgeMutationState<unknown>, 'data' | 'loading' | 'error' | 'requestId'>>
  >,
}));

vi.mock('../../hooks/useBridgeMutation', () => ({
  useBridgeMutation: (requestType: string) => ({
    data: null,
    loading: false,
    error: null,
    requestId: null,
    ...mutations.state[requestType],
    mutate: (payload?: Record<string, unknown>) => mutations.mutate(requestType, payload),
    errorCode: null,
    reset: vi.fn(),
  }),
}));

/** A rules file a draft wrote: two keeps proposed on Opportunity, one approved, one ruled. */
const drafted: FrozenRulesFileInfo = {
  path: '/sas/rules.json',
  found: true,
  rulesVersion: '1.0.0',
  ruleCount: 4,
  pendingKeep: 2,
  review: [
    {
      objectApiName: 'Contact',
      rules: [{ field: 'Email', generator: 'email', status: 'ruled', basis: 'detector' }],
    },
    {
      objectApiName: 'Opportunity',
      rules: [
        { field: 'Amount', generator: 'clear', status: 'proposed', basis: 'value' },
        { field: 'CloseDate', generator: 'clear', status: 'proposed', basis: 'value' },
        {
          field: 'Probability',
          generator: 'keep',
          status: 'approved',
          basis: 'value',
          approvedBy: 'reviewer',
          approvedAt: '2026-12-03T10:00:00.000Z',
        },
      ],
    },
  ],
};

function renderReview(
  props: Partial<React.ComponentProps<typeof FrozenRulesReview>> = {},
): ReturnType<typeof render> {
  return render(
    <FrozenRulesReview
      rules={drafted}
      sourceOrgId="org-1"
      selected
      heldBy={undefined}
      onChanged={vi.fn()}
      {...props}
    />,
  );
}

describe('FrozenRulesReview', () => {
  beforeEach(async () => {
    mutations.mutate.mockReset();
    mutations.state = {};
    await i18n.changeLanguage('en');
  });

  it('drafts the rules from the org the selection reads, and says what a draft does and reads', () => {
    renderReview({ rules: { path: '/sas/rules.json', found: false } });

    const button = screen.getByTestId('frozen-rules-draft');
    expect(button.textContent).toContain('Draft rules from the org');
    const hint = document.getElementById(
      (button.getAttribute('aria-describedby') ?? '').split(' ')[0],
    );
    expect(hint?.textContent).toContain('no record is read');
    fireEvent.click(button);
    expect(mutations.mutate).toHaveBeenCalledWith('frozen:rules:draft', { sourceOrgId: 'org-1' });
  });

  it('offers no draft before a selection, and says why beside the button', () => {
    renderReview({ selected: false });

    const button = screen.getByTestId('frozen-rules-draft');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    const why = screen.getByTestId('frozen-rules-needs-selection');
    expect(button.getAttribute('aria-describedby')).toContain(why.id);
    fireEvent.click(button);
    expect(mutations.mutate).not.toHaveBeenCalled();
  });

  it('lists the rules by object, why each was drafted, and who approved a keep', () => {
    renderReview();

    expect(screen.getByTestId('frozen-rules-pending').textContent).toBe(
      '2 keeps proposed wait for approval: their fields are cleared until then.',
    );
    const opportunity = screen.getByTestId('frozen-rules-object-Opportunity');
    expect(opportunity.querySelector('summary')?.textContent).toBe(
      'Opportunity: 3 rules · 2 to approve',
    );
    const amount = within(opportunity).getByTestId('frozen-rule-Opportunity.Amount');
    expect(amount.textContent).toContain('Value of its type');
    expect(amount.textContent).toContain('Proposed, cleared until approved');
    expect(
      within(opportunity).getByTestId('frozen-rule-Opportunity.Probability').textContent,
    ).toContain(`Approved by reviewer on ${atTheClock('2026-12-03T10:00:00.000Z', 'short')}`);
    expect(screen.getByTestId('frozen-rule-Contact.Email').textContent).toContain(
      'Named by the detector',
    );
  });

  it('names each box by its field and what it says, as both read on the row', () => {
    renderReview();

    const box = screen.getByTestId('frozen-rule-approve-Opportunity.Amount');
    const name = (box.getAttribute('aria-labelledby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent)
      .join(' ');
    expect(name).toBe('Amount Proposed, cleared until approved');
  });

  it('approves every proposal ticked in one click, and none unticked', () => {
    renderReview();

    const approve = screen.getByTestId('frozen-rules-approve');
    expect(approve.textContent).toContain('Approve the 2 ticked fields');
    fireEvent.click(screen.getByTestId('frozen-rule-approve-Opportunity.CloseDate'));
    expect(approve.textContent).toContain('Approve the 1 ticked field');
    fireEvent.click(approve);

    expect(mutations.mutate).toHaveBeenCalledWith('frozen:rules:approve', {
      sourceOrgId: 'org-1',
      fields: ['Opportunity.Amount'],
    });
  });

  it('says what a draft wrote, what the file keeps that is personal now, and what it could not read', () => {
    const result: FrozenRulesDraftResult = {
      rulesPath: '/sas/rules.json',
      rulesVersion: '1.0.0',
      created: true,
      objects: 2,
      addedByBasis: { detector: 1, value: 2, text: 1 },
      proposedKeep: ['Opportunity.Amount', 'Opportunity.CloseDate'],
      alreadyRuled: 0,
      keptButPersonal: ['Contact.Phone'],
      personObjects: ['Membre__c', 'Patient__c'],
      unread: [{ objectApiName: 'Lead', message: 'INSUFFICIENT_ACCESS' }],
      toolingRequests: 1,
    };
    mutations.state['frozen:rules:draft'] = { data: result, loading: false, error: null };
    const onChanged = vi.fn();

    renderReview({ onChanged });

    expect(screen.getByTestId('frozen-rules-drafted').textContent).toBe(
      '4 rules drafted into /sas/rules.json (rules 1.0.0), objects read: 2; fields already ' +
        'ruled, left as declared: 0.',
    );
    expect(screen.getByTestId('frozen-rules-drafted-counts').textContent).toContain(
      'values proposed for keeping, cleared until approved: 2',
    );
    expect(screen.getByTestId('frozen-rules-kept-but-personal').textContent).toContain(
      'Contact.Phone',
    );
    expect(screen.getByTestId('frozen-rules-person-objects').textContent).toMatch(
      /^Replaced as people's names: Membre__c\.Name, Patient__c\.Name\. /,
    );
    expect(screen.getByTestId('frozen-rules-unread').textContent).toContain(
      'Lead (INSUFFICIENT_ACCESS)',
    );
    // The page reads the file again, which lists the rules written.
    expect(onChanged).toHaveBeenCalled();
  });

  it('says who approved what, and each field left proposed and why', () => {
    const result: FrozenRulesApproveResult = {
      rulesPath: '/sas/rules.json',
      rulesVersion: '1.1.0',
      approvedBy: 'reviewer',
      approvedAt: '2026-12-03T10:00:00.000Z',
      approved: ['Opportunity.CloseDate'],
      personal: ['Opportunity.Amount'],
      unread: [],
      notProposed: [],
      notPending: [],
    };
    mutations.state['frozen:rules:approve'] = { data: result, loading: false, error: null };

    renderReview();

    expect(screen.getByTestId('frozen-rules-approved').textContent).toBe(
      '1 field approved by reviewer in /sas/rules.json (rules 1.1.0): kept unmasked from the ' +
        'next extraction.',
    );
    expect(screen.getByTestId('frozen-rules-left-personal').textContent).toBe(
      'Left proposed, personal as the org reads them now: Opportunity.Amount.',
    );
  });

  it('says why a draft or an approval failed', () => {
    mutations.state['frozen:rules:draft'] = {
      data: null,
      loading: false,
      error: 'No selection found',
    };
    mutations.state['frozen:rules:approve'] = { data: null, loading: false, error: 'Refused' };

    renderReview();

    expect(screen.getByTestId('frozen-rules-draft-error').textContent).toBe(
      'The rules were not drafted: No selection found',
    );
    expect(screen.getByTestId('frozen-rules-approve-error').textContent).toBe(
      'Nothing was approved: Refused',
    );
  });

  it('says in the interface language that the selection was made in another org, and to pick it as Source org', async () => {
    useOrgStore.setState({
      orgs: [
        { id: 'org-a', alias: 'Dev A', username: 'a@example.com', tags: [] },
        { id: 'org-b', alias: 'Dev B', username: 'b@example.com', tags: [] },
      ] as unknown as SalesforceOrg[],
    });
    // What the mutation holds once the host's error arrived: its English.
    const english =
      'The selection kept was made in Dev A, not in Dev B, and its root records are that ' +
      "org's. Nothing was written. Run the selection again in Dev B, or name Dev A as the source.";
    mutations.state['frozen:rules:draft'] = {
      data: null,
      loading: false,
      error: english,
      requestId: 'wv-draft-1',
    };
    i18n.addResourceBundle('fr', 'translation', fr, true, true);
    await i18n.changeLanguage('fr');
    try {
      renderReview({ sourceOrgId: 'org-b' });
      const answer = (correlationId: string): void =>
        act(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              data: {
                id: 'host-error',
                type: 'frozen:rules:draft:error',
                timestamp: Date.now(),
                correlationId,
                payload: {
                  message: english,
                  code: 'SELECTION_OF_ANOTHER_SOURCE',
                  retryable: false,
                  selectionOrgId: 'org-a',
                },
              },
            }),
          );
        });

      // The answer to another request leaves the host's words to this one.
      answer('wv-another-panel');
      expect(screen.getByTestId('frozen-rules-draft-error').textContent).toBe(
        `Les règles n'ont pas été rédigées : ${english}`,
      );

      answer('wv-draft-1');
      expect(screen.getByTestId('frozen-rules-draft-error').textContent).toBe(
        "Les règles n'ont pas été rédigées : La sélection a été faite dans Dev A, et ses " +
          "enregistrements racines sont ceux de cette org : rien n'a été écrit. Cliquez de " +
          'nouveau sur Lancer la sélection, ou choisissez Dev A comme Org source.',
      );
    } finally {
      await i18n.changeLanguage('en');
      useOrgStore.setState({ orgs: [] });
    }
  });

  it('speaks Japanese with 組織 for the org and 項目 for a field', async () => {
    i18n.addResourceBundle('ja', 'translation', ja, true, true);
    await i18n.changeLanguage('ja');
    try {
      renderReview();

      expect(screen.getByTestId('frozen-rules-draft').textContent).toContain('組織');
      expect(screen.getByTestId('frozen-rules-pending').textContent).toContain('項目');
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});
