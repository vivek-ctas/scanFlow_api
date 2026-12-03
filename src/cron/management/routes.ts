import { createExpressRouter } from '@cronzivo/express';
import { cronManager } from './manager.js';

export const cronManagementRouter = createExpressRouter({
  manager: cronManager,
  config: cronManager.config,
});
