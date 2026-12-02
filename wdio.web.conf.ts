import fs from 'fs';
import path from 'path';
import { config as sharedConfig } from './wdio.shared.conf';
import { ENV } from './shared/config/env.config';

const chromeArgs = [
  '--window-size=1440,900',
  '--no-sandbox',
  '--disable-dev-shm-usage'
];

if (ENV.web.headless) {
  chromeArgs.push('--headless=new');
}

const localChromedriver = path.resolve(
  process.cwd(),
  'node_modules/.cache/chromedriver/chromedriver-mac-arm64/chromedriver'
);
const chromedriverBinary =
  process.env.CHROMEDRIVER_PATH ||
  (fs.existsSync(localChromedriver) ? localChromedriver : undefined);

export const config: WebdriverIO.Config = {
  ...sharedConfig,
  baseUrl: ENV.web.baseUrl,
  maxInstances: 1,
  capabilities: [
    {
      browserName: ENV.web.browser || 'chrome',
      'goog:chromeOptions': {
        args: chromeArgs
      },
      ...(chromedriverBinary
        ? { 'wdio:chromedriverOptions': { binary: chromedriverBinary } }
        : {})
    }
  ],

  beforeScenario: async function () {
    try {
      await browser.deleteCookies();
    } catch {
      // Ignore if no active page yet
    }
  },

  afterScenario: async function () {
    try {
      await browser.deleteCookies();
      await browser.execute(() => {
        try {
          window.localStorage.clear();
          window.sessionStorage.clear();
        } catch {
          // Ignore storage access errors on about:blank
        }
      });
    } catch {
      // Ignore cleanup errors if browser window closed
    }
  }
};
