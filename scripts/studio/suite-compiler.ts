import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { ContractItem, DraftScenario, StudioDraft } from './types';

function toCamelCase(slug: string): string {
  return slug
    .replace(/[^a-zA-Z0-9]+(.)/g, (_, chr: string) => chr.toUpperCase())
    .replace(/[^a-zA-Z0-9]/g, '')
    .replace(/^[A-Z]/, (c) => c.toLowerCase());
}

function toPascalCase(slug: string): string {
  const camel = toCamelCase(slug);
  return camel ? camel.charAt(0).toUpperCase() + camel.slice(1) : 'Feature';
}

function buildScenarioTags(s: DraftScenario): string {
  const tags: string[] = [];
  if (s.acRef === 'derived') {
    tags.push('@derived');
  } else {
    tags.push(`@${s.acRef}`);
  }
  tags.push(`@${s.priority}`);
  if (s.disposition === 'automated') {
    tags.push(s.priority === 'p0' ? '@smoke' : '@regression');
    tags.push('@automated');
  } else {
    tags.push('@manual');
  }
  if (s.channel === 'API') {
    tags.push('@api');
  }
  tags.push(s.typeTag);
  return Array.from(new Set(tags)).join(' ');
}

function renderFeatureFile(draft: StudioDraft, approved: DraftScenario[]): string {
  const lines: string[] = [
    `@${draft.reqKey} @feature-${draft.feature} @${draft.platform}`,
    `Feature: ${toPascalCase(draft.feature)}`,
    `  Generated via Qualisera QA Studio (HITL Approved Scenarios)`,
    ``
  ];

  for (const s of approved) {
    lines.push(`  ${buildScenarioTags(s)}`);
    lines.push(`  Scenario: ${s.title}`);
    s.given.forEach((step, idx) => {
      lines.push(`    ${idx === 0 ? 'Given' : 'And'} ${step.replace(/^(Given|And)\s+/i, '')}`);
    });
    s.when.forEach((step, idx) => {
      lines.push(`    ${idx === 0 ? 'When' : 'And'} ${step.replace(/^(When|And)\s+/i, '')}`);
    });
    s.then.forEach((step, idx) => {
      lines.push(`    ${idx === 0 ? 'Then' : 'And'} ${step.replace(/^(Then|And)\s+/i, '')}`);
    });
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}

function renderTestMatrix(draft: StudioDraft, approved: DraftScenario[], rejected: DraftScenario[]): string {
  const pos = approved.filter((s) => s.bucket === 'Positive').length;
  const neg = approved.filter((s) => s.bucket === 'Negative').length;
  const edge = approved.filter((s) => s.bucket === 'Edge').length;
  const auto = approved.filter((s) => s.disposition === 'automated').length;
  const man = approved.filter((s) => s.disposition === 'manual').length;
  const derived = approved.filter((s) => s.acRef === 'derived');

  const lines: string[] = [
    `# Test Matrix — ${draft.feature}`,
    ``,
    `## 1. Summary`,
    ``,
    `| Field | Value |`,
    `| :--- | :--- |`,
    `| **Feature / Module** | \`${draft.feature}\` |`,
    `| **Requirement Key** | \`@${draft.reqKey}\` |`,
    `| **Platform** | \`@${draft.platform}\` |`,
    `| **Build Status** | ${draft.inDevelopment ? 'In Development (Shift-Left Smart Contracts)' : draft.targetUrl || draft.apkFile || 'Ready'} |`,
    `| **Approved Scenarios** | **${approved.length}** (${pos} Positive, ${neg} Negative, ${edge} Edge) |`,
    `| **Disposition** | \`@automated\`: ${auto} · \`@manual\`: ${man} |`,
    `| **Rejected (Dropped)** | ${rejected.length} |`,
    ``,
    `## 2. Assumptions & Open Questions`,
    ``
  ];

  if (draft.openQuestions.length === 0) {
    lines.push(`No open questions recorded.`);
  } else {
    lines.push(`| ID | Blocking | Question | Recommended | User Decision |`);
    lines.push(`| :--- | :---: | :--- | :--- | :--- |`);
    for (const oq of draft.openQuestions) {
      lines.push(`| ${oq.id} | ${oq.blocking ? 'Yes' : 'No'} | ${oq.question.replace(/\|/g, '\\|')} | ${oq.recommended.replace(/\|/g, '\\|')} | ${(oq.answer || 'Pending').replace(/\|/g, '\\|')} |`);
    }
  }

  lines.push('', `## 3. Approved Scenario Pool`, '');
  lines.push(`| ID | AC | Bucket | Technique | Channel | Description | Priority | Disposition | Tags |`);
  lines.push(`| :--- | :--- | :--- | :--- | :--- | :--- | :---: | :--- | :--- |`);
  for (const s of approved) {
    lines.push(
      `| ${s.id} | ${s.acRef} | ${s.bucket} | ${s.technique} | ${s.channel} | ${s.title.replace(/\|/g, '\\|')} | \`@${s.priority}\` | ${s.disposition} | \`${buildScenarioTags(s)}\` |`
    );
  }

  lines.push('', `## 4. Derived Scenarios (${derived.length} / 5 Max)`, '');
  if (derived.length === 0) {
    lines.push(`None.`);
  } else {
    for (const d of derived) {
      lines.push(`- **${d.id}**: ${d.title}${d.notes ? ` — ${d.notes}` : ''}`);
    }
  }

  lines.push('', `## 5. Dropped / Rejected Scenarios`, '');
  if (rejected.length === 0) {
    lines.push(`None.`);
  } else {
    lines.push(`| ID | Title | Reason |`);
    lines.push(`| :--- | :--- | :--- |`);
    for (const r of rejected) {
      lines.push(`| ${r.id} | ${r.title.replace(/\|/g, '\\|')} | ${(r.rejectReason || 'Rejected during HITL review').replace(/\|/g, '\\|')} |`);
    }
  }

  const allContracts = extractContractsFromScenarios(draft.feature, approved);
  lines.push('', `## 6. Developer UI Contract Checklist (Shift-Left)`, '');
  if (allContracts.length === 0) {
    lines.push(`No unresolved UI contracts.`);
  } else {
    lines.push(`| Contract ID | Getter | Web (\`data-testid\`) | Android (\`content-desc\`) | iOS (\`accessibilityIdentifier\`) |`);
    lines.push(`| :--- | :--- | :--- | :--- | :--- |`);
    for (const c of allContracts) {
      lines.push(`| \`${c.contractId}\` | \`${c.getter}\` | \`${c.webAttr}\` | \`${c.androidAttr}\` | \`${c.iosAttr}\` |`);
    }
  }

  return lines.join('\n') + '\n';
}

export function extractContractsFromScenarios(feature: string, scenarios: DraftScenario[]): ContractItem[] {
  const uniqueIds = new Set<string>();
  for (const s of scenarios) {
    for (const c of s.contracts || []) {
      if (c.trim()) uniqueIds.add(c.trim());
    }
  }
  const screenName = `${feature}.screen`;
  return Array.from(uniqueIds).map((contractId) => ({
    contractId,
    screenName,
    getter: toCamelCase(contractId) || 'element',
    androidAttr: `content-desc="${contractId}"`,
    iosAttr: `accessibilityIdentifier="${contractId}"`,
    webAttr: `data-testid="${contractId}"`
  }));
}

function renderScreenObject(draft: StudioDraft, contracts: ContractItem[]): string {
  const className = `${toPascalCase(draft.feature)}Screen`;
  const getters = contracts.length
    ? contracts
        .map(
          (c) =>
            `  get ${c.getter}() {\n    return this.contract('${c.contractId}');\n  }`
        )
        .join('\n\n')
    : `  get rootContainer() {\n    return this.contract('${draft.feature}-root');\n  }`;

  return [
    `import { BaseScreen } from '../../shared/pages/base.screen';`,
    ``,
    `/**`,
    ` * ${className} — Generated by Qualisera QA Studio.`,
    ` * Uses Smart Contracts (this.contract) for Shift-Left readiness before build/APK arrives.`,
    ` * Adjust BaseScreen import path to '../../../shared/pages/base.screen' upon promotion.`,
    ` */`,
    `class ${className} extends BaseScreen {`,
    getters,
    `}`,
    ``,
    `export default new ${className}();`,
    ``
  ].join('\n');
}

function renderStepsFile(draft: StudioDraft, approved: DraftScenario[]): string {
  const screenVar = `${toCamelCase(draft.feature)}Screen`;
  const seen = new Set<string>();
  const defs: string[] = [];

  const addStep = (kw: 'Given' | 'When' | 'Then', raw: string) => {
    const text = raw.replace(/^(Given|When|Then|And|But)\s+/i, '').trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    // Escape Cucumber Expression special characters (/, (, ), {, }) and JS string quotes
    const escaped = text
      .replace(/\\/g, '\\\\\\\\')
      .replace(/([/(){}])/g, '\\\\$1')
      .replace(/'/g, "\\'");
    defs.push(
      `${kw}('${escaped}', async () => {\n  // TODO: Implement step using ${screenVar} & testData\n  void ${screenVar};\n});`
    );
  };

  for (const s of approved) {
    for (const g of s.given) addStep('Given', g);
    for (const w of s.when) addStep('When', w);
    for (const t of s.then) addStep('Then', t);
  }

  return [
    `import { Given, When, Then } from '@wdio/cucumber-framework';`,
    `import ${screenVar} from './${draft.feature}.screen';`,
    ``,
    `/**`,
    ` * Draft Step Definitions generated by Qualisera QA Studio.`,
    ` * Only APPROVED scenarios from the HITL review queue are included.`,
    ` */`,
    ``,
    defs.join('\n\n'),
    ``
  ].join('\n');
}

export function compileApprovedSuite(
  rootDir: string,
  draft: StudioDraft
): {
  outputDir: string;
  files: string[];
  contracts: ContractItem[];
  checkPassed: boolean;
  checkOutput: string;
} {
  const approved = draft.scenarios.filter((s) => s.status === 'APPROVED');
  const rejected = draft.scenarios.filter((s) => s.status === 'REJECTED');

  if (approved.length === 0) {
    throw new Error('Belum ada skenario yang di-Approve. Approve minimal 1 skenario terlebih dahulu.');
  }

  const derivedCount = approved.filter((s) => s.acRef === 'derived').length;
  if (derivedCount > 5) {
    throw new Error(`Maksimal 5 skenario @derived diperbolehkan (saat ini ${derivedCount} Approved). Reject atau ubah AC beberapa skenario.`);
  }

  const outDir = path.join(rootDir, 'generated', draft.feature);
  fs.mkdirSync(outDir, { recursive: true });

  const contracts = extractContractsFromScenarios(draft.feature, approved);
  const featurePath = path.join(outDir, `${draft.feature}.feature`);
  const matrixPath = path.join(outDir, 'test-matrix.md');
  const screenPath = path.join(outDir, `${draft.feature}.screen.ts`);
  const stepsPath = path.join(outDir, `${draft.feature}.steps.ts`);

  fs.writeFileSync(featurePath, renderFeatureFile(draft, approved), 'utf-8');
  fs.writeFileSync(matrixPath, renderTestMatrix(draft, approved, rejected), 'utf-8');
  fs.writeFileSync(screenPath, renderScreenObject(draft, contracts), 'utf-8');
  fs.writeFileSync(stepsPath, renderStepsFile(draft, approved), 'utf-8');

  let checkPassed = false;
  let checkOutput = '';
  try {
    checkOutput = execSync(`npx ts-node scripts/check-generated.ts "generated/${draft.feature}"`, {
      cwd: rootDir,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    checkPassed = true;
  } catch (err: any) {
    checkOutput = `${err.stdout || ''}\n${err.stderr || ''}`.trim();
    checkPassed = false;
  }

  return {
    outputDir: `generated/${draft.feature}`,
    files: [
      `generated/${draft.feature}/test-matrix.md`,
      `generated/${draft.feature}/${draft.feature}.feature`,
      `generated/${draft.feature}/${draft.feature}.screen.ts`,
      `generated/${draft.feature}/${draft.feature}.steps.ts`
    ],
    contracts,
    checkPassed,
    checkOutput
  };
}
