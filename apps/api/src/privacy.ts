import type { PoolClient } from 'pg';
import { pool } from './db.js';

export type PrivacyClass = 'standard' | 'sensitive' | 'local_only';

export type PrivacyPolicy = {
  cloudAllowed: boolean;
  localFirst: boolean;
  cloudContentScope: 'all' | 'standard_only';
  defaultPrivacyClass: PrivacyClass;
};

export const defaultPolicy: PrivacyPolicy = {
  cloudAllowed: true,
  localFirst: true,
  cloudContentScope: 'standard_only',
  defaultPrivacyClass: 'standard'
};

export const privacyPolicyQuery = `
  SELECT cloud_allowed AS "cloudAllowed", local_first AS "localFirst",
         cloud_content_scope AS "cloudContentScope", default_privacy_class AS "defaultPrivacyClass"
  FROM privacy_policies WHERE owner_id = $1`;

export async function getPrivacySettings(ownerId: string, client: PoolClient | typeof pool = pool) {
  const result = await client.query<PrivacyPolicy>(privacyPolicyQuery, [ownerId]);
  return { policy: result.rows[0] ?? defaultPolicy, hasSavedPolicy: result.rows.length > 0 };
}

export async function getPrivacyPolicy(ownerId: string): Promise<PrivacyPolicy> {
  return (await getPrivacySettings(ownerId)).policy;
}

export function canSendToCloud(policy: PrivacyPolicy, privacyClass: PrivacyClass) {
  if (!policy.cloudAllowed || policy.localFirst) return false;
  return privacyClass === 'standard' || (privacyClass === 'sensitive' && policy.cloudContentScope === 'all');
}

export function normalizePrivacyClass(value: unknown, fallback: PrivacyClass = defaultPolicy.defaultPrivacyClass): PrivacyClass {
  return value === 'sensitive' || value === 'local_only' || value === 'standard' ? value : fallback;
}
