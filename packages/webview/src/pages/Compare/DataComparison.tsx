import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  COMPARE_DATA_FEATURES,
  COMPARE_DATA_MAX_REQUESTS,
  COMPARE_DATA_TIMEOUT_MS,
  compareDataGaps,
  featureMissing,
  isEmptyInTarget,
  isSettingMissing,
  type CompareDataComparison,
  type CompareDataCustomSetting,
  type CompareDataFeature,
  type CompareDataFeatureName,
  type CompareDataObject,
} from '@sandforge/shared';

import { useBridgeQuery } from '../../hooks/useBridgeQuery';
import { useAppStore } from '../../stores/useAppStore';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader, CardBody } from '../../components/ui/Card';
import { ErrorBanner } from '../../components/ui/ErrorBanner';
import { Skeleton } from '../../components/ui/Skeleton';
import { dateTimeFormat, formatNumber, formatStoredDate } from '../../utils/formatters';
import { keyboardGoesOn } from '../../hooks/useOutcomeFocus';
import { withColon } from '../../i18n/typography';

/** Props for {@link DataComparison}. */
export interface DataComparisonProps {
  sourceOrgId: string;
  targetOrgId: string;
  sourceLabel: string;
  targetLabel: string;
}

/** The objects held in both listed by name before the tail is said as a count. */
const MAX_LISTED = 20;

/**
 * Validate a `compare:data` payload before it reaches the view: an answer
 * without its objects, its features or its custom settings is a failed
 * exchange, said as one, never drawn as two orgs that hold the same data.
 */
export function readDataComparison(value: unknown): CompareDataComparison | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Partial<CompareDataComparison>;
  if (!Array.isArray(raw.objects) || !Array.isArray(raw.customSettings)) return undefined;
  const traits = raw.traits;
  if (!traits || typeof traits !== 'object') return undefined;
  if (COMPARE_DATA_FEATURES.some((name) => typeof traits[name] !== 'object')) return undefined;
  return raw as CompareDataComparison;
}

/** A figure as the section shows it: `≈` before an org's own approximation. */
function figureOf(object: CompareDataObject, records: number): string {
  return object.counted ? formatNumber(records) : `≈${formatNumber(records)}`;
}

/** The key of the words that say what a missing feature does and what turns it on. */
function hintKey(name: CompareDataFeatureName, feature: CompareDataFeature): string {
  switch (name) {
    case 'personAccounts':
      return 'compare.data.hint.personAccounts';
    case 'multiCurrency':
      return 'compare.data.hint.multiCurrency';
    case 'stateCountryPicklists':
      return feature.target === 'on'
        ? 'compare.data.hint.stateCountryTarget'
        : 'compare.data.hint.stateCountrySource';
  }
}

/** What the target holds of a custom setting: its rows, or the key of the words that say why none are. */
function settingTarget(setting: CompareDataCustomSetting): { key: string } | { rows: number } {
  if (setting.target === 'absent') return { key: 'compare.data.held.absent' };
  if (setting.target === 'unread') return { key: 'compare.data.held.unread' };
  if (setting.target === 0) return { key: 'compare.data.held.empty' };
  return { rows: setting.target };
}

/** What the section shows once the two orgs answered. */
const DataFound: React.FC<{
  data: CompareDataComparison;
  sourceOrgId: string;
  targetOrgId: string;
  sourceLabel: string;
  targetLabel: string;
}> = ({ data, sourceOrgId, targetOrgId, sourceLabel, targetLabel }) => {
  const { t } = useTranslation();
  const navigate = useAppStore((s) => s.navigate);
  const empty = data.objects.filter(isEmptyInTarget);
  const rest = data.objects.filter((object) => !isEmptyInTarget(object));
  const listed = [...empty, ...rest.slice(0, MAX_LISTED)];
  const more = rest.length - Math.min(rest.length, MAX_LISTED);
  const approximate = listed.some((object) => !object.counted);
  const gaps = compareDataGaps(data);
  const adminOnly = gaps.features + gaps.currencies > 0;
  const currencies = data.traits.currenciesInactiveInTarget;
  const bothCurrencies =
    data.traits.multiCurrency.source === 'on' && data.traits.multiCurrency.target === 'on';

  /* When the two orgs were read, in the panel's language. None for a stamp
     that is not a date. */
  const readAtDate = formatStoredDate(
    data.readAt,
    dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format,
  );

  return (
    <>
      {data.objects.length === 0 ? (
        <p className="text-xs text-(--sf-text-secondary)" data-testid="data-no-object">
          {t('compare.data.noObject')}
        </p>
      ) : (
        <>
          <p className="text-xs text-(--sf-text-primary)" data-testid="data-objects-held">
            {t('compare.data.objectsHeld', { count: data.objects.length })}
          </p>
          {empty.length > 0 && (
            <p className="text-xs text-(--sf-text-primary)" data-testid="data-empty-in-target">
              {t('compare.data.emptyInTarget', { count: empty.length })}
            </p>
          )}
          <table className="w-full text-[11px]" data-testid="data-objects-table">
            <thead>
              <tr className="border-b border-(--sf-border) text-(--sf-text-secondary)">
                <th scope="col" className="pb-1 pr-3 text-left font-medium">
                  {t('compare.data.columnObject')}
                </th>
                <th scope="col" className="pb-1 pr-3 text-right font-medium">
                  {sourceLabel}
                </th>
                <th scope="col" className="pb-1 pr-3 text-right font-medium">
                  {targetLabel}
                </th>
                <th scope="col" className="pb-1 text-right font-medium">
                  <span className="sr-only">{t('compare.data.columnFill')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {listed.map((object) => {
                const gap = isEmptyInTarget(object);
                return (
                  <tr
                    key={object.objectApiName}
                    className="border-b border-(--sf-border) last:border-0"
                    data-testid={`data-object-${object.objectApiName}`}
                  >
                    <th
                      scope="row"
                      className="max-w-[180px] truncate py-1 pr-3 text-left font-mono font-normal text-(--sf-text-primary)"
                    >
                      {object.objectApiName}
                    </th>
                    <td
                      className="py-1 pr-3 text-right font-mono text-(--sf-text-primary)"
                      data-testid={`data-object-source-${object.objectApiName}`}
                    >
                      {figureOf(object, object.source)}
                    </td>
                    <td
                      className="py-1 pr-3 text-right font-mono text-(--sf-text-primary)"
                      data-testid={`data-object-target-${object.objectApiName}`}
                    >
                      {figureOf(object, object.target)}
                    </td>
                    <td className="py-1 text-right">
                      {gap && (
                        <Button
                          size="sm"
                          variant="secondary"
                          aria-label={t('compare.data.fillLabel', {
                            object: object.objectApiName,
                          })}
                          data-testid={`data-fill-${object.objectApiName}`}
                          onClick={() =>
                            navigate('forge', {
                              forgeTable: object.objectApiName,
                              sourceOrgId,
                              targetOrgId,
                            })
                          }
                        >
                          {t('compare.data.fill')}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {more > 0 && (
            <span
              className="text-[10px] text-(--sf-text-secondary)"
              data-testid="data-objects-more"
            >
              {t('compare.data.more', { count: more })}
            </span>
          )}
          {approximate && (
            <span className="text-[10px] text-(--sf-text-secondary)" data-testid="data-approximate">
              {t('compare.data.approximate')}
            </span>
          )}
          {data.notRecounted > 0 && (
            <span
              className="text-[10px] text-(--sf-text-secondary)"
              data-testid="data-not-recounted"
            >
              {t('compare.data.notRecounted', { count: data.notRecounted })}
            </span>
          )}
        </>
      )}

      <section className="flex flex-col gap-1" aria-labelledby="data-features-title">
        <h4 id="data-features-title" className="text-xs font-medium text-(--sf-text-primary)">
          {t('compare.data.features')}
        </h4>
        <ul className="flex flex-col gap-1" data-testid="data-features">
          {COMPARE_DATA_FEATURES.map((name) => {
            const feature = data.traits[name];
            const missing = featureMissing(name, feature);
            return (
              <li
                key={name}
                className="flex flex-col gap-0.5 text-xs text-(--sf-text-primary)"
                data-testid={`data-feature-${name}`}
              >
                <span>
                  {withColon(t(`compare.data.feature.${name}`))} {sourceLabel}{' '}
                  {t(`compare.data.state.${feature.source}`)} · {targetLabel}{' '}
                  {t(`compare.data.state.${feature.target}`)}
                </span>
                {missing && (
                  <span className="text-(--sf-text-secondary)">{t(hintKey(name, feature))}</span>
                )}
              </li>
            );
          })}
        </ul>
        {currencies !== null && currencies.length > 0 && (
          <p className="text-xs text-(--sf-text-primary)" data-testid="data-currencies">
            {t('compare.data.currencies', { codes: currencies.join(', ') })}
          </p>
        )}
        {bothCurrencies && currencies === null && (
          <p className="text-xs text-(--sf-text-secondary)" data-testid="data-currencies-unread">
            {t('compare.data.currenciesUnread')}
          </p>
        )}
        {adminOnly && (
          <p className="text-xs text-(--sf-text-secondary)" data-testid="data-admin-only">
            {t('compare.data.adminOnly')}
          </p>
        )}
      </section>

      <section className="flex flex-col gap-1" aria-labelledby="data-record-types-title">
        <h4 id="data-record-types-title" className="text-xs font-medium text-(--sf-text-primary)">
          {t('compare.data.recordTypes')}
        </h4>
        {data.recordTypes === null ? (
          <p className="text-xs text-(--sf-text-secondary)" data-testid="data-record-types-unread">
            {t('compare.data.recordTypesUnread')}
          </p>
        ) : data.recordTypes.length === 0 ? (
          <p className="text-xs text-(--sf-text-secondary)" data-testid="data-record-types-none">
            {t('compare.data.recordTypesNone')}
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {data.recordTypes.map((used) => {
              const name = `${used.objectApiName}.${used.recordType}`;
              return (
                <li
                  key={name}
                  className="flex flex-col gap-0.5 text-xs text-(--sf-text-primary)"
                  data-testid={`data-record-type-${name}`}
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-mono">{name}</span>
                    <Badge variant="warning">{t(`compare.data.inTarget.${used.inTarget}`)}</Badge>
                    <span className="text-(--sf-text-secondary)">
                      {t('compare.data.recordTypeRecords', { count: used.sourceRecords })}
                    </span>
                  </span>
                  <span className="text-(--sf-text-secondary)">
                    {used.inTarget === 'absent'
                      ? t('compare.data.hint.recordTypeAbsent')
                      : t('compare.data.hint.recordTypeInactive', { object: used.objectApiName })}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {data.recordTypesUnread.length > 0 && (
          <p
            className="text-[10px] text-(--sf-text-secondary)"
            data-testid="data-record-types-not-grouped"
          >
            {t('compare.data.recordTypesNotGrouped', {
              objects: data.recordTypesUnread.join(', '),
            })}
          </p>
        )}
      </section>

      <section className="flex flex-col gap-1" aria-labelledby="data-settings-title">
        <h4 id="data-settings-title" className="text-xs font-medium text-(--sf-text-primary)">
          {t('compare.data.customSettings')}
        </h4>
        {data.customSettings.length === 0 ? (
          <p className="text-xs text-(--sf-text-secondary)" data-testid="data-settings-none">
            {t('compare.data.settingsNone')}
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {data.customSettings.map((setting) => {
              const held = settingTarget(setting);
              return (
                <li
                  key={setting.objectApiName}
                  className="flex flex-col gap-0.5 text-xs text-(--sf-text-primary)"
                  data-testid={`data-setting-${setting.objectApiName}`}
                >
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-mono">{setting.objectApiName}</span>
                    <span>
                      {sourceLabel} {formatNumber(setting.source)} · {targetLabel}{' '}
                      {'rows' in held ? formatNumber(held.rows) : t(held.key)}
                    </span>
                  </span>
                  {isSettingMissing(setting) && (
                    <span className="text-(--sf-text-secondary)">
                      {t('compare.data.hint.customSetting')}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {data.customSettingsUncounted > 0 && (
          <p
            className="text-[10px] text-(--sf-text-secondary)"
            data-testid="data-settings-uncounted"
          >
            {t('compare.data.settingsUncounted', { count: data.customSettingsUncounted })}
          </p>
        )}
      </section>

      {gaps.total === 0 && (
        <p className="text-xs text-(--sf-text-primary)" data-testid="data-alike">
          {t('compare.data.alike')}
        </p>
      )}
      {readAtDate !== null && (
        <span className="text-[10px] text-(--sf-text-secondary)" data-testid="data-read-at">
          {t('compare.readAt', { at: readAtDate })}
        </span>
      )}
    </>
  );
};

/**
 * The records of the two orgs compared, on request: what the target lacks
 * of the source's data to work with — the objects it holds no record of,
 * the features, currencies, record types and custom settings the source's
 * records need — by counts and names, never a value.
 *
 * Read when asked, not as the tab opens: a count of each object the target
 * holds none of, a grouping by record type and a count of each custom
 * setting take up to {@link COMPARE_DATA_MAX_REQUESTS} requests, where the
 * three other sections take a few. An object the target holds none of opens
 * Forge on a clone of its table from the source; a feature names the setting
 * an administrator turns on, which SandForge never changes.
 */
export const DataComparison: React.FC<DataComparisonProps> = ({
  sourceOrgId,
  targetOrgId,
  sourceLabel,
  targetLabel,
}) => {
  const { t } = useTranslation();
  const [asked, setAsked] = useState(false);
  const query = useBridgeQuery<{ data?: CompareDataComparison }>(
    'compare:data',
    { sourceOrgId, targetOrgId },
    { skip: !asked, timeoutMs: COMPARE_DATA_TIMEOUT_MS },
  );
  const data = readDataComparison(query.data?.data);

  return (
    <Card>
      <CardHeader title={t('compare.data.title')} />
      <CardBody className="max-h-[32rem] overflow-y-auto">
        <div className="flex flex-col gap-3" data-testid="data-comparison">
          {!asked ? (
            <>
              <p className="text-xs text-(--sf-text-secondary)" data-testid="data-intro">
                {t('compare.data.intro', { max: COMPARE_DATA_MAX_REQUESTS })}
              </p>
              <div>
                <Button
                  ref={keyboardGoesOn}
                  size="sm"
                  data-testid="data-compare-run"
                  onClick={() => setAsked(true)}
                >
                  {t('compare.data.run')}
                </Button>
              </div>
            </>
          ) : query.loading ? (
            <div
              ref={keyboardGoesOn}
              role="status"
              aria-label={t('common.loading')}
              tabIndex={-1}
              className="focus:outline-hidden"
              data-testid="data-comparison-reading"
            >
              <Skeleton variant="rect" height="160px" />
            </div>
          ) : data ? (
            <>
              <DataFound
                data={data}
                sourceOrgId={sourceOrgId}
                targetOrgId={targetOrgId}
                sourceLabel={sourceLabel}
                targetLabel={targetLabel}
              />
              <div>
                <Button
                  size="sm"
                  variant="secondary"
                  ref={keyboardGoesOn}
                  data-testid="data-compare-again"
                  onClick={query.refetch}
                >
                  {t('compare.data.again')}
                </Button>
              </div>
            </>
          ) : (
            <ErrorBanner
              message={query.error ?? 'compare:data returned no comparison of the data'}
              data-testid="compare-data-error"
            />
          )}
        </div>
      </CardBody>
    </Card>
  );
};
