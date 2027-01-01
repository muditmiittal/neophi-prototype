import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');

function majorOf(range: string): number {
  const m = range.match(/\d+/);
  if (!m) throw new Error(`Cannot parse major version from "${range}"`);
  return Number(m[0]);
}

function semverAtLeast(version: string, min: [number, number, number]): boolean {
  const parts = version.split('.').map((p) => Number(p.replace(/[^0-9].*$/, '')));
  for (let i = 0; i < 3; i++) {
    const a = parts[i] ?? 0;
    if (a > min[i]) return true;
    if (a < min[i]) return false;
  }
  return true;
}

export function checkMobileSyncCompatibility(dir: string) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8')) as {
    packages?: Record<string, { version?: string; engines?: { node?: string } }>;
  };
  const workflow = fs.readFileSync(path.join(dir, '.github/workflows/check.yml'), 'utf8');
  const ciNodeMatch = workflow.match(/node-version:\s*['"]?(\d+)/);
  const ciNodeMajor = ciNodeMatch ? Number(ciNodeMatch[1]) : 22;

  const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
  const capPackages = ['@capacitor/core', '@capacitor/android', '@capacitor/ios', '@capacitor/cli'];
  const capMajors = Object.fromEntries(capPackages.map((name) => [name, majorOf(allDeps[name] ?? '')]));

  const cliNodeRange = lock.packages?.['node_modules/@capacitor/cli']?.engines?.node ?? '';
  const cliMinNode = majorOf(cliNodeRange || '0');
  const tarVersion = lock.packages?.['node_modules/tar']?.version ?? '0.0.0';

  return { ciNodeMajor, capMajors, cliNodeRange, cliMinNode, tarVersion };
}

describe('Capacitor mobile:sync compatibility (regression guard for PR #17)', () => {
  it('keeps all @capacitor/* packages on the same major version', () => {
    const { capMajors } = checkMobileSyncCompatibility(root);
    const unique = new Set(Object.values(capMajors));
    expect([...unique], JSON.stringify(capMajors)).toHaveLength(1);
  });

  it('keeps @capacitor/cli compatible with the Node version used in CI', () => {
    const { ciNodeMajor, cliMinNode, cliNodeRange } = checkMobileSyncCompatibility(root);
    expect(cliMinNode, `CI runs Node ${ciNodeMajor}, but @capacitor/cli requires ${cliNodeRange}`).toBeLessThanOrEqual(ciNodeMajor);
  });

  it('keeps tar >= 8.1.12 without bumping @capacitor/cli past Node 22', () => {
    const { tarVersion } = checkMobileSyncCompatibility(root);
    expect(semverAtLeast(tarVersion, [8, 1, 12]), `tar resolved to ${tarVersion}`).toBe(true);
  });

  it('runs the installed Capacitor CLI cleanly on this Node runtime', () => {
    const bin = path.join(root, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');
    const out = execFileSync(process.execPath, [bin, '--version'], { cwd: root, encoding: 'utf8' }).trim();
    expect(out).toMatch(/^7\./);
  });
});
