import crypto from 'node:crypto';
import { AppError } from './errors.js';

export interface ParsedSignatureHeader {
  timestamp: number;
  v1: string;
}

export function parseSignatureHeader(header: string | undefined): ParsedSignatureHeader {
  if (!header || typeof header !== 'string') {
    throw new AppError(401, 'MISSING_SIGNATURE', 'Missing X-Signature header');
  }

  const parts = header.split(',').map((p) => p.trim());
  let tStr: string | undefined;
  let v1: string | undefined;

  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === 't') tStr = val;
    if (key === 'v1') v1 = val;
  }

  if (!tStr || !v1 || !/^\d+$/.test(tStr) || !/^[0-9a-fA-F]{64}$/.test(v1)) {
    throw new AppError(401, 'MALFORMED_SIGNATURE', 'Malformed X-Signature header');
  }

  return {
    timestamp: Number(tStr),
    v1: v1.toLowerCase(),
  };
}

export function computeWebhookSignature(
  secret: string,
  timestamp: number,
  rawBody: Buffer | string,
): string {
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(`${timestamp}.`);
  hmac.update(rawBody);
  return hmac.digest('hex');
}

export function signWebhookHeader(
  secret: string,
  rawBody: Buffer | string,
  timestamp = Math.floor(Date.now() / 1000),
): string {
  const v1 = computeWebhookSignature(secret, timestamp, rawBody);
  return `t=${timestamp},v1=${v1}`;
}

export function verifyWebhookSignature(params: {
  header: string | undefined;
  rawBody: Buffer | string;
  secret: string;
  toleranceSeconds: number;
  nowUnixSeconds?: number;
}): { timestamp: number } {
  const { header, rawBody, secret, toleranceSeconds } = params;
  const now = params.nowUnixSeconds ?? Math.floor(Date.now() / 1000);

  const parsed = parseSignatureHeader(header);
  const age = Math.abs(now - parsed.timestamp);
  if (age > toleranceSeconds) {
    throw new AppError(
      401,
      'WEBHOOK_TIMESTAMP_EXPIRED',
      'Webhook timestamp is outside the allowed replay tolerance window',
      { age_seconds: age, tolerance_seconds: toleranceSeconds },
    );
  }

  const expectedHex = computeWebhookSignature(secret, parsed.timestamp, rawBody);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const receivedBuf = Buffer.from(parsed.v1, 'hex');

  if (expectedBuf.length !== receivedBuf.length || !crypto.timingSafeEqual(expectedBuf, receivedBuf)) {
    throw new AppError(401, 'INVALID_SIGNATURE', 'Webhook HMAC signature verification failed');
  }

  return { timestamp: parsed.timestamp };
}
