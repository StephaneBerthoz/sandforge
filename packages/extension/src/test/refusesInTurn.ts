/**
 * A target that refuses several values of a record, one a write: the first of
 * its refusals whose field the record still gives a value to, and the record
 * is in once none of them is left. Seen on a real org: refused for one list of
 * two, a record sent again without it was refused for the other.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import type { SaveErrorDetail } from '../core/common/existingRecordMatch.js';

/** What the target answers of a record sent. */
export interface AnswerInTurn {
  id: string;
  success: boolean;
  errors: string[];
  errorDetails?: SaveErrorDetail[];
}

/** The refusals of a record's list, of its address, of its sender and of its price. */
export const REFUSALS = {
  list: {
    statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
    message: 'bad value for restricted picklist field: Gold',
    fields: ['Tier__c'],
  },
  address: {
    statusCode: 'INVALID_EMAIL_ADDRESS',
    message: 'Email: invalid email address: jane@acme',
    fields: ['Email'],
  },
  sender: {
    statusCode: 'INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST',
    message: 'bad value for restricted picklist field: desk',
    fields: ['Sender__c'],
  },
  price: {
    statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
    message: 'No price under ten',
    fields: ['Price__c'],
  },
} as const satisfies Record<string, SaveErrorDetail>;

/** What a record holds that a target refuses for itself: the values of its lists and its address. */
export const VALUES_REFUSED_FOR_THEMSELVES = {
  Tier__c: 'Gold',
  Email: 'jane@acme',
  Sender__c: 'desk',
};

/** Those, and a price a rule of the target refuses. */
export const REFUSED_VALUES = { ...VALUES_REFUSED_FOR_THEMSELVES, Price__c: 4 };

/** One of {@link REFUSALS}. */
export type RefusalInTurn = keyof typeof REFUSALS;

/** Every order `of` can come in, each with the name a test gives it. */
export function ordersOf<K extends string>(of: readonly K[]): Array<readonly [string, K[]]> {
  const orders = (left: readonly K[]): K[][] =>
    left.length === 0
      ? [[]]
      : left.flatMap((first) =>
          orders(left.filter((each) => each !== first)).map((rest) => [first, ...rest]),
        );
  return orders(of).map((order) => [order.join(', then '), order] as const);
}

/** The answer of a target that refuses a record for each of `refusals` in turn. */
export function answersInTurn(
  refusals: readonly SaveErrorDetail[],
  id = '003000000000901AAA',
): (record: Readonly<Record<string, unknown>>) => AnswerInTurn {
  return (record) => {
    const refusal = refusals.find(({ fields }) => fields.some((field) => field in record));
    if (!refusal) return { id, success: true, errors: [] };
    return {
      id: '',
      success: false,
      errors: [`${refusal.statusCode}: ${refusal.message}`],
      errorDetails: [{ ...refusal, fields: [...refusal.fields] }],
    };
  };
}
