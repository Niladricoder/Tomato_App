import { describe, expect, it } from 'vitest';
import { signWebhookHeader, verifyWebhookSignature } from '../../src/lib/webhook.js';

const SECRET = 'whsec_aiopen_r2_test';
const BODY = JSON.stringify({
  id: 'evt_123',
  type: 'payment.succeeded',
  data: { order_id: '00000000-0000-0000-0000-000000000001', amount: 24.5 },
});

describe('Payment webhook HMAC verification (M6)', () => {
  it('accepts a validly signed webhook within tolerance window', () => {
    const now = 1_700_000_000;
    const header = signWebhookHeader(SECRET, BODY, now - 15);
    const verified = verifyWebhookSignature({
      header,
      rawBody: Buffer.from(BODY, 'utf8'),
      secret: SECRET,
      toleranceSeconds: 300,
      nowUnixSeconds: now,
    });
    expect(verified.timestamp).toBe(now - 15);
  });

  it('rejects a forged signature', () => {
    const now = 1_700_000_000;
    const header = signWebhookHeader('wrong_secret', BODY, now);
    expect(() =>
      verifyWebhookSignature({
        header,
        rawBody: Buffer.from(BODY, 'utf8'),
        secret: SECRET,
        toleranceSeconds: 300,
        nowUnixSeconds: now,
      }),
    ).toThrow(/signature verification failed/i);
  });

  it('rejects a tampered body (whitespace or amount change)', () => {
    const now = 1_700_000_000;
    const header = signWebhookHeader(SECRET, BODY, now);
    const tampered = BODY.replace('24.5', '1.0');
    expect(() =>
      verifyWebhookSignature({
        header,
        rawBody: Buffer.from(tampered, 'utf8'),
        secret: SECRET,
        toleranceSeconds: 300,
        nowUnixSeconds: now,
      }),
    ).toThrow(/signature verification failed/i);
  });

  it('rejects a replayed webhook outside timestamp tolerance', () => {
    const now = 1_700_000_000;
    const oldHeader = signWebhookHeader(SECRET, BODY, now - 600);
    expect(() =>
      verifyWebhookSignature({
        header: oldHeader,
        rawBody: Buffer.from(BODY, 'utf8'),
        secret: SECRET,
        toleranceSeconds: 300,
        nowUnixSeconds: now,
      }),
    ).toThrow(/replay tolerance/i);
  });

  it('rejects missing or malformed X-Signature header', () => {
    expect(() =>
      verifyWebhookSignature({
        header: undefined,
        rawBody: BODY,
        secret: SECRET,
        toleranceSeconds: 300,
      }),
    ).toThrow(/Missing/);

    expect(() =>
      verifyWebhookSignature({
        header: 'v1=abc',
        rawBody: BODY,
        secret: SECRET,
        toleranceSeconds: 300,
      }),
    ).toThrow(/Malformed/);
  });
});
