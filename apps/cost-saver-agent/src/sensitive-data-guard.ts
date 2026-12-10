import {
  AgentSdkError,
  type AgentSdkErrorEnvelope,
} from '@whatsapp-agents/sdk';

export const ERR_SENSITIVE_DATA_FORBIDDEN = 'ERR_SENSITIVE_DATA_FORBIDDEN' as const;

export type SensitiveDataCategory =
  | 'card_pan'
  | 'card_cvv'
  | 'pin_or_password'
  | 'otp_or_2fa'
  | 'api_or_gateway_token'
  | 'private_key_pem';

export interface SensitiveDataScanHit {
  readonly ok: false;
  readonly code: typeof ERR_SENSITIVE_DATA_FORBIDDEN;
  readonly category: SensitiveDataCategory;
  readonly fieldPath: string;
}

export type SensitiveDataScanResult =
  | { readonly ok: true }
  | SensitiveDataScanHit;

export class SensitiveDataForbiddenError extends AgentSdkError {
  public readonly domainCode = ERR_SENSITIVE_DATA_FORBIDDEN;
  public readonly category: SensitiveDataCategory;
  public readonly fieldPath: string;

  public constructor(category: SensitiveDataCategory, fieldPath: string) {
    super(
      'ERR_SECRET_TRIPWIRE',
      `${ERR_SENSITIVE_DATA_FORBIDDEN}: Refused prohibited ${category} content in '${fieldPath}'`,
      {
        httpStatus: 422,
        retryable: false,
        details: {
          domainCode: ERR_SENSITIVE_DATA_FORBIDDEN,
          category,
          fieldPath,
        },
      },
    );
    this.name = 'SensitiveDataForbiddenError';
    this.category = category;
    this.fieldPath = fieldPath;
  }

  public override toEnvelope(): AgentSdkErrorEnvelope {
    return super.toEnvelope();
  }
}

export function isSensitiveDataForbiddenError(
  value: unknown,
): value is SensitiveDataForbiddenError {
  return value instanceof SensitiveDataForbiddenError;
}

/**
 * Standard Luhn checksum validation for 13-19 digit payment card PAN candidates.
 */
export function isValidLuhn(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) {
    return false;
  }

  let sum = 0;
  let shouldDouble = false;

  for (let i = digits.length - 1; i >= 0; i -= 1) {
    const code = digits.charCodeAt(i) - 48;
    if (code < 0 || code > 9) {
      return false;
    }
    let digit = code;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }

  return sum % 10 === 0;
}

const PAN_CANDIDATE_REGEX = /(?<!\d)\d(?:[\s-]?\d){12,18}(?!\d)/g;

const CVV_PATTERN =
  /\b(?:cvv2?|cvc2?|cid|csc|card\s+security\s+code|c[oó]digo\s+de\s+seguridad)\b\s*(?:is\s+|es\s+|[:=#-]\s*)?\d{3,4}\b/i;

const PIN_OR_PASSWORD_PATTERNS: readonly RegExp[] = [
  /\b(?:password|passwd|pwd|passphrase|contrase[nñ]a)\b\s*(?:is\s+|es\s+|[:=#-]\s*)\S+/i,
  /\bclave\s+(?:de\s+acceso|bancaria|homebanking|token|web|telef[oó]nica|num[eé]rica|personal)\b\s*(?:es\s+|[:=#-]\s*)?\S+/i,
  /\b(?:pin|banking\s+pin|atm\s+pin|card\s+pin)\b\s*(?:is\s+|es\s+|[:=#-]\s*)\d{4,8}\b/i,
];

const OTP_OR_2FA_PATTERNS: readonly RegExp[] = [
  /\b(?:(?:otp|2fa|mfa|totp)(?:\s+(?:code|passcode|pin|token))?|one[-\s]?time\s+(?:code|passcode|password)|verification\s+code|c[oó]digo\s+(?:otp|2fa|mfa|de\s+verificaci[oó]n|token)|token\s+de\s+seguridad)\b\s*(?:is\s+|es\s+|[:=#-]\s*)?\d{4,8}\b/i,
  /\b(?:2fa|mfa|totp)\s+(?:secret|seed|key)\b\s*(?:is\s+|es\s+|[:=#-]\s*)\S+/i,
];

const TOKEN_PATTERNS: readonly RegExp[] = [
  /\b(?:wag_[A-Za-z0-9._-]{6,}|obp_[A-Za-z0-9._-]{6,}|obs_[A-Za-z0-9._-]{6,}|ghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|npm_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[0-9A-Za-z-]{10,})\b/,
  /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|bearer\s+token)\b\s*[:=]\s*[A-Za-z0-9._-]{8,}/i,
];

const PEM_PRIVATE_KEY_PATTERN =
  /-----\s*BEGIN\s+(?:[A-Z0-9]+\s+)*PRIVATE\s+KEY\s*-----/i;

/**
 * Scans a single string for prohibited credentials, secrets, tokens, PEM keys, or Luhn-valid PANs.
 * Never returns or logs the matched secret plaintext.
 */
export function scanStringForSensitiveData(
  input: string,
  fieldPath = 'value',
): SensitiveDataScanResult {
  if (input.length === 0) {
    return { ok: true };
  }

  if (PEM_PRIVATE_KEY_PATTERN.test(input)) {
    return {
      ok: false,
      code: ERR_SENSITIVE_DATA_FORBIDDEN,
      category: 'private_key_pem',
      fieldPath,
    };
  }

  for (const pattern of TOKEN_PATTERNS) {
    if (pattern.test(input)) {
      return {
        ok: false,
        code: ERR_SENSITIVE_DATA_FORBIDDEN,
        category: 'api_or_gateway_token',
        fieldPath,
      };
    }
  }

  if (CVV_PATTERN.test(input)) {
    return {
      ok: false,
      code: ERR_SENSITIVE_DATA_FORBIDDEN,
      category: 'card_cvv',
      fieldPath,
    };
  }

  for (const pattern of OTP_OR_2FA_PATTERNS) {
    if (pattern.test(input)) {
      return {
        ok: false,
        code: ERR_SENSITIVE_DATA_FORBIDDEN,
        category: 'otp_or_2fa',
        fieldPath,
      };
    }
  }

  for (const pattern of PIN_OR_PASSWORD_PATTERNS) {
    if (pattern.test(input)) {
      return {
        ok: false,
        code: ERR_SENSITIVE_DATA_FORBIDDEN,
        category: 'pin_or_password',
        fieldPath,
      };
    }
  }

  PAN_CANDIDATE_REGEX.lastIndex = 0;
  let match = PAN_CANDIDATE_REGEX.exec(input);
  while (match !== null) {
    const digits = match[0].replace(/[\s-]/g, '');
    if (isValidLuhn(digits)) {
      return {
        ok: false,
        code: ERR_SENSITIVE_DATA_FORBIDDEN,
        category: 'card_pan',
        fieldPath,
      };
    }
    match = PAN_CANDIDATE_REGEX.exec(input);
  }

  return { ok: true };
}

function scanValueRecursive(
  value: unknown,
  fieldPath: string,
  seen: WeakSet<object>,
): SensitiveDataScanResult {
  if (value === null || value === undefined) {
    return { ok: true };
  }

  if (typeof value === 'string') {
    return scanStringForSensitiveData(value, fieldPath);
  }

  if (typeof value !== 'object') {
    return { ok: true };
  }

  if (seen.has(value)) {
    return { ok: true };
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = scanValueRecursive(value[i], `${fieldPath}[${i}]`, seen);
      if (!hit.ok) {
        return hit;
      }
    }
    return { ok: true };
  }

  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const keyHit = scanStringForSensitiveData(key, `${fieldPath}.<key>`);
    if (!keyHit.ok) {
      return keyHit;
    }
    const childPath = fieldPath.length > 0 ? `${fieldPath}.${key}` : key;
    const hit = scanValueRecursive(entry, childPath, seen);
    if (!hit.ok) {
      return hit;
    }
  }

  return { ok: true };
}

/**
 * Recursively inspects any incoming payload for sensitive credentials/PANs/tokens.
 */
export function scanSensitiveData(
  value: unknown,
  fieldPath = 'payload',
): SensitiveDataScanResult {
  return scanValueRecursive(value, fieldPath, new WeakSet<object>());
}

/**
 * Fails closed with `SensitiveDataForbiddenError` (`ERR_SENSITIVE_DATA_FORBIDDEN`)
 * before touching SQLite or logging plaintext.
 */
export function assertNoSensitiveData(value: unknown, fieldPath = 'payload'): void {
  const result = scanSensitiveData(value, fieldPath);
  if (!result.ok) {
    throw new SensitiveDataForbiddenError(result.category, result.fieldPath);
  }
}
