import config from '../../config/config.js';
import { logger } from '../../config/logger.js';
import {
  deriveMgmtKey as coreDeriveMgmtKey,
  verifyManagementToken as coreVerifyManagementToken,
} from '@cronzivo/core';

export type VerifyManagementTokenResult = ReturnType<
  typeof coreVerifyManagementToken
>;

const cronzivoAudience = () =>
  `${String(config.cronzivo.productCode).toUpperCase()}|${String(
    config.cronzivo.environment,
  ).toUpperCase()}`;

export const deriveManagementKey = (globalKey: string, aud: string): Buffer =>
  coreDeriveMgmtKey(globalKey, aud);

export const verifyManagementToken = (options: {
  token: string;
  keys: string[];
  expectedAud: string;
  nowSec?: number;
}): VerifyManagementTokenResult => coreVerifyManagementToken(options);

export const verifyBearerToken = (authorization: string | undefined) => {
  if (!authorization || !authorization.startsWith('Bearer ')) {
    return { ok: false as const, reason: 'format' as const };
  }
  const token = authorization.slice('Bearer '.length).trim();
  if (!token) {
    return { ok: false as const, reason: 'format' as const };
  }

  const keys = [config.cronzivo.apiKey, config.cronzivo.apiKeySecondary].filter(
    Boolean,
  ) as string[];
  if (!keys.length) {
    return { ok: false as const, reason: 'signature' as const };
  }

  const result = coreVerifyManagementToken({
    token,
    keys,
    expectedAud: cronzivoAudience(),
  });

  if (!result.ok) {
    logger.warn(`[CRONZIVO] management token rejected: ${result.reason}`);
  }

  return result;
};
