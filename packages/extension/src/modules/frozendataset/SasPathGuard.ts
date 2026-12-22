/**
 * Sas (quarantine zone) path guard.
 *
 * Every output of the frozen-dataset engine that may contain source-org
 * identifiers (exports, retained-ID lists, working manifests) MUST live
 * outside the git repository: versioned, such a file would become a
 * real↔anonymized correspondence table. This guard resolves
 * candidate paths and refuses anything located inside the repo.
 */

import * as fs from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { DEFAULT_SAS_FOLDER_NAME, isIn } from './sasFolder.js';

/**
 * Walk up from `startDir` to the repository root, or undefined when no
 * repository holds it. A directory is the repo root when it contains a `.git`
 * entry (directory or worktree file) or a `pnpm-workspace.yaml` (monorepo
 * root marker).
 */
export function repositoryAbove(startDir: string): string | undefined {
  let current = path.resolve(startDir);
  for (;;) {
    if (
      fs.existsSync(path.join(current, '.git')) ||
      fs.existsSync(path.join(current, 'pnpm-workspace.yaml'))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

/**
 * The repository {@link repositoryAbove} finds, where there has to be one.
 *
 * @throws {Error} When no repo root is found above `startDir`.
 */
export function findRepoRoot(startDir: string): string {
  const root = repositoryAbove(startDir);
  if (root === undefined) throw new Error(`No repository root found above ${startDir}`);
  return root;
}

/**
 * `target` resolved, with the deepest folder of it that exists followed to
 * where its links lead, and the rest as written: a folder about to be made is
 * not there yet.
 */
export function followed(target: string): string {
  const rest: string[] = [];
  let current = path.resolve(target);
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...rest.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      rest.push(path.basename(current));
      current = parent;
    }
  }
}

/** The folders SandForge makes in the home folder when nobody names others. */
const OWN_HOME_FOLDERS = [DEFAULT_SAS_FOLDER_NAME, '.sandforge'];

/**
 * Whether `candidate` lies in one of SandForge's own folders of a home folder
 * the repository at `repoRoot` holds whole, as one whose dotfiles are kept in
 * git is. Refused there, SandForge's defaults had nowhere to go.
 */
export function ownInVersionedHome(candidate: string, repoRoot: string): boolean {
  const home = followed(homedir());
  if (!isIn(home, followed(repoRoot))) return false;
  const target = followed(candidate);
  return OWN_HOME_FOLDERS.some(
    (name) => isIn(candidate, path.join(homedir(), name)) || isIn(target, path.join(home, name)),
  );
}

/** Normalize for comparison: resolve, and lowercase on case-insensitive filesystems. */
function normalizeForCompare(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * A registered org id as it names a file of the sas — the mapping and the
 * counting contract of the loads into that org. An org id is letters and
 * digits; one holding anything else is refused, so that no id handed in can
 * name a file outside the sas.
 *
 * @throws {Error} When `orgId` is empty or holds anything but letters,
 *   digits, `-` and `_`.
 */
export function orgFileKey(orgId: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(orgId)) {
    throw new Error(`Not an org id a file of the sas can be named after: "${orgId}"`);
  }
  return orgId;
}

/** Error thrown when an output path points inside the repository. */
export class InsideRepoPathError extends Error {
  constructor(
    /** The offending path as resolved. */
    readonly resolvedPath: string,
    /** The repository root the path fell into. */
    readonly repoRoot: string,
  ) {
    super(
      `Refusing output path inside the repository: ${resolvedPath} ` +
        `(repo root: ${repoRoot}). Frozen-dataset exports, retained-ID lists and ` +
        `working manifests must live in a sas directory OUTSIDE the repo — ` +
        `versioning them would create a real↔anonymized correspondence table.`,
    );
    this.name = 'InsideRepoPathError';
  }
}

/**
 * Validates that output paths stay outside the repository. Instantiate
 * once per operation; the repo root defaults to the root found above the
 * current working directory and can be injected for tests. With no repository
 * above it there is none for a path to be in, and nothing is refused: an
 * editor opened from the desktop starts in its own folder or at the root of
 * the disk, never in the user's project. Nor are SandForge's own folders of a
 * home folder kept in git ({@link ownInVersionedHome}).
 */
export class SasPathGuard {
  /** Absolute path of the repository root used for containment checks; undefined when there is none. */
  readonly repoRoot: string | undefined;
  /** Whether the root was found rather than given: a repository given is a project's. */
  private readonly found: boolean;

  constructor(repoRoot?: string) {
    this.found = !repoRoot;
    this.repoRoot = repoRoot ? path.resolve(repoRoot) : repositoryAbove(process.cwd());
  }

  /** True when `candidate` resolves to the repo root itself or a path under it. */
  isInsideRepo(candidate: string): boolean {
    if (this.repoRoot === undefined) return false;
    const root = normalizeForCompare(this.repoRoot);
    const resolved = normalizeForCompare(candidate);
    if (resolved === root) {
      return true;
    }
    const rel = path.relative(root, resolved);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    return !(this.found && ownInVersionedHome(candidate, this.repoRoot));
  }

  /** Why `candidate` is refused, or undefined when it is outside the repo. */
  refusalOf(candidate: string): InsideRepoPathError | undefined {
    return this.repoRoot !== undefined && this.isInsideRepo(candidate)
      ? new InsideRepoPathError(path.resolve(candidate), this.repoRoot)
      : undefined;
  }

  /**
   * Return the absolute resolved form of `candidate` when it is outside
   * the repo; throw {@link InsideRepoPathError} otherwise.
   */
  assertOutsideRepo(candidate: string): string {
    const refused = this.refusalOf(candidate);
    if (refused) throw refused;
    return path.resolve(candidate);
  }
}
