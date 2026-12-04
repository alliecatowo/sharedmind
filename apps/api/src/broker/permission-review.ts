import { currentAccessTokenCondition } from '../token-ledger';
import type { AppReviewAuthority } from './app-review';

export type PermissionReview = AppReviewAuthority & { revision: string };

// Both web and app settings writes append to the audit in the same D1 transaction.
// Its rowid orders edits, including edits within the same second or back to an old value.
export function permissionRevision(owner: `?${number}`, connection: `?${number}`) {
  return `COALESCE((SELECT id FROM broker_audit WHERE actor_user_id=${owner} AND entity_id=${connection}
    ORDER BY rowid DESC LIMIT 1),'')`;
}

export function reviewWriteCondition(owner: `?${number}`, connection: `?${number}`, start: number) {
  return `${currentAccessTokenCondition(owner, `?${start}`, `?${start + 1}`)}
    AND unixepoch() < ?${start + 2}
    AND ${permissionRevision(owner, connection)} = ?${start + 3}`;
}

export function reviewBindings(review: PermissionReview) {
  return [review.generation, review.tokenHash, review.expiresAt, review.revision];
}
