/**
 * What `sandforge.anonymization.mode` set to `everything` does to the Sync
 * steps of a pipeline VS Code runs: each goes as the Sync page and its
 * schedules run the configuration. A pipeline read none of the setting, and
 * a run of it wrote the names a schedule of the same configuration had
 * replaced back over their pseudonyms, its line saying nothing of it.
 *
 * Nothing here speaks or refuses in the mode `standard`: a step goes, and
 * says what it did, as it always has.
 */

import {
  fileCopyRefusal,
  type RunAnonymizationMode,
  type SyncAnonymizationReport,
  type SyncConfig,
} from '@sandforge/shared';

/** The setting, as its steps name it. */
const SETTING = 'sandforge.anonymization.mode';

/** What has a configuration anonymize in the mode `everything`: its own word, or the setting. */
function askedBy(config: Pick<SyncConfig, 'anonymize'>): string {
  return config.anonymize === true ? 'its configuration says anonymize: true' : `${SETTING} asks`;
}

/**
 * Why a Sync step may not run for the files its configuration copies, or
 * undefined: its run would be refused for them, once the steps before it had
 * written.
 *
 * @param who - The step, as its refusals open on it.
 * @param mode - The mode the editor's setting gives a run.
 */
export function syncFilesProblem(
  who: string,
  config: Pick<SyncConfig, 'anonymize' | 'files'>,
  mode: RunAnonymizationMode,
): string | undefined {
  if (mode !== 'everything' || config.anonymize === false || !config.files) return undefined;
  if (fileCopyRefusal(true, config.files.acceptedAsIs === true) === null) return undefined;
  return (
    `${who} copies the files of its records, and anonymizes the records in the mode ` +
    `everything, as ${askedBy(config)}: a file cannot be anonymized, its content and its name ` +
    'go as the source holds them. Accept under Options on the Sync page that the files are ' +
    'copied as they are, or turn the copy off, and save the configuration.'
  );
}

/** The personal fields a run left as the source holds them, as keys: `Contact.Email`. */
function keysAsReadOf(report: SyncAnonymizationReport): string[] {
  return [report.matchedAsRead, report.keysAsRead].flatMap((kept) =>
    Object.entries(kept ?? {}).flatMap(([object, fields]) =>
      [fields].flat().map((field) => `${object}.${field}`),
    ),
  );
}

/**
 * What a Sync step's line says of the mode its records go in, opening on the
 * separator it follows; empty in the mode `standard`. The mode everything is
 * said of a run, or a simulation, that reports what it anonymized: one that
 * stopped before says nothing of it.
 *
 * @param report - What the run anonymized, or the simulation would.
 */
export function syncModeWords(
  config: Pick<SyncConfig, 'anonymize'>,
  mode: RunAnonymizationMode,
  report: SyncAnonymizationReport | undefined,
): string {
  if (mode !== 'everything') return '';
  if (config.anonymize === false) {
    return (
      '; personal data copied as the source holds it, but for emails and phone numbers unless ' +
      `kept: its configuration says anonymize: false, which ${SETTING} does not change`
    );
  }
  if (report === undefined) return '';
  const keys = keysAsReadOf(report);
  return (
    `; personal data in the mode everything, as ${askedBy(config)}` +
    (keys.length > 0
      ? `, but for the keys that go as the source holds them (${keys.join(', ')})`
      : '')
  );
}
