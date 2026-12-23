/**
 * The key a finished welcome tour was recorded under, which nothing read: the
 * walkthrough VS Code opens on install is the one first-run script, and the
 * tour opens only from Help. Cleared where an earlier version left it.
 */
const RETIRED_ONBOARDING_KEY = 'sandforge.onboardingCompleted';

/**
 * The version that asked, once on this machine, whether a fill that worked
 * deserved a word in Discussions or on the Marketplace. Kept in the global
 * state, which stays on the machine: the answer is never sent anywhere.
 */
const REVIEW_ASKED_KEY = 'sandforge.reviewAsked';

/**
 * OnboardingService tracks whether the "What's New" panel should be shown
 * after an update, and whether the review was asked on this machine.
 */
export class OnboardingService {
  private static VERSION_KEY = 'sandforge.lastVersion';

  /** Set as an ask is answered yes, before the global state has kept it. */
  private reviewClaimed = false;

  private readonly globalStateGet: (key: string) => string | undefined;
  private readonly globalStateUpdate: (key: string, value: string | undefined) => Thenable<void>;

  constructor(globalState: {
    get: (key: string) => string | undefined;
    update: (key: string, value: string | undefined) => Thenable<void>;
  }) {
    this.globalStateGet = (key: string) => globalState.get(key);
    this.globalStateUpdate = (key: string, value: string | undefined) =>
      globalState.update(key, value);
  }

  /** Returns true if the extension version changed since last launch. */
  shouldShowWhatsNew(currentVersion: string): boolean {
    const lastVersion = this.globalStateGet(OnboardingService.VERSION_KEY);
    return lastVersion !== undefined && lastVersion !== currentVersion;
  }

  /**
   * The version recorded as last seen, before this one is: What's New lists
   * every release after it. Undefined on a first launch.
   */
  lastSeenVersion(): string | undefined {
    return this.globalStateGet(OnboardingService.VERSION_KEY);
  }

  /** Returns true if this is the very first activation (no version stored). */
  isFirstLaunch(): boolean {
    return this.globalStateGet(OnboardingService.VERSION_KEY) === undefined;
  }

  /** Store the current version as last seen version. */
  async markVersionSeen(version: string): Promise<void> {
    await this.globalStateUpdate(OnboardingService.VERSION_KEY, version);
  }

  /**
   * Whether to ask "Did it do what you expected?" now: yes the first time on
   * the machine, recorded at once, and no ever after, from any window. Two asks
   * at once get one yes. A global state that will not keep the answer is
   * answered no: asked now, the line would be asked again at the next start.
   *
   * @param version - The extension's version, recorded as the one that asked.
   */
  async claimReviewOffer(version: string): Promise<boolean> {
    if (this.reviewClaimed || this.globalStateGet(REVIEW_ASKED_KEY) !== undefined) return false;
    this.reviewClaimed = true;
    try {
      await this.globalStateUpdate(REVIEW_ASKED_KEY, version);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Remove what an earlier version kept and nothing reads: the finished tour's
   * flag. Writes nothing when it is not there.
   */
  async dropRetiredState(): Promise<void> {
    if (this.globalStateGet(RETIRED_ONBOARDING_KEY) === undefined) return;
    await this.globalStateUpdate(RETIRED_ONBOARDING_KEY, undefined);
  }
}
