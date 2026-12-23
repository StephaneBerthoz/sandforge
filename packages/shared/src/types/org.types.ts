import type { UUID, ISODateString } from './common.types.js';

/** Safety tier for Salesforce orgs — controls confirmation UX and audit requirements */
export enum OrgSafetyTier {
  CRITICAL = 'critical',
  HIGH = 'high',
  MEDIUM = 'medium',
  LOW = 'low',
}

/** Type of Salesforce org */
export type OrgType = 'Production' | 'Sandbox' | 'Scratch' | 'Developer';

/** Type of Salesforce sandbox */
export type SandboxType = 'Developer' | 'DeveloperPro' | 'Partial' | 'Full';

/**
 * Where a sandbox's kind was read: `license`, the sandbox list of its
 * production org (`SandboxInfo.LicenseType`); `storage`, deduced from its
 * data storage, which the org card says.
 */
export type SandboxTypeSource = 'license' | 'storage';

/** Authentication method for connecting to an org */
export type AuthMethod = 'oauth_web' | 'oauth_device' | 'jwt' | 'usernamePassword' | 'sfdx_import';

/** Org connection status */
export type OrgStatus = 'connected' | 'expired' | 'error' | 'refreshing';

/** Visual appearance configuration for an org in the sidebar */
export interface OrgAppearance {
  color: string;
  icon: string;
  position: number;
}

/**
 * Org metadata retrieved from Salesforce. A list of the org's features was
 * written on every connection, empty, and read by nothing: what an org holds
 * is read when it is needed (`seed:own-objects`), not guessed at connection.
 */
export interface OrgMetadata {
  apiVersion: string;
  edition: string;
  namespace?: string;
  isSandboxOf?: string;
  /**
   * A scratch org's expiration date (`YYYY-MM-DD`), as the Salesforce CLI
   * listed it when the org was imported. Past it the org is deleted, and no
   * token the CLI holds brings it back.
   */
  expirationDate?: string;
}

/** Salesforce org configuration */
export interface SalesforceOrg {
  id: UUID;
  alias: string;
  username: string;
  instanceUrl: string;
  orgId: string;
  orgType: OrgType;
  /**
   * A sandbox's kind, read as it was connected and each time the first
   * SandForge view of a window checks it (`core/connection/sandboxTypes.ts`);
   * absent until then, or when neither its production org nor its data
   * storage told it.
   */
  sandboxType?: SandboxType;
  /** Where {@link sandboxType} was read; set with it. */
  sandboxTypeFrom?: SandboxTypeSource;
  authMethod: AuthMethod;
  safetyTier: OrgSafetyTier;
  appearance: OrgAppearance;
  metadata: OrgMetadata;
  status: OrgStatus;
  lastConnected: ISODateString;
  tags: string[];
  /**
   * Marked Staging in Org Manager's edit dialog: a sandbox holding real data
   * — a full copy, UAT — which Production Guard takes for a staging org,
   * asking before every delete there. Read of a sandbox alone; absent, the
   * sandbox is a development org.
   */
  staging?: boolean;
  /**
   * The org's own name (`Organization.Name`), as SandForge read it when it
   * connected or imported the org; absent when it did not. What names an org
   * that has no alias of its own, in place of the username the registry
   * keeps as its alias then (`orgDisplayName`).
   */
  organizationName?: string;
  /**
   * Set when a file of the Salesforce CLI said, as the org was imported or
   * signed in, that it is a Dev Hub (`isDevHub`): an org that holds the
   * developer's own work, offered no fill with demo data while another org is
   * connected.
   */
  devHub?: true;
}

/** Connection configuration for authentication */
export interface ConnectionConfig {
  loginUrl: string;
  clientId?: string;
  clientSecret?: string;
  privateKey?: string;
  username?: string;
  accessToken?: string;
  refreshToken?: string;
  instanceUrl?: string;
}

/** Connection pool configuration */
export interface PoolConfig {
  maxConnections: number;
  keepAliveInterval: number;
  connectionTimeout: number;
  idleTimeout: number;
}

/** Result of a health probe against an org */
export interface HealthProbeResult {
  orgId: string;
  healthy: boolean;
  latency: number;
  apiVersion: string;
  limitsSnapshot?: Record<string, { max: number; remaining: number }>;
  timestamp: ISODateString;
}

/** Circuit breaker state */
export type CircuitBreakerState = 'closed' | 'open' | 'half_open';

/** Circuit breaker configuration */
export interface CircuitBreakerConfig {
  failureThreshold: number;
  resetTimeout: number;
  halfOpenRequests: number;
}
