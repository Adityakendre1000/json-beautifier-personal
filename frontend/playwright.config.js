import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './browser-tests',
  workers: 1,
  timeout: 30000,
  use: {
    baseURL: process.env.WORKBENCH_TEST_URL ?? 'http://127.0.0.1:8080',
    launchOptions: process.env.WORKBENCH_BROWSER ? { executablePath: process.env.WORKBENCH_BROWSER } : {},
    acceptDownloads: true,
  },
});
