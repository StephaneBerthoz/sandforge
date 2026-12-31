/**
 * Frozen Reference Dataset — core engine (extraction, anonymization,
 * non-reidentification control, dead-ID sweep) and load phase.
 *
 * Core engine: the FrozenDataset data structures, the manifest, and the
 * PersonContact sidecar. Load phase: FrozenDatasetLoader (replayable load
 * with entry guards, schema alignment, placeholders, 2-pass cycles and the
 * person accounts' contacts linked to the platform's, or sent as their own)
 * and PostLoadVerifier, plus the implementations
 * of the engine extension points (TargetRecordTypeIdResolver,
 * SasReferenceIdMappingStore).
 */

export * from './types.js';
export * from './SasPathGuard.js';
export * from './DeterministicPseudonymizer.js';
export * from './schemaWords.js';
export * from './rulesFile.js';
export * from './rulesDraft.js';
export * from './rulesDraftRead.js';
export * from './queryTemplates.js';
export * from './CoverageMatrixSelector.js';
export * from './ScopedDossierHealthChecker.js';
export * from './selectionStore.js';
export * from './discoveryStore.js';
export * from './FrozenDatasetExtractor.js';
export * from './FrozenDatasetAnonymizer.js';
export * from './NonReidentificationControl.js';
export * from './frozenAndControlled.js';
export * from './manifest.js';
export * from './FrozenDatasetReader.js';
export * from './contactPointsKept.js';
export * from './manifestInfo.js';
export * from './FrozenDatasetWriter.js';
export * from './datasetDigest.js';

// Load phase and post-load verification.
export * from './loadTypes.js';
export * from './LoadGuards.js';
export * from './TargetRecordTypeIdResolver.js';
export * from './SasReferenceIdMappingStore.js';
export * from './loadRecords.js';
export * from './CountingContract.js';
export * from './SchemaAligner.js';
export * from './FrozenDatasetLoader.js';
export * from './PostLoadVerifier.js';
export * from './BulkDmlWriterAdapter.js';
