import http from 'node:http';
import https from 'node:https';
import config from '../../config/config.js';
import { logger } from '../../config/logger.js';

export const AUTO_CONNECT_DELAYS_MS = [2000, 10_000, 30_000] as const;
const ATTEMPT_TIMEOUT_MS = 5000;

type FetchLike = typeof fetch;
type SleepLike = (ms: number) => Promise<void>;

const defaultSleep: SleepLike = (ms) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as any).unref?.();
  });

const postJson = (
  url: string,
  body: string,
  headers: Record<string, string>,
): Promise<{ ok: boolean; status: number; json: () => Promise<any> }> =>
  new Promise((resolve, reject) => {
    const target = new URL(url);
    const transport = target.protocol === 'https:' ? https : http;
    const req = transport.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method: 'POST',
        headers: {
          ...headers,
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: ATTEMPT_TIMEOUT_MS,
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          resolve({
            ok: status >= 200 && status < 300,
            status,
            json: async () => (data ? JSON.parse(data) : undefined),
          });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });

export interface AutoConnectOptions {
  fetch?: FetchLike;
  sleep?: SleepLike;
}

export const autoConnectProduct = async (
  options: AutoConnectOptions = {},
): Promise<void> => {
  const ac = config.cronzivo.autoConnect;
  if (config.env === 'test') return;
  if (!ac.enabled) return;

  const apiUrl = ac.apiUrl.replace(/\/+$/, '');
  const doSleep = options.sleep ?? defaultSleep;

  const payload = JSON.stringify({
    code: config.cronzivo.productCode,
    name: ac.productName,
    environment: config.cronzivo.environment,
    base_url: ac.publicBaseUrl,
    management_api_prefix: config.cronzivo.mgmtPrefix,
  });

  for (let attempt = 0; attempt < AUTO_CONNECT_DELAYS_MS.length; attempt += 1) {
    await doSleep(AUTO_CONNECT_DELAYS_MS[attempt] as number);
    try {
      const endpoint = `${apiUrl}/products/auto-connect`;
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.cronzivo.apiKey}`,
      };
      const response = options.fetch
        ? await options.fetch(endpoint, {
            method: 'POST',
            headers,
            body: payload,
            signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
          } as any)
        : await postJson(endpoint, payload, headers);

      const ok = (response as any).ok;
      const status = (response as any).status;
      if (ok) {
        logger.info(
          `[CRONZIVO] auto-connect result=CONNECTED attempt=${attempt + 1}`,
        );
        return;
      }

      if (status === 409) {
        let details: unknown = undefined;
        try {
          details = (await (response as any).json())?.details;
        } catch {
          details = undefined;
        }
        const registered = (details as any)?.registered ?? {};
        logger.warn(
          `[CRONZIVO] auto-connect result=MISMATCH attempt=${attempt + 1} registered=${JSON.stringify(registered)}`,
        );
        return;
      }

      logger.error(
        `[CRONZIVO] auto-connect attempt=${attempt + 1} failed status=${status}`,
      );
    } catch (error: any) {
      logger.error(
        `[CRONZIVO] auto-connect attempt=${attempt + 1} failed: ${error?.message ?? String(error)}`,
      );
    }
  }

  logger.error(
    `[CRONZIVO] auto-connect result=FAILED attempts=${AUTO_CONNECT_DELAYS_MS.length}`,
  );
};
