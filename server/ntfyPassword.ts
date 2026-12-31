import { randomInt } from "node:crypto";

// Characters that are easy to confuse when typing are left out:
// uppercase I, lowercase l, digit 0, uppercase O and lowercase o.
const NTFY_PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz123456789";

export const NTFY_PASSWORD_LENGTH = 32;

export function generateNtfyPassword(length = NTFY_PASSWORD_LENGTH): string {
  let password = "";
  for (let index = 0; index < length; index += 1) {
    password += NTFY_PASSWORD_ALPHABET[randomInt(NTFY_PASSWORD_ALPHABET.length)];
  }
  return password;
}
