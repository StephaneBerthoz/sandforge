import { describe, it, expect, afterEach } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import { createInstance, type i18n as I18n } from 'i18next';
import { I18nextProvider } from 'react-i18next';
import '../../i18n';
import de from '../../i18n/locales/de.json';
import en from '../../i18n/locales/en.json';
import es from '../../i18n/locales/es.json';
import fr from '../../i18n/locales/fr.json';
import ja from '../../i18n/locales/ja.json';
import ptBR from '../../i18n/locales/pt-BR.json';
import type { SalesforceOrg, SmartActionRecommendation } from '@sandforge/shared';
import { OWN_OBJECT_COUNT_BOUND, OrgSafetyTier } from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import { SmartActionWhy } from './SmartActionCard';

function createOrg(overrides: Partial<SalesforceOrg> = {}): SalesforceOrg {
  return {
    id: 'org-1',
    alias: 'Dev Sandbox',
    username: 'dev@example.com',
    instanceUrl: 'https://example.my.salesforce.com',
    orgId: '00D000000000001',
    orgType: 'Sandbox',
    authMethod: 'sfdx_import',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#000000', icon: 'flask', position: 0 },
    metadata: { apiVersion: '62.0', edition: 'Developer' },
    status: 'connected',
    lastConnected: '2026-01-01T00:00:00.000Z',
    tags: [],
    ...overrides,
  };
}

function createRecommendation(
  overrides: Partial<SmartActionRecommendation> = {},
): SmartActionRecommendation {
  return {
    action: 'quick-seed',
    reasonKey: 'home.smartAction.reasonEmpty',
    details: {
      targetOrgId: 'org-1',
      recordCounts: { Account: 0, Contact: 0, Opportunity: 0, Case: 0, Lead: 0 },
    },
    ...overrides,
  };
}

/** The lines of the why: the reason, then what was counted in each org. */
function whyLines(): string[] {
  const why = screen.getByTestId('home-hero-why');
  return [
    why.querySelector('p')?.textContent ?? '',
    ...within(why)
      .getAllByRole('listitem')
      .map((item) => item.textContent ?? ''),
  ];
}

afterEach(() => {
  useOrgStore.setState({ orgs: [] });
});

/*
 * The card above the hero had a button of its own, "Recommended action": with
 * an empty org Home said "fill" twice, and with two orgs the card opened Seed's
 * copy while the hero opened Forge. What it counted was behind a "?" tooltip.
 */
describe('SmartActionWhy says why the hero leads with its step, and offers no step of its own', () => {
  it('is words only: no button, no confidence score', () => {
    useOrgStore.setState({ orgs: [createOrg()] });
    for (const action of ['quick-seed', 'clone', 'sync'] as const) {
      const { unmount } = render(
        <SmartActionWhy recommendation={createRecommendation({ action })} />,
      );
      const why = screen.getByTestId('home-hero-why');
      expect(within(why).queryAllByRole('button')).toEqual([]);
      expect(why.textContent).not.toMatch(/confidence|%/);
      unmount();
    }
  });

  it('says the counts alone when the analysis recommends nothing', () => {
    render(
      <SmartActionWhy recommendation={createRecommendation({ action: 'none', reasonKey: '' })} />,
    );
    const why = screen.getByTestId('home-hero-why');
    expect(why.querySelector('p')).toBeNull();
    expect(why.textContent).toMatch(/^org-1: 0 accounts, /);
  });

  it('says an empty org is empty, whatever its kind: a Developer Edition is no sandbox', () => {
    useOrgStore.setState({ orgs: [createOrg({ orgType: 'Developer' })] });
    render(<SmartActionWhy recommendation={createRecommendation()} />);

    expect(whyLines()[0]).toBe('Your org is empty — fill it with demo data');
    for (const locale of [en, fr, de, es, ptBR, ja]) {
      expect(locale.home.smartAction.reasonEmpty).not.toMatch(/sandbox/i);
    }
  });

  it('lists each object counted in the org, and says sample data is under the ceiling', () => {
    useOrgStore.setState({ orgs: [createOrg()] });
    render(
      <SmartActionWhy
        recommendation={createRecommendation({
          reasonKey: 'home.smartAction.reasonSampleOnly',
          details: {
            targetOrgId: 'org-1',
            recordCounts: { Account: 13, Contact: 1, Opportunity: 31, Case: 0, Lead: 22 },
          },
        })}
      />,
    );

    expect(whyLines()).toEqual([
      'Your org holds only a few sample records — fill it with demo data',
      'Dev Sandbox: 13 accounts, 1 contact, 31 opportunities, 0 cases, 22 leads, fewer than 50 of each',
    ]);
  });

  it("lists the org's own objects counted, under the standard ones, and says when they hold none", () => {
    useOrgStore.setState({ orgs: [createOrg()] });
    render(
      <SmartActionWhy
        recommendation={createRecommendation({
          reasonKey: 'home.smartAction.reasonOwnEmpty',
          details: {
            targetOrgId: 'org-1',
            recordCounts: { Account: 80, Contact: 200, Opportunity: 60, Case: 50, Lead: 90 },
            ownObjects: [
              { apiName: 'Invoice__c', label: 'Invoice', records: 0 },
              { apiName: 'Payment__c', label: 'Payment', records: 12 },
              { apiName: 'Shipment__c', label: 'Shipment', records: OWN_OBJECT_COUNT_BOUND },
              { apiName: 'Ledger__c', label: 'Ledger' },
            ],
          },
        })}
      />,
    );

    expect(whyLines()).toEqual([
      'Your own objects hold no record yet — fill them with demo data',
      'Dev Sandbox: 80 accounts, 200 contacts, 60 opportunities, 50 cases, 90 leads',
      `Dev Sandbox's own objects: Invoice__c (0), Payment__c (12), Shipment__c (${OWN_OBJECT_COUNT_BOUND}+), Ledger__c (not counted)`,
    ]);
  });

  it('lists ten of its own objects at most, and how many more', () => {
    useOrgStore.setState({ orgs: [createOrg()] });
    const ownObjects = Array.from({ length: 13 }, (_, i) => ({
      apiName: `Obj${i}__c`,
      label: `Obj${i}`,
      records: 0,
    }));
    render(
      <SmartActionWhy
        recommendation={createRecommendation({
          details: {
            targetOrgId: 'org-1',
            recordCounts: { Account: 0, Contact: 0, Opportunity: 0, Case: 0, Lead: 0 },
            ownObjects,
          },
        })}
      />,
    );

    const own = whyLines()[2];
    expect(own).toContain('Obj9__c (0)');
    expect(own).not.toContain('Obj10__c');
    expect(own.endsWith(', 3 more')).toBe(true);
  });

  it('names both orgs a clone was read from, the source with the counts that make it one', () => {
    useOrgStore.setState({ orgs: [createOrg(), createOrg({ id: 'org-2', alias: 'UAT' })] });
    render(
      <SmartActionWhy
        recommendation={createRecommendation({
          action: 'clone',
          reasonKey: 'home.smartAction.reasonClone',
          details: {
            targetOrgId: 'org-1',
            sourceOrgId: 'org-2',
            recordCounts: { Account: 0, Contact: 0, Opportunity: 0, Case: 0, Lead: 0 },
            sourceRecordCounts: {
              Account: 900,
              Contact: 2000,
              Opportunity: 400,
              Case: 300,
              Lead: 120,
            },
          },
        })}
      />,
    );

    expect(whyLines()).toEqual([
      'Source org has data — clone it to your target',
      'Dev Sandbox: 0 accounts, 0 contacts, 0 opportunities, 0 cases, 0 leads',
      'UAT: 900 accounts, 2,000 contacts, 400 opportunities, 300 cases, 120 leads',
    ]);
  });

  it('names an org with no alias by its Organization Id, never by the username, and an org it does not know by its id', () => {
    useOrgStore.setState({ orgs: [createOrg({ alias: '', orgId: '00D000000000001AAA' })] });
    const { unmount } = render(<SmartActionWhy recommendation={createRecommendation()} />);
    expect(whyLines()[1]).toMatch(/^00D000000000001AAA: /);
    expect(screen.getByTestId('home-hero-why').textContent).not.toContain('dev@example.com');
    unmount();

    useOrgStore.setState({ orgs: [] });
    render(<SmartActionWhy recommendation={createRecommendation()} />);
    expect(whyLines()[1]).toMatch(/^org-1: /);
  });

  it('says it in the panel’s language', async () => {
    useOrgStore.setState({ orgs: [createOrg()] });
    // Handed through the provider alone: `initReactI18next` would make it
    // every later render's instance, in French.
    const instance: I18n = createInstance();
    await instance.init({
      resources: { en: { translation: en }, fr: { translation: fr } },
      lng: 'fr',
      fallbackLng: 'en',
      interpolation: { escapeValue: false },
    });
    act(() => {
      render(
        <I18nextProvider i18n={instance}>
          <SmartActionWhy
            recommendation={createRecommendation({
              details: {
                targetOrgId: 'org-1',
                recordCounts: { Account: 1, Contact: 2, Opportunity: 0, Case: 3, Lead: 4 },
              },
            })}
          />
        </I18nextProvider>,
      );
    });

    expect(whyLines()).toEqual([
      fr.home.smartAction.reasonEmpty,
      'Dev Sandbox : 1 compte, 2 contacts, 0 opportunité, 3 requêtes, 4 pistes, moins de 50 de chaque',
    ]);
  });
});
