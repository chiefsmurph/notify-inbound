'use strict';

/**
 * Minimal, dependency-free E.164 normalization helper.
 *
 * E.164 is the international phone-number format: a leading "+" followed by
 * up to 15 digits (country code + national number), with no spaces, dashes,
 * parentheses, or other punctuation. Examples: +15551230000, +442071838750.
 *
 * This helper is intentionally forgiving on INPUT (strips common separators)
 * but strict on OUTPUT (either a valid E.164 string or null). We never throw.
 */

/**
 * Normalize a phone number to E.164.
 *
 * Accepts inputs like "+1 (555) 123-0000", "1-555-123-0000", "+15551230000".
 * Returns a canonical "+15551230000" string, or null if it cannot be
 * confidently normalized.
 *
 * Rules:
 *  - Strip all characters except digits and a single leading "+".
 *  - If the input already had a leading "+", keep it.
 *  - If no "+" and the number has 10 digits, assume a US/NANP number and
 *    prepend "+1" (a pragmatic default for the common Twilio/US case).
 *  - If no "+" and the number has 11 digits starting with "1", prepend "+".
 *  - Otherwise, if no "+" is present, we cannot safely guess the country
 *    code, so return null.
 *  - Final result must match ^\+[1-9]\d{1,14}$ or we return null.
 *
 * @param {unknown} input
 * @returns {string|null}
 */
function toE164(input) {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim();
  if (raw === '') return null;

  const hadPlus = raw.startsWith('+');
  // Keep digits only (drop the "+", spaces, dashes, parens, dots, etc.).
  const digits = raw.replace(/[^0-9]/g, '');
  if (digits === '') return null;

  let candidate;
  if (hadPlus) {
    candidate = '+' + digits;
  } else if (digits.length === 10) {
    // Bare 10-digit national number: assume NANP (US/Canada).
    candidate = '+1' + digits;
  } else if (digits.length === 11 && digits.startsWith('1')) {
    candidate = '+' + digits;
  } else {
    // No leading "+" and no safe assumption -> cannot normalize.
    return null;
  }

  // E.164: "+", first digit 1-9, then 1..14 more digits (max 15 total).
  if (/^\+[1-9]\d{1,14}$/.test(candidate)) return candidate;
  return null;
}

/**
 * True if `input` normalizes to the same E.164 number as any entry in `list`.
 * `list` entries are normalized too, so the allowlist can be written loosely.
 *
 * @param {unknown} input
 * @param {string[]} list
 * @returns {boolean}
 */
function isAllowed(input, list) {
  const norm = toE164(input);
  if (!norm) return false;
  if (!Array.isArray(list) || list.length === 0) return false;
  for (const entry of list) {
    if (toE164(entry) === norm) return true;
  }
  return false;
}

/**
 * Parse a comma-separated allowlist env string into an array of E.164 numbers.
 * Blank/invalid entries are dropped. Returns [] for empty/undefined input.
 *
 * @param {string|undefined} value
 * @returns {string[]}
 */
function parseAllowedFrom(value) {
  if (!value) return [];
  return String(value)
    .split(',')
    .map((s) => toE164(s))
    .filter((s) => s !== null);
}

module.exports = { toE164, isAllowed, parseAllowedFrom };
