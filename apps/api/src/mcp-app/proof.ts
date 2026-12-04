import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { base64Url, fingerprint } from '../broker/crypto';
import { seconds } from '../broker/db';

export type AppSubject = {
  userId: string;
  clientId: string;
  generation: string;
  tokenHash: string;
  expiresAt?: number;
};

export const proofInput = z.strictObject({
  proof: z.string().max(2048).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/),
});

// A proof authorizes only its signed operation in this exact OAuth session.
export function appProof<T extends z.ZodType<{ expiresAt: number }>>(purpose: string, schema: T) {
  function sign(secret: string, subject: AppSubject, body: string) {
    return fingerprint(secret, [purpose, subject.userId, subject.clientId, subject.generation, subject.tokenHash, body]);
  }
  return {
    async create(secret: string, subject: AppSubject, value: z.output<T>) {
      const body = base64Url(new TextEncoder().encode(JSON.stringify(value)));
      return body + '.' + await sign(secret, subject, body);
    },
    async verify(secret: string, subject: AppSubject, token: string): Promise<z.output<T> | null> {
      const [body, mac] = token.split('.');
      const expected = await sign(secret, subject, body);
      if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
      const decoded = schema.safeParse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
      return decoded.success && decoded.data.expiresAt > seconds() ? decoded.data : null;
    },
  };
}
