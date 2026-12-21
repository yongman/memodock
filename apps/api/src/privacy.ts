import { pool } from './db.js';

export type PrivacyClass = 'standard' | 'sensitive' | 'local_only';

export type PrivacyPolicy = {
  cloudAllowed: boolean;
  localFirst: boolean;
  cloudContentScope: 'all' | 'standard_only';
  defaultPrivacyClass: PrivacyClass;
};

const defaultPolicy: PrivacyPolicy = {
  cloudAllowed: true,
  localFirst: true,
  cloudContentScope: 'standard_only',
  defaultPrivacyClass: 'standard'
};

export async function getPrivacyPolicy(ownerId: string): Promise<PrivacyPolicy> {
  const result = await pool.query<{
    cloudAllowed: boolean;
    localFirst: boolean;
    cloudContentScope: PrivacyPolicy['cloudContentScope'];
    defaultPrivacyClass: PrivacyClass;
  }>(
    `SELECT cloud_allowed AS "cloudAllowed", local_first AS "localFirst",
            cloud_content_scope AS "cloudContentScope",
            default_privacy_class AS "defaultPrivacyClass"
     FROM privacy_policies WHERE owner_id = $1`,
    [ownerId]
  );
  return result.rows[0] ?? defaultPolicy;
}

export function canSendToCloud(policy: PrivacyPolicy, privacyClass: PrivacyClass) {
  if (!policy.cloudAllowed || policy.localFirst) return false;
  return privacyClass === 'standard' || (privacyClass === 'sensitive' && policy.cloudContentScope === 'all');
}

export function normalizePrivacyClass(value: unknown, fallback: PrivacyClass = defaultPolicy.defaultPrivacyClass): PrivacyClass {
  return value === 'sensitive' || value === 'local_only' || value === 'standard' ? value : fallback;
}
