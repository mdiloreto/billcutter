import { describe, expect, it } from 'vitest';
import {
  assertNoSensitiveData,
  ERR_SENSITIVE_DATA_FORBIDDEN,
  isSensitiveDataForbiddenError,
  isValidLuhn,
  openBillcutterStore,
  scanSensitiveData,
  scanStringForSensitiveData,
  SensitiveDataForbiddenError,
} from '../src/index.js';

// Build synthetic test fixtures dynamically so repo zero-PII hygiene scans never false-positive.
const LUHN_VALID_PLAIN = ['4111', '1111', '1111', '1111'].join('');
const LUHN_VALID_GROUPED = ['5500', '0000', '0000', '0004'].join(' ');
const LUHN_VALID_DASHED = ['3782', '822463', '10005'].join('-');
const LUHN_INVALID_TICKET = ['4111', '1111', '1111', '1112'].join('');
const FAKE_GITHUB_TOKEN = ['ghp_', 'AbCdEf1234567890GhIjKl1234567890MnOp'].join('');
const FAKE_GATEWAY_TOKEN = ['wag_', 'syntheticTestTokenValue001'].join('');
const FAKE_OPENAI_LIKE_TOKEN = ['sk-', 'syntheticTestKeyValue1234567890'].join('');
const FAKE_PEM_HEADER = ['-----BEGIN', ' RSA PRIVATE KEY-----'].join('');

describe('sensitive-data-guard', () => {
  it('validates Luhn checksums accurately', () => {
    expect(isValidLuhn(LUHN_VALID_PLAIN)).toBe(true);
    expect(isValidLuhn(LUHN_VALID_GROUPED.replace(/\s+/g, ''))).toBe(true);
    expect(isValidLuhn(LUHN_VALID_DASHED.replace(/-/g, ''))).toBe(true);
    expect(isValidLuhn(LUHN_INVALID_TICKET)).toBe(false);
    expect(isValidLuhn('123456')).toBe(false);
  });

  it('rejects Luhn-valid PANs in plain, grouped, and dashed formats', () => {
    for (const candidate of [LUHN_VALID_PLAIN, LUHN_VALID_GROUPED, LUHN_VALID_DASHED]) {
      const hit = scanStringForSensitiveData(`Card ref: ${candidate}`, 'notes');
      expect(hit.ok).toBe(false);
      if (!hit.ok) {
        expect(hit.code).toBe(ERR_SENSITIVE_DATA_FORBIDDEN);
        expect(hit.category).toBe('card_pan');
        expect(hit.fieldPath).toBe('notes');
      }
    }
  });

  it('allows non-Luhn long numbers such as ticket references or case IDs', () => {
    expect(scanStringForSensitiveData(`Ticket #${LUHN_INVALID_TICKET}`, 'ticketRef')).toEqual({
      ok: true,
    });
    expect(scanStringForSensitiveData('Case ref 9876543210987651', 'ticketRef')).toEqual({
      ok: true,
    });
  });

  it('rejects CVV, PIN/password/clave bancaria, OTP/2FA, API/gateway tokens, and PEM keys', () => {
    const cases: readonly { readonly text: string; readonly expectedCategory: string }[] = [
      { text: 'Use CVV: 842 on checkout', expectedCategory: 'card_cvv' },
      { text: 'código de seguridad es 1234', expectedCategory: 'card_cvv' },
      { text: 'password=SuperSecret99', expectedCategory: 'pin_or_password' },
      { text: 'clave bancaria: 882211', expectedCategory: 'pin_or_password' },
      { text: 'ATM pin is 4321', expectedCategory: 'pin_or_password' },
      { text: 'Your OTP code: 654321', expectedCategory: 'otp_or_2fa' },
      { text: '2fa secret: JBSWY3DPEHPK3PXP', expectedCategory: 'otp_or_2fa' },
      { text: `Gateway header ${FAKE_GATEWAY_TOKEN}`, expectedCategory: 'api_or_gateway_token' },
      { text: `GitHub ${FAKE_GITHUB_TOKEN}`, expectedCategory: 'api_or_gateway_token' },
      { text: `Key ${FAKE_OPENAI_LIKE_TOKEN}`, expectedCategory: 'api_or_gateway_token' },
      { text: 'api_key=test_secret_value_1234', expectedCategory: 'api_or_gateway_token' },
      { text: `${FAKE_PEM_HEADER}\nMIIE...`, expectedCategory: 'private_key_pem' },
    ];

    for (const testCase of cases) {
      const hit = scanStringForSensitiveData(testCase.text, 'field');
      expect(hit.ok).toBe(false);
      if (!hit.ok) {
        expect(hit.code).toBe(ERR_SENSITIVE_DATA_FORBIDDEN);
        expect(hit.category).toBe(testCase.expectedCategory);
      }
    }
  });

  it('scans nested objects, arrays, and object keys without echoing secret plaintext in error envelopes', () => {
    const payload = {
      outer: {
        items: [
          { safe: 'Fiber 300Mbps' },
          { nested: `My clave bancaria es 991122` },
        ],
      },
    };

    const result = scanSensitiveData(payload, 'root');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.category).toBe('pin_or_password');
      expect(result.fieldPath).toBe('root.outer.items[1].nested');
    }

    let caught: unknown;
    try {
      assertNoSensitiveData(payload, 'root');
    } catch (err) {
      caught = err;
    }
    expect(isSensitiveDataForbiddenError(caught)).toBe(true);
    if (caught instanceof SensitiveDataForbiddenError) {
      const env = caught.toEnvelope();
      expect(env.code).toBe('ERR_SECRET_TRIPWIRE');
      expect(env.message).toContain(ERR_SENSITIVE_DATA_FORBIDDEN);
      expect(env.message).not.toContain('991122');
      expect(env.details?.domainCode).toBe(ERR_SENSITIVE_DATA_FORBIDDEN);
      expect(env.details?.fieldPath).toBe('root.outer.items[1].nested');
    }
  });

  it('prevents any sensitive plaintext from being persisted to SQLite across all write operations', () => {
    const store = openBillcutterStore({ dbPath: ':memory:' });
    try {
      expect(() =>
        store.upsertProfile({
          providerSlug: 'movistar',
          country: 'AR',
          category: 'isp',
          planLabel: 'Fibra 300',
          currency: 'ARS',
          baselineMonthlyMinor: 4_500_000,
          currentMonthlyMinor: 2_700_000,
          notes: `Card ${LUHN_VALID_PLAIN}`,
        }),
      ).toThrow(SensitiveDataForbiddenError);
      expect(store.listProfiles()).toHaveLength(0);

      expect(() =>
        store.upsertOpportunity({
          dedupKey: 'opp-sensitive',
          providerSlug: 'galicia',
          title: 'Promo',
          details: `Use OTP 123456 to unlock`,
          benefitType: 'rebate',
          sourceTier: 'public_web',
        }),
      ).toThrow(SensitiveDataForbiddenError);
      expect(store.listOpportunities()).toHaveLength(0);

      expect(() =>
        store.upsertCase({
          kind: 'negotiation',
          providerSlug: 'movistar',
          channel: 'whatsapp',
          terms: `Token ${FAKE_GATEWAY_TOKEN}`,
        }),
      ).toThrow(SensitiveDataForbiddenError);
      expect(store.listCases()).toHaveLength(0);

      // Seed a valid accepted case so a pending verification exists, then reject sensitive verification notes.
      const seeded = store.upsertCase({
        kind: 'negotiation',
        providerSlug: 'movistar',
        channel: 'whatsapp',
        status: 'accepted_by_user',
        achievedMonthlyMinor: 2_000_000,
        expectedCheckDate: '2026-06-15',
      });
      expect(seeded.verification).not.toBeNull();

      expect(() =>
        store.recordBillVerification({
          caseId: seeded.savingsCase.id,
          observedAmountMinor: 2_000_000,
          notes: `${FAKE_PEM_HEADER} leaked`,
        }),
      ).toThrow(SensitiveDataForbiddenError);

      // Verification remains untouched ('pending') and zero savings events created.
      const reloaded = store.getVerificationById(seeded.verification?.id ?? '');
      expect(reloaded?.status).toBe('pending');
      expect(reloaded?.observedAmountMinor).toBeNull();
      expect(store.listSavingsEvents()).toHaveLength(0);
    } finally {
      store.close();
    }
  });
});
