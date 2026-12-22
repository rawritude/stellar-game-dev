import type { Request, Response, NextFunction } from 'express';
import { Keypair, StrKey } from '@stellar/stellar-sdk';

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function isValidStellarAddress(address: unknown): address is string {
  return typeof address === 'string' && StrKey.isValidEd25519PublicKey(address);
}

/**
 * Verifies Ed25519 Stellar request signatures when `x-stellar-signature` is provided.
 * Format signed by clients: `${timestamp}:${JSON.stringify(req.body)}`
 *
 * When no signature header is supplied (e.g. Freighter/browser demo signing mode),
 * the request is allowed through cleanly while still validating `body.address`.
 */
export function verifyOptionalStellarAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const signatureHeader = req.header('x-stellar-signature');
  if (!signatureHeader) {
    next();
    return;
  }

  const addressHeader = req.header('x-stellar-address') ?? (req.body?.address as string | undefined);
  const timestampHeader = req.header('x-stellar-timestamp');

  if (!isValidStellarAddress(addressHeader)) {
    res.status(401).json({
      ok: false,
      error: 'Invalid or missing x-stellar-address for signed request',
    });
    return;
  }

  if (!timestampHeader) {
    res.status(401).json({
      ok: false,
      error: 'Missing x-stellar-timestamp header for signed request',
    });
    return;
  }

  const tsNum = Number(timestampHeader);
  if (!Number.isFinite(tsNum) || Math.abs(Date.now() - tsNum) > MAX_CLOCK_SKEW_MS) {
    res.status(401).json({
      ok: false,
      error: 'Expired or invalid x-stellar-timestamp',
    });
    return;
  }

  if (req.body?.address && req.body.address !== addressHeader) {
    res.status(401).json({
      ok: false,
      error: 'x-stellar-address does not match body.address',
    });
    return;
  }

  try {
    const kp = Keypair.fromPublicKey(addressHeader);
    const payload = Buffer.from(`${timestampHeader}:${JSON.stringify(req.body ?? {})}`, 'utf8');
    const sigBuf =
      /^[0-9a-fA-F]{128}$/.test(signatureHeader)
        ? Buffer.from(signatureHeader, 'hex')
        : Buffer.from(signatureHeader, 'base64');

    const valid = kp.verify(payload, sigBuf);
    if (!valid) {
      res.status(401).json({
        ok: false,
        error: 'Invalid Stellar Ed25519 signature',
      });
      return;
    }
    next();
  } catch (err) {
    res.status(401).json({
      ok: false,
      error: `Stellar signature verification failed: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
}
