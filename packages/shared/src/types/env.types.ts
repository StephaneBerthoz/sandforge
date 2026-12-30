/**
 * An environment as code — the shapes of `sandforge.yaml`, of what SandForge
 * keeps of one environment applied to one org, of what applying it would do,
 * and of how each step ended.
 *
 * The file describes, in a project's repository, the data an environment
 * needs; the target org is always named on the command line, never in the
 * file. Each resource is applied, refreshed and taken back by the script that
 * already does it, so the environment adds no write path of its own: it adds
 * a declared file, a state, a plan and an order.
 *
 * Every shape here is pinned to its zod schema (`schemas/env.schema.ts`) by
 * the types' test: the state is parsed on every read and a file that does not
 * parse is refused, never guessed, so a field one side holds and the other
 * does not would make a state its own writer cannot read back.
 */

import type {
  SavedTemplateMethod,
  SavedTemplateRuleConfig,
} from '../constants/saved-anonymization-templates.js';
import type { UncountedWrites } from './common.types.js';
import type { ForgeTemplateInput } from '../schemas/forge.schema.js';
import type { UsersEmailChoice, UsersPlanUser } from '../schemas/users.schema.js';
import type { ForgeOwnersChoice, ForgeSampleDraw, ForgeTraversalDepth } from './forge.types.js';
import type { MaskingVerdict } from './maskingVerification.types.js';
import type { FieldRule, FieldRuleConfig, SeedRelation, SeedTemplate } from './seed.types.js';

// ─── The file (sandforge.yaml, version 1) ───────────────────────────────────

/** `{ env: NAME }`: a value read from the process environment, by name. */
export interface EnvRef {
  env: string;
}

/** The kinds of org an environment may be applied to: never a production org. */
export type EnvTargetKind = 'scratch' | 'developer' | 'sandbox';

/**
 * A sandbox by its My Domain, `acme--uat`: production's, two dashes, the
 * sandbox's name. A refresh keeps it, where it changes the Organization Id.
 */
export interface EnvMyDomain {
  myDomain: string;
}

/** Which orgs an apply may write to. */
export interface EnvTargets {
  /** Scratch orgs and Developer Edition orgs unless the file says otherwise. */
  kinds: EnvTargetKind[];
  /**
   * The sandboxes an apply may write to, by Organization Id or by My Domain:
   * nothing Salesforce says tells a full copy from a developer sandbox, so
   * each one is listed. A refresh changes the Id, which takes a sandbox
   * listed by it off the list, and keeps the My Domain.
   */
  sandboxes: Array<string | EnvMyDomain>;
  /** Organization Ids, or sandboxes' My Domains, refused whatever else says. */
  protect: Array<string | EnvMyDomain>;
}

/** An org a resource names by its role: an alias, or the variable holding one. */
export interface EnvOrgRole {
  alias: string | EnvRef;
}

/** The checkpoints of the environment's lifecycle. */
export interface EnvCheckpointSettings {
  /** Take one before the first write; `destroy --rewind` returns to it. */
  before?: boolean;
  /** Take one, under this name, once applied; `reset` rewinds to it. */
  after?: false | string;
  /** Fields the checkpoints do not compare, as `Case.Last_Touched__c`. */
  ignoreFields?: string[];
  /** The records each checkpoint holds at most, all objects together: the take's `--max-total`. */
  maxTotal?: number;
  /** Objects the checkpoints leave out, by API name: the take's `--exclude-object`. */
  excludeObjects?: string[];
  /** What `reset` and `destroy --rewind` hold their rewind to. */
  reset?: EnvResetSettings;
}

/**
 * What `reset` and `destroy --rewind` hold their rewind to, reviewed with the
 * file: with `--yes` in a CI step, nobody reads its preview.
 */
export interface EnvResetSettings {
  /**
   * Refuse the rewind while anyone but the user it writes as changed records
   * of the checkpoint's objects in the hour before it: `--refuse-when-active`.
   * True by default on a sandbox or a Developer Edition, false on a scratch org.
   */
  refuseWhenActive?: boolean;
  /** The most records it deletes, gives back and brings back together: `--max-records`. */
  maxRecords?: number;
}

/** Acceptances a resource carries, reviewed in the file: CI has nobody to ask. */
export interface EnvAccept {
  /** Apply although the org runs automation as the records go in. */
  automation?: boolean;
}

/** A forge resource's acceptances: those of every resource, and real data. */
export interface EnvForgeAccept extends EnvAccept {
  /**
   * Clone from a production source without anonymizing what is cloned:
   * real people's data written into the org to fill, reviewed in the file.
   */
  realData?: boolean;
  /**
   * `--accept-unread-classification`: the objects cloned, by API name, although
   * the source org does not say how it classifies their fields: a field it
   * alone names personal is then written as read.
   */
  unreadClassification?: string[];
}

/** A replay resource's acceptances: those of every resource, what DataOps changed since, and what it masks unread. */
export interface EnvReplayAccept extends EnvAccept {
  /**
   * `--accept-unmask`: replay the values a DataOps masking of the
   * checkpoint's org wrote over since it was taken, reviewed in the file.
   */
  unmask?: boolean;
  /** `--accept-erased`: replay a person DataOps erased from it since, or from the org it fills. */
  erased?: boolean;
  /**
   * `--accept-unread-classification`: of a replay that masks, the objects
   * written, by API name, although neither the checkpoint nor the org it fills
   * says how their fields are classified: a field that classification alone
   * names personal is then written as the checkpoint holds it.
   */
  unreadClassification?: string[];
}

/** A field rule's config in a file, with the `referenceField` an older panel saved. */
interface EnvFieldRuleConfig extends FieldRuleConfig {
  /** No run reads it. */
  referenceField?: string;
}

/** A field rule of a seed resource, as the panel saves it. */
interface EnvFieldRule extends Omit<FieldRule, 'config'> {
  config: EnvFieldRuleConfig;
}

/** An object a seed resource writes. */
export interface EnvSeedObject {
  object: string;
  count: number;
  /** Seed's field rules, as the panel saves them. */
  fields?: EnvFieldRule[];
  /** Record types by DeveloperName; several take turns at random. */
  recordTypes?: string[];
  batchSize?: number;
}

/**
 * Where a relation's parents come from: the records the resource writes of
 * `object`; with `existing`, records the org already holds; with `from`, the
 * records another resource of the file created, by their ids.
 */
export interface EnvSeedParents {
  /** The parent object; `from` may name it instead, as `accounts.Account`. */
  object?: string;
  existing?: {
    /** A SOQL WHERE condition, without the keyword. */
    where?: string;
    limit: number;
  };
  /** Another resource of the file, or a resource and an object: `accounts`, `accounts.Account`. */
  from?: string;
  /** With `from`: the most of those records drawn, the first created first. */
  limit?: number;
}

/** How many children each parent receives, as Seed's relations say it. */
export type EnvSeedDistribution =
  | { mode: 'perParent'; count: number }
  | { mode: 'range'; min: number; max: number }
  | { mode: 'ratio'; ratio: number };

/** A lookup of an object the resource writes, filled from parent records. */
export interface EnvSeedRelation {
  /** The lookup, named with its object: `Contact.AccountId`. */
  lookup: string;
  parents: EnvSeedParents;
  distribution: EnvSeedDistribution;
}

/** Records generated by Seed: a built-in template, or objects with counts, rules and relations. */
export interface EnvSeedResource {
  kind: 'seed';
  dependsOn?: string[];
  accept?: EnvAccept;
  /**
   * A built-in template's id, or a template's file of the project, from the
   * folder of the file, as the Seed panel exports one.
   */
  template?: string | { file: string };
  objects?: EnvSeedObject[];
  relations?: EnvSeedRelation[];
  /** The locale the names, addresses and phone numbers are drawn in, as `fr_FR`. */
  locale?: string;
  /** The draws; recorded in the state when left out. */
  seed?: number;
  /** Seed the largest share of every count that fits the target, within `withinMB` when given. */
  fit?: 'share' | { withinMB: number };
  /**
   * The emails and phone numbers the resource sets itself written as it holds
   * them, in place of ones that reach nobody; before what its template's file
   * says of it.
   */
  keepContactPoints?: boolean;
}

/**
 * The record a forge resource clones: by its id, or by its object and a
 * condition its source answers with exactly one row, read at each plan.
 */
export interface EnvForgeRecord {
  id?: string;
  object?: string;
  /** A SOQL condition, without the keyword. */
  where?: string;
}

/**
 * The records a forge resource clones from a query, each with what the clone
 * of that record would copy: those of `object` its condition selects, in the
 * order given — `Id` when none is —, `limit` of them at most.
 */
export interface EnvForgeRecords {
  object: string;
  /** A SOQL condition, without the keyword; every record of the object when absent. */
  where?: string;
  /** An ORDER BY, without the keywords: field paths, each with its direction. */
  orderBy?: string;
  limit: number;
}

/**
 * The dates a sample of the whole org draws its roots in, as `--fit-window`
 * takes them: made (`created`) or last modified (`modified`), from `from`
 * to `to`, each a date or an instant in UTC, or within the last `lastDays`.
 */
export interface EnvForgeFitWindow {
  field: 'created' | 'modified';
  from?: string;
  to?: string;
  lastDays?: number;
}

/**
 * A forge resource's sample of the whole org, each key the `--fit-*` flag of
 * the same name: the MB it may take, its seed, its draw, the window of its
 * roots, the filter of each object's roots, the fields they are stratified by.
 */
export interface EnvForgeFit {
  withinMB?: number;
  seed?: number;
  draw?: ForgeSampleDraw;
  window?: EnvForgeFitWindow;
  where?: Record<string, string>;
  strata?: string[];
}

/** A table a forge resource clones whole, under its condition. */
export interface EnvForgeTable {
  object: string;
  /** A SOQL condition, without the keyword; every row when absent. */
  where?: string;
}

/** An entry of a Forge templates file, by its id. */
export interface EnvForgeTemplateRef {
  /** From the folder of the file, as `.sandforge/forge-templates.json`. */
  file: string;
  id: string;
}

/** The mode everything, as `--anonymize-everything` asks it: `true` alone. */
export interface EnvEverything {
  everything: true;
}

/** Forge's anonymization, as a template holds it, or the mode everything: the file gives one at least. */
export interface EnvForgeAnonymize extends Partial<EnvEverything> {
  presetId?: string;
  /** The method of each category; those left out by their default. Left out with `everything` alone. */
  rules?: NonNullable<ForgeTemplateInput['anonymization']>['rules'];
  fields?: Array<{ objectApiName: string; fieldNames: string[] }>;
}

/** Records cloned by Forge from an org the file names by its role: one record and its graph, or whole tables. */
export interface EnvForgeResource {
  kind: 'forge';
  dependsOn?: string[];
  accept?: EnvForgeAccept;
  /** The org role it clones from: a key of the file's orgs. */
  source: string;
  record?: EnvForgeRecord;
  /** The records a query chooses, each with what the clone of that record would copy. */
  records?: EnvForgeRecords;
  tables?: EnvForgeTable[];
  template?: EnvForgeTemplateRef;
  /**
   * How far discovery walks from the record or the first table, or `all`:
   * the whole org, from no record, no table and no template.
   */
  depth?: ForgeTraversalDepth | 'all';
  /**
   * With `depth: all`, a sample of the whole org that fits the data storage
   * the target has left, within `withinMB` when given, drawn as its other
   * keys say: `--fit share` and the `--fit-*` flags.
   */
  fit?: 'share' | EnvForgeFit;
  customDepth?: number;
  maxNodes?: number;
  anonymize?: EnvForgeAnonymize;
  keepContactPoints?: boolean;
  /**
   * `--owners`: `same`, each record keeping its owner where the target holds
   * the same active user or queue; `me`, the user the clone writes as. Absent,
   * the clone's own default for what it clones.
   */
  owners?: ForgeOwnersChoice;
  /** The most records a run of it may write. */
  maxTotal?: number;
}

/** The dataset a frozen resource loads, pinned: a path outside the repository, its version and its digest. */
export interface EnvFrozenDataset {
  /** From the root, or the variable that holds it. */
  path: string | EnvRef;
  /** Its manifest's version. */
  version: string;
  /** `sha256:` and 64 hexadecimal digits, over the files a load reads. */
  digest: string;
}

/** A Frozen Dataset a person froze beforehand, loaded by `sandforge frozen`. */
export interface EnvFrozenResource {
  kind: 'frozen';
  dependsOn?: string[];
  accept?: EnvAccept;
  /** The Frozen configuration, from the folder of the file: committed, it holds no record. */
  config: string;
  dataset: EnvFrozenDataset;
}

/** A rule of a masking set, as the DataOps panel saves a template's rule. */
export interface EnvMaskingRule {
  /** The field it masks, with its object: `Contact.Email`. */
  fieldPattern: string;
  ruleType: SavedTemplateMethod;
  config?: SavedTemplateRuleConfig;
}

/** A named set of DataOps rules, as `sandforge dataops --rules` takes them. */
export interface EnvMaskingSet {
  rules: EnvMaskingRule[];
}

/**
 * Records the org already holds, masked by DataOps: with the rules of a set
 * of the file's `masking`, or of a template that ships; one object and the
 * records its condition selects, or every object those rules mask.
 */
export interface EnvMaskResource {
  kind: 'mask';
  dependsOn?: string[];
  accept?: EnvAccept;
  /** A set of the file's masking, by its name, or a template that ships, by its id. */
  rules: string | { template: string };
  object?: string;
  /** With `object`: a SOQL condition, without the keyword. */
  where?: string;
  /** Mask in slices, each backed up just before it is masked: `--slices`. */
  slices?: boolean;
  /** The most records of an object its snapshot holds, a slice's in slices: `--max-records`. */
  maxRecords?: number;
  /** With `slices`: the most requests a run sends, its connection among them, `--max-requests`. */
  maxRequests?: number;
  /**
   * Delete the field history of the fields it masks, for the records it masks,
   * and the posts of their feed that hold a value of them: `--purge-history`.
   */
  purgeHistory?: boolean;
  /** With it, the posts people commented on, their comments with them: `--purge-commented-posts`. */
  purgeCommentedPosts?: boolean;
  /** Once a run ended, read again by Id the records it masked against its snapshot: `--verify`. */
  verify?: boolean;
}

/**
 * What a user is set up with, all but who it is: a users resource's
 * `defaults`, and each of its users beside its username. Absent, a key
 * leaves the user as it is; a user's key replaces the defaults' whole.
 */
export interface EnvUserSettings {
  /** `restore` takes off the `.invalid` the copy added: its owner confirms it by a link. */
  email?: UsersEmailChoice;
  active?: boolean;
  frozen?: boolean;
  /** `Profile.Name`, exact, in the org's language for a standard profile. */
  profile?: string;
  /** `PermissionSet.Name`, its API name. */
  permissionSets?: string[];
  /** `PermissionSetGroup.DeveloperName`. */
  permissionSetGroups?: string[];
  /** `Group.DeveloperName` of a public group or a queue. */
  groups?: string[];
}

/** One user of a users resource: production's username, or the sandbox's whole. */
export interface EnvUser extends EnvUserSettings {
  username: string;
}

/**
 * The users of a sandbox handed back to its testers, set up by `sandforge
 * users` before every other resource and taken back after them all: it takes
 * no `dependsOn`, and none names it.
 */
export interface EnvUsersResource {
  kind: 'users';
  accept?: EnvAccept;
  defaults?: EnvUserSettings;
  users: EnvUser[];
}

/**
 * The checkpoint a replay resource replays, by one form: its `id`; its
 * `name`, the newest of that name of this sandbox before its refresh, or of
 * the org role `from` names; or a `file` with `keyEnv`, the name of the
 * variable that holds its key.
 */
export interface EnvReplayCheckpoint {
  id?: string;
  name?: string;
  /** From the root, or the variable that holds it. */
  file?: string | EnvRef;
  /** The name of the variable that holds the file's key: never the key. */
  keyEnv?: string;
}

/**
 * A checkpoint replayed by `sandforge checkpoint replay`, its choices each
 * under its flag's name, and taken back by the replay's own removal.
 */
export interface EnvReplayResource {
  kind: 'replay';
  dependsOn?: string[];
  accept?: EnvReplayAccept;
  checkpoint: EnvReplayCheckpoint;
  /** With `checkpoint.name`: the org role the checkpoint of that name was taken of. */
  from?: string;
  /** `--objects`. */
  objects?: string[];
  /** `--exclude-object`. */
  excludeObjects?: string[];
  /** `--owners`. */
  owners?: 'same' | 'me';
  /** `--custom-settings`. */
  customSettings?: boolean;
  /** `--mask`; `{ everything: true }`, `--anonymize-everything`. */
  mask?: boolean | EnvEverything;
  /** `--keep-contact-points`. */
  keepContactPoints?: boolean;
  /** `--max-records`. */
  maxRecords?: number;
}

/** A resource of the file. Version 1 holds the `seed`, `forge`, `frozen`, `mask`, `users` and `replay` kinds. */
export type EnvResource =
  | EnvSeedResource
  | EnvForgeResource
  | EnvFrozenResource
  | EnvMaskResource
  | EnvUsersResource
  | EnvReplayResource;

/** What the endpoints audit reads beside what SandForge deduces of production. */
export interface EnvAuditEndpoints {
  /** Production's hosts beside its own: the ERP, the middleware, each a name alone. */
  productionHosts?: string[];
  /** Fields of Custom Metadata Types or Custom Settings that hold a URL, as `Object.Field`. */
  fields?: string[];
}

/** The audits an apply reads once it wrote, and `env audit` reads: nothing written. */
export interface EnvAudits {
  schedules?: boolean;
  endpoints?: boolean | EnvAuditEndpoints;
  handoff?: boolean;
}

/** `sandforge.yaml`, version 1, as read: defaults in place, variables as written. */
export interface EnvFile {
  version: 1;
  name: string;
  description?: string;
  targets: EnvTargets;
  orgs: Record<string, EnvOrgRole>;
  checkpoint?: EnvCheckpointSettings;
  /** The mode everything, of every `forge` and `replay` resource, whatever each says of its own. */
  anonymize?: EnvEverything;
  /** Named sets of DataOps rules, which mask resources name. */
  masking: Record<string, EnvMaskingSet>;
  resources: Record<string, EnvResource>;
  /** The audits read once applied, and by `env audit`. */
  audits?: EnvAudits;
}

/**
 * What a mask resource runs: the rules `sandforge dataops` is given, held to
 * the schema the DataOps panel's save goes through — a set's as a rules file,
 * or a template that ships by its id —, and what it masks.
 */
export interface EnvMaskRun {
  /** Where its rules come from: a set of the file's masking, or a template that ships. */
  source: { set: string } | { template: string };
  /** The rules, named as the store saves them: the set's, or the template's as it ships. */
  rules: { name: string; rules: EnvMaskingRule[] };
  object?: string;
  where?: string;
  /**
   * Mask although the org runs automation as the records are written over
   * (`accept.automation`): the script's `--accept-automation`. Absent, a
   * masking that fires something is refused before it writes.
   */
  acceptAutomation?: boolean;
  /** In slices, each backed up just before it is masked: the script's `--slices`. */
  slices?: boolean;
  /** The records a snapshot, or a slice, holds: the script's `--max-records`. */
  maxRecords?: number;
  /** The most requests a run in slices sends: the script's `--max-requests`. */
  maxRequests?: number;
  /** Delete the field history and the feed posts of what it masks: the script's `--purge-history`. */
  purgeHistory?: boolean;
  /** With them, the posts people commented on: the script's `--purge-commented-posts`. */
  purgeCommentedPosts?: boolean;
  /**
   * Read again by Id, once the run ended, the records it masked against the
   * snapshot it took: the script's `--verify`.
   */
  verify?: boolean;
}

/**
 * What a seed resource runs: the template `sandforge seed` is given as a file,
 * converted from the resource and checked by Seed's own payload schema, and
 * the flags given beside it.
 */
export interface EnvSeedRun {
  /** The template, but for the relations whose parents another resource created: see `draws`. */
  template: SeedTemplate;
  locale?: string;
  seed?: number;
  /** Record types by object, by DeveloperName. */
  recordTypes?: Record<string, string[]>;
  /** The fit the file asks: `--fit share`, and `--fit-within` when it gives `withinMB`. */
  fit?: { withinMB?: number };
  acceptAutomation: boolean;
  /**
   * The relations whose parents are the records another resource created,
   * handed to the seed by their ids once that resource has run: what the
   * template is given before each dry run and each run.
   */
  draws?: EnvSeedDraw[];
}

/** A relation of a seed resource whose parents another resource of the file created. */
export interface EnvSeedDraw {
  /** Its place among the resource's relations, as the file lists them. */
  at: number;
  /** The relation, all but its parents. */
  relation: Omit<SeedRelation, 'parents'>;
  /** The resource whose records the parents are. */
  from: string;
  /** The most of those records drawn, the first created first; at most 2,000 in any case. */
  limit?: number;
}

/**
 * What a frozen resource loads: the committed configuration, checked by
 * Frozen's own schema, which the environment gives the folders it keeps the
 * loads in and the dataset is read from; and the dataset, pinned.
 */
export interface EnvFrozenRun {
  /** The configuration's file, from the folder of the file. */
  configFile: string;
  /** What it holds, checked; without `sasDir` and `datasetDir`, which the environment sets. */
  config: Record<string, unknown>;
  dataset: EnvFrozenDataset;
}

/**
 * What a forge resource runs: the template `sandforge clone` is given as a
 * file, exported from the resource and checked by Forge's own template
 * schema, and what it clones, which the line names beside it.
 */
export interface EnvForgeRun {
  /** The org role it clones from. */
  source: string;
  /**
   * What a clone of a record or of tables takes: an exported template, the
   * file's choices over its own. None for a clone of the whole org, which
   * takes no template (`wholeOrg`).
   */
  template?: ForgeTemplateInput;
  /**
   * A clone of the whole org (`depth: all`): whether it anonymizes, each
   * category by its default method, keeps contact points, and the sample of
   * it that fits the target it asks (`fit`): `--fit share`, and the
   * `--fit-*` flag of each key it gives.
   */
  wholeOrg?: {
    anonymize: boolean;
    /** In the mode everything. Only when asked: a fingerprint is of what stands here. */
    everything?: true;
    keepContactPoints: boolean;
    fit?: EnvForgeFit;
    /** `--owners`, when the file gives it. */
    owners?: ForgeOwnersChoice;
  };
  /** One record, by its id or by the query read at each plan; or the tables. */
  record?: EnvForgeRecord;
  /** The records a query chooses, each with what the clone of that record copies: `--query`. */
  records?: EnvForgeRecords;
  tables?: EnvForgeTable[];
  /** The most records a run may write, the file's; the plan's count holds it lower. */
  maxTotal?: number;
  acceptAutomation: boolean;
  /** A production source cloned without anonymization: accepted in the file. */
  acceptRealData: boolean;
  /** The objects cloned without the source's classification of their fields. Only when accepted. */
  acceptUnreadClassification?: string[];
}

// ─── The state (state.json, version 1) ──────────────────────────────────────

export type EnvResourceKind = 'seed' | 'forge' | 'frozen' | 'mask' | 'users' | 'replay';

/** The script that applies, refreshes and destroys each kind of resource: a replay's, the checkpoint script. */
export type EnvScript =
  | 'sandforge-seed'
  | 'sandforge-clone'
  | 'sandforge-frozen'
  | 'sandforge-dataops'
  | 'sandforge-users'
  | 'sandforge-checkpoint';

/**
 * Where a resource stands. `applying` and `destroying` are written before the
 * script is started, so a process killed anywhere leaves a state that names
 * the run, and the run's own file names what it wrote.
 */
export type EnvResourceStatus =
  | 'applying'
  | 'applied'
  | 'partial'
  | 'failed'
  | 'destroying'
  | 'destroyed';

/** What a run created of one object, and what the org refused. */
export interface EnvRunObject {
  objectApiName: string;
  created: number;
  refused: number;
  /**
   * A masking's: the records it masked. A state written before
   * `nothingToMask` was kept counts those with nothing to mask in it.
   */
  masked?: number;
  /** A masking's: the records it went through that held nothing to mask, when there are any. */
  nothingToMask?: number;
}

/** One run of a resource's script, pointing at what the run itself keeps. */
export interface EnvRun {
  /** The run's rank among its resource's runs, from 1. */
  n: number;
  script: EnvScript;
  /** Seed's run id, given by the environment. */
  runId?: string;
  /** `runs/<resource>/<n>.summary.json`, from the state's folder. */
  summary?: string;
  /** `frozen/<resource>`, from the state's folder. */
  sas?: string;
  /** A mask's DataOps snapshot. */
  snapshotId?: string;
  /** A seed's draws. */
  seed?: number;
  /** On the org's clock. */
  startedAt: string;
  endedAt?: string;
  exitCode?: number;
  objects: EnvRunObject[];
  /** Taken back whole by a removal: a later removal of the resource skips it. */
  takenBack?: true;
}

/** What the state keeps of one resource. */
export interface EnvResourceState {
  kind: EnvResourceKind;
  /** The canonical fingerprint it was applied from. */
  fingerprint: string;
  dependsOn: string[];
  status: EnvResourceStatus;
  /** The last is current; earlier ones are runs a replace took back. */
  runs: EnvRun[];
  /**
   * Rebuilt by `state recover` from its run files, which do not say what it
   * was applied from: the next plan replaces it.
   */
  recovered?: true;
}

/**
 * One environment applied to one org: ids, counts and dates, never a
 * record's values, so it may be cached as the scripts' run files are.
 */
export interface EnvState {
  version: 1;
  /** The file's name. */
  env: string;
  /** Set at the first apply: a state found under another org, or made again, is told apart. */
  lineage: string;
  /** One more on every write: a plan names the serial it was made against. */
  serial: number;
  sandforgeVersion: string;
  /** When the state was last written, by this machine's clock. */
  updatedAt: string;
  org: {
    organizationId: string;
    kind: EnvTargetKind;
    username: string;
    alias?: string;
    /**
     * The host the org answered on, its My Domain's: a refresh keeps it, so a
     * state of another Id under the same host proves the org refreshed. None
     * in a state written before 1.82, which proves nothing.
     */
    host?: string;
  };
  /** The resolved, canonical file it was last applied from. */
  file: { digest: string };
  /** Checkpoint ids in the shared store. */
  checkpoints?: { before?: string; after?: string };
  resources: Record<string, EnvResourceState>;
}

// ─── The plan ────────────────────────────────────────────────────────────────

/**
 * What applying does to a resource: runs it (`create`), nothing (`keep`, and
 * `drifted` unless asked), takes its runs back and runs it again
 * (`replace`), takes them back (`delete`), or refuses the whole apply before
 * its first write (`blocked`).
 */
export type EnvActionKind = 'create' | 'keep' | 'replace' | 'delete' | 'drifted' | 'blocked';

/** Which of an org's daily email limits a count is held to. */
export type EnvEmailLimit = 'SingleEmail' | 'DailyWorkflowEmails';

/** One object of a planned action. */
export interface EnvPlanObject {
  object: string;
  /** Records a create or a replace would write: its dry run's count. */
  wouldCreate?: number;
  /**
   * `wouldCreate` is the most it writes, not its count: its records hang from
   * records a resource that runs first in the same apply writes, which its
   * dry run could not read.
   */
  atMost?: true;
  /** Records of an earlier apply the org still holds as written. */
  present?: number;
  /** Records of an earlier apply deleted since. */
  gone?: number;
  /** Records of an earlier apply someone changed since. */
  changed?: number;
}

/** What one action takes of the org's day. */
export interface EnvActionGates {
  apiRequests?: number;
  storageBytes?: number;
  emails?: Array<{ limit: EnvEmailLimit; emails: number }>;
  /**
   * The emails Salesforce sends to people as a users resource is applied —
   * the link of each address asked back —, which only the line accepts.
   */
  emailsToPeople?: number;
}

/**
 * A relation whose parents are the records another resource created: how many
 * there are, once that resource has run; absent while it runs in the same
 * apply, before which nobody knows.
 */
export interface EnvActionDraw {
  /** The lookup, named with its object: `Contact.AccountId`. */
  lookup: string;
  from: string;
  object: string;
  parents?: number;
}

/**
 * Records of one object a resource's earlier runs wrote in a lower
 * anonymization mode than it goes in now, which stay in the org with the
 * personal data they were written with: changed since, or holding what
 * someone added.
 */
export interface EnvPersonalDataLeft {
  object: string;
  records: number;
}

/** One resource's line of a plan. */
export interface EnvAction {
  resource: string;
  kind: EnvResourceKind;
  action: EnvActionKind;
  why: string;
  objects: EnvPlanObject[];
  /** The relations whose parents another resource created. */
  draws?: EnvActionDraw[];
  gates?: EnvActionGates;
  refusal?: string;
  /**
   * The codes of what `refusal` says, each as its script names it
   * (`AUTOMATION_NOT_ACCEPTED`), where its scripts give them: a destroy's.
   */
  refusalCodes?: string[];
  /**
   * What the org holds of it could not be read: whether it holds it as
   * applied is not known, which `--fail-on-drift` takes for drift.
   */
  heldUnread?: true;
  /** Of a drifted resource, the codes of what would refuse its replace now, where something would. */
  replaceRefusalCodes?: string[];
  /**
   * What stays with the personal data a lower mode wrote: once replaced, of a
   * replace; in the org now, of a drifted resource.
   */
  personalDataLeft?: EnvPersonalDataLeft[];
  /**
   * Of a forge resource kept or drifted, the personal fields a version before
   * 1.96.0 copied as the source holds them while it was asked to anonymize
   * them, by object; none named of an object whose run did not say which.
   */
  personalFieldsCopied?: Record<string, string[]>;
  /** What the plan says of it beside why: a production source's data, and what is done to it. */
  notes?: string[];
  /** A users resource's: each user, its address as read, and what applying would change. */
  users?: UsersPlanUser[];
}

/** A checkpoint of the environment's lifecycle: taken before the first write, or once applied. */
export type EnvCheckpointStep = 'before' | 'after';

/** A refusal the checkpoint script gives, in its own code and words. */
export interface EnvCheckpointRefusal {
  code: string;
  message: string;
}

/**
 * A checkpoint an apply takes, as its plan says it: under which name, what
 * the checkpoint script estimates it costs, and what refuses it now — which
 * refuses the apply before its first write.
 */
export interface EnvPlanCheckpoint {
  step: EnvCheckpointStep;
  name: string;
  /** The checkpoint script's own estimate of the take. */
  estimate?: { records: number; apiRequests: number; seconds: number; bytes: number };
  refusal?: EnvCheckpointRefusal;
  /** Why it was not estimated: --quick, or the script gave no answer. */
  unread?: string;
}

/**
 * The whole org against the checkpoint taken after the last apply, as the
 * checkpoint script's own preview reads it.
 */
export interface EnvPlanDrift {
  checkpoint: string;
  /** The org differs from it among the objects and fields it compares. */
  differs: boolean;
  /** What a rewind to it would do now. */
  toDelete?: number;
  toGiveBack?: number;
  toBringBack?: number;
  /** Why the org could not be compared with it: never taken for one that does not differ. */
  unread?: string;
}

/**
 * The day's budget, summed across the resources a plan writes. What the org
 * has left is absent when its `/limits` did not say, and `unread` says why.
 */
export interface EnvPlanGates {
  apiRequests: {
    estimate: number;
    leftToday?: number;
    /** A script whose dry run gives no estimate leaves the sum short of the truth. */
    partial: boolean;
    /** What the sum leaves out, each named: a dry run not run, a removal's requests. */
    notCounted?: string[];
    unread?: string;
  };
  storage: {
    bytes: number;
    /** What the gate counts as left, in bytes: what the org says, less what `said` names. */
    left?: number;
    /**
     * What the org says it has left, of how much, in MB, and what was taken
     * off it when that counted: what runs from this machine wrote that it has
     * not counted yet, and the half MB its rounding may hide.
     */
    said?: {
      remainingMB: number;
      maxMB: number;
      uncountedWrites?: UncountedWrites;
      roundingMB?: number;
    };
    unread?: string;
  };
  emails: Array<{ limit: EnvEmailLimit; emails: number; left?: number }>;
  /**
   * The emails Salesforce would send to people, all users resources
   * together, and whether the line accepted them. None in a plan made
   * before 1.82.
   */
  emailsToPeople?: { count: number; accepted: boolean };
  /**
   * The resources whose act a sandbox marked Staging is asked about first, as
   * the panel asks it: records deleted there, a replay, accesses taken back,
   * more than 10,000 records written; and whether that was accepted. None
   * where nothing is asked, nor in a plan made before 1.96.
   */
  staging?: { resources: string[]; accepted: boolean };
}

/**
 * The state of this environment this machine kept under another
 * Organization Id of the same host: the org was refreshed since, and the
 * apply starts anew, that state set aside, kept.
 */
export interface EnvPlanRefreshed {
  organizationId: string;
  serial: number;
  updatedAt: string;
  /** Where it is kept, set aside. */
  setAside: string;
}

/** A refusal with its code, as `refused` carries it in every script's `--json`. */
export interface EnvRunRefusal {
  code: string;
  message: string;
}

/** What applying the file to an org would do; writes nothing, to the org or the state. */
export interface EnvPlan {
  env: string;
  org: { organizationId: string; kind: EnvTargetKind; alias?: string; host?: string };
  state: { found: boolean; serial?: number; refreshed?: EnvPlanRefreshed };
  /** In the order apply runs them. */
  actions: EnvAction[];
  totals: {
    create: number;
    keep: number;
    replace: number;
    delete: number;
    drifted: number;
    blocked: number;
  };
  gates: EnvPlanGates;
  /** The checkpoints an apply takes, in the order it takes them. */
  checkpoints?: EnvPlanCheckpoint[];
  /** The whole org against the checkpoint taken after the last apply. */
  drift?: EnvPlanDrift;
  /** What a real apply would meet now. */
  refusal?: string;
  /** The codes of what `refusal` says, where its scripts give them: a destroy's. */
  refusalCodes?: string[];
  /**
   * Of `plan --json`, the refusal a real apply meets first, with its code, as
   * every script's answer says it; the others under `alsoRefused`.
   */
  refused?: EnvRunRefusal;
  alsoRefused?: EnvRunRefusal[];
  /** Of `plan --json`, what a real apply would be refused for, as a dry run says it. */
  wouldBeRefused?: string[];
  /** The code of each of `wouldBeRefused`, in its order. */
  wouldBeRefusedCodes?: string[];
  /** Made with `--quick`: no dry run, no removal preview, so no count of what the org holds. */
  quick?: true;
  /** What the plan says without refusing: an apply under way, a scratch org with no state. */
  warnings?: string[];
}

// ─── How each step ended ─────────────────────────────────────────────────────

/** A step runs a resource's script, or takes a run of it back. */
export type EnvStepPhase = 'run' | 'remove';

/** One object of a step, as the script answered. */
export interface EnvStepObject {
  object: string;
  created: number;
  refused: number;
  deleted: number;
  kept: number;
  /**
   * Of `kept`, beside the `refused`, those a removal that takes what changed
   * since too keeps all the same: they go with a record the org refused, or
   * what hangs from them could not be read. Absent when there are none.
   */
  keptRegardless?: number;
  /** A masking's: the records it masked, or left masked once destroyed. */
  masked?: number;
  /** A masking's: the records it went through that held nothing to mask, when there are any. */
  nothingToMask?: number;
  reason?: string;
}

/**
 * What the verification of a masking run found, as its attestation says it:
 * its verdict, the attestation itself — counts and names, never a value nor
 * a record Id — and the SHA-256 of its JSON; or why it said nothing.
 */
export type EnvStepVerification =
  | {
      verdict: MaskingVerdict;
      /** The SHA-256 of the attestation's JSON, as its file holds it. */
      sha256: string;
      attestation: Record<string, unknown>;
    }
  | { unread: string };

/** One spawned script, and how it ended. */
export interface EnvStepResult {
  resource: string;
  /** The plan's action the step serves. */
  action: EnvActionKind;
  phase: EnvStepPhase;
  /** The rank of the run the step ran, or took back. */
  run: number;
  script: EnvScript;
  exitCode: number;
  /** The resource's status once the step ended. */
  status: EnvResourceStatus;
  summary?: string;
  objects: EnvStepObject[];
  /** The script's own `--json` answer, as it gave it. */
  answer?: unknown;
  /**
   * What refused or failed the step, in its script's own words: its `--json`
   * answer's where it gives one, else the last line it said on stderr that
   * says why.
   */
  refusal?: string;
  /**
   * Why a run its script ended is partial all the same, in the apply's words:
   * what its verification found, or a count short of its dry run's. Of the
   * resource, never of one of its objects.
   */
  reason?: string;
  /**
   * What a masking run says beside how it ended: the records of other objects
   * tied to those it masked, which keep what they hold.
   */
  notes?: string[];
  /**
   * A masking run's: the snapshot of the values it wrote over, taken before
   * its first write, kept on this machine until destroy deletes it. Of the
   * resource, never of one of its objects.
   */
  snapshot?: string;
  /** A masking run asked to verify itself (`verify: true`): what its verification found. */
  verification?: EnvStepVerification;
}

/**
 * A checkpoint step of an apply or a destroy, and how the checkpoint script
 * ended it: a take before the first write or once applied, or the deletion
 * of one the environment no longer needs.
 */
export interface EnvCheckpointStepResult {
  step: EnvCheckpointStep | 'delete';
  /** The checkpoint taken, or deleted. */
  checkpoint?: string;
  exitCode: number;
  /** What refused or failed it, in the checkpoint script's words. */
  refusal?: string;
  /** The checkpoint script's own `--json` answer, as it gave it. */
  answer?: unknown;
}

/** What `apply` and `destroy` answer with `--json`. */
export interface EnvRunResult {
  plan: EnvPlan;
  steps: EnvStepResult[];
  /** The checkpoints taken and deleted, in order. */
  checkpoints?: EnvCheckpointStepResult[];
  /** Resources no step ran for, each with why: a dependency left partial, a stop before them. */
  skipped?: Array<{ resource: string; why: string }>;
  /**
   * Of an apply, the resources that go in a higher anonymization mode than
   * runs of theirs were written in, and what of those stays in the org:
   * while there is any, the apply ends partial.
   */
  personalDataLeft?: Array<{
    resource: string;
    objects: EnvPersonalDataLeft[];
    /** How many stay, why, and the line that takes them back. */
    message: string;
  }>;
  status: 'success' | 'partial' | 'failure' | 'cancelled';
  /** Why nothing was done, when it was refused before its first step. */
  refusal?: string;
  /**
   * The codes of what `refusal` says, where they are known: its plan's, each
   * as the script whose preview refused names it, or this command's own
   * (`LOCKED`, `STATE_MOVED`). A pipeline read them on stderr alone.
   */
  refusalCodes?: string[];
  /** Of `--json`, the first of those refusals with its code; the others under `alsoRefused`. */
  refused?: EnvRunRefusal;
  alsoRefused?: EnvRunRefusal[];
  /** The state as the run left it: a destroy that took everything back keeps it, every resource destroyed. */
  state: { serial: number };
  /** The audits the file asks, read once the apply wrote. */
  audits?: EnvAuditResult;
  /** What the apply says beside what it did: that git may commit the folder its files are kept in. */
  notes?: string[];
  /**
   * The handoff note the apply wrote, and beside it the attestation of each
   * masking it verified, in JSON and in Markdown, with the SHA-256 of its JSON.
   */
  handoff?: {
    path: string;
    attestations?: Array<{ resource: string; json: string; markdown: string; sha256: string }>;
  };
}

/** A scheduled job, as an audit names it: never by its owner's address. */
export interface EnvAuditJob {
  /** In the inventory before and not now; run as a user who can no longer; not in the inventory before. */
  status: 'gone' | 'frozen' | 'inactive' | 'new';
  /** `CronJobDetail.Name`. */
  name: string;
  /** As Setup names it: Scheduled Apex, Batch Job… */
  type: string;
  cronExpression?: string;
  /** The username of the user it runs as. */
  owner?: string;
  nextFireTime?: string;
}

/** A place that still names production, and why that host is production's. */
export interface EnvAuditEndpoint {
  source: 'namedCredential' | 'remoteSite' | 'outboundMessage' | 'field';
  /**
   * The Named Credential's or the Remote Site's name; an outbound message's
   * as `Object.Name`; a field's as `Object.Record.Field`.
   */
  name: string;
  /** Its scheme, host and path alone: never its query, nor credentials. */
  url: string;
  host: string;
  why: 'listed' | 'myDomain' | 'lightning' | 'site' | 'login';
}

/**
 * What `env audit --json` answers, and an apply that read the audits once it
 * wrote. Each audit was read, and nothing written; one not read says why.
 */
export interface EnvAuditResult {
  org: { organizationId: string; kind: EnvTargetKind; alias?: string; host?: string };
  /** When it was read, on the org's clock. */
  at: string;
  apiRequests: number;
  /** Open, All email; closed, System email only or No access, which no API tells apart. */
  deliverability?: { read?: 'open' | 'closed'; unread?: string };
  schedules?: {
    /** The jobs the org holds now. */
    now: number;
    /** The inventory compared against, and whether it is of the sandbox before its refresh. */
    against?: { savedAt: string; organizationId: string; refreshed: boolean };
    jobs: EnvAuditJob[];
    kept: number;
    /** Where `--save` kept the inventory read now. */
    saved?: string;
    unread?: string;
  };
  endpoints?: {
    /** The hosts compared against: those deduced, login.salesforce.com, and the file's. */
    productionHosts: string[];
    found: EnvAuditEndpoint[];
    /** Why no host was deduced: the org's host is not a sandbox's. */
    notDeduced?: string;
    unread?: string;
  };
  /** What `--fail-on-findings` exits 3 on. */
  findings: number;
}

/**
 * The places of an org that still name its production, as the endpoints
 * audit answers them: an env audit's, and a run's read before it writes.
 */
export type ProductionEndpoints = NonNullable<EnvAuditResult['endpoints']>;

/**
 * Whether the checkpoint script offers to undo a rewind, as it offers it:
 * until when, and the line that does; or why it does not.
 */
export type EnvRewindUndo =
  | { offered: true; until: string; line: string }
  | { offered: false; why: string };

/**
 * What `reset` and `destroy --rewind` answer with `--json`: the org rewound
 * to a checkpoint of the environment by the checkpoint script, what it read
 * before its question, how it ended, and whether it can be undone.
 */
export interface EnvRewindResult {
  env: string;
  org: { organizationId: string; kind: EnvTargetKind; alias?: string };
  /** `reset`, to the checkpoint taken after the last apply; `destroy`, to the one taken before the first. */
  verb: 'reset' | 'destroy';
  checkpoint: { step: EnvCheckpointStep; id: string; name?: string; takenAt?: string };
  /** What the rewind counted before its question, and who last changed it; none with `--yes`. */
  preview?: {
    toDelete: number;
    toGiveBack: number;
    toBringBack: number;
    /** By the name of each user, the records to delete or give back they last changed. */
    lastChangedBy: Record<string, number>;
  };
  /**
   * What the rewind was held to: refused while people other than the user it
   * writes as changed records in the hour before it, and the most records it
   * deletes, gives back and brings back together.
   */
  held?: { refuseWhenActive: boolean; maxRecords?: number };
  /** The rewind's own exit code: 0, 1, 3, 4, or a stop's. */
  exitCode: number;
  status: 'success' | 'partial' | 'unstable' | 'failure' | 'cancelled';
  /** The checkpoint script's own `--json` answer, as it gave it. */
  answer?: unknown;
  undo: EnvRewindUndo;
  /** Why nothing was rewound, when it was refused before the rewind. */
  refusal?: string;
  /**
   * The code of what `refusal` says: the lock's or the state's (`LOCKED`,
   * `STATE_MOVED`), or the checkpoint script's (`PEOPLE_ACTIVE`,
   * `TOO_MANY_TO_REWIND`, `RECREATE`…). A pipeline read the sentence alone.
   */
  refusalCodes?: string[];
  /** Of `--json`, the first of those refusals with its code; the others under `alsoRefused`. */
  refused?: EnvRunRefusal;
  alsoRefused?: EnvRunRefusal[];
  /** The removals of the users resources once destroy --rewind rewound the org: no checkpoint holds a user. */
  steps?: EnvStepResult[];
  /** The checkpoints deleted once the environment was taken back: destroy --rewind's. */
  deleted?: EnvCheckpointStepResult[];
  state: { serial: number };
}

// ─── What the other verbs answer ─────────────────────────────────────────────

/** One refusal or warning of the file, where it stands. */
export interface EnvIssue {
  /** Where in the file, as a line names it: `resources.accounts.objects[0].count`. */
  path: string;
  resource?: string;
  message: string;
}

/** What a verb refused before it read or wrote anything, as `--json` answers it. */
export interface EnvRefusalAnswer {
  refusal: {
    /** What refused, in a word a pipeline reads: PRODUCTION, NOT_LISTED, LOCKED… */
    code: string;
    message: string;
    /** The file's refusals, each where it stands. */
    issues?: EnvIssue[];
  };
  /** Of `--json`, the same refusal, under the key every other script answers under. */
  refused?: EnvRefusalAnswer['refusal'];
}

/** What `validate --json` answers: the file checked offline, or why it is not valid. */
export interface EnvValidation {
  file: string;
  valid: boolean;
  /** Present when valid. */
  env?: string;
  /** In the order apply runs them. */
  resources?: Array<{
    name: string;
    kind: EnvResourceKind;
    dependsOn: string[];
    /** The org role a forge resource clones from. */
    source?: string;
    /** The objects it writes; a forge resource's are counted by its dry run alone. */
    objects: Array<{ object: string; count?: number }>;
  }>;
  /** The variables the file reads, and whether this process has each set. */
  variables?: Array<{
    name: string;
    /** The org role whose alias it holds. */
    role?: string;
    /** The frozen resource whose dataset's path it holds. */
    resource?: string;
    set: boolean;
  }>;
  issues: EnvIssue[];
  warnings: EnvIssue[];
}

/** What `init --json` answers: the first file it wrote, and the line that plans it. */
export interface EnvInitResult {
  file: string;
  env: string;
  /** Its one seed resource. */
  resource: string;
  /** The built-in Seed template that resource names. */
  template: string;
  /** The org `--org` named, typed live; absent without it. */
  org?: { alias: string; kind: EnvTargetKind };
  /** How the file lists that org, a sandbox: by its My Domain, or by its Organization Id. */
  listed?: { myDomain: string } | { organizationId: string };
  /** The line that plans it, writing nothing. */
  next: string;
}

/** One state kept on this machine, as `state --json` lists it. */
export interface EnvStateListEntry {
  env: string;
  organizationId: string;
  alias?: string;
  kind?: EnvTargetKind;
  serial?: number;
  resources?: Record<string, EnvResourceStatus>;
  updatedAt?: string;
  expiresAt?: string;
  /** Why the state is not used: it does not parse, or names another org. */
  damaged?: string;
}

/** What `state --json` answers: the states kept on this machine, and those it deleted on their date. */
export interface EnvStateList {
  journalDir: string;
  states: EnvStateListEntry[];
  expired: Array<{ env: string; organizationId: string; alias?: string; expiresAt: string }>;
}

/** What `state recover` rebuilt of one resource from its run files. */
export interface EnvRecoveredResource {
  kind: EnvResourceKind;
  status: EnvResourceStatus;
  /** The ranks of its runs, in the order they ran. */
  runs: number[];
  /** Those a removal's own record says it took back whole. */
  takenBack: number[];
  /** Whether the file still has it: one it no longer has, the next plan deletes. */
  inFile: boolean;
}

/**
 * What `state recover --json` answers: the state rebuilt from the run files
 * the journal directory keeps, at serial 1 under a lineage of its own.
 */
export interface EnvRecoverResult {
  env: string;
  org: { organizationId: string; kind: EnvTargetKind; alias?: string };
  state: { serial: number; lineage: string };
  /** Where a state that did not read was set aside, kept, never deleted. */
  setAside?: string;
  resources: Record<string, EnvRecoveredResource>;
  /** The checkpoints a file of the store proves the environment's. */
  checkpoints: { before?: string; after?: string };
  /** What could not be linked, each in words. */
  notLinked: string[];
}

// ─── Saved plans ─────────────────────────────────────────────────────────────

/** The switches of the line a plan was made with: those `apply --plan` applies it with. */
export interface EnvSavedPlanLine {
  replace: string[];
  replaceDrifted: boolean;
  acceptAutomation: boolean;
  /**
   * `--accept-emails`: the emails the target's automation sends as the
   * resources are written, accepted for an org that delivers them all — never
   * lifted by `acceptAutomation`. Absent from a plan saved before it was
   * asked, which accepts none.
   */
  acceptEmails?: boolean;
  acceptNoState: boolean;
  /**
   * `--accept-user-emails`: the emails Salesforce sends to people as a users
   * resource is applied. Absent from a plan saved before 1.82, which accepts
   * none.
   */
  acceptUserEmails?: boolean;
  /**
   * `--accept-staging`: what the plan does in a sandbox marked Staging, which
   * may hold real data. Absent from a plan saved before 1.96, which accepts
   * none.
   */
  acceptStaging?: boolean;
}

/**
 * A plan `plan --out` kept for `apply --plan`: the plan as `plan --json`
 * answers it, and what it was made against — the org its plan names, the
 * state's serial and lineage, the file's digest, the switches of its line
 * and the seeds its dry runs drew. Ids, counts and words: no record's value,
 * no credential.
 */
export interface EnvSavedPlan {
  savedPlan: 1;
  /** The SandForge that made it: another one reads the file and the org its own way. */
  sandforgeVersion: string;
  /** On this machine's clock: a plan a day old is refused. */
  madeAt: string;
  /** The file it was made from, by its digest. */
  file: { digest: string };
  /**
   * When `SANDFORGE_ANONYMIZATION` had its resources go in the mode everything,
   * the file asking nothing: applied without the variable, it is another plan.
   */
  anonymizationMode?: 'everything';
  /** The state it was made against: none, or its serial and lineage. */
  state: { found: false } | { found: true; serial: number; lineage: string };
  line: EnvSavedPlanLine;
  /** The draws each seed resource's dry run was seeded with, by resource: given again to the dry runs of `apply --plan`. */
  seeds: Record<string, number>;
  plan: EnvPlan;
}

// ─── Outputs ─────────────────────────────────────────────────────────────────

/** What `output` says of one resource of the state: the records its last run created, or why it names none. */
export interface EnvOutputResource {
  kind: EnvResourceKind;
  status: EnvResourceStatus;
  /** The run its records are of. */
  run?: number;
  /**
   * By object, the ids of the records it created, in the order they were
   * written: none for a resource taken back, a mask resource, one not applied
   * whole, or one whose run keeps no record of them.
   */
  records: Record<string, string[]>;
  /** A mask resource's: per object, the records its last run went through. */
  masked?: Record<string, number>;
  /** A mask resource's: the snapshot its last run took first. */
  snapshotId?: string;
  /** A users resource's: the users its last run set up, by username and id alone. */
  users?: Array<{ username: string; userId: string }>;
  /** Why it names no record. */
  why?: string;
}

/**
 * What `output --json` answers: per resource the state holds, in the order
 * apply runs them, what it created. Read from the state and the runs' files
 * on this machine: it reaches no org.
 */
export interface EnvOutput {
  env: string;
  /** `host`: the one the state keeps, its My Domain's; a sandbox is named by it, as its plan names it. */
  org: { organizationId: string; kind: EnvTargetKind; alias?: string; host?: string };
  state: { serial: number; updatedAt: string };
  resources: Record<string, EnvOutputResource>;
}
