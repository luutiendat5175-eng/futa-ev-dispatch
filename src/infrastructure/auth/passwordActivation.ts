import 'server-only';
import { createHash, randomBytes } from 'node:crypto';

export const hashActivationCode = (code: string) => createHash('sha256').update(code).digest('hex');

export function generateActivationCode() {
  const raw = randomBytes(12).toString('hex').toUpperCase();
  return { code: raw.match(/.{4}/g)!.join('-'), hash: hashActivationCode(raw) };
}
