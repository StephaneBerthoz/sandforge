import React from 'react';
import { useTranslation } from 'react-i18next';
import { clickableLink, seedTemplateLink } from '@sandforge/shared';
import { Card, CardHeader, CardBody } from '../../components/ui/Card';
import { Badge } from '../../components/ui/Badge';
import { AdminCopy } from '../../components/ui/AdminCopy';
import { Button } from '../../components/ui/Button';
import type { TemplateGalleryItem } from './useTemplateGallery';

/** Props for the TemplateCard component. */
export interface TemplateCardProps {
  /** Gallery item to display. */
  item: TemplateGalleryItem;
  /** Callback when user clicks "Use This". */
  onUseThis: (item: TemplateGalleryItem) => void;
  /** Export…: the template as a file of the project, under the name the card shows. */
  onExport?: (item: TemplateGalleryItem, shownAs: { name: string; description: string }) => void;
}

/**
 * The tag every built-in template carries. Shown, it was on every card of the
 * gallery and told none of them apart.
 */
const BUILT_IN_TAG = 'prebuilt';

/**
 * The words of the tags the built-in templates carry. Shown as written in
 * the template — "sales", "service", "marketing" — they stayed English, in
 * lower case, beside a translated name and "Hier beginnen". A saved
 * template's tags are its author's own words, and are shown as written.
 */
const BUILT_IN_TAG_KEYS: Readonly<Record<string, string>> = {
  sales: 'seed.gallery.tags.sales',
  service: 'seed.gallery.tags.service',
  marketing: 'seed.gallery.tags.marketing',
  activities: 'seed.gallery.tags.activities',
  demo: 'seed.gallery.tags.demo',
};

/** What the links that open SandForge start with, as the panel's shell announces it. */
function linkBase(): string | undefined {
  const base = (window as { __SANDFORGE_LINK_BASE__?: unknown }).__SANDFORGE_LINK_BASE__;
  return typeof base === 'string' ? base : undefined;
}

/** Renders a single seed template as a card in the gallery grid. */
export const TemplateCard: React.FC<TemplateCardProps> = ({ item, onUseThis, onExport }) => {
  const { t } = useTranslation();

  const displayName = item.isPrebuilt ? t(item.name) : item.name;
  const displayDescription = item.isPrebuilt ? t(item.description) : item.description;
  // A saved template is on this machine alone: a link to it opens nothing elsewhere.
  const base = item.isPrebuilt ? linkBase() : undefined;
  const tagWord = (tag: string): string => {
    const key = item.isPrebuilt ? BUILT_IN_TAG_KEYS[tag] : undefined;
    return key === undefined ? tag : t(key);
  };

  return (
    <Card data-testid={`template-card-${item.id}`}>
      <CardHeader
        title={displayName}
        action={
          <div className="flex gap-1">
            {item.recommended && (
              <Badge variant="info" data-testid="template-recommended">
                {t('seed.gallery.recommended')}
              </Badge>
            )}
            {item.tags
              .filter((tag) => tag !== BUILT_IN_TAG)
              .map((tag) => (
                <Badge key={tag} variant="default">
                  {tagWord(tag)}
                </Badge>
              ))}
          </div>
        }
      />
      <CardBody>
        <div className="flex flex-col gap-3">
          <p className="text-xs text-(--sf-text-secondary)">{displayDescription}</p>

          <div className="flex gap-2">
            <Badge variant="default">
              {t('seed.gallery.objects', { count: item.objectCount })}
            </Badge>
            <Badge variant="default">
              {t('seed.gallery.records', { count: item.totalRecords })}
            </Badge>
          </div>

          {/* Named after its template: every card's button read "Use This",
              and a screen reader's list of buttons could not tell them apart. */}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              size="sm"
              onClick={() => onUseThis(item)}
              aria-label={t('seed.gallery.useThisNamed', { name: displayName })}
              data-testid="btn-use-template"
            >
              {t('seed.gallery.useThis')}
            </Button>
            {onExport && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  onExport(item, { name: displayName, description: displayDescription })
                }
                aria-label={t('seed.gallery.exportNamed', { name: displayName })}
                data-testid="btn-export-template"
              >
                {t('seed.gallery.export')}
              </Button>
            )}
            {base !== undefined && (
              <AdminCopy
                text={clickableLink(seedTemplateLink(base, item.id))}
                testId="btn-copy-template-link"
                labelKey="seed.gallery.copyLink"
                namedKey="seed.gallery.copyLinkNamed"
                labelValues={{ name: displayName }}
                copiedKey="seed.gallery.linkCopied"
              />
            )}
          </div>
        </div>
      </CardBody>
    </Card>
  );
};
