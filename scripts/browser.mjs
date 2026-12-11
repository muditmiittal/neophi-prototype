import fs from 'node:fs';
import { chromium } from 'playwright-core';

/**
 * The browser the scripts drive: PLAYWRIGHT_EXECUTABLE_PATH if set, else Chrome or Edge where Windows
 * installs them. Undefined lets Playwright use its own download. Five scripts import this by name
 * (check-interactions, deck-shots, shot-spiral, shots-app, shot); it was missing, so they failed to load.
 */
export function findChromium() {
  return process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].find((file) => fs.existsSync(file));
}

export function launchBrowser() {
  const executablePath = findChromium();
  return chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
}
