import React, { useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { useAppStore } from '../../stores/useAppStore';
import type { ModuleRoute } from '../../stores/useAppStore';

/** Feature category determines the icon displayed. */
type FeatureCategory = 'feature' | 'fix' | 'improvement';

/** A single feature entry for the What's New list. */
interface Feature {
  category: FeatureCategory;
  titleKey: string;
  descKey: string;
  /** Optional route to navigate to when "Try it now" is clicked. */
  navigateTo?: ModuleRoute;
}

/** SVG icon components per category. */
const CATEGORY_ICONS: Record<FeatureCategory, React.ReactNode> = {
  feature: (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      data-testid="icon-feature"
    >
      <path
        d="M10 2l2.5 5.5L18 8.5l-4 4 1 5.5L10 15.5 4.5 18l1-5.5-4-4 5.5-1L10 2z"
        fill="var(--sf-accent, #E8A838)"
      />
    </svg>
  ),
  fix: (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      data-testid="icon-fix"
    >
      <path
        d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"
        stroke="var(--sf-text-secondary)"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
  improvement: (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      data-testid="icon-improvement"
      className="text-status-success"
    >
      <path
        d="M10 16V4m0 0l-4 4m4-4l4 4"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
};

/**
 * Highlights per release, keyed by the exact extension version they describe,
 * newest first: the six latest feature releases.
 *
 * The extension sends `whats-new:show` on every version change. A single
 * unkeyed list was therefore shown to every upgrader, under the new version
 * number, long after it stopped describing anything recent. A release that
 * adds no entry here shows no panel at all: from 1.44.3 on, a patch adds none.
 *
 * The table went back to 1.0.0, 95 releases and 213 highlights held in six
 * languages, and the panel showed every release since the version last
 * opened: 97 cards for an upgrade from 1.70.0. It now shows one release, and
 * counts the others in a line that opens the changelog; a release older than
 * these six is read there. A release added here takes the oldest out, with
 * its texts in the six catalogues, which hold no highlight the table does not
 * name.
 */
export const WHATS_NEW: Readonly<Record<string, readonly Feature[]>> = {
  '1.95.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.namesInTexts1950',
      descKey: 'onboarding.whatsNew.namesInTexts1950Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.moreFields1950',
      descKey: 'onboarding.whatsNew.moreFields1950Desc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.whileWriting1950',
      descKey: 'onboarding.whatsNew.whileWriting1950Desc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.maskingCopy1950',
      descKey: 'onboarding.whatsNew.maskingCopy1950Desc',
      navigateTo: 'dataops',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.pipelineMode1950',
      descKey: 'onboarding.whatsNew.pipelineMode1950Desc',
      navigateTo: 'automation',
    },
  ],
  '1.94.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.templateLink1940',
      descKey: 'onboarding.whatsNew.templateLink1940Desc',
      navigateTo: 'seed',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.removalKeeps1940',
      descKey: 'onboarding.whatsNew.removalKeeps1940Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.leftAsIs1940',
      descKey: 'onboarding.whatsNew.leftAsIs1940Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.undoMasked1940',
      descKey: 'onboarding.whatsNew.undoMasked1940Desc',
      navigateTo: 'checkpoint',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.duplicateLinked1940',
      descKey: 'onboarding.whatsNew.duplicateLinked1940Desc',
      navigateTo: 'sync',
    },
  ],
  '1.93.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.apexTestClass1930',
      descKey: 'onboarding.whatsNew.apexTestClass1930Desc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.resumedClone1930',
      descKey: 'onboarding.whatsNew.resumedClone1930Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.csvCheck1930',
      descKey: 'onboarding.whatsNew.csvCheck1930Desc',
      navigateTo: 'seed',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.syncResults1930',
      descKey: 'onboarding.whatsNew.syncResults1930Desc',
      navigateTo: 'sync',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.quickEstimate1930',
      descKey: 'onboarding.whatsNew.quickEstimate1930Desc',
      navigateTo: 'sync',
    },
  ],
  '1.92.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.firstFill1920',
      descKey: 'onboarding.whatsNew.firstFill1920Desc',
      navigateTo: 'seed',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.cancelSignIn1920',
      descKey: 'onboarding.whatsNew.cancelSignIn1920Desc',
      navigateTo: 'orgs',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.resultSentence1920',
      descKey: 'onboarding.whatsNew.resultSentence1920Desc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.csvColumns1920',
      descKey: 'onboarding.whatsNew.csvColumns1920Desc',
      navigateTo: 'seed',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.copilot1920',
      descKey: 'onboarding.whatsNew.copilot1920Desc',
      navigateTo: 'home',
    },
  ],
  '1.91.0': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.stoppedCall1910',
      descKey: 'onboarding.whatsNew.stoppedCall1910Desc',
      navigateTo: 'sync',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.parentKept1910',
      descKey: 'onboarding.whatsNew.parentKept1910Desc',
      navigateTo: 'forge',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.cycleLookups1910',
      descKey: 'onboarding.whatsNew.cycleLookups1910Desc',
      navigateTo: 'sync',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.shortTexts1910',
      descKey: 'onboarding.whatsNew.shortTexts1910Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.dataopsResume1910',
      descKey: 'onboarding.whatsNew.dataopsResume1910Desc',
      navigateTo: 'dataops',
    },
  ],
  '1.90.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.prodAnonymized1900',
      descKey: 'onboarding.whatsNew.prodAnonymized1900Desc',
      navigateTo: 'forge',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.stoppedSync1900',
      descKey: 'onboarding.whatsNew.stoppedSync1900Desc',
      navigateTo: 'sync',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.leftBehind1900',
      descKey: 'onboarding.whatsNew.leftBehind1900Desc',
      navigateTo: 'reports',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.bulkLimits1900',
      descKey: 'onboarding.whatsNew.bulkLimits1900Desc',
      navigateTo: 'seed',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.privateContact1900',
      descKey: 'onboarding.whatsNew.privateContact1900Desc',
      navigateTo: 'forge',
    },
  ],
};

/**
 * The Changelog tab of the extension's Marketplace page, opened in the
 * browser as Help's Salesforce links are: the button that said "View full
 * changelog" had no handler and did nothing.
 */
export const CHANGELOG_URL =
  'https://marketplace.visualstudio.com/items/StephaneBerthoz.sandforge/changelog';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** Negative when `a` is the earlier release, positive when the later, 0 when the same. */
function compareVersions(a: string, b: string): number {
  const pa = (SEMVER.exec(a) ?? []).slice(1).map(Number);
  const pb = (SEMVER.exec(b) ?? []).slice(1).map(Number);
  for (let i = 0; i < 3; i++) {
    const delta = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
}

/** A release and the highlights the panel shows for it. */
export interface ReleaseHighlights {
  version: string;
  features: readonly Feature[];
}

/** The most highlights the panel shows, all from one release. */
export const MAX_HIGHLIGHTS = 5;

/**
 * The release to show: the newest listed after `since` up to `version`, or
 * `version`'s own when the version last opened is unknown or not an earlier
 * one. With `standIn`, a version that lists nothing shows the newest release
 * listed before it. Undefined when there is nothing to show.
 *
 * Only the current version's list was shown, so an upgrade from 1.68 to 1.70
 * never told what 1.69 brought; every release since was then shown, and an
 * upgrade from 1.70 to 1.89 opened on 97 cards. The newest stands for them,
 * and `featureReleasesBefore` counts the others.
 */
export function releaseToShow(
  version: string,
  since?: string,
  standIn = false,
): ReleaseHighlights | undefined {
  const upgraded =
    since !== undefined &&
    SEMVER.test(since) &&
    SEMVER.test(version) &&
    compareVersions(since, version) < 0;
  if (!upgraded) {
    const features = WHATS_NEW[version];
    if (features) return { version, features };
    if (!standIn || !SEMVER.test(version)) return undefined;
  }
  // A patch release lists nothing of its own: asked from Help, on 1.73.1
  // What's New opened nothing at all. The newest release listed at or
  // before this one stands for it, under its own number.
  const newest = Object.keys(WHATS_NEW)
    .filter(
      (listed) =>
        compareVersions(listed, version) <= 0 && (!upgraded || compareVersions(listed, since) > 0),
    )
    .sort((a, b) => compareVersions(b, a))[0];
  const features = newest === undefined ? undefined : WHATS_NEW[newest];
  return newest !== undefined && features ? { version: newest, features } : undefined;
}

/**
 * Feature releases whose number was skipped: 1.48.0 was followed by 1.50.0,
 * and no tag, changelog entry or highlight exists for 1.49.0.
 */
const NEVER_PUBLISHED: ReadonlySet<string> = new Set(['1.49.0']);

/**
 * The feature releases (x.y.0) after `since` and before `shown`: what the
 * changelog holds that the panel does not show, counted by their numbers,
 * the numbers never published left out. A patch release brings no
 * highlights (the rule of `WHATS_NEW`), and is not counted. Zero when
 * `since` is not an earlier version of the same major: the releases a former
 * major had after it are not known here, and the changelog link stays below.
 */
export function featureReleasesBefore(shown: string, since?: string): number {
  const to = SEMVER.exec(shown);
  const from = since === undefined ? null : SEMVER.exec(since);
  if (!to || !from || to[1] !== from[1]) return 0;
  const [major, first, last] = [to[1], Number(from[2]) + 1, Number(to[2]) - 1];
  let count = 0;
  for (let minor = first; minor <= last; minor++) {
    if (!NEVER_PUBLISHED.has(`${major}.${minor}.0`)) count++;
  }
  return count;
}

/** Props for WhatsNewPage component. */
export interface WhatsNewPageProps {
  /** Current extension version. */
  version: string;
  /** Called when the user dismisses the panel. */
  onDismiss: () => void;
}

/**
 * What's New page shown after an extension update: the highlights of the
 * newest release since the version last opened, five at most, with category
 * icons and "Try it now" buttons; the feature releases before it are counted
 * in a line that opens the changelog.
 */
export const WhatsNewPage: React.FC<WhatsNewPageProps> = ({ version, onDismiss }) => {
  const { t } = useTranslation();
  const navigate = useAppStore((s) => s.navigate);
  const since = useAppStore((s) => s.whatsNewSince);
  const standIn = useAppStore((s) => s.whatsNewStandIn);
  const release = releaseToShow(version, since, standIn);
  const empty = release === undefined;

  // No highlights for these releases: close before the first paint, so the
  // overlay's backdrop never flashes over the panel.
  useLayoutEffect(() => {
    if (empty) {
      onDismiss();
    }
  }, [empty, onDismiss]);

  if (release === undefined) {
    return null;
  }

  const before = featureReleasesBefore(release.version, since);

  const handleTryItNow = (route: ModuleRoute): void => {
    onDismiss();
    navigate(route);
  };

  return (
    <div
      className="flex flex-col items-center justify-center min-h-full p-6"
      data-testid="whats-new-page"
      style={{ background: 'var(--sf-bg-primary)' }}
    >
      <h1 className="text-2xl font-bold mb-2" style={{ color: 'var(--sf-text-link)' }}>
        {t('onboarding.whatsNewTitle')}
      </h1>
      <p className="text-sm mb-6" style={{ color: 'var(--sf-text-secondary)' }}>
        SandForge v{version}
      </p>

      <div className="w-full max-w-md space-y-5">
        <section className="space-y-3" data-testid={`release-${release.version}`}>
          {release.features.slice(0, MAX_HIGHLIGHTS).map((feature) => (
            <div
              key={feature.titleKey}
              className="flex items-start gap-3 p-3 rounded-lg"
              data-testid={`feature-${feature.titleKey}`}
              style={{
                background: 'var(--sf-bg-card)',
                border: '1px solid var(--sf-border)',
              }}
            >
              <span className="shrink-0 mt-0.5">{CATEGORY_ICONS[feature.category]}</span>
              <div className="flex-1">
                <h3 className="text-sm font-semibold" style={{ color: 'var(--sf-text-primary)' }}>
                  {t(feature.titleKey)}
                </h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--sf-text-secondary)' }}>
                  {t(feature.descKey)}
                </p>
                {feature.navigateTo && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="mt-2 text-xs"
                    onClick={() => handleTryItNow(feature.navigateTo as ModuleRoute)}
                    data-testid={`try-it-${feature.titleKey}`}
                  >
                    {t('onboarding.tryItNow')}
                  </Button>
                )}
              </div>
            </div>
          ))}
        </section>
        {before > 0 && (
          <a
            href={CHANGELOG_URL}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs underline"
            data-testid="whats-new-before"
            style={{ color: 'var(--sf-text-link)' }}
          >
            {t('onboarding.whatsNewBefore', { count: before, version: since })}
            <ExternalLink size={10} aria-hidden="true" className="shrink-0" />
          </a>
        )}
      </div>

      <div className="flex gap-3 mt-6 items-center">
        <Button variant="primary" onClick={onDismiss} data-testid="whats-new-dismiss">
          {t('onboarding.gotIt')}
        </Button>
        <a
          href={CHANGELOG_URL}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs underline"
          data-testid="changelog-link"
          style={{ color: 'var(--sf-text-link)' }}
        >
          {t('onboarding.viewChangelog')}
          <ExternalLink size={10} aria-hidden="true" className="shrink-0" />
        </a>
      </div>
    </div>
  );
};
