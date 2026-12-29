import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import '../../i18n';
import type { SalesforceOrg } from '@sandforge/shared';
import { OrgSafetyTier } from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import { FillOrgChoice, useFillChoice } from './FillOrgChoice';

function org(id: string, over: Partial<SalesforceOrg> = {}): SalesforceOrg {
  return {
    id,
    alias: id,
    username: `${id}@example.com`,
    instanceUrl: 'https://example.my.salesforce.com',
    orgId: '00D000000000001',
    orgType: 'Scratch',
    authMethod: 'sfdx_import',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#3B82F6', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '66.0', edition: 'Enterprise Edition' },
    status: 'connected',
    lastConnected: '2026-01-01T00:00:00Z',
    tags: [],
    ...over,
  };
}

/** The choice above a button that names the org it fills. */
function Offer({ proposed }: { proposed: string }): React.ReactElement {
  const orgs = useOrgStore((state) => state.orgs);
  const choice = useFillChoice(
    orgs,
    orgs.find((each) => each.id === proposed),
  );
  return (
    <>
      <FillOrgChoice choice={choice} />
      <button type="button">Fill {choice.target?.id}</button>
    </>
  );
}

const button = (): string | null => screen.getByRole('button').textContent;
const select = (): HTMLSelectElement => screen.getByLabelText('Org to fill');
const offered = (): string[] =>
  within(select())
    .getAllByRole('option')
    .map((option) => option.textContent);

describe('FillOrgChoice', () => {
  beforeEach(() => {
    useOrgStore.setState({ orgs: [], selectedOrgId: null });
  });

  it('says why the org proposed comes first, and lets another be filled', () => {
    useOrgStore.setState({ orgs: [org('first'), org('empty')], selectedOrgId: 'first' });
    render(<Offer proposed="first" />);

    expect(select().value).toBe('first');
    expect(offered()).toEqual(['first [SCRATCH]', 'empty [SCRATCH]']);
    expect(screen.getByTestId('fill-org-why').textContent?.trim()).toBe(
      'first comes first because it is the org selected.',
    );
    // Every org connected is in the list: nothing to say of the ones left out.
    expect(screen.queryByTestId('fill-org-left-out')).toBeNull();

    fireEvent.change(select(), { target: { value: 'empty' } });
    expect(button()).toBe('Fill empty');
    // The person's own choice: it has no reason to be given.
    expect(screen.queryByTestId('fill-org-why')).toBeNull();
  });

  it('says of an org not selected that it is the first that can be filled, not the first of the list', () => {
    useOrgStore.setState({
      orgs: [org('prod', { orgType: 'Production' }), org('first'), org('empty')],
      selectedOrgId: 'prod',
    });
    render(<Offer proposed="first" />);
    expect(screen.getByTestId('fill-org-why').textContent?.trim()).toBe(
      'first is the first org in your list that can be filled.',
    );
  });

  it('gives no reason to an org proposed for none it knows, another one coming before it', () => {
    useOrgStore.setState({ orgs: [org('first'), org('second')], selectedOrgId: null });
    render(<Offer proposed="second" />);
    expect(select().value).toBe('second');
    expect(screen.queryByTestId('fill-org-why')).toBeNull();
  });

  it('lists no production org, no copy of one, no sandbox of a kind unknown and no Dev Hub, and says so', () => {
    useOrgStore.setState({
      orgs: [
        org('first'),
        org('prod', { orgType: 'Production' }),
        org('uat', { orgType: 'Sandbox', sandboxType: 'Full' }),
        org('unread', { orgType: 'Sandbox' }),
        org('hub', { orgType: 'Developer', devHub: true }),
        org('dev', { orgType: 'Sandbox', sandboxType: 'Developer' }),
      ],
      selectedOrgId: 'first',
    });
    render(<Offer proposed="first" />);
    expect(offered()).toEqual(['first [SCRATCH]', 'dev [DEV]']);
    expect(screen.getByTestId('fill-org-left-out').textContent).toBe(en.common.fillChoice.leftOut);
  });

  it('is not shown when there is one org to fill and its kind is known', () => {
    useOrgStore.setState({
      orgs: [org('first'), org('prod', { orgType: 'Production' })],
      selectedOrgId: 'first',
    });
    render(<Offer proposed="first" />);
    expect(screen.queryByTestId('fill-org-choice')).toBeNull();
  });

  it('says a sandbox whose kind is not read yet may be a copy of production', () => {
    const sandbox = org('sbx', { orgType: 'Sandbox' });
    useOrgStore.setState({ orgs: [sandbox], selectedOrgId: 'sbx' });
    const { rerender } = render(<Offer proposed="sbx" />);
    expect(screen.getByTestId('fill-org-unread').textContent).toBe(
      'SandForge has not read yet whether sbx is a copy of production: check before you fill it.',
    );
    expect(screen.queryByTestId('fill-org-select')).toBeNull();

    useOrgStore.setState({ orgs: [{ ...sandbox, sandboxType: 'Developer' }] });
    rerender(<Offer proposed="sbx" />);
    expect(screen.queryByTestId('fill-org-choice')).toBeNull();
  });

  it('drops the choice once another org is proposed, and when the org chosen is gone', () => {
    useOrgStore.setState({ orgs: [org('a'), org('b'), org('c')], selectedOrgId: 'a' });
    const { rerender } = render(<Offer proposed="a" />);
    fireEvent.change(select(), { target: { value: 'b' } });
    expect(button()).toBe('Fill b');

    rerender(<Offer proposed="c" />);
    expect(button()).toBe('Fill c');

    fireEvent.change(select(), { target: { value: 'b' } });
    useOrgStore.setState({ orgs: [org('a'), org('b', { status: 'expired' }), org('c')] });
    rerender(<Offer proposed="c" />);
    expect(button()).toBe('Fill c');
  });

  it('names the org in each text that is about it, in every language', () => {
    for (const locale of [en, fr, de, es, ptBR, ja]) {
      const { whySelected, whyFirst, kindUnread } = locale.common.fillChoice;
      for (const text of [whySelected, whyFirst, kindUnread]) expect(text).toContain('{{alias}}');
    }
  });
});
