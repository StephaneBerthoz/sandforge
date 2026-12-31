/**
 * A hash of what a record holds is made under a key, or is made of no value.
 *
 * The journal of a clone held, of each row it sent, a hash made under no key.
 * A row of one field, an email or a phone number, was as good as written down:
 * whoever was handed the journal tried addresses until one gave the hash. So
 * did the note of a restore's call, and what a rewind had read.
 *
 * Every file that hashes under no key is named below, with what it hashes: an
 * id, a name of ours, a setup, a whole file. One that is not named fails: hash
 * a value with `createHmac`, under a key the file that keeps the hash does not
 * hold (`core/common/printKeyFile.ts`), or name the file here with what it
 * hashes when that is no value of a record. A file named that hashes nothing
 * any more fails too.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const FOLDERS = ['packages/extension/src', 'packages/extension/cli', 'packages/shared/src'];

/**
 * A hash under no key: Node's, the one of the shared package, the two of an
 * id, and what a row or a value was sent as, whose caller makes the key.
 */
const UNKEYED = /\b(?:createHash|sha256Hex|hashA|sentValuesDigest|valueDigest|unconfirmedRowOf)\(/;

/** What each file hashes under no key. */
const HASHES = {
  // Whole files, texts we write, and what an archive is checked by.
  'packages/extension/src/core/i18n/packedCatalogue.ts': 'the keys of our own texts',
  'packages/extension/src/modules/autopilot/ComplianceEngine.ts': 'a report, as it is saved',
  'packages/extension/src/modules/checkpoint/checkpointArchive.ts':
    'the files of an archive, which hold the values themselves',
  'packages/extension/src/modules/compare/MetadataCompare.ts': 'a component’s metadata',
  'packages/extension/src/modules/dataops/maskingAttestation.ts': 'an attestation, as it is saved',
  'packages/extension/src/modules/forge/stages/FileCopier.ts':
    'the content of a file, in memory, as the org hashes it',
  'packages/extension/src/modules/frozendataset/datasetDigest.ts': 'the files of a dataset',
  'packages/shared/src/utils/sha256.ts': 'what its callers give it',
  // Setups: rules, options, fields and names of configurations.
  'packages/extension/cli/clone/optionsBegun.ts':
    'the options of a line, which the journal holds as they were typed',
  'packages/extension/cli/env/kinds/common.ts': 'a resource of an environment’s file',
  'packages/extension/src/modules/automation/PipelineRunLock.ts': 'the id of a pipeline',
  'packages/extension/src/modules/automation/TriggerClaims.ts': 'a trigger and its date',
  'packages/extension/src/modules/checkpoint/checkpointFingerprint.ts': 'the fields of an object',
  'packages/extension/src/modules/dataops/maskingLine.ts': 'an org, a template and a filter',
  'packages/extension/src/modules/dataops/maskingWriteAhead.ts': 'an org and a template',
  'packages/extension/src/modules/dataops/slices/runKeyStore.ts': 'a key drawn at random',
  'packages/extension/src/modules/forge/runMaskingKey.ts': 'the path of a journal',
  'packages/extension/src/modules/forge/runFingerprint.ts': 'the setup of a clone',
  'packages/extension/src/modules/frozendataset/otherSasLoads.ts': 'the path of a folder',
  'packages/extension/src/modules/seed/scenario/scenarioRunSidecar.ts': 'a pack of scenarios',
  'packages/extension/src/modules/sync/SyncDelta.ts': 'the scope of a Sync',
  'packages/extension/src/modules/sync/syncRunLock.ts': 'a configuration and its target',
  'packages/shared/src/utils/pipelineFile.ts': 'the steps of a pipeline',
  'packages/shared/src/utils/pipelineStepRules.ts': 'a step of a pipeline',
  // Ids: of records, runs and orgs.
  'packages/extension/src/modules/autopilot/namesDrawnAhead.ts': 'the id of a record',
  'packages/extension/src/modules/checkpoint/remadeRequired.ts': 'the id of a record',
  'packages/extension/src/modules/checkpoint/snapshotIndex.ts': 'the id of a record',
  'packages/extension/src/modules/checkpoint/spooledRunRecords.ts': 'the id of a record',
  'packages/extension/src/modules/dataops/rowsDigest.ts': 'the ids of records',
  'packages/extension/src/modules/forge/ForgeRunStore.ts': 'the id of a record',
  'packages/extension/src/modules/forge/cloneRunRemovals.ts': 'the ids of records',
  'packages/extension/src/modules/forge/journalRecords.ts': 'the id of a record',
  'packages/extension/src/modules/forge/sample/samplePlanStore.ts': 'the ids of a plan',
  'packages/extension/src/modules/forge/sample/sampleRank.ts': 'the id of a record',
  'packages/extension/src/modules/forge/stages/QueryRoots.ts': 'the ids of a query',
  'packages/extension/src/modules/sync/callsOut.ts': 'the id of an org and of a run',
  // A secret drawn at random, told from another by its first digits.
  'packages/extension/src/modules/frozendataset/DeterministicPseudonymizer.ts':
    'the salt of a dataset',
  // Values, and why none of them is one the hash is kept to hide.
  'packages/extension/src/core/common/contactPointLists.ts':
    'an address made up already, to shorten it',
  'packages/extension/src/modules/forge/stages/contactPointForms.ts':
    'an address written to the target, the same in every run for an upsert to find it',
  'packages/extension/src/modules/dataops/MaskingCheckpointStore.ts':
    'what a masking wrote, which the org holds in place of what it replaced; what a restore ' +
    'sends goes under a key (`restoredRowOf`)',
  'packages/extension/src/bridge/handlers/DataOpsHandler.ts':
    'a row read back, against what the masking says it wrote',
  'packages/extension/src/modules/dataops/changedSinceSnapshot.ts':
    'what a masking wrote, and what it read in memory',
  'packages/extension/src/modules/dataops/copiesReadAgain.ts': 'a copy the masking redacted',
  'packages/extension/src/modules/dataops/keptValues.ts': 'what a masking wrote',
  'packages/extension/src/modules/dataops/maskedTexts.ts':
    'two readings of one text, compared in memory and kept nowhere',
  'packages/extension/src/modules/dataops/maskingCallsUnderway.ts':
    'what a masking sends; what a restore sends goes under a key',
  'packages/extension/src/modules/dataops/personMaskedTwice.ts':
    'what a masking left on a contact, beside the backup that holds its values whole',
  'packages/extension/src/modules/dataops/valuesSent.ts': 'what a masking sent, in memory',
  'packages/extension/src/modules/forge/updatesSent.ts':
    'the ids, flags and statuses an update fills in; any other value goes under a key',
  'packages/extension/src/modules/audit/auditTrail.ts':
    'the name of the user a run wrote as, for whoever knows it to tell the entry',
  'packages/extension/src/modules/forge/ForgeInFlight.ts':
    'the rows of a journal a version before 1.96.0 kept, to read them back',
};

/** The sources under `folder`, without the tests and what only they load. */
function sourcesOf(folder) {
  return readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter((file) => !/\.(?:test|fixtures?|d)\.ts$|\/(?:test|testing)\//.test(file));
}

/** A source without its comments, which speak of hashes and make none. */
const codeOf = (file) =>
  readFileSync(join(ROOT, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

const hashing = FOLDERS.flatMap(sourcesOf)
  .filter((file) => UNKEYED.test(codeOf(file)))
  .sort();

test('no file hashes a value under no key without saying what it hashes', () => {
  assert.ok(hashing.length > 30, 'the sources were not read');
  const unnamed = hashing.filter((file) => !(file in HASHES));
  assert.deepEqual(unnamed, [], `hash under a key, or say what is hashed:\n${unnamed.join('\n')}`);
});

test('each file named still hashes something', () => {
  const gone = Object.keys(HASHES).filter((file) => !hashing.includes(file));
  assert.deepEqual(gone, [], `named for a hash it no longer makes:\n${gone.join('\n')}`);
});

test('the prints a run keeps of what it sends are asked for with the key of their journal', () => {
  const written = codeOf('packages/extension/src/modules/forge/insertCallJournal.ts');
  assert.match(written, /const key = store\.printKey\(\);/);
  assert.match(written, /rowFingerprint\(payload, fields, key\)/);
  assert.match(written, /externalIdKey\(payload, upsertField, key\)/);
  assert.match(written, /jobRowKeys\(payloads, key\)/);
});
