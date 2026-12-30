/**
 * The objects no masking writes, whoever asks: the users, who sign in with
 * what their record holds, and the records an org is set up by.
 *
 * Asked to mask everything recognized, the command line gave the line that
 * masks `User`: a made-up `Username` and `Email` over every active user, the
 * one who runs it included, and nobody signs in any more. A template with a
 * rule on it did the same, and so did an org that classifies a field of its
 * users as personal. The others hold a name or an address too, and what they
 * hold is how the org works for everyone: its public groups, its sender
 * addresses, the templates of its emails, who is a member of a site.
 */

/** What an object no masking writes holds: the people who sign in, or how the org is set up. */
export type NeverMasked = 'users' | 'setup';

/** The code a masking of one of them is refused with. */
export const OBJECT_NEVER_MASKED = 'OBJECT_NEVER_MASKED';

/** The people who sign in. */
export const USER_OBJECT = 'User';

/** What an org is set up by, kept as records: who may do what, how one signs in, what it sends. */
const SETUP: readonly string[] = [
  'AuthConfig',
  'AuthConfigProviders',
  'AuthProvider',
  'AuthSession',
  'BrandTemplate',
  'ConnectedApplication',
  'EmailDomainFilter',
  'EmailDomainKey',
  'EmailRelay',
  'EmailRoutingAddress',
  'EmailServicesAddress',
  'EmailServicesFunction',
  'EmailTemplate',
  'ExternalDataUserAuth',
  'Group',
  'GroupMember',
  'NamedCredential',
  'Network',
  'NetworkMember',
  'NetworkMemberGroup',
  'OauthToken',
  'Organization',
  'OrgWideEmailAddress',
  'PermissionSet',
  'PermissionSetAssignment',
  'PermissionSetGroup',
  'PermissionSetLicense',
  'PermissionSetLicenseAssign',
  'Profile',
  'QueueSobject',
  'SamlSsoConfig',
  'Site',
  'ThirdPartyAccountLink',
  'UserLicense',
  'UserLogin',
  'UserPackageLicense',
  'UserRole',
];

const NEVER_MASKED: ReadonlyMap<string, NeverMasked> = new Map([
  [USER_OBJECT.toLowerCase(), 'users'],
  ...SETUP.map((name) => [name.toLowerCase(), 'setup'] as const),
]);

/** Why no masking writes an object, read whatever its case; undefined of one a masking may write. */
export function neverMasked(objectApiName: string): NeverMasked | undefined {
  return NEVER_MASKED.get(objectApiName.trim().toLowerCase());
}

/** What is said of the users of an org, for a refusal and for a panel's words of it. */
export const USERS_NEVER_MASKED =
  'No masking writes User: its records are the people who sign in to the org, and a made-up ' +
  'Username or Email would keep them out, you included. As it copies production into a sandbox, ' +
  'Salesforce puts .invalid after the addresses of its users: sandforge users asks back those of ' +
  'the people you name, and masks nothing.';

/** The same of what an org is set up by, `{{apiNames}}` for the objects. */
export const SETUP_NEVER_MASKED =
  'No masking writes {{apiNames}}: what [it holds|they hold] sets up the org, and a made-up value ' +
  'there would change it for everyone who works in it.';

/** What is left to do, `{{apiNames}}` for the objects. */
export const NEVER_MASKED_WAY =
  'Ask for other objects, and take any rule on {{apiNames}} out of the template.';

/**
 * Why a masking of `objects` is refused, one or several of them being ones no
 * masking writes; undefined where it may go on.
 *
 * @param objects - Those it is asked for, or its rules name.
 */
export function neverMaskedRefusal(objects: Iterable<string>): string | undefined {
  const asked = new Map<string, string>();
  for (const name of objects) {
    if (neverMasked(name) !== undefined && !asked.has(name.trim().toLowerCase())) {
      asked.set(name.trim().toLowerCase(), name.trim());
    }
  }
  if (asked.size === 0) return undefined;
  const names = [...asked.values()];
  const setup = names.filter((name) => neverMasked(name) === 'setup');
  const said = [
    ...(setup.length < names.length ? [USERS_NEVER_MASKED] : []),
    ...(setup.length > 0
      ? [
          SETUP_NEVER_MASKED.replace('{{apiNames}}', setup.join(', ')).replace(
            /\[([^|\]]*)\|([^\]]*)\]/,
            setup.length === 1 ? '$1' : '$2',
          ),
        ]
      : []),
    NEVER_MASKED_WAY.replace('{{apiNames}}', names.join(', ')),
    'Nothing was written.',
  ];
  return said.join(' ');
}

/** The objects a template's rules name, each once, as they write it. */
export function objectsOfRules(rules: ReadonlyArray<{ fieldPattern: string }>): string[] {
  return [...new Set(rules.map(({ fieldPattern }) => fieldPattern.split('.')[0] ?? ''))];
}
