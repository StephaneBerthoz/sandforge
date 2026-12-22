import type { FieldMapping, MappingType } from '@sandforge/shared';
import { areFieldTypesCompatible } from './FieldTypeValidator.js';

/** Source/target field metadata for auto-mapping. */
export interface AutoMapFieldInfo {
  apiName: string;
  label: string;
  type: string;
}

/** Auto-mapping suggestion with confidence score. */
export interface AutoMapSuggestion {
  sourceField: string;
  targetField: string;
  type: MappingType;
  confidence: number;
  reason: string;
}

/**
 * Intelligent auto-mapper that matches source and target fields
 * using multiple matching strategies:
 * 1. Exact API name match
 * 2. Normalized name match (case-insensitive, strip suffixes)
 * 3. Label similarity match
 * 4. Type-compatible fallback match
 */
export class AutoFieldMapper {
  /** Minimum confidence threshold to include a suggestion (0-1). */
  private readonly minConfidence: number;

  constructor(minConfidence = 0.4) {
    this.minConfidence = minConfidence;
  }

  /**
   * Generate auto-mapping suggestions between source and target fields.
   * Returns suggestions sorted by confidence (highest first).
   *
   * A field goes to its own name before a look-alike may take it, then the
   * likeliest pair first. Taken in the source's order, `Amount_2023__c` wrote
   * its values into the target's `Amount_2024__c`, whose own field came after.
   */
  suggest(sourceFields: AutoMapFieldInfo[], targetFields: AutoMapFieldInfo[]): AutoMapSuggestion[] {
    const suggestions: AutoMapSuggestion[] = [];
    const sourcesLeft = new Map(sourceFields.map((field) => [field.apiName, field]));
    const targetsLeft = new Map(targetFields.map((field) => [field.apiName, field]));
    const take = (match: AutoMapSuggestion): void => {
      suggestions.push(match);
      sourcesLeft.delete(match.sourceField);
      targetsLeft.delete(match.targetField);
    };
    const kept = (match: AutoMapSuggestion): boolean =>
      match.confidence > 0 && match.confidence >= this.minConfidence;

    for (const source of [...sourcesLeft.values()]) {
      const twin = targetsLeft.get(source.apiName);
      const match = twin && this.computeScore(source, twin);
      if (match && kept(match)) take(match);
    }

    const lookAlikes: AutoMapSuggestion[] = [];
    for (const source of sourcesLeft.values()) {
      for (const target of targetsLeft.values()) {
        const match = this.computeScore(source, target);
        if (kept(match)) lookAlikes.push(match);
      }
    }
    lookAlikes.sort((a, b) => b.confidence - a.confidence);
    for (const match of lookAlikes) {
      if (sourcesLeft.has(match.sourceField) && targetsLeft.has(match.targetField)) take(match);
    }

    return suggestions.sort((a, b) => b.confidence - a.confidence);
  }

  /**
   * Convert suggestions to FieldMapping[] (only those above threshold).
   */
  toMappings(suggestions: AutoMapSuggestion[]): FieldMapping[] {
    return suggestions.map((s) => ({
      sourceField: s.sourceField,
      targetField: s.targetField,
      type: s.type,
    }));
  }

  /**
   * Compute match score between a source and target field.
   */
  private computeScore(source: AutoMapFieldInfo, target: AutoMapFieldInfo): AutoMapSuggestion {
    // Strategy 1: Exact API name match
    if (source.apiName === target.apiName) {
      return {
        sourceField: source.apiName,
        targetField: target.apiName,
        type: this.inferType(source, target),
        confidence: 1.0,
        reason: 'exact_name',
      };
    }

    // Strategy 2: Normalized name match (case-insensitive, strip __c, __r), of
    // types that fit, as strategies 3 and 4: `Active__c`, a picklist, onto
    // `Active`, a checkbox, had the precheck refuse the whole run.
    const normalizedSource = this.normalize(source.apiName);
    const normalizedTarget = this.normalize(target.apiName);
    if (
      normalizedSource === normalizedTarget &&
      normalizedSource.length > 0 &&
      this.isTypeCompatible(source.type, target.type)
    ) {
      return {
        sourceField: source.apiName,
        targetField: target.apiName,
        type: this.inferType(source, target),
        confidence: 0.9,
        reason: 'normalized_name',
      };
    }

    /*
     * Strategy 3: label similarity — and the types have to fit.
     *
     * A shared label is not a shared type: `Active__c` (a picklist labelled
     * "Active") and `IsActive` (a checkbox labelled "Active") score 1.0. This
     * strategy used to emit that pair, and the field-type precheck then refused
     * the whole run over a mapping nobody had typed — telling the user to map
     * onto a compatible type or add a transform, on a Quick Sync that has no
     * mapping screen at all. Strategy 4 below already required compatibility;
     * requiring it here too means the auto-mapper can no longer produce a
     * configuration the run will reject.
     */
    const labelSimilarity = this.stringSimilarity(
      source.label.toLowerCase(),
      target.label.toLowerCase(),
    );
    if (labelSimilarity >= 0.8 && this.isTypeCompatible(source.type, target.type)) {
      return {
        sourceField: source.apiName,
        targetField: target.apiName,
        type: this.inferType(source, target),
        confidence: Math.min(0.85, labelSimilarity),
        reason: 'label_match',
      };
    }

    // Strategy 4: Partial name match + type compatibility
    const nameSimilarity = this.stringSimilarity(normalizedSource, normalizedTarget);
    const typeCompatible = this.isTypeCompatible(source.type, target.type);
    if (nameSimilarity >= 0.6 && typeCompatible) {
      return {
        sourceField: source.apiName,
        targetField: target.apiName,
        type: this.inferType(source, target),
        confidence: nameSimilarity * 0.7,
        reason: 'partial_match',
      };
    }

    // No match
    return {
      sourceField: source.apiName,
      targetField: target.apiName,
      type: 'direct',
      confidence: 0,
      reason: 'no_match',
    };
  }

  /** Normalize API name: lowercase, strip __c/__r suffixes, remove underscores. */
  private normalize(name: string): string {
    return name.replace(/__c$/i, '').replace(/__r$/i, '').replace(/_/g, '').toLowerCase();
  }

  /** Compute string similarity (Dice coefficient). */
  private stringSimilarity(a: string, b: string): number {
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;

    const bigramsA = this.bigrams(a);
    const bigramsB = this.bigrams(b);

    let intersection = 0;
    const bCopy = [...bigramsB];

    for (const bg of bigramsA) {
      const idx = bCopy.indexOf(bg);
      if (idx >= 0) {
        intersection++;
        bCopy.splice(idx, 1);
      }
    }

    return (2 * intersection) / (bigramsA.length + bigramsB.length);
  }

  /** Generate bigrams from a string. */
  private bigrams(str: string): string[] {
    const result: string[] = [];
    for (let i = 0; i < str.length - 1; i++) {
      result.push(str.slice(i, i + 2));
    }
    return result;
  }

  /** Check if two Salesforce field types are compatible. */
  /**
   * Delegated to the table the field-type precheck enforces, so a suggestion
   * is never one the run would refuse — and never withheld where the run would
   * have accepted it. This class kept its own narrower table, and the two
   * disagreed both ways; see `areFieldTypesCompatible`.
   */
  private isTypeCompatible(sourceType: string, targetType: string): boolean {
    return areFieldTypesCompatible(sourceType, targetType);
  }

  /** Infer the best mapping type based on source/target types. */
  private inferType(source: AutoMapFieldInfo, target: AutoMapFieldInfo): MappingType {
    if (source.apiName === target.apiName && source.type === target.type) {
      return 'direct';
    }
    if (source.apiName !== target.apiName) {
      return 'rename';
    }
    return 'direct';
  }
}
