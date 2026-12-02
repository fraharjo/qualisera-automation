import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { TargetPlatform } from './types';

export interface PromoteResult {
  feature: string;
  platform: TargetPlatform;
  promotedFiles: string[];
  npmScript: string;
  duplicateSteps: Array<{ step: string; files: string[] }>;
  lintPassed: boolean;
  typecheckPassed: boolean;
  docsGenerated: boolean;
  output: string;
}

function collectStepFiles(dir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectStepFiles(full, acc);
    else if (entry.isFile() && entry.name.endsWith('.steps.ts')) acc.push(full);
  }
  return acc;
}

export function auditDuplicateSteps(rootDir: string, candidateStepsPath: string, feature: string): Array<{ step: string; files: string[] }> {
  const existingFiles = [
    ...collectStepFiles(path.join(rootDir, 'shared', 'steps')),
    ...collectStepFiles(path.join(rootDir, 'features'))
  ].filter((f) => !f.includes(`${path.sep}features${path.sep}${feature}${path.sep}`));

  const allFiles = [...existingFiles, candidateStepsPath];
  const seen = new Map<string, string[]>();

  for (const file of allFiles) {
    if (!fs.existsSync(file)) continue;
    const content = fs.readFileSync(file, 'utf-8');
    const rel = path.relative(rootDir, file);
    for (const m of content.matchAll(/\b(?:Given|When|Then)\(\s*(['"])((?:\\.|(?!\1).)+)\1/g)) {
      const pattern = m[2];
      const list = seen.get(pattern) || [];
      list.push(rel);
      seen.set(pattern, list);
    }
  }

  const duplicates: Array<{ step: string; files: string[] }> = [];
  for (const [step, files] of seen.entries()) {
    if (files.length > 1) {
      duplicates.push({ step, files });
    }
  }
  return duplicates;
}

function wirePackageScript(rootDir: string, feature: string, platform: TargetPlatform): string {
  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
  const scriptKey = `test:feature:${feature}:${platform}`;
  const confFile =
    platform === 'web'
      ? 'wdio.web.conf.ts'
      : platform === 'ios'
        ? 'wdio.ios.conf.ts'
        : 'wdio.android.conf.ts';
  const scriptCmd = `wdio run ${confFile} --cucumberOpts.tags="@feature-${feature} and @automated and @${platform} and not @manual and not @blocked"`;

  if (!pkg.scripts) pkg.scripts = {};
  pkg.scripts[scriptKey] = scriptCmd;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
  return scriptKey;
}

function runCmdSafe(rootDir: string, cmd: string): { ok: boolean; out: string } {
  try {
    const out = execSync(cmd, { cwd: rootDir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, out: out.trim() };
  } catch (err: any) {
    return { ok: false, out: `${err.stdout || ''}\n${err.stderr || ''}`.trim() };
  }
}

export interface PromotePreview {
  feature: string;
  platform: TargetPlatform;
  ready: boolean;
  files: Array<{ targetPath: string; action: 'CREATE' | 'OVERWRITE' }>;
  packageScript: { key: string; command: string; action: 'CREATE' | 'OVERWRITE' };
  duplicateSteps: Array<{ step: string; files: string[] }>;
  unresolvedContracts: number;
  warnings: string[];
}

export function previewPromoteDiff(rootDir: string, feature: string, platform: TargetPlatform): PromotePreview {
  const genDir = path.join(rootDir, 'generated', feature);
  const srcFeature = path.join(genDir, `${feature}.feature`);
  const srcScreen = path.join(genDir, `${feature}.screen.ts`);
  const srcSteps = path.join(genDir, `${feature}.steps.ts`);

  if (!fs.existsSync(srcFeature) || !fs.existsSync(srcScreen) || !fs.existsSync(srcSteps)) {
    throw new Error(`Draft belum lengkap di generated/${feature}/. Klik "Build Test Suite" terlebih dahulu.`);
  }

  const targets = [
    `features/${feature}/features/${feature}.feature`,
    `features/${feature}/pages/${feature}.screen.ts`,
    `features/${feature}/steps/${feature}.steps.ts`
  ];
  const files = targets.map((t) => ({
    targetPath: t,
    action: (fs.existsSync(path.join(rootDir, t)) ? 'OVERWRITE' : 'CREATE') as 'CREATE' | 'OVERWRITE'
  }));

  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf-8'));
  const scriptKey = `test:feature:${feature}:${platform}`;
  const confFile =
    platform === 'web' ? 'wdio.web.conf.ts' : platform === 'ios' ? 'wdio.ios.conf.ts' : 'wdio.android.conf.ts';
  const scriptCmd = `wdio run ${confFile} --cucumberOpts.tags="@feature-${feature} and @automated and @${platform} and not @manual and not @blocked"`;

  const duplicateSteps = auditDuplicateSteps(rootDir, srcSteps, feature);
  const screenText = fs.readFileSync(srcScreen, 'utf-8');
  const unresolvedContracts = (screenText.match(/\.contract\(/g) || []).length;

  const warnings: string[] = [];
  if (unresolvedContracts > 0) {
    warnings.push(`${unresolvedContracts} elemen masih memakai Smart Contract (this.contract) — pastikan ID sudah dipasang di build sebelum eksekusi.`);
  }
  if (!fs.existsSync(path.join(rootDir, confFile))) {
    warnings.push(`File konfigurasi ${confFile} belum ada di root project.`);
  }

  return {
    feature,
    platform,
    ready: duplicateSteps.length === 0,
    files,
    packageScript: {
      key: scriptKey,
      command: scriptCmd,
      action: pkg.scripts?.[scriptKey] ? 'OVERWRITE' : 'CREATE'
    },
    duplicateSteps,
    unresolvedContracts,
    warnings
  };
}

export function promoteFeatureSuite(rootDir: string, feature: string, platform: TargetPlatform): PromoteResult {
  const genDir = path.join(rootDir, 'generated', feature);
  const srcFeature = path.join(genDir, `${feature}.feature`);
  const srcScreen = path.join(genDir, `${feature}.screen.ts`);
  const srcSteps = path.join(genDir, `${feature}.steps.ts`);

  if (!fs.existsSync(srcFeature) || !fs.existsSync(srcScreen) || !fs.existsSync(srcSteps)) {
    throw new Error(`Draft belum lengkap di generated/${feature}/. Klik "Build Test Suite" terlebih dahulu.`);
  }

  // 1. Audit duplicate Cucumber step definitions before promoting
  const duplicateSteps = auditDuplicateSteps(rootDir, srcSteps, feature);
  if (duplicateSteps.length > 0) {
    const preview = duplicateSteps.map((d) => `"${d.step}" (${d.files.join(', ')})`).join('; ');
    throw new Error(`Ditemukan ${duplicateSteps.length} duplikat step Cucumber lintas modul: ${preview}`);
  }

  // 2. Copy & rewrite relative imports into features/<feature>/
  const destFeaturesDir = path.join(rootDir, 'features', feature, 'features');
  const destPagesDir = path.join(rootDir, 'features', feature, 'pages');
  const destStepsDir = path.join(rootDir, 'features', feature, 'steps');
  fs.mkdirSync(destFeaturesDir, { recursive: true });
  fs.mkdirSync(destPagesDir, { recursive: true });
  fs.mkdirSync(destStepsDir, { recursive: true });

  const destFeature = path.join(destFeaturesDir, `${feature}.feature`);
  const destScreen = path.join(destPagesDir, `${feature}.screen.ts`);
  const destSteps = path.join(destStepsDir, `${feature}.steps.ts`);

  fs.copyFileSync(srcFeature, destFeature);

  const screenContent = fs
    .readFileSync(srcScreen, 'utf-8')
    .replace(/\.\.\/\.\.\/shared\//g, '../../../shared/');
  fs.writeFileSync(destScreen, screenContent, 'utf-8');

  const stepsContent = fs
    .readFileSync(srcSteps, 'utf-8')
    .replace(new RegExp(`\\./${feature}\\.screen`, 'g'), `../pages/${feature}.screen`)
    .replace(/\.\.\/\.\.\/shared\//g, '../../../shared/');
  fs.writeFileSync(destSteps, stepsContent, 'utf-8');

  // 3. Wire package.json script
  const npmScript = wirePackageScript(rootDir, feature, platform);

  // 4. Run post-promotion verification gate
  const lintRes = runCmdSafe(rootDir, 'npx ts-node scripts/lint-tags.ts');
  const tscRes = runCmdSafe(rootDir, 'npx tsc --noEmit');
  const docsRes = runCmdSafe(rootDir, 'npx ts-node scripts/generate-docs.ts');

  const combinedOutput = [
    `=== lint:tags (${lintRes.ok ? 'PASS' : 'FAIL'}) ===`,
    lintRes.out,
    `\n=== typecheck (${tscRes.ok ? 'PASS' : 'FAIL'}) ===`,
    tscRes.out || '0 TypeScript errors',
    `\n=== docs:generate (${docsRes.ok ? 'PASS' : 'FAIL'}) ===`,
    docsRes.out
  ].join('\n');

  return {
    feature,
    platform,
    promotedFiles: [
      `features/${feature}/features/${feature}.feature`,
      `features/${feature}/pages/${feature}.screen.ts`,
      `features/${feature}/steps/${feature}.steps.ts`
    ],
    npmScript,
    duplicateSteps: [],
    lintPassed: lintRes.ok,
    typecheckPassed: tscRes.ok,
    docsGenerated: docsRes.ok,
    output: combinedOutput
  };
}
