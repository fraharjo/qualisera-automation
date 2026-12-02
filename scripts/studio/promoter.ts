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

function stripDuplicateStepBlocks(
  stepsContent: string,
  duplicateSteps: Array<{ step: string; files: string[] }>
): { content: string; reused: Array<{ step: string; fromFile: string }> } {
  let content = stepsContent;
  const reused: Array<{ step: string; fromFile: string }> = [];

  for (const dup of duplicateSteps) {
    const existingFile = dup.files.find((f) => !f.startsWith('generated/') && !f.startsWith('generated\\'));
    if (!existingFile) continue;

    // Locate Given/When/Then(<quote><pattern><quote>, ...) and remove up to matching ");"
    const re = /\b(?:Given|When|Then)\(\s*(['"])((?:\\.|(?!\1).)+)\1/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      if (m[2] !== dup.step) continue;
      const startIdx = m.index;
      // Walk forward to find matching closing ");" using parenthesis depth
      let depth = 0;
      let inStr: string | null = null;
      let endIdx = -1;
      for (let i = startIdx; i < content.length; i++) {
        const ch = content[i];
        if (inStr) {
          if (ch === '\\') {
            i++;
            continue;
          }
          if (ch === inStr) inStr = null;
          continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
          inStr = ch;
        } else if (ch === '(') {
          depth++;
        } else if (ch === ')') {
          depth--;
          if (depth === 0) {
            endIdx = content[i + 1] === ';' ? i + 2 : i + 1;
            break;
          }
        }
      }
      if (endIdx > startIdx) {
        const comment = `// Reused existing Cucumber step from ${existingFile}: "${dup.step}"`;
        content = content.slice(0, startIdx) + comment + content.slice(endIdx);
        reused.push({ step: dup.step, fromFile: existingFile });
        break;
      }
    }
  }

  return { content, reused };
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
  if (duplicateSteps.length > 0) {
    warnings.push(
      `${duplicateSteps.length} step sudah ada di modul lain dan akan otomatis di-reuse saat Promote agar tidak bentrok di Cucumber.`
    );
  }
  if (unresolvedContracts > 0) {
    warnings.push(`${unresolvedContracts} elemen masih memakai Smart Contract (this.contract) — pastikan ID sudah dipasang di build sebelum eksekusi.`);
  }
  if (!fs.existsSync(path.join(rootDir, confFile))) {
    warnings.push(`File konfigurasi ${confFile} belum ada di root project.`);
  }

  return {
    feature,
    platform,
    ready: true,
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

  // 1. Audit duplicate Cucumber step definitions and auto-reuse existing cross-module steps
  const duplicateSteps = auditDuplicateSteps(rootDir, srcSteps, feature);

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

  let stepsContent = fs
    .readFileSync(srcSteps, 'utf-8')
    .replace(new RegExp(`\\./${feature}\\.screen`, 'g'), `../pages/${feature}.screen`)
    .replace(/\.\.\/\.\.\/shared\//g, '../../../shared/');

  const { content: dedupedSteps, reused } = stripDuplicateStepBlocks(stepsContent, duplicateSteps);
  stepsContent = dedupedSteps;
  fs.writeFileSync(destSteps, stepsContent, 'utf-8');

  // Re-verify no duplicate steps remain after auto-reuse
  const remainingDuplicates = auditDuplicateSteps(rootDir, destSteps, feature);
  if (remainingDuplicates.length > 0) {
    const preview = remainingDuplicates.map((d) => `"${d.step}" (${d.files.join(', ')})`).join('; ');
    throw new Error(`Ditemukan ${remainingDuplicates.length} duplikat step Cucumber lintas modul: ${preview}`);
  }

  // 3. Wire package.json script
  const npmScript = wirePackageScript(rootDir, feature, platform);

  // 4. Run post-promotion verification gate
  const lintRes = runCmdSafe(rootDir, 'npx ts-node scripts/lint-tags.ts');
  const tscRes = runCmdSafe(rootDir, 'npx tsc --noEmit');
  const docsRes = runCmdSafe(rootDir, 'npx ts-node scripts/generate-docs.ts');

  const reusedSection =
    reused.length > 0
      ? [
          `=== Auto-Reused Steps (${reused.length}) ===`,
          ...reused.map((r) => `♻️ "${r.step}" → reused from ${r.fromFile}`),
          ''
        ]
      : [];

  const combinedOutput = [
    ...reusedSection,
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
