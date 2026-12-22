import React from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import { cn } from '../../theme';

/** Salesforce's sign-up page for a Developer Edition, free and kept as long as it is used. */
export const DEVELOPER_EDITION_SIGNUP_URL = 'https://developer.salesforce.com/signup';

/** Props for {@link FreeDeveloperEditionLink}. */
interface FreeDeveloperEditionLinkProps {
  testId: string;
  className?: string;
}

/**
 * "No org yet? Get a free Developer Edition": shown while no org is
 * registered. Nothing on the way in said a free org exists, and someone with
 * none had no way through the first card. A link the person clicks, opened in
 * their browser: nothing is sent from here.
 */
export const FreeDeveloperEditionLink: React.FC<FreeDeveloperEditionLinkProps> = ({
  testId,
  className,
}) => {
  const { t } = useTranslation();
  return (
    <p className={cn('text-xs text-text-secondary', className)} data-testid={testId}>
      {t('common.freeDeveloperEdition.question')}{' '}
      {/* In the text's own colour, told apart by its underline and its icon:
          the theme's link blue does not read 4.5:1 on every surface. */}
      <a
        href={DEVELOPER_EDITION_SIGNUP_URL}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 text-text-primary underline"
        data-testid={`${testId}-link`}
      >
        {t('common.freeDeveloperEdition.link')}
        <ExternalLink size={10} aria-hidden="true" className="shrink-0" />
      </a>
    </p>
  );
};
