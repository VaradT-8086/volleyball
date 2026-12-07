// M4: private room codes (workflow.md 3.5). 6 characters from an alphabet
// without I, L, O, 0 or 1 (31 characters: about 887 million codes).
// Generated with crypto.randomInt so codes cannot be predicted.
import { randomInt } from 'node:crypto';

export const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 6;

const CODE_RE = new RegExp(`^[${ALPHABET}]{${CODE_LENGTH}}$`);

export function generateCode(rand = randomInt) {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) code += ALPHABET[rand(ALPHABET.length)];
  return code;
}

export function isValidCode(code) {
  return typeof code === 'string' && CODE_RE.test(code);
}

// Players may type a code in lower case or with spaces around it.
export function normalizeCode(input) {
  return typeof input === 'string' ? input.trim().toUpperCase() : '';
}

// A code not yet in use; retries on collision.
export function uniqueCode(exists, gen = generateCode, maxTries = 20) {
  for (let i = 0; i < maxTries; i += 1) {
    const code = gen();
    if (!exists(code)) return code;
  }
  throw new Error('could not find a free room code');
}
