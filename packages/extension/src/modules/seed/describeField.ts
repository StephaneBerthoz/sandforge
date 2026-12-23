/**
 * The field describe shape the CSV import path validates rows against.
 *
 * Types only: this module compiles to nothing.
 */

/** Subset of Salesforce field describe. */
export interface DescribeField {
  name: string;
  label: string;
  type: string;
  /** False for a field no record is created with: read only, or made by the org. */
  createable?: boolean;
  nillable: boolean;
  defaultValue: unknown;
  /** Whether the org gives the field a value on create when the row has none. */
  defaultedOnCreate?: boolean;
  /** False for a picklist that takes values outside its list. */
  restrictedPicklist?: boolean;
  picklistValues?: Array<{ value: string; active: boolean }>;
  referenceTo?: string[];
  /** Whether the org refuses a value of the field another record holds. */
  unique: boolean;
  /** Whether a unique field takes two values of the same letters in another case for two. */
  caseSensitive?: boolean;
  externalId: boolean;
  length?: number;
  relationshipName?: string;
}
