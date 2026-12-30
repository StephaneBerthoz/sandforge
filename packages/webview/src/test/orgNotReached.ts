import en from '../i18n/locales/en.json';

const { certificateNotTrusted, orgAuthExpired } = en.errors;

/** An error as the extension answers it when a certificate kept it from the org, its message for its log. */
export const CERTIFICATE_REFUSED = {
  code: 'CERTIFICATE_NOT_TRUSTED',
  message:
    'CERTIFICATE_NOT_TRUSTED: "UAT" was not reached. The certificate presented for UAT is not ' +
    'recognized (SELF_SIGNED_CERT_IN_CHAIN).',
  retryable: true,
  connection: { org: 'UAT', why: 'SELF_SIGNED_CERT_IN_CHAIN' },
} as const;

/** What a page says of {@link CERTIFICATE_REFUSED}: the catalogue's words, and what to do. */
export const CERTIFICATE_REFUSED_SAID = `${certificateNotTrusted.named.replace('{{org}}', 'UAT')} ${certificateNotTrusted.action}`;

/** An error that says more than the end of the session it is of. */
export const SESSION_ENDED = {
  code: 'PLAN_ERROR',
  message: 'Contact was not described. The session with "UAT" has expired.',
  said: 'Contact was not described.',
  retryable: true,
  orgId: 'org-uat',
  sessionEnded: true,
  connection: { org: 'UAT' },
} as const;

/** What a page says of {@link SESSION_ENDED}: its words, then the session and what renews it. */
export const SESSION_ENDED_SAID = `Contact was not described. ${orgAuthExpired.named.replace('{{org}}', 'UAT')} ${orgAuthExpired.action}`;
