import type { ListedAnonymizationTemplate } from '@sandforge/shared';

/**
 * Predefined anonymization rule templates for data privacy compliance.
 *
 * A rule whose method needs a setting carries it here: the value a constant
 * writes, how much of a value a truncation keeps. Without them a constant
 * wrote an empty value and a truncation kept nothing. A hash rule carries no
 * salt: the run hashes with the key its window draws, and a salt written into
 * a template ships to everyone who installs it.
 *
 * GDPR Complete masks what GDPR Standard masks, the same way, and the other
 * standard fields that hold a contact's, a lead's or a case's personal data
 * — but for the middle name, which an org without middle names lacks, and
 * the state and the country, too wide to name anybody: their other phones and
 * fax, birthdate, other address, the coordinates of their addresses and
 * assistant, the requester a web form gave a case, and their descriptions, redacted in the text — an
 * account's too: a person account's description is the account's own, no
 * Contact rule reaches it, and a verification found the person's email and
 * name left in it. On a business account, redact replaces only the personal
 * data the text holds. It is
 * a template of its own rather than more rules in GDPR Standard and CCPA
 * California: a run masks every field its template names or nothing, a
 * describe lists only what the connected user may read, and a field more in
 * a template that ships would refuse, `MASKING_FIELDS_UNSEEN`, every run of
 * it that passed for a user field-level security hides that field from. Cases
 * bring their own refusals besides — a closed case an org's validation rule
 * lets nobody edit, a user with no access to cases.
 */
export const ANONYMIZATION_TEMPLATES = [
  {
    id: 'tpl-gdpr-standard',
    name: 'GDPR Standard',
    description:
      'Standard GDPR compliance: anonymize personal data fields across common Salesforce objects.',
    complianceFramework: 'gdpr',
    rules: [
      {
        fieldPattern: 'Contact.FirstName',
        ruleType: 'fake',
        description: 'Replace with fake first name.',
      },
      {
        fieldPattern: 'Contact.LastName',
        ruleType: 'fake',
        description: 'Replace with fake last name.',
      },
      {
        fieldPattern: 'Contact.Email',
        ruleType: 'fake',
        description: 'Replace with fake email address.',
      },
      {
        fieldPattern: 'Contact.Phone',
        ruleType: 'mask',
        description: 'Mask phone number (keep last 4 digits).',
        // Without it the mask ran to the end of the value, and no digit was kept.
        config: { maskKeepLast: 4 },
      },
      {
        fieldPattern: 'Contact.MailingStreet',
        ruleType: 'fake',
        description: 'Replace with fake street address.',
      },
      {
        fieldPattern: 'Contact.MailingCity',
        ruleType: 'fake',
        description: 'Replace with fake city.',
      },
      {
        fieldPattern: 'Contact.MailingPostalCode',
        ruleType: 'mask',
        description: 'Mask postal code.',
      },
      {
        fieldPattern: 'Lead.FirstName',
        ruleType: 'fake',
        description: 'Replace with fake first name.',
      },
      {
        fieldPattern: 'Lead.LastName',
        ruleType: 'fake',
        description: 'Replace with fake last name.',
      },
      {
        fieldPattern: 'Lead.Email',
        ruleType: 'fake',
        description: 'Replace with fake email address.',
      },
      { fieldPattern: 'Lead.Phone', ruleType: 'mask', description: 'Mask phone number.' },
      {
        fieldPattern: 'Lead.Street',
        ruleType: 'fake',
        description: 'Replace with fake street address.',
      },
      {
        fieldPattern: 'Account.BillingStreet',
        ruleType: 'fake',
        description: 'Replace with fake address.',
      },
      { fieldPattern: 'Account.Phone', ruleType: 'mask', description: 'Mask phone number.' },
    ],
  },
  {
    id: 'tpl-ccpa-california',
    name: 'CCPA California',
    description:
      'CCPA compliance: anonymize consumer personal information per California privacy regulations.',
    complianceFramework: 'ccpa',
    rules: [
      {
        fieldPattern: 'Contact.FirstName',
        ruleType: 'fake',
        description: 'Replace consumer first name.',
      },
      {
        fieldPattern: 'Contact.LastName',
        ruleType: 'fake',
        description: 'Replace consumer last name.',
      },
      {
        fieldPattern: 'Contact.Email',
        ruleType: 'hash',
        description: 'Hash email for pseudonymization.',
      },
      { fieldPattern: 'Contact.Phone', ruleType: 'nullify', description: 'Nullify phone number.' },
      {
        fieldPattern: 'Contact.MailingStreet',
        ruleType: 'nullify',
        description: 'Nullify street address.',
      },
      { fieldPattern: 'Contact.MailingCity', ruleType: 'nullify', description: 'Nullify city.' },
      {
        fieldPattern: 'Contact.MailingPostalCode',
        ruleType: 'nullify',
        description: 'Nullify postal code.',
      },
      {
        fieldPattern: 'Contact.Birthdate',
        ruleType: 'nullify',
        description: 'Remove date of birth.',
      },
      {
        fieldPattern: 'Lead.Email',
        ruleType: 'hash',
        description: 'Hash email for pseudonymization.',
      },
      { fieldPattern: 'Lead.Phone', ruleType: 'nullify', description: 'Nullify phone number.' },
    ],
  },
  {
    id: 'tpl-hipaa-health',
    name: 'HIPAA Health Data',
    description:
      'HIPAA compliance: de-identify protected health information (PHI) in healthcare Salesforce orgs.',
    complianceFramework: 'hipaa',
    rules: [
      {
        fieldPattern: 'Contact.FirstName',
        ruleType: 'fake',
        description: 'Replace patient first name.',
      },
      {
        fieldPattern: 'Contact.LastName',
        ruleType: 'fake',
        description: 'Replace patient last name.',
      },
      { fieldPattern: 'Contact.Email', ruleType: 'hash', description: 'Hash email address.' },
      { fieldPattern: 'Contact.Phone', ruleType: 'mask', description: 'Mask phone number.' },
      {
        fieldPattern: 'Contact.Birthdate',
        ruleType: 'nullify',
        description: 'Remove date of birth (PHI).',
      },
      {
        fieldPattern: 'Contact.MailingStreet',
        ruleType: 'nullify',
        description: 'Remove address (PHI).',
      },
      {
        fieldPattern: 'Contact.MailingCity',
        ruleType: 'nullify',
        description: 'Remove city (PHI).',
      },
      {
        fieldPattern: 'Contact.MailingState',
        ruleType: 'nullify',
        description: 'Remove state (PHI).',
      },
      {
        fieldPattern: 'Contact.MailingPostalCode',
        ruleType: 'truncate',
        description: 'Truncate to first 3 digits.',
        config: { truncateLength: 3, truncateKeep: 'first' },
      },
      { fieldPattern: 'Account.Name', ruleType: 'fake', description: 'Replace facility name.' },
      { fieldPattern: 'Account.Phone', ruleType: 'mask', description: 'Mask facility phone.' },
    ],
  },
  {
    id: 'tpl-sandbox-scrub',
    name: 'Sandbox Data Scrub',
    description:
      'General-purpose sandbox data scrubbing: masks the personal data of the fields it names, for safe development use.',
    complianceFramework: 'custom',
    rules: [
      { fieldPattern: 'Contact.FirstName', ruleType: 'fake', description: 'Fake first name.' },
      { fieldPattern: 'Contact.LastName', ruleType: 'fake', description: 'Fake last name.' },
      {
        fieldPattern: 'Contact.Email',
        ruleType: 'preserve_format',
        description: 'Replace keeping email format.',
      },
      {
        fieldPattern: 'Contact.Phone',
        ruleType: 'preserve_format',
        description: 'Replace keeping phone format.',
      },
      { fieldPattern: 'Lead.FirstName', ruleType: 'fake', description: 'Fake first name.' },
      { fieldPattern: 'Lead.LastName', ruleType: 'fake', description: 'Fake last name.' },
      {
        fieldPattern: 'Lead.Email',
        ruleType: 'preserve_format',
        description: 'Replace keeping email format.',
      },
      { fieldPattern: 'Lead.Company', ruleType: 'fake', description: 'Fake company name.' },
      { fieldPattern: 'Account.Name', ruleType: 'fake', description: 'Fake account name.' },
      {
        fieldPattern: 'Account.Website',
        ruleType: 'constant',
        description: 'Replace with placeholder URL.',
        config: { constantValue: 'https://example.com' },
      },
      { fieldPattern: 'Opportunity.Name', ruleType: 'fake', description: 'Fake opportunity name.' },
    ],
  },
  {
    id: 'tpl-gdpr-complete',
    name: 'GDPR Complete',
    description:
      'GDPR Standard, plus the other personal fields of contacts, leads and cases: other phones, ' +
      'fax, birthdate, other address, coordinates, assistant, web requester, and descriptions ' +
      'redacted. Middle names, states and countries stay.',
    complianceFramework: 'gdpr',
    rules: [
      {
        fieldPattern: 'Contact.FirstName',
        ruleType: 'fake',
        description: 'Replace with fake first name.',
      },
      {
        fieldPattern: 'Contact.LastName',
        ruleType: 'fake',
        description: 'Replace with fake last name.',
      },
      {
        fieldPattern: 'Contact.Email',
        ruleType: 'fake',
        description: 'Replace with fake email address.',
      },
      {
        fieldPattern: 'Contact.Phone',
        ruleType: 'mask',
        description: 'Mask phone number (keep last 4 digits).',
        config: { maskKeepLast: 4 },
      },
      {
        fieldPattern: 'Contact.MobilePhone',
        ruleType: 'mask',
        description: 'Mask mobile phone number (keep last 4 digits).',
        config: { maskKeepLast: 4 },
      },
      {
        fieldPattern: 'Contact.HomePhone',
        ruleType: 'mask',
        description: 'Mask home phone number (keep last 4 digits).',
        config: { maskKeepLast: 4 },
      },
      {
        fieldPattern: 'Contact.OtherPhone',
        ruleType: 'mask',
        description: 'Mask other phone number (keep last 4 digits).',
        config: { maskKeepLast: 4 },
      },
      {
        fieldPattern: 'Contact.Fax',
        ruleType: 'mask',
        description: 'Mask fax number (keep last 4 digits).',
        config: { maskKeepLast: 4 },
      },
      {
        fieldPattern: 'Contact.Birthdate',
        ruleType: 'nullify',
        description: 'Remove date of birth.',
      },
      {
        fieldPattern: 'Contact.MailingStreet',
        ruleType: 'fake',
        description: 'Replace with fake street address.',
      },
      {
        fieldPattern: 'Contact.MailingCity',
        ruleType: 'fake',
        description: 'Replace with fake city.',
      },
      {
        fieldPattern: 'Contact.MailingPostalCode',
        ruleType: 'mask',
        description: 'Mask postal code.',
      },
      {
        fieldPattern: 'Contact.MailingLatitude',
        ruleType: 'nullify',
        description: 'Remove the coordinates of the address.',
      },
      {
        fieldPattern: 'Contact.MailingLongitude',
        ruleType: 'nullify',
        description: 'Remove the coordinates of the address.',
      },
      {
        fieldPattern: 'Contact.OtherStreet',
        ruleType: 'fake',
        description: 'Replace with fake street address.',
      },
      {
        fieldPattern: 'Contact.OtherCity',
        ruleType: 'fake',
        description: 'Replace with fake city.',
      },
      {
        fieldPattern: 'Contact.OtherPostalCode',
        ruleType: 'mask',
        description: 'Mask postal code.',
      },
      {
        fieldPattern: 'Contact.OtherLatitude',
        ruleType: 'nullify',
        description: 'Remove the coordinates of the address.',
      },
      {
        fieldPattern: 'Contact.OtherLongitude',
        ruleType: 'nullify',
        description: 'Remove the coordinates of the address.',
      },
      {
        fieldPattern: 'Contact.AssistantName',
        ruleType: 'nullify',
        description: "Remove the assistant's name.",
      },
      {
        fieldPattern: 'Contact.AssistantPhone',
        ruleType: 'mask',
        description: "Mask the assistant's phone number (keep last 4 digits).",
        config: { maskKeepLast: 4 },
      },
      {
        fieldPattern: 'Contact.Description',
        ruleType: 'redact',
        description: 'Redact the personal data in the description, keep the rest of the text.',
      },
      {
        fieldPattern: 'Lead.FirstName',
        ruleType: 'fake',
        description: 'Replace with fake first name.',
      },
      {
        fieldPattern: 'Lead.LastName',
        ruleType: 'fake',
        description: 'Replace with fake last name.',
      },
      {
        fieldPattern: 'Lead.Email',
        ruleType: 'fake',
        description: 'Replace with fake email address.',
      },
      { fieldPattern: 'Lead.Phone', ruleType: 'mask', description: 'Mask phone number.' },
      {
        fieldPattern: 'Lead.MobilePhone',
        ruleType: 'mask',
        description: 'Mask mobile phone number.',
      },
      {
        fieldPattern: 'Lead.Fax',
        ruleType: 'mask',
        description: 'Mask fax number (keep last 4 digits).',
        config: { maskKeepLast: 4 },
      },
      {
        fieldPattern: 'Lead.Street',
        ruleType: 'fake',
        description: 'Replace with fake street address.',
      },
      { fieldPattern: 'Lead.City', ruleType: 'fake', description: 'Replace with fake city.' },
      { fieldPattern: 'Lead.PostalCode', ruleType: 'mask', description: 'Mask postal code.' },
      {
        fieldPattern: 'Lead.Latitude',
        ruleType: 'nullify',
        description: 'Remove the coordinates of the address.',
      },
      {
        fieldPattern: 'Lead.Longitude',
        ruleType: 'nullify',
        description: 'Remove the coordinates of the address.',
      },
      {
        fieldPattern: 'Lead.Description',
        ruleType: 'redact',
        description: 'Redact the personal data in the description, keep the rest of the text.',
      },
      {
        fieldPattern: 'Account.BillingStreet',
        ruleType: 'fake',
        description: 'Replace with fake address.',
      },
      { fieldPattern: 'Account.Phone', ruleType: 'mask', description: 'Mask phone number.' },
      {
        fieldPattern: 'Account.Description',
        ruleType: 'redact',
        description:
          'Redact the personal data in the description, a person account’s above all, keep the rest.',
      },
      {
        fieldPattern: 'Case.SuppliedName',
        ruleType: 'nullify',
        description: 'Remove the name the requester gave.',
      },
      {
        fieldPattern: 'Case.SuppliedEmail',
        ruleType: 'fake',
        description: 'Replace with fake email address.',
      },
      {
        fieldPattern: 'Case.SuppliedPhone',
        ruleType: 'mask',
        description: 'Mask phone number (keep last 4 digits).',
        config: { maskKeepLast: 4 },
      },
      {
        fieldPattern: 'Case.Description',
        ruleType: 'redact',
        description: 'Redact the personal data in the description, keep the rest of the text.',
      },
    ],
  },
] as const satisfies readonly ListedAnonymizationTemplate[];
