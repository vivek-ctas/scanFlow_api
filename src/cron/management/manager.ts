import config from '../../config/config.js';
import { logger } from '../../config/logger.js';
import {
  CronManager as SdkCronManager,
  loadConfig,
  type CronzivoLogger,
} from '@cronzivo/core';
import { MongoCronStore } from '@cronzivo/store-mongo';
import { JOB_REGISTRY } from './registry.js';

const sdkLogger: CronzivoLogger = {
  info: (msg) => logger.info(msg),
  warn: (msg) => logger.warn(msg),
  error: (msg) => logger.error(msg),
};

const sdkConfig = loadConfig({
  env: process.env,
  enabled: config.cronzivo.enabled,
  apiKey: config.cronzivo.apiKey,
  apiKeySecondary: config.cronzivo.apiKeySecondary,
  productCode: config.cronzivo.productCode,
  environment: config.cronzivo.environment,
  allowedOrigins: config.cronzivo.allowedOrigins,
  mgmtPrefix: config.cronzivo.mgmtPrefix,
  bulkRunConcurrency: config.cronzivo.bulkRunConcurrency,
  executionRetentionDays: config.cronzivo.executionRetentionDays,
  logRetentionDays: config.cronzivo.logRetentionDays,
  auditRetentionDays: config.cronzivo.auditRetentionDays,
  reconcileSec: config.cronzivo.reconcileSec,
});

const mongoUri = config.mongoose.url;

class ScanflowCronManager extends SdkCronManager {
  private seeded = false;

  constructor() {
    const store = new MongoCronStore({
      uri: mongoUri,
      dbName: new URL(mongoUri).pathname.replace(/^\//, ''),
      executionRetentionDays: config.cronzivo.executionRetentionDays,
      logRetentionDays: config.cronzivo.logRetentionDays,
      auditRetentionDays: config.cronzivo.auditRetentionDays,
    });
    super({ config: sdkConfig, store, jobs: JOB_REGISTRY, logger: sdkLogger });
  }

  override async seedSchedules(): Promise<void> {
    // Ensure store is initialized for direct seed calls in tests.
    await (this.store as MongoCronStore).init();
    await super.seedSchedules();
    this.seeded = true;
  }

  override async start(): Promise<void> {
    await super.start();
  }
}

export const cronManager = new ScanflowCronManager();
