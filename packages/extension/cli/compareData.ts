/**
 * What `sandforge compare --op data` prints of the records of two orgs, as
 * Org overview's Data section shows them: each object the target holds none
 * of, the features it lacks, the record types and custom settings it lacks,
 * each with the way it is filled. Counts and names, never a value.
 */

import {
  COMPARE_DATA_FEATURES,
  compareDataGaps,
  featureMissing,
  isEmptyInTarget,
  isSettingMissing,
  type CompareDataComparison,
  type CompareDataFeature,
  type CompareDataFeatureName,
  type CompareDataObject,
} from '@sandforge/shared';
import { commandOf, typedWord } from './invocation.js';

/** Up to `max` names, then how many more. */
function someOf(names: readonly string[], max = 8): string {
  if (names.length === 0) return '—';
  const shown = names.slice(0, max).join(', ');
  return names.length > max ? `${shown} … (+${names.length - max})` : shown;
}

/** A figure as the line gives it: `≈` before the orgs' own approximation. */
function figure(object: CompareDataObject, records: number): string {
  return object.counted ? String(records) : `≈${records}`;
}

/** How each feature is called. */
const FEATURE_WORDS: Readonly<Record<CompareDataFeatureName, string>> = {
  personAccounts: 'person accounts',
  multiCurrency: 'multiple currencies',
  stateCountryPicklists: 'state and country picklists',
};

/** What the target lacking a feature does to the source's records, and the setting that turns it on. */
function featureHint(name: CompareDataFeatureName, feature: CompareDataFeature): string {
  switch (name) {
    case 'personAccounts':
      return (
        "the target takes none of the source's person accounts; Salesforce Support turns them " +
        'on, for good'
      );
    case 'multiCurrency':
      return (
        "a record's currency is not written there, its amounts go in the target's one currency; " +
        'Setup › Company Information turns on multiple currencies, for good'
      );
    case 'stateCountryPicklists':
      return feature.target === 'on'
        ? 'the target takes only the states and countries of its lists, a name they do not ' +
            'hold is refused; Setup › State and Country/Territory Picklists lists them'
        : 'the target keeps states and countries as text, the codes are not written; Setup › ' +
            'State and Country/Territory Picklists turns them on';
  }
}

/** The lines of the objects: those the target holds none of, one each, then the rest. */
function objectLines(data: CompareDataComparison): string[] {
  if (data.objects.length === 0) return ['  no object holds records in either org'];
  const empty = data.objects.filter(isEmptyInTarget);
  const lines = [
    `  objects holding records in either org: ${data.objects.length}; the source holds ` +
      `records of ${empty.length} the target holds none of`,
  ];
  for (const object of empty) {
    lines.push(
      `    ${object.objectApiName}: ${figure(object, object.source)} in the source, ` +
        `${figure(object, object.target)} in the target ` +
        (object.counted ? '(counted now)' : "(the orgs' own figures)"),
    );
  }
  if (data.notRecounted > 0) {
    lines.push(
      `    ${data.notRecounted} of them not counted again, past the bound or refused: their ` +
        "figures are the orgs' own (≈)",
    );
  }
  const rest = data.objects.filter((object) => !isEmptyInTarget(object));
  if (rest.length > 0) {
    const approximate = rest.some((object) => !object.counted);
    lines.push(
      `  in both: ${someOf(
        rest.map((o) => `${o.objectApiName} ${figure(o, o.source)} | ${figure(o, o.target)}`),
      )}` + (approximate ? " (≈ the orgs' own figures, which may lag behind a write)" : ''),
    );
  }
  return lines;
}

/** The lines of the features of both orgs, and of the currencies the target holds inactive. */
function featureLines(data: CompareDataComparison): string[] {
  const lines = ['  features (source | target):'];
  let missing = false;
  for (const name of COMPARE_DATA_FEATURES) {
    const feature = data.traits[name];
    const state = `    ${FEATURE_WORDS[name]}: ${feature.source} | ${feature.target}`;
    if (!featureMissing(name, feature)) {
      lines.push(state);
      continue;
    }
    missing = true;
    lines.push(`${state} — ${featureHint(name, feature)}`);
  }
  const currencies = data.traits.currenciesInactiveInTarget;
  if (currencies !== null && currencies.length > 0) {
    missing = true;
    lines.push(
      `  currencies active in the source and not in the target: ${currencies.join(', ')} — ` +
        'Setup › Manage Currencies activates them',
    );
  }
  if (missing) {
    lines.push('  SandForge turns none of them on: an administrator of the target does');
  }
  return lines;
}

/** The lines of the record types the source's records use and the target lacks or holds inactive. */
function recordTypeLines(data: CompareDataComparison): string[] {
  if (data.recordTypes === null) {
    return ['  record types: not read, either org would not list its record types'];
  }
  const lines =
    data.recordTypes.length === 0
      ? ["  record types: the target holds active each one the source's records use"]
      : [
          "  record types the source's records use that the target lacks or holds inactive: " +
            String(data.recordTypes.length),
        ];
  for (const used of data.recordTypes) {
    const name = `${used.objectApiName}.${used.recordType}`;
    lines.push(
      `    ${name}: ${used.sourceRecords} records of the source, ` +
        (used.inTarget === 'absent'
          ? `absent from the target — --deploy RecordType:${name} deploys it, validated first`
          : `inactive in the target — Setup › Object Manager › ${used.objectApiName} › Record ` +
            'Types activates it'),
    );
  }
  if (data.recordTypesUnread.length > 0) {
    lines.push(
      `    not grouped by record type, past the bound or refused: ${someOf(data.recordTypesUnread)}`,
    );
  }
  return lines;
}

/** The lines of the custom settings the source holds rows of. */
function customSettingLines(data: CompareDataComparison): string[] {
  const lines =
    data.customSettings.length === 0
      ? ['  custom settings: the source holds no row of any it counted']
      : [`  custom settings the source holds rows of: ${data.customSettings.length}`];
  for (const setting of data.customSettings.filter(isSettingMissing)) {
    const rows = `${setting.source} row${setting.source === 1 ? '' : 's'}`;
    lines.push(
      `    ${setting.objectApiName}: ${rows} in the source, ` +
        (setting.target === 'absent' ? 'absent from the target' : 'none in the target') +
        ' — Setup › Custom Settings › Manage fills it',
    );
  }
  const held = data.customSettings.filter((setting) => !isSettingMissing(setting));
  if (held.length > 0) {
    lines.push(
      `    in both: ${someOf(held.map((s) => `${s.objectApiName} ${s.source} | ${String(s.target)}`))}`,
    );
  }
  if (data.customSettingsUncounted > 0) {
    lines.push(
      `    ${data.customSettingsUncounted} custom settings of the source not counted, past the ` +
        'bound or refused',
    );
  }
  return lines;
}

/** What a comparison of the data found, in lines under its head. */
export function describeData(data: CompareDataComparison): string[] {
  const lines = [
    ...objectLines(data),
    ...featureLines(data),
    ...recordTypeLines(data),
    ...customSettingLines(data),
  ];
  if (compareDataGaps(data).total === 0)
    lines.push('  the target holds what the source holds, on everything compared');
  return lines;
}

/**
 * The line that fills each object the target holds none of, from the
 * source: a clone of its table (`sandforge clone --object`, the panel's run
 * of `SELECT Id FROM` it), as a dry run first. None when there is no such
 * object.
 */
export function dataFillLines(
  source: string,
  target: string,
  data: CompareDataComparison,
): string[] {
  const empty = data.objects.filter(isEmptyInTarget);
  if (empty.length === 0) return [];
  return [
    '  to fill an object the target holds none of, from the source, a dry run first:',
    ...empty.map(
      (object) =>
        `    ${commandOf('clone')} --object ${object.objectApiName} --source ${typedWord(source)} ` +
        `--target ${typedWord(target)} --dry-run`,
    ),
  ];
}
