import http from 'node:http';
import https from 'node:https';
import type { CronJobDefinition, CronzivoConfig } from '@cronzivo/contract';
import {
  AUTO_CONNECT_DELAYS_MS,
  CronManager,
  autoConnectProduct as sdkAutoConnect,
  deriveMgmtKey as deriveManagementKey,
  sanitizeText,
  verifyManagementToken,
} from '@cronzivo/core';
import { createExpressRouter } from '@cronzivo/express';
import { MongoCronStore } from '@cronzivo/store-mongo';
import config from '../config/config.js';
import { logger } from '../config/logger.js';
import { Usage } from '../models/index.js';
import { activateEligibleSubscriptions } from '../services/subscription.service.js';
import { runAutoCloseJob } from '../services/support.service.js';
import { sendSubscriptionExpiryReminders } from './subscription/subscription-reminder.cron.js';

export { AUTO_CONNECT_DELAYS_MS, deriveManagementKey, verifyManagementToken };

export const JOB_REGISTRY: readonly CronJobDefinition[] = [
  {
    id: 'subscription_expiry',
    name: 'Subscription Expiry',
    description: 'Expire overdue active subscriptions and promote successors.',
    defaultExpression: '* * * * *',
    defaultTimezone: 'UTC',
    concurrentSafe: false,
    capabilities: { start: true, stop: true, run: true, update_schedule: true },
    handler: async () => {
      await activateEligibleSubscriptions();
      return 'subscription expiry check completed';
    },
  },
  {
    id: 'subscription_reminders',
    name: 'Subscription Reminders',
    description: 'Send 7/3/1/0-day UTC subscription expiry reminder emails.',
    defaultExpression: '*/30 * * * *',
    defaultTimezone: 'UTC',
    concurrentSafe: false,
    capabilities: { start: true, stop: true, run: true, update_schedule: true },
    handler: async () => {
      const sent = await sendSubscriptionExpiryReminders();
      return `sent ${sent} reminder(s)`;
    },
  },
  {
    id: 'usage_purge',
    name: 'Usage Purge',
    description: 'Delete usage rows past their retention timestamp.',
    defaultExpression: '0 * * * *',
    defaultTimezone: 'UTC',
    concurrentSafe: false,
    capabilities: { start: true, stop: true, run: true, update_schedule: true },
    handler: async () => {
      const result = await Usage.deleteMany({
        purge_after: { $lte: new Date() },
      });
      return `purged ${result.deletedCount ?? 0} usage row(s)`;
    },
  },
  {
    id: 'support_auto_close',
    name: 'Support Auto Close',
    description: 'Close idle resolved support tickets.',
    defaultExpression: '0 * * * *',
    defaultTimezone: 'UTC',
    concurrentSafe: false,
    capabilities: { start: true, stop: true, run: true, update_schedule: true },
    handler: async () => {
      const closed = await runAutoCloseJob();
      return `closed ${closed} ticket(s)`;
    },
  },
];

const cronzivoConfig: CronzivoConfig = {
  enabled: config.cronzivo.enabled,
  apiKey: config.cronzivo.apiKey,
  apiKeySecondary: config.cronzivo.apiKeySecondary,
  productCode: config.cronzivo.productCode,
  environment: config.cronzivo.environment as CronzivoConfig['environment'],
  allowedOrigins: config.cronzivo.allowedOrigins,
  mgmtPrefix: config.cronzivo.mgmtPrefix,
  bulkRunConcurrency: config.cronzivo.bulkRunConcurrency,
  executionRetentionDays: config.cronzivo.executionRetentionDays,
  logRetentionDays: config.cronzivo.logRetentionDays,
  auditRetentionDays: config.cronzivo.auditRetentionDays,
  reconcileSec: config.cronzivo.reconcileSec,
  defaultTimeoutMs: 30 * 60 * 1000,
  executionLeaseMs: 30 * 60 * 1000,
  autoConnect: config.cronzivo.autoConnect,
};

const store = new MongoCronStore({ uri: config.mongoose.url });

const sdkLogger = {
  info: (msg: string) => logger.info(msg),
  warn: (msg: string) => logger.warn(msg),
  error: (msg: string) => logger.error(msg),
};

export const cronManager = new CronManager({
  config: cronzivoConfig,
  store,
  jobs: JOB_REGISTRY,
  logger: sdkLogger,
});

export const cronManagementRouter = createExpressRouter({
  manager: cronManager,
  config: cronManager.config,
  logger: sdkLogger,
});

export interface AutoConnectOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const defaultPost = (
  url: URL,
  body: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> =>
  new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(body)),
        },
        timeout: 5_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) =>
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)),
        );
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });

export const autoConnectProduct = async (
  options: AutoConnectOptions = {},
): Promise<void> => {
  if (!options.fetch && !options.sleep) {
    return sdkAutoConnect({
      config: { ...cronzivoConfig, autoConnect: config.cronzivo.autoConnect },
      env: { ...process.env, NODE_ENV: config.env },
      logger: sdkLogger,
    });
  }

  const ac = config.cronzivo.autoConnect;
  if (config.env === 'test' || !ac.enabled) return;
  const apiUrl = ac.apiUrl.replace(/\/+$/, '');
  if (!apiUrl || !ac.publicBaseUrl || !ac.productName) {
    throw new Error(
      'CronZivo auto-connect requires CRONZIVO_API_URL, CRONZIVO_PUBLIC_BASE_URL and CRONZIVO_PRODUCT_NAME',
    );
  }

  const sleep =
    options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const url = `${apiUrl}/products/auto-connect`;
  const payload = JSON.stringify({
    code: config.cronzivo.productCode,
    name: ac.productName,
    environment: config.cronzivo.environment,
    base_url: ac.publicBaseUrl,
    management_api_prefix: config.cronzivo.mgmtPrefix,
  });

  for (let attempt = 0; attempt < AUTO_CONNECT_DELAYS_MS.length; attempt += 1) {
    await sleep(AUTO_CONNECT_DELAYS_MS[attempt] ?? 0);
    try {
      let status = 0;
      let parsedBody: any = {};
      if (options.fetch) {
        const res = await options.fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.cronzivo.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: payload,
        });
        status = res.status;
        parsedBody = await res.json().catch(() => ({}));
      } else {
        const res = await defaultPost(new URL(url), payload, {
          Authorization: `Bearer ${config.cronzivo.apiKey}`,
        });
        status = res.status;
        try {
          parsedBody = JSON.parse(res.body);
        } catch {
          parsedBody = {};
        }
      }
      if (status >= 200 && status < 300) {
        logger.info(`[CRONZIVO] auto-connect CONNECTED attempt=${attempt + 1}`);
        return;
      }
      if (status === 409) {
        logger.warn(
          `[CRONZIVO] auto-connect MISMATCH: ${JSON.stringify(parsedBody?.details?.registered ?? '')}`,
        );
        return;
      }
    } catch (error) {
      logger.warn(
        `[CRONZIVO] auto-connect attempt=${attempt + 1} failed: ${sanitizeText(error, 200)}`,
      );
    }
  }
  logger.warn('[CRONZIVO] auto-connect failed after max retries');
};
