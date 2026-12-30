import React from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type {
  OrgOwnObject,
  OrgRecordCounts,
  SmartActionObject,
  SmartActionRecommendation,
} from '@sandforge/shared';
import { OWN_OBJECT_COUNT_BOUND, SAMPLE_DATA_CEILING, orgDisplayName } from '@sandforge/shared';
import { useOrgStore } from '../../stores/useOrgStore';
import { formatNumber } from '../../utils/formatters';

/** Props for {@link SmartActionWhy}. */
export interface SmartActionWhyProps {
  /** The analysis the hero's step is read from. */
  recommendation: SmartActionRecommendation;
}

/** Each counted object: its plural key, and its slot in the sentence that lists them. */
const COUNTED: ReadonlyArray<{ object: SmartActionObject; key: string; slot: string }> = [
  { object: 'Account', key: 'home.smartAction.count.Account', slot: 'accounts' },
  { object: 'Contact', key: 'home.smartAction.count.Contact', slot: 'contacts' },
  { object: 'Opportunity', key: 'home.smartAction.count.Opportunity', slot: 'opportunities' },
  { object: 'Case', key: 'home.smartAction.count.Case', slot: 'cases' },
  { object: 'Lead', key: 'home.smartAction.count.Lead', slot: 'leads' },
];

/**
 * What was counted in one org, in the panel's language: "DevSandbox: 13
 * accounts, 20 contacts, …", and "fewer than 50 of each" when it holds sample
 * data at most and something at all.
 */
function countsOf(t: TFunction, org: string, counts: OrgRecordCounts): string {
  const values = COUNTED.map(({ object }) => counts[object] ?? 0);
  const vars: Record<string, string | number> = { org, ceiling: SAMPLE_DATA_CEILING };
  COUNTED.forEach(({ key, slot }, i) => {
    vars[slot] = t(key, { count: values[i] });
  });
  const sampleOnly = values.some((n) => n > 0) && values.every((n) => n < SAMPLE_DATA_CEILING);
  return t(sampleOnly ? 'home.smartAction.countsUnderCeiling' : 'home.smartAction.counts', vars);
}

/** The most of the org's own objects the explanation names: the others are counted as "N more". */
const OWN_NAMED = 10;

/**
 * The org's own objects counted, in the panel's language: "DevSandbox's own
 * objects: Invoice__c (0), Payment__c (12), Shipment__c (50+)". The count was
 * read up to the bound, which then means as many or more; an object not
 * counted says so rather than show a zero.
 */
function ownCountsOf(t: TFunction, org: string, own: readonly OrgOwnObject[]): string {
  const named = own.slice(0, OWN_NAMED).map(({ apiName, records }) => {
    const count =
      records === undefined
        ? t('home.smartAction.ownNotCounted')
        : records >= OWN_OBJECT_COUNT_BOUND
          ? `${formatNumber(OWN_OBJECT_COUNT_BOUND)}+`
          : formatNumber(records);
    return `${apiName} (${count})`;
  });
  const more = own.length - named.length;
  const objects = [
    ...named,
    ...(more > 0 ? [t('home.smartAction.ownMore', { count: more })] : []),
  ].join(', ');
  return t('home.smartAction.ownCounts', { org, objects });
}

/**
 * Why the hero leads with its step: the reason the analysis gives, and what
 * it counted in each org — the target's own objects among it, under the five
 * standard ones. Words only: the hero's button is the step.
 *
 * It was a card of its own above the hero, "Recommended action", with a
 * button of its own and the counts behind a "?" tooltip: Home showed two
 * calls for one intention, and with two orgs they disagreed, the card on
 * Seed's copy, the hero on Forge. The file keeps its name: the reason keys
 * the extension sends are read here.
 *
 * It showed an "NN% confidence" badge, a fixed number per rule rather than a
 * measurement, and a tooltip in English whatever the language.
 *
 * When the analysis recommends nothing, the counts alone: a fill offered to an
 * org that holds a working set says what it holds.
 */
export const SmartActionWhy: React.FC<SmartActionWhyProps> = ({ recommendation }) => {
  const { t } = useTranslation();
  // The recommendation carries the org ids; the person picked each org by its
  // alias and has never seen its id, so the name is resolved here and the id
  // is only the last resort.
  const { targetOrgId, sourceOrgId, recordCounts, sourceRecordCounts, ownObjects } =
    recommendation.details;
  const orgs = useOrgStore((state) => state.orgs);
  const nameOf = (id: string): string => {
    const org = orgs.find((candidate) => candidate.id === id);
    return orgDisplayName(org, id);
  };

  const targetOrgName = nameOf(targetOrgId);
  const counted: Array<{ of: string; line: string }> = [
    { of: 'target', line: countsOf(t, targetOrgName, recordCounts) },
    ...(ownObjects && ownObjects.length > 0
      ? [{ of: 'own', line: ownCountsOf(t, targetOrgName, ownObjects) }]
      : []),
    ...(sourceOrgId && sourceRecordCounts
      ? [{ of: 'source', line: countsOf(t, nameOf(sourceOrgId), sourceRecordCounts) }]
      : []),
  ];

  return (
    <div className="mb-4 text-xs text-text-secondary" data-testid="home-hero-why">
      {recommendation.action !== 'none' && (
        <p className="text-text-primary">{t(recommendation.reasonKey)}</p>
      )}
      <ul className="mt-1 space-y-0.5 break-words">
        {counted.map(({ of, line }) => (
          <li key={of}>{line}</li>
        ))}
      </ul>
    </div>
  );
};
