import { randomBytes } from 'node:crypto';

const PUBLIC_ID_LENGTH = 11;

/** 11 URL-safe characters (`A-Z a-z 0-9 _ -`) from a CSPRNG. */
export function generatePublicId(): string {
  return randomBytes(9).toString('base64url').slice(0, PUBLIC_ID_LENGTH);
}
