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
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      data-testid="icon-fix"
    >
      <path
        d="M14.5 2.5l3 3-2 2-1.5-1.5-4 4 1.5 1.5-2 2-3-3 2-2 1.5 1.5 4-4-1.5-1.5 2-2z"
        fill="var(--sf-text-secondary)"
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
 * Highlights per release, keyed by the exact extension version they describe.
 *
 * The extension sends `whats-new:show` on every version change. A single
 * unkeyed list was therefore shown to every upgrader, under the new version
 * number, long after it stopped describing anything recent. A release that
 * adds no entry here shows no panel at all: from 1.44.3 on, a patch adds none.
 */
export const WHATS_NEW: Readonly<Record<string, readonly Feature[]>> = {
  '1.89.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.nextStep1890',
      descKey: 'onboarding.whatsNew.nextStep1890Desc',
      navigateTo: 'home',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.cliOrgs1890',
      descKey: 'onboarding.whatsNew.cliOrgs1890Desc',
      navigateTo: 'orgs',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.leftOut1890',
      descKey: 'onboarding.whatsNew.leftOut1890Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.personal1890',
      descKey: 'onboarding.whatsNew.personal1890Desc',
      navigateTo: 'dataops',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.agents1890',
      descKey: 'onboarding.whatsNew.agents1890Desc',
    },
  ],
  '1.88.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.seedVerify1880',
      descKey: 'onboarding.whatsNew.seedVerify1880Desc',
      navigateTo: 'seed',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.matchKey1880',
      descKey: 'onboarding.whatsNew.matchKey1880Desc',
      navigateTo: 'sync',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.inThisOrg1880',
      descKey: 'onboarding.whatsNew.inThisOrg1880Desc',
      navigateTo: 'reports',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.reaction1880',
      descKey: 'onboarding.whatsNew.reaction1880Desc',
      navigateTo: 'reports',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.frozenFile1880',
      descKey: 'onboarding.whatsNew.frozenFile1880Desc',
      navigateTo: 'frozen',
    },
  ],
  '1.87.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.proof1870',
      descKey: 'onboarding.whatsNew.proof1870Desc',
      navigateTo: 'sync',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.pseudonyms1870',
      descKey: 'onboarding.whatsNew.pseudonyms1870Desc',
      navigateTo: 'sync',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.asCode1870',
      descKey: 'onboarding.whatsNew.asCode1870Desc',
      navigateTo: 'seed',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.hidden1870',
      descKey: 'onboarding.whatsNew.hidden1870Desc',
      navigateTo: 'forge',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.ownObjects1870',
      descKey: 'onboarding.whatsNew.ownObjects1870Desc',
      navigateTo: 'seed',
    },
  ],
  '1.86.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.everything1860',
      descKey: 'onboarding.whatsNew.everything1860Desc',
      navigateTo: 'settings',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.classified1860',
      descKey: 'onboarding.whatsNew.classified1860Desc',
      navigateTo: 'dataops',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.templates1860',
      descKey: 'onboarding.whatsNew.templates1860Desc',
      navigateTo: 'dataops',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.history1860',
      descKey: 'onboarding.whatsNew.history1860Desc',
      navigateTo: 'dataops',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.rules1860',
      descKey: 'onboarding.whatsNew.rules1860Desc',
      navigateTo: 'autopilot',
    },
  ],
  '1.85.0': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.rewind1850',
      descKey: 'onboarding.whatsNew.rewind1850Desc',
      navigateTo: 'checkpoint',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.storage1850',
      descKey: 'onboarding.whatsNew.storage1850Desc',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.lock1850',
      descKey: 'onboarding.whatsNew.lock1850Desc',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.frozenLock1850',
      descKey: 'onboarding.whatsNew.frozenLock1850Desc',
      navigateTo: 'frozen',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.mute1850',
      descKey: 'onboarding.whatsNew.mute1850Desc',
    },
  ],
  '1.84.0': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.open1840',
      descKey: 'onboarding.whatsNew.open1840Desc',
      navigateTo: 'home',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.deploy1840',
      descKey: 'onboarding.whatsNew.deploy1840Desc',
      navigateTo: 'compare',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.adminCopy1840',
      descKey: 'onboarding.whatsNew.adminCopy1840Desc',
      navigateTo: 'seed',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.gates1840',
      descKey: 'onboarding.whatsNew.gates1840Desc',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.rewind1840',
      descKey: 'onboarding.whatsNew.rewind1840Desc',
      navigateTo: 'checkpoint',
    },
  ],
  '1.83.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.recovery1830',
      descKey: 'onboarding.whatsNew.recovery1830Desc',
      navigateTo: 'recovery',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.launcher1830',
      descKey: 'onboarding.whatsNew.launcher1830Desc',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.dataopsSync1830',
      descKey: 'onboarding.whatsNew.dataopsSync1830Desc',
      navigateTo: 'dataops',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.stagingReplay1830',
      descKey: 'onboarding.whatsNew.stagingReplay1830Desc',
      navigateTo: 'checkpoint',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.home1830',
      descKey: 'onboarding.whatsNew.home1830Desc',
      navigateTo: 'home',
    },
  ],
  '1.82.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.refresh1820',
      descKey: 'onboarding.whatsNew.refresh1820Desc',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.myDomain1820',
      descKey: 'onboarding.whatsNew.myDomain1820Desc',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.audit1820',
      descKey: 'onboarding.whatsNew.audit1820Desc',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.sfPlugin1820',
      descKey: 'onboarding.whatsNew.sfPlugin1820Desc',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.mcp1820',
      descKey: 'onboarding.whatsNew.mcp1820Desc',
    },
  ],
  '1.81.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.queryRoots1810',
      descKey: 'onboarding.whatsNew.queryRoots1810Desc',
      navigateTo: 'forge',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.sampleRoots1810',
      descKey: 'onboarding.whatsNew.sampleRoots1810Desc',
      navigateTo: 'forge',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.replay1810',
      descKey: 'onboarding.whatsNew.replay1810Desc',
      navigateTo: 'checkpoint',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.pipelines1810',
      descKey: 'onboarding.whatsNew.pipelines1810Desc',
      navigateTo: 'automation',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.slices1810',
      descKey: 'onboarding.whatsNew.slices1810Desc',
      navigateTo: 'dataops',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.mcp1810',
      descKey: 'onboarding.whatsNew.mcp1810Desc',
    },
  ],
  '1.80.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.sync1800',
      descKey: 'onboarding.whatsNew.sync1800Desc',
      navigateTo: 'sync',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.locks1800',
      descKey: 'onboarding.whatsNew.locks1800Desc',
      navigateTo: 'sync',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.storage1800',
      descKey: 'onboarding.whatsNew.storage1800Desc',
      navigateTo: 'seed',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.checkpoint1800',
      descKey: 'onboarding.whatsNew.checkpoint1800Desc',
      navigateTo: 'checkpoint',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.marketplace1800',
      descKey: 'onboarding.whatsNew.marketplace1800Desc',
      navigateTo: 'automation',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.refusals1800',
      descKey: 'onboarding.whatsNew.refusals1800Desc',
    },
  ],
  '1.79.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.sample1790',
      descKey: 'onboarding.whatsNew.sample1790Desc',
      navigateTo: 'forge',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.draw1790',
      descKey: 'onboarding.whatsNew.draw1790Desc',
      navigateTo: 'forge',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.npm1790',
      descKey: 'onboarding.whatsNew.npm1790Desc',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.removal1790',
      descKey: 'onboarding.whatsNew.removal1790Desc',
      navigateTo: 'forge',
    },
  ],
  '1.78.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.wholeOrg1780',
      descKey: 'onboarding.whatsNew.wholeOrg1780Desc',
      navigateTo: 'forge',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.empty1780',
      descKey: 'onboarding.whatsNew.empty1780Desc',
      navigateTo: 'dataops',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.owners1780',
      descKey: 'onboarding.whatsNew.owners1780Desc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.limits1780',
      descKey: 'onboarding.whatsNew.limits1780Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.requests1780',
      descKey: 'onboarding.whatsNew.requests1780Desc',
      navigateTo: 'seed',
    },
  ],
  '1.77.0': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.reload1770',
      descKey: 'onboarding.whatsNew.reload1770Desc',
      navigateTo: 'frozen',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.roles1770',
      descKey: 'onboarding.whatsNew.roles1770Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.removal1770',
      descKey: 'onboarding.whatsNew.removal1770Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.gates1770',
      descKey: 'onboarding.whatsNew.gates1770Desc',
      navigateTo: 'sync',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.rewindEmails1770',
      descKey: 'onboarding.whatsNew.rewindEmails1770Desc',
      navigateTo: 'checkpoint',
    },
  ],
  '1.76.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.frozenAuto1760',
      descKey: 'onboarding.whatsNew.frozenAuto1760Desc',
      navigateTo: 'frozen',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.resumed1760',
      descKey: 'onboarding.whatsNew.resumed1760Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.linked1760',
      descKey: 'onboarding.whatsNew.linked1760Desc',
      navigateTo: 'sync',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.rewind1760',
      descKey: 'onboarding.whatsNew.rewind1760Desc',
      navigateTo: 'checkpoint',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.seed1760',
      descKey: 'onboarding.whatsNew.seed1760Desc',
      navigateTo: 'seed',
    },
  ],
  '1.75.0': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.setup1750',
      descKey: 'onboarding.whatsNew.setup1750Desc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.roles1750',
      descKey: 'onboarding.whatsNew.roles1750Desc',
      navigateTo: 'sync',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.duplicates1750',
      descKey: 'onboarding.whatsNew.duplicates1750Desc',
      navigateTo: 'dataops',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.sweep1750',
      descKey: 'onboarding.whatsNew.sweep1750Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.rewind1750',
      descKey: 'onboarding.whatsNew.rewind1750Desc',
      navigateTo: 'checkpoint',
    },
  ],
  '1.74.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.dataops1740',
      descKey: 'onboarding.whatsNew.dataops1740Desc',
      navigateTo: 'dataops',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.review1740',
      descKey: 'onboarding.whatsNew.review1740Desc',
      navigateTo: 'forge',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.reload1740',
      descKey: 'onboarding.whatsNew.reload1740Desc',
      navigateTo: 'frozen',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.team1740',
      descKey: 'onboarding.whatsNew.team1740Desc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.counts1740',
      descKey: 'onboarding.whatsNew.counts1740Desc',
      navigateTo: 'sync',
    },
  ],
  '1.73.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.review1730',
      descKey: 'onboarding.whatsNew.review1730Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.partial1730',
      descKey: 'onboarding.whatsNew.partial1730Desc',
      navigateTo: 'monitor',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.frozen1730',
      descKey: 'onboarding.whatsNew.frozen1730Desc',
      navigateTo: 'frozen',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.rewindMute1730',
      descKey: 'onboarding.whatsNew.rewindMute1730Desc',
      navigateTo: 'automation',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.migration1730',
      descKey: 'onboarding.whatsNew.migration1730Desc',
      navigateTo: 'migration',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.masking1730',
      descKey: 'onboarding.whatsNew.masking1730Desc',
      navigateTo: 'dataops',
    },
  ],
  '1.72.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.checkpoint1720',
      descKey: 'onboarding.whatsNew.checkpoint1720Desc',
      navigateTo: 'forge',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.sweep1720',
      descKey: 'onboarding.whatsNew.sweep1720Desc',
      navigateTo: 'forge',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.emails1720',
      descKey: 'onboarding.whatsNew.emails1720Desc',
      navigateTo: 'sync',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.fit1720',
      descKey: 'onboarding.whatsNew.fit1720Desc',
      navigateTo: 'autopilot',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.recordType1720',
      descKey: 'onboarding.whatsNew.recordType1720Desc',
      navigateTo: 'sync',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.pages1720',
      descKey: 'onboarding.whatsNew.pages1720Desc',
      navigateTo: 'reports',
    },
  ],
  '1.71.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.mute1710',
      descKey: 'onboarding.whatsNew.mute1710Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.howTo1710',
      descKey: 'onboarding.whatsNew.howTo1710Desc',
      navigateTo: 'help',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.checkpoint1710',
      descKey: 'onboarding.whatsNew.checkpoint1710Desc',
      navigateTo: 'checkpoint',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.pipeline1710',
      descKey: 'onboarding.whatsNew.pipeline1710Desc',
      navigateTo: 'automation',
    },
  ],
  '1.70.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.checkpoint1700',
      descKey: 'onboarding.whatsNew.checkpoint1700Desc',
      navigateTo: 'checkpoint',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.agentforce1700',
      descKey: 'onboarding.whatsNew.agentforce1700Desc',
      navigateTo: 'seed',
    },
  ],
  '1.69.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.envMask1690',
      descKey: 'onboarding.whatsNew.envMask1690Desc',
    },
  ],
  '1.68.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.env1680',
      descKey: 'onboarding.whatsNew.env1680Desc',
    },
  ],
  '1.67.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.staging1670',
      descKey: 'onboarding.whatsNew.staging1670Desc',
      navigateTo: 'orgs',
    },
  ],
  '1.66.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.checkpoints1660',
      descKey: 'onboarding.whatsNew.checkpoints1660Desc',
      navigateTo: 'checkpoint',
    },
  ],
  '1.65.0': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.beforeWrites1650',
      descKey: 'onboarding.whatsNew.beforeWrites1650Desc',
      navigateTo: 'sync',
    },
  ],
  '1.64.0': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.undoOverwrites1640',
      descKey: 'onboarding.whatsNew.undoOverwrites1640Desc',
      navigateTo: 'sync',
    },
  ],
  '1.63.0': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.takeBack1630',
      descKey: 'onboarding.whatsNew.takeBack1630Desc',
      navigateTo: 'seed',
    },
  ],
  '1.62.0': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.saferCopies1620',
      descKey: 'onboarding.whatsNew.saferCopies1620Desc',
      navigateTo: 'sync',
    },
  ],
  '1.61.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.firstRun1610',
      descKey: 'onboarding.whatsNew.firstRun1610Desc',
      navigateTo: 'orgs',
    },
  ],
  '1.60.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.emptyOrg1600',
      descKey: 'onboarding.whatsNew.emptyOrg1600Desc',
      navigateTo: 'seed',
    },
  ],
  '1.59.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.seedCurrency1590',
      descKey: 'onboarding.whatsNew.seedCurrency1590Desc',
      navigateTo: 'seed',
    },
  ],
  '1.58.0': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.personCurrency1580',
      descKey: 'onboarding.whatsNew.personCurrency1580Desc',
      navigateTo: 'forge',
    },
  ],
  '1.57.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.syncLinks1570',
      descKey: 'onboarding.whatsNew.syncLinks1570Desc',
      navigateTo: 'sync',
    },
  ],
  '1.56.0': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.frozenScale1560',
      descKey: 'onboarding.whatsNew.frozenScale1560Desc',
      navigateTo: 'frozen',
    },
  ],
  '1.55.0': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.scaleTested1550',
      descKey: 'onboarding.whatsNew.scaleTested1550Desc',
      navigateTo: 'sync',
    },
  ],
  '1.54.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.sweepAutomation1540',
      descKey: 'onboarding.whatsNew.sweepAutomation1540Desc',
      navigateTo: 'forge',
    },
  ],
  '1.53.0': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.exactResume1530',
      descKey: 'onboarding.whatsNew.exactResume1530Desc',
      navigateTo: 'forge',
    },
  ],
  '1.52.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.undoSync1520',
      descKey: 'onboarding.whatsNew.undoSync1520Desc',
      navigateTo: 'sync',
    },
  ],
  '1.51.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.resumeRun1510',
      descKey: 'onboarding.whatsNew.resumeRun1510Desc',
      navigateTo: 'forge',
    },
  ],
  '1.50.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.syncAlone1500',
      descKey: 'onboarding.whatsNew.syncAlone1500Desc',
      navigateTo: 'sync',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.approvedPipelines1500',
      descKey: 'onboarding.whatsNew.approvedPipelines1500Desc',
      navigateTo: 'automation',
    },
  ],
  '1.48.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.wholeBackups1480',
      descKey: 'onboarding.whatsNew.wholeBackups1480Desc',
      navigateTo: 'dataops',
    },
  ],
  '1.47.0': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.readAgain1470',
      descKey: 'onboarding.whatsNew.readAgain1470Desc',
      navigateTo: 'forge',
    },
  ],
  '1.46.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.previewResume1460',
      descKey: 'onboarding.whatsNew.previewResume1460Desc',
      navigateTo: 'dataops',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.cloneFlags1460',
      descKey: 'onboarding.whatsNew.cloneFlags1460Desc',
      navigateTo: 'forge',
    },
  ],
  '1.45.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.emailBudget1450',
      descKey: 'onboarding.whatsNew.emailBudget1450Desc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.partialBackup1450',
      descKey: 'onboarding.whatsNew.partialBackup1450Desc',
      navigateTo: 'dataops',
    },
  ],
  '1.44.2': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.emptyTables1442',
      descKey: 'onboarding.whatsNew.emptyTables1442Desc',
      navigateTo: 'forge',
    },
  ],
  '1.44.1': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.bypassHeld1441',
      descKey: 'onboarding.whatsNew.bypassHeld1441Desc',
      navigateTo: 'forge',
    },
  ],
  '1.44.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.verify1440',
      descKey: 'onboarding.whatsNew.verify1440Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.controls1440',
      descKey: 'onboarding.whatsNew.controls1440Desc',
      navigateTo: 'forge',
    },
  ],
  '1.43.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.gaps1430',
      descKey: 'onboarding.whatsNew.gaps1430Desc',
      navigateTo: 'forge',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.results1430',
      descKey: 'onboarding.whatsNew.results1430Desc',
      navigateTo: 'forge',
    },
  ],
  '1.42.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.safety1420',
      descKey: 'onboarding.whatsNew.safety1420Desc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound1420',
      descKey: 'onboarding.whatsNew.fixRound1420Desc',
    },
  ],
  '1.41.1': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.newMark1411',
      descKey: 'onboarding.whatsNew.newMark1411Desc',
    },
  ],
  '1.41.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.forgeAutomation1410',
      descKey: 'onboarding.whatsNew.forgeAutomation1410Desc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound1410',
      descKey: 'onboarding.whatsNew.fixRound1410Desc',
      navigateTo: 'forge',
    },
  ],
  '1.40.2': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound1402',
      descKey: 'onboarding.whatsNew.fixRound1402Desc',
      navigateTo: 'forge',
    },
  ],
  '1.40.1': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound1401',
      descKey: 'onboarding.whatsNew.fixRound1401Desc',
      navigateTo: 'forge',
    },
  ],
  '1.40.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.forgeTableDirect1400',
      descKey: 'onboarding.whatsNew.forgeTableDirect1400Desc',
      navigateTo: 'forge',
    },
  ],
  '1.39.12': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound13912',
      descKey: 'onboarding.whatsNew.fixRound13912Desc',
      navigateTo: 'forge',
    },
  ],
  '1.39.11': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound13911',
      descKey: 'onboarding.whatsNew.fixRound13911Desc',
      navigateTo: 'frozen',
    },
  ],
  '1.39.10': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound13910',
      descKey: 'onboarding.whatsNew.fixRound13910Desc',
      navigateTo: 'frozen',
    },
  ],
  '1.39.9': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound1399',
      descKey: 'onboarding.whatsNew.fixRound1399Desc',
      navigateTo: 'frozen',
    },
  ],
  '1.39.8': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound1398',
      descKey: 'onboarding.whatsNew.fixRound1398Desc',
      navigateTo: 'ai',
    },
  ],
  '1.39.7': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.aiSonnet1397',
      descKey: 'onboarding.whatsNew.aiSonnet1397Desc',
      navigateTo: 'settings',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound1397',
      descKey: 'onboarding.whatsNew.fixRound1397Desc',
      navigateTo: 'forge',
    },
  ],
  '1.39.6': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.toolchain1396',
      descKey: 'onboarding.whatsNew.toolchain1396Desc',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound1396',
      descKey: 'onboarding.whatsNew.fixRound1396Desc',
      navigateTo: 'forge',
    },
  ],
  '1.39.5': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound1395',
      descKey: 'onboarding.whatsNew.fixRound1395Desc',
      navigateTo: 'sync',
    },
  ],
  '1.39.4': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound1394',
      descKey: 'onboarding.whatsNew.fixRound1394Desc',
      navigateTo: 'forge',
    },
  ],
  '1.39.3': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.react1393',
      descKey: 'onboarding.whatsNew.react1393Desc',
    },
  ],
  '1.39.2': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.toolchain1392',
      descKey: 'onboarding.whatsNew.toolchain1392Desc',
    },
  ],
  '1.39.1': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound1391',
      descKey: 'onboarding.whatsNew.fixRound1391Desc',
      navigateTo: 'seed',
    },
  ],
  '1.39.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.frozenTakeBack',
      descKey: 'onboarding.whatsNew.frozenTakeBackDesc',
      navigateTo: 'frozen',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.forgeWriteTheRest',
      descKey: 'onboarding.whatsNew.forgeWriteTheRestDesc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound139',
      descKey: 'onboarding.whatsNew.fixRound139Desc',
      navigateTo: 'forge',
    },
  ],
  '1.38.2': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound1382',
      descKey: 'onboarding.whatsNew.fixRound1382Desc',
      navigateTo: 'forge',
    },
  ],
  '1.38.1': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound1381',
      descKey: 'onboarding.whatsNew.fixRound1381Desc',
      navigateTo: 'forge',
    },
  ],
  '1.38.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.forgeFiles',
      descKey: 'onboarding.whatsNew.forgeFilesDesc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.forgeCatalog',
      descKey: 'onboarding.whatsNew.forgeCatalogDesc',
      navigateTo: 'forge',
    },
  ],
  '1.37.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.forgeRemoveRun',
      descKey: 'onboarding.whatsNew.forgeRemoveRunDesc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.cancelStops',
      descKey: 'onboarding.whatsNew.cancelStopsDesc',
      navigateTo: 'monitor',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound137',
      descKey: 'onboarding.whatsNew.fixRound137Desc',
      navigateTo: 'forge',
    },
  ],
  '1.36.0': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.forgeAnonymizes',
      descKey: 'onboarding.whatsNew.forgeAnonymizesDesc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fixRound136',
      descKey: 'onboarding.whatsNew.fixRound136Desc',
      navigateTo: 'sync',
    },
  ],
  '1.35.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.compareDeploy',
      descKey: 'onboarding.whatsNew.compareDeployDesc',
      navigateTo: 'compare',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.realtimeSync',
      descKey: 'onboarding.whatsNew.realtimeSyncDesc',
      navigateTo: 'sync',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.triggers',
      descKey: 'onboarding.whatsNew.triggersDesc',
      navigateTo: 'automation',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.compliance',
      descKey: 'onboarding.whatsNew.complianceDesc',
      navigateTo: 'dataops',
    },
  ],
  '1.34.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.auditTrail',
      descKey: 'onboarding.whatsNew.auditTrailDesc',
      navigateTo: 'reports',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.dataopsQuality',
      descKey: 'onboarding.whatsNew.dataopsQualityDesc',
      navigateTo: 'dataops',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.seedRuns',
      descKey: 'onboarding.whatsNew.seedRunsDesc',
      navigateTo: 'seed',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.pipelineSteps',
      descKey: 'onboarding.whatsNew.pipelineStepsDesc',
      navigateTo: 'automation',
    },
  ],
  '1.33.0': [
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.compareContent',
      descKey: 'onboarding.whatsNew.compareContentDesc',
      navigateTo: 'compare',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.refreshNoticed',
      descKey: 'onboarding.whatsNew.refreshNoticedDesc',
      navigateTo: 'monitor',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.monitorBounds',
      descKey: 'onboarding.whatsNew.monitorBoundsDesc',
      navigateTo: 'monitor',
    },
  ],
  '1.32.0': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.frozenLoads',
      descKey: 'onboarding.whatsNew.frozenLoadsDesc',
      navigateTo: 'frozen',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.automationHonest',
      descKey: 'onboarding.whatsNew.automationHonestDesc',
      navigateTo: 'automation',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.monitorReads',
      descKey: 'onboarding.whatsNew.monitorReadsDesc',
      navigateTo: 'monitor',
    },
  ],
  '1.31.0': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.backupPartial',
      descKey: 'onboarding.whatsNew.backupPartialDesc',
      navigateTo: 'dataops',
    },
  ],
  '1.30.0': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.autopilotCopies',
      descKey: 'onboarding.whatsNew.autopilotCopiesDesc',
      navigateTo: 'autopilot',
    },
  ],
  '1.29.0': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.seedFills',
      descKey: 'onboarding.whatsNew.seedFillsDesc',
      navigateTo: 'seed',
    },
  ],
  '1.28.0': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.syncFinishes',
      descKey: 'onboarding.whatsNew.syncFinishesDesc',
      navigateTo: 'sync',
    },
  ],
  '1.27.1': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.keyboardEverywhere',
      descKey: 'onboarding.whatsNew.keyboardEverywhereDesc',
      navigateTo: 'home',
    },
  ],
  '1.27.0': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.fullProductClone',
      descKey: 'onboarding.whatsNew.fullProductCloneDesc',
      navigateTo: 'forge',
    },
  ],
  '1.26.1': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.scopedRead',
      descKey: 'onboarding.whatsNew.scopedReadDesc',
      navigateTo: 'forge',
    },
  ],
  '1.26.0': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.sidePanelPlace',
      descKey: 'onboarding.whatsNew.sidePanelPlaceDesc',
      navigateTo: 'home',
    },
  ],
  '1.25.5': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.deferredScope',
      descKey: 'onboarding.whatsNew.deferredScopeDesc',
      navigateTo: 'forge',
    },
  ],
  '1.25.4': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.ownerMap',
      descKey: 'onboarding.whatsNew.ownerMapDesc',
      navigateTo: 'forge',
    },
  ],
  '1.25.3': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.cloneDuplicates',
      descKey: 'onboarding.whatsNew.cloneDuplicatesDesc',
      navigateTo: 'forge',
    },
  ],
  '1.25.2': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.liveStats',
      descKey: 'onboarding.whatsNew.liveStatsDesc',
      navigateTo: 'autopilot',
    },
  ],
  '1.25.1': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.uncopyable',
      descKey: 'onboarding.whatsNew.uncopyableDesc',
      navigateTo: 'autopilot',
    },
  ],
  '1.25.0': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.orgsCrash',
      descKey: 'onboarding.whatsNew.orgsCrashDesc',
      navigateTo: 'orgs',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.forgeCounts',
      descKey: 'onboarding.whatsNew.forgeCountsDesc',
      navigateTo: 'forge',
    },
  ],
  '1.24.2': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.perObjectMapping',
      descKey: 'onboarding.whatsNew.perObjectMappingDesc',
      navigateTo: 'sync',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.describeOnce',
      descKey: 'onboarding.whatsNew.describeOnceDesc',
    },
  ],
  '1.24.1': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.templateRoot',
      descKey: 'onboarding.whatsNew.templateRootDesc',
      navigateTo: 'forge',
    },
  ],
  '1.24.0': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.stylesheet',
      descKey: 'onboarding.whatsNew.stylesheetDesc',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.syncWrites',
      descKey: 'onboarding.whatsNew.syncWritesDesc',
      navigateTo: 'sync',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.failureReason',
      descKey: 'onboarding.whatsNew.failureReasonDesc',
      navigateTo: 'sync',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.forgeProgress',
      descKey: 'onboarding.whatsNew.forgeProgressDesc',
      navigateTo: 'forge',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.deadKeys',
      descKey: 'onboarding.whatsNew.deadKeysDesc',
    },
  ],
  '1.23.0': [
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.syncFidelity',
      descKey: 'onboarding.whatsNew.syncFidelityDesc',
      navigateTo: 'sync',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.themes',
      descKey: 'onboarding.whatsNew.themesDesc',
    },
    {
      category: 'fix',
      titleKey: 'onboarding.whatsNew.accents',
      descKey: 'onboarding.whatsNew.accentsDesc',
      navigateTo: 'settings',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.speed',
      descKey: 'onboarding.whatsNew.speedDesc',
      navigateTo: 'monitor',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.honesty',
      descKey: 'onboarding.whatsNew.honestyDesc',
    },
  ],
  '1.0.0': [
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.i18n',
      descKey: 'onboarding.whatsNew.i18nDesc',
      navigateTo: 'settings',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.help',
      descKey: 'onboarding.whatsNew.helpDesc',
      navigateTo: 'help',
    },
    {
      category: 'feature',
      titleKey: 'onboarding.whatsNew.onboarding',
      descKey: 'onboarding.whatsNew.onboardingDesc',
      navigateTo: 'welcome',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.a11y',
      descKey: 'onboarding.whatsNew.a11yDesc',
    },
    {
      category: 'improvement',
      titleKey: 'onboarding.whatsNew.branding',
      descKey: 'onboarding.whatsNew.brandingDesc',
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

/**
 * The releases to show, newest first: every listed one after `since` up to
 * `version`, or `version` alone when the version last opened is unknown or
 * not an earlier one. Only the current version's list was shown, so an
 * upgrade from 1.68 to 1.70 never told what 1.69 brought. With `standIn`,
 * a version that lists nothing shows the newest release listed before it.
 */
export function releasesToShow(
  version: string,
  since?: string,
  standIn = false,
): ReleaseHighlights[] {
  if (
    !since ||
    !SEMVER.test(since) ||
    !SEMVER.test(version) ||
    compareVersions(since, version) >= 0
  ) {
    const features = WHATS_NEW[version];
    if (features) return [{ version, features }];
    if (!standIn || !SEMVER.test(version)) return [];
    // A patch release lists nothing of its own: asked from Help, on 1.73.1
    // What's New opened nothing at all. The newest release listed at or
    // before this one stands for it, under its own number.
    const newest = Object.keys(WHATS_NEW)
      .filter((listed) => compareVersions(listed, version) <= 0)
      .sort((a, b) => compareVersions(b, a))[0];
    const newestFeatures = newest === undefined ? undefined : WHATS_NEW[newest];
    return newest !== undefined && newestFeatures
      ? [{ version: newest, features: newestFeatures }]
      : [];
  }
  return Object.entries(WHATS_NEW)
    .filter(
      ([listed]) => compareVersions(listed, since) > 0 && compareVersions(listed, version) <= 0,
    )
    .sort(([a], [b]) => compareVersions(b, a))
    .map(([listed, features]) => ({ version: listed, features }));
}

/** Props for WhatsNewPage component. */
export interface WhatsNewPageProps {
  /** Current extension version. */
  version: string;
  /** Called when the user dismisses the panel. */
  onDismiss: () => void;
}

/**
 * What's New page shown after an extension update.
 * Displays the highlights of every release since the version last opened,
 * with category icons, "Try it now" buttons, and a link to the full changelog.
 */
export const WhatsNewPage: React.FC<WhatsNewPageProps> = ({ version, onDismiss }) => {
  const { t } = useTranslation();
  const navigate = useAppStore((s) => s.navigate);
  const since = useAppStore((s) => s.whatsNewSince);
  const standIn = useAppStore((s) => s.whatsNewStandIn);
  const releases = releasesToShow(version, since, standIn);
  const empty = releases.length === 0;

  // No highlights for these releases: close before the first paint, so the
  // overlay's backdrop never flashes over the panel.
  useLayoutEffect(() => {
    if (empty) {
      onDismiss();
    }
  }, [empty, onDismiss]);

  if (empty) {
    return null;
  }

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
        {releases.length > 1 && (
          <>
            {' · '}
            <span data-testid="whats-new-since">
              {t('onboarding.whatsNewSince', { version: since })}
            </span>
          </>
        )}
      </p>

      <div className="w-full max-w-md space-y-5">
        {releases.map((release) => (
          <section
            key={release.version}
            className="space-y-3"
            data-testid={`release-${release.version}`}
            aria-labelledby={releases.length > 1 ? `release-${release.version}-title` : undefined}
          >
            {releases.length > 1 && (
              <h2
                id={`release-${release.version}-title`}
                className="text-xs font-semibold uppercase tracking-wide"
                style={{ color: 'var(--sf-text-secondary)' }}
              >
                {release.version}
              </h2>
            )}
            {release.features.map((feature) => (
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
        ))}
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
