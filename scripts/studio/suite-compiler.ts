import fs from 'fs';
import path from 'path';
import { ContractItem, DraftScenario, StudioDraft } from './types';
import { deriveScenarioTags } from './validator';
import { DiscoveredWebElement } from './web-recon';
import { runCheckGenerated } from '../check-generated';

export interface AutoBindSummary {
  reconUrl?: string;
  reconError?: string;
  matchedElements: number;
  unmatchedElements: number;
  implementedSteps: number;
  pendingReviewSteps: number;
  needsReview: {
    elements: Array<{ contractId: string; reason: string }>;
    steps: Array<{ keyword: string; text: string; reason: string }>;
  };
}

interface BoundElement {
  getter: string;
  pascal: string;
  kind: 'input' | 'textarea' | 'select' | 'button' | 'link' | 'generic';
  selector?: string;
  selectorSource?: string;
  contractId?: string;
  label: string;
  tokens: string[];
  matched: boolean;
}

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
  return deriveScenarioTags(s).join(' ');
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
    lines.push(`| ID | Title | Category | Reason |`);
    lines.push(`| :--- | :--- | :--- | :--- |`);
    for (const r of rejected) {
      lines.push(`| ${r.id} | ${r.title.replace(/\|/g, '\\|')} | ${r.rejectCategory || 'other'} | ${(r.rejectReason || 'Rejected during HITL review').replace(/\|/g, '\\|')} |`);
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

function tokenizeText(text: string): string[] {
  const stop = new Set([
    'the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'is', 'are', 'with', 'from', 'user', 'system',
    'di', 'ke', 'yang', 'dan', 'atau', 'dengan', 'pada', 'dari', 'pengguna', 'sistem', 'btn', 'button', 'input', 'field', 'form'
  ]);
  return Array.from(
    new Set(
      text
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2 && !stop.has(t))
    )
  );
}

function escapeJsSingle(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function inferKindFromName(name: string): BoundElement['kind'] {
  const s = name.toLowerCase();
  if (/(btn|button|submit|login|save|pay|bayar|kirim|checkout|add|tambah|hapus|delete|close|tutup|cancel|batal)/.test(s)) return 'button';
  if (/(link|nav|tab|menu|href)/.test(s)) return 'link';
  if (/(select|dropdown|picker|combo)/.test(s)) return 'select';
  if (/(textarea|notes|catatan|description|deskripsi|comment|komentar)/.test(s)) return 'textarea';
  if (/(input|field|email|password|pass|user|name|nama|phone|tel|search|cari|qty|quantity|amount|jumlah|price|harga|code|otp|pin)/.test(s)) return 'input';
  return 'generic';
}

function scoreElementMatch(targetTokens: string[], el: DiscoveredWebElement, preferredKinds?: BoundElement['kind'][]): number {
  if (targetTokens.length === 0) return 0;
  let overlap = 0;
  for (const t of targetTokens) {
    if (el.tokens.includes(t)) {
      overlap += 2;
    } else if (el.tokens.some((et) => et.includes(t) || t.includes(et))) {
      overlap += 1;
    }
  }
  if (overlap === 0) return 0;
  if (preferredKinds && preferredKinds.includes(el.kind)) {
    overlap += 2;
  }
  return overlap;
}

function buildBoundElements(
  draft: StudioDraft,
  contracts: ContractItem[],
  discovered: DiscoveredWebElement[]
): { bound: BoundElement[]; unmatched: Array<{ contractId: string; reason: string }> } {
  const bound: BoundElement[] = [];
  const unmatched: Array<{ contractId: string; reason: string }> = [];
  const usedGetters = new Set<string>();
  const usedSelectors = new Set<string>();

  for (const c of contracts) {
    const tokens = tokenizeText(c.contractId.replace(new RegExp(`^${draft.feature}-`, 'i'), ''));
    const expectedKind = inferKindFromName(c.contractId);
    const preferredKinds: BoundElement['kind'][] | undefined =
      expectedKind === 'input' || expectedKind === 'textarea' || expectedKind === 'select'
        ? ['input', 'textarea', 'select']
        : expectedKind === 'button' || expectedKind === 'link'
          ? ['button', 'link']
          : undefined;

    let bestEl: DiscoveredWebElement | null = null;
    let bestScore = 0;
    for (const el of discovered) {
      const score = scoreElementMatch(tokens, el, preferredKinds);
      if (score > bestScore) {
        bestScore = score;
        bestEl = el;
      }
    }

    const getter = c.getter || 'element';
    usedGetters.add(getter);
    if (bestEl && bestScore >= 2) {
      usedSelectors.add(bestEl.selector);
      bound.push({
        getter,
        pascal: toPascalCase(getter),
        kind: bestEl.kind,
        selector: bestEl.selector,
        selectorSource: bestEl.selectorSource,
        contractId: c.contractId,
        label: bestEl.label,
        tokens: Array.from(new Set([...tokens, ...bestEl.tokens])),
        matched: true
      });
    } else {
      unmatched.push({
        contractId: c.contractId,
        reason: discovered.length
          ? `Elemen untuk contract "${c.contractId}" tidak ditemukan di DOM ${draft.targetUrl || 'target'}.`
          : `Tidak ada hasil scan DOM website — perlu peninjauan selector manual untuk "${c.contractId}".`
      });
      bound.push({
        getter,
        pascal: toPascalCase(getter),
        kind: expectedKind,
        contractId: c.contractId,
        label: c.contractId,
        tokens,
        matched: false
      });
    }
  }

  // Also register discovered interactive elements from the live website not already mapped by contracts
  for (const el of discovered) {
    if (usedSelectors.has(el.selector)) continue;
    const rawName = toCamelCase(`${el.label}-${el.kind}`) || `${el.kind}Element`;
    let getter = rawName;
    let idx = 2;
    while (usedGetters.has(getter)) {
      getter = `${rawName}${idx++}`;
    }
    usedGetters.add(getter);
    usedSelectors.add(el.selector);
    bound.push({
      getter,
      pascal: toPascalCase(getter),
      kind: el.kind,
      selector: el.selector,
      selectorSource: el.selectorSource,
      label: el.label,
      tokens: el.tokens,
      matched: true
    });
  }

  return { bound, unmatched };
}

function renderScreenObject(draft: StudioDraft, boundElements: BoundElement[]): string {
  const className = `${toPascalCase(draft.feature)}Screen`;
  const hasRealSelectors = boundElements.some((b) => b.matched && b.selector);
  const wdioImports: string[] = [];
  if (hasRealSelectors) wdioImports.push('$');
  if (draft.platform === 'web') wdioImports.push('browser');

  const getters = boundElements.length
    ? boundElements
        .map((b) => {
          if (b.matched && b.selector) {
            return [
              `  /** Auto-discovered from live DOM (${b.selectorSource}): ${b.label} */`,
              `  get ${b.getter}() {`,
              `    return $('${escapeJsSingle(b.selector)}');`,
              `  }`
            ].join('\n');
          }
          return [
            `  /** ⚠️ NEEDS REVIEW: element not found on live website; fallback to contract */`,
            `  get ${b.getter}() {`,
            `    return this.contract('${b.contractId || b.getter}');`,
            `  }`
          ].join('\n');
        })
        .join('\n\n')
    : `  get rootContainer() {\n    return this.contract('${draft.feature}-root');\n  }`;

  const methods: string[] = [];
  if (draft.platform === 'web' && draft.targetUrl) {
    methods.push(
      `  async open(targetPath = '${escapeJsSingle(draft.targetUrl)}'): Promise<void> {\n    await browser.url(targetPath);\n  }`
    );
    methods.push(
      `  async waitForPageLoaded(): Promise<void> {\n    await browser.waitUntil(async () => (await browser.execute(() => document.readyState)) === 'complete', {\n      timeout: 15000,\n      timeoutMsg: 'Page did not finish loading within 15s'\n    });\n  }`
    );
  }

  for (const b of boundElements) {
    if (!b.matched) continue;
    if (b.kind === 'input' || b.kind === 'textarea') {
      methods.push(
        `  async fill${b.pascal}(value: string): Promise<void> {\n    await this.setValue(this.${b.getter}, value);\n  }`
      );
    } else if (b.kind === 'select') {
      methods.push(
        `  async select${b.pascal}(value: string): Promise<void> {\n    await this.${b.getter}.waitForDisplayed({ timeout: 15000 });\n    await this.${b.getter}.selectByVisibleText(value);\n  }`
      );
    } else if (b.kind === 'button' || b.kind === 'link') {
      methods.push(
        `  async click${b.pascal}(): Promise<void> {\n    await this.click(this.${b.getter});\n  }`
      );
    }
    methods.push(
      `  async get${b.pascal}Text(): Promise<string> {\n    return await this.getText(this.${b.getter});\n  }`
    );
  }

  return [
    ...(wdioImports.length ? [`import { ${wdioImports.join(', ')} } from '@wdio/globals';`] : []),
    `import { BaseScreen } from '../../shared/pages/base.screen';`,
    ``,
    `/**`,
    ` * ${className} — Generated by Qualisera QA Studio.`,
    ` * Auto-bound to discovered live DOM selectors where available; unmatched elements use Smart Contracts.`,
    ` * Adjust BaseScreen import path to '../../../shared/pages/base.screen' upon promotion.`,
    ` */`,
    `class ${className} extends BaseScreen {`,
    getters,
    ...(methods.length ? ['', ...methods] : []),
    `}`,
    ``,
    `export default new ${className}();`,
    ``
  ].join('\n');
}

function extractQuotedValue(stepText: string): string | null {
  const m = stepText.match(/"([^"]+)"|'([^']+)'/);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

function findMatchingBoundElement(
  stepText: string,
  boundElements: BoundElement[],
  preferredKinds?: BoundElement['kind'][]
): BoundElement | null {
  const matchedOnly = boundElements.filter((b) => b.matched);
  if (matchedOnly.length === 0) return null;

  const quoted = extractQuotedValue(stepText);
  const stepTokens = tokenizeText(stepText);
  const quotedTokens = quoted ? tokenizeText(quoted) : [];

  let best: BoundElement | null = null;
  let bestScore = 0;

  for (const el of matchedOnly) {
    let score = 0;
    if (quoted && el.label.toLowerCase().includes(quoted.toLowerCase())) {
      score += 5;
    }
    for (const t of quotedTokens) {
      if (el.tokens.includes(t)) score += 3;
    }
    for (const t of stepTokens) {
      if (el.tokens.includes(t)) score += 2;
      else if (el.tokens.some((et) => et.includes(t) || t.includes(et))) score += 1;
    }
    if (preferredKinds && preferredKinds.includes(el.kind)) {
      score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }

  // Require at least a real token/label match (not just kind bonus)
  if (best && bestScore >= 3) {
    return best;
  }
  // If there is only 1 matched element of the preferred kind, bind it cleanly
  if (preferredKinds) {
    const candidates = matchedOnly.filter((b) => preferredKinds.includes(b.kind));
    if (candidates.length === 1) return candidates[0];
  }
  return null;
}

function renderStepsFile(
  draft: StudioDraft,
  approved: DraftScenario[],
  boundElements: BoundElement[]
): {
  content: string;
  implementedSteps: number;
  pendingReviewSteps: number;
  pendingStepDetails: Array<{ keyword: string; text: string; reason: string }>;
} {
  const screenVar = `${toCamelCase(draft.feature)}Screen`;
  const seen = new Set<string>();
  const defs: string[] = [];
  let implementedSteps = 0;
  let pendingReviewSteps = 0;
  const pendingStepDetails: Array<{ keyword: string; text: string; reason: string }> = [];

  const addStep = (kw: 'Given' | 'When' | 'Then', raw: string) => {
    const text = raw.replace(/^(Given|When|Then|And|But)\s+/i, '').trim();
    if (!text || seen.has(text)) return;
    seen.add(text);

    // Escape Cucumber Expression special characters (/, (, ), {, }) and JS string quotes
    const escaped = text
      .replace(/\\/g, '\\\\\\\\')
      .replace(/([/(){}])/g, '\\\\$1')
      .replace(/'/g, "\\'");

    const quoted = extractQuotedValue(text);
    const lower = text.toLowerCase();
    let body = '';

    // 1. Open / Navigate / On page
    if (
      draft.platform === 'web' &&
      draft.targetUrl &&
      kw === 'Given' &&
      /\b(open|opens|navigate|navigates|visit|visits|is on|buka|membuka|berada di|halaman|page|url)\b/i.test(lower)
    ) {
      body = `  await ${screenVar}.open();\n  await ${screenVar}.waitForPageLoaded();`;
    }
    // 2. Input / Fill / Type / Select
    else if (
      (kw === 'When' || kw === 'Given') &&
      /\b(enter|enters|type|types|fill|fills|input|inputs|select|selects|memasukkan|mengisi|ketik|mengetik|pilih|memilih)\b/i.test(lower)
    ) {
      const target = findMatchingBoundElement(text, boundElements, ['input', 'textarea', 'select']);
      if (target) {
        const val = quoted ?? 'sample-value';
        if (target.kind === 'select') {
          body = `  await ${screenVar}.select${target.pascal}('${escapeJsSingle(val)}');`;
        } else {
          body = `  await ${screenVar}.fill${target.pascal}('${escapeJsSingle(val)}');`;
        }
      }
    }
    // 3. Click / Tap / Submit / Press
    else if (
      kw === 'When' &&
      /\b(click|clicks|tap|taps|press|presses|submit|submits|klik|mengklik|menekan|tekan|tombol|button|lanjut|bayar|simpan|hapus)\b/i.test(lower)
    ) {
      const target = findMatchingBoundElement(text, boundElements, ['button', 'link']);
      if (target) {
        body = `  await ${screenVar}.click${target.pascal}();`;
      }
    }
    // 4. Assertions (Then)
    else if (kw === 'Then') {
      if (/\b(url|redirect|redirected|diarahkan|halaman)\b/i.test(lower) && quoted) {
        body = `  await expect(browser).toHaveUrl(expect.stringContaining('${escapeJsSingle(quoted)}'));`;
      } else {
        const target = findMatchingBoundElement(text, boundElements);
        if (target && quoted) {
          body = `  await expect(${screenVar}.${target.getter}).toBeDisplayed();\n  await expect(await ${screenVar}.get${target.pascal}Text()).toContain('${escapeJsSingle(quoted)}');`;
        } else if (target) {
          body = `  await expect(${screenVar}.${target.getter}).toBeDisplayed();`;
        } else if (quoted && draft.platform === 'web') {
          body = `  await expect($('body')).toHaveText(expect.stringContaining('${escapeJsSingle(quoted)}'));`;
        }
      }
    }

    if (body) {
      implementedSteps++;
      defs.push(`${kw}('${escaped}', async () => {\n${body}\n});`);
    } else {
      pendingReviewSteps++;
      const reason =
        boundElements.some((b) => b.matched)
          ? `Elemen UI yang cocok untuk step ini tidak ditemukan di DOM website atau butuh assertion bisnis spesifik.`
          : `Belum ada elemen DOM website yang ter-scan untuk mengikat step ini secara otomatis.`;
      pendingStepDetails.push({ keyword: kw, text, reason });
      defs.push(
        `${kw}('${escaped}', async () => {\n  // ⚠️ NEEDS REVIEW: ${reason}\n  return 'pending';\n});`
      );
    }
  };

  for (const s of approved) {
    for (const g of s.given) addStep('Given', g);
    for (const w of s.when) addStep('When', w);
    for (const t of s.then) addStep('Then', t);
  }

  const content = [
    `import { Given, When, Then } from '@wdio/cucumber-framework';`,
    `import { $, browser, expect } from '@wdio/globals';`,
    `import ${screenVar} from './${draft.feature}.screen';`,
    ``,
    `/**`,
    ` * Step Definitions generated by Qualisera QA Studio.`,
    ` * Matched UI steps are auto-bound to live DOM methods on ${screenVar}.`,
    ` * Unmatched steps explicitly return 'pending' for human review (never false-positive PASS).`,
    ` */`,
    `void $;`,
    `void browser;`,
    `void expect;`,
    `void ${screenVar};`,
    ``,
    defs.join('\n\n'),
    ``
  ].join('\n');

  return { content, implementedSteps, pendingReviewSteps, pendingStepDetails };
}

export function compileApprovedSuite(
  rootDir: string,
  draft: StudioDraft,
  options?: {
    discoveredElements?: DiscoveredWebElement[];
    reconError?: string;
  }
): {
  outputDir: string;
  files: string[];
  contracts: ContractItem[];
  checkPassed: boolean;
  checkOutput: string;
  autoBindSummary: AutoBindSummary;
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
  const discovered = options?.discoveredElements || [];
  const { bound, unmatched } = buildBoundElements(draft, contracts, discovered);
  const stepsResult = renderStepsFile(draft, approved, bound);

  const featurePath = path.join(outDir, `${draft.feature}.feature`);
  const matrixPath = path.join(outDir, 'test-matrix.md');
  const screenPath = path.join(outDir, `${draft.feature}.screen.ts`);
  const stepsPath = path.join(outDir, `${draft.feature}.steps.ts`);

  fs.writeFileSync(featurePath, renderFeatureFile(draft, approved), 'utf-8');
  fs.writeFileSync(matrixPath, renderTestMatrix(draft, approved, rejected), 'utf-8');
  fs.writeFileSync(screenPath, renderScreenObject(draft, bound), 'utf-8');
  fs.writeFileSync(stepsPath, stepsResult.content, 'utf-8');

  let checkPassed = false;
  let checkOutput = '';
  try {
    const chk = runCheckGenerated(outDir);
    const lines = [
      ...chk.errors,
      ...chk.warns,
      `Scenarios: ${chk.total} (Outline counted once; ${chk.rows} when each Examples row counts) | derived: ${chk.derivedCount}`,
      chk.errors.length
        ? `FAILED: ${chk.errors.length} error(s), ${chk.warns.length} warning(s)`
        : `PASSED with ${chk.warns.length} warning(s)`
    ];
    checkOutput = lines.join('\n');
    checkPassed = chk.errors.length === 0;
  } catch (err: any) {
    checkOutput = err?.message || String(err);
    checkPassed = false;
  }

  const autoBindSummary: AutoBindSummary = {
    reconUrl: draft.platform === 'web' ? draft.targetUrl : undefined,
    reconError: options?.reconError,
    matchedElements: bound.filter((b) => b.matched).length,
    unmatchedElements: unmatched.length,
    implementedSteps: stepsResult.implementedSteps,
    pendingReviewSteps: stepsResult.pendingReviewSteps,
    needsReview: {
      elements: unmatched,
      steps: stepsResult.pendingStepDetails
    }
  };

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
    checkOutput,
    autoBindSummary
  };
}
