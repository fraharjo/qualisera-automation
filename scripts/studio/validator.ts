import fs from 'fs';
import path from 'path';
import { DraftScenario, ExistingFeatureMatch, OpenQuestion, ValidationIssue } from './types';
import { titleSimilarity } from './testcase-importer';

/**
 * Single Source of Truth for Qualisera Tag Taxonomy (aligned with README.md & check-generated.ts).
 * Tags are derived deterministically from structured scenario fields — AI never writes raw tags.
 */
export const QUALISERA_TAXONOMY = {
  platform: ['android', 'ios', 'web'] as const,
  execution: ['automated', 'manual'] as const,
  priority: ['p0', 'p1', 'p2'] as const,
  runner: ['smoke', 'regression', 'e2e'] as const,
  type: [
    'positive', 'negative', 'edge', 'bva', 'functional', 'security',
    'permission', 'lifecycle', 'network', 'concurrency', 'localization', 'accessibility'
  ] as const
};

export function deriveScenarioTags(s: DraftScenario): string[] {
  const tags: string[] = [];
  tags.push(s.acRef === 'derived' ? '@derived' : `@${s.acRef.replace(/^@/, '')}`);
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

  const cleanType = s.typeTag.replace(/^@/, '');
  const validType = (QUALISERA_TAXONOMY.type as readonly string[]).includes(cleanType)
    ? cleanType
    : s.bucket === 'Negative'
      ? 'negative'
      : s.bucket === 'Positive'
        ? 'positive'
        : s.bucket === 'Edge'
          ? 'edge'
          : 'functional';
  tags.push(`@${validType}`);

  return Array.from(new Set(tags));
}

// ---------- Semantic Validation Rules ----------
const VAGUE_ASSERT = /\b(correctly|properly|works?|successfully|as expected|safely|gracefully)\b|dengan benar|dengan baik|sesuai harapan/i;
// Strict literal secret check: only flags hardcoded credential assignments like password = "MyPass123" (avoids false positives on "isi password salah")
const HARDCODED_SECRET = /\b(password|passwd|pin|otp|token|secret|api[_-]?key)\b\s*(=|:|\bis\b)\s*["'][^"']{4,}["']/i;
const ERROR_ASSERT = /(error|gagal|ditolak|tidak (dapat|bisa|boleh|valid|cocok|ditemukan)|invalid|salah|failed|rejected|denied|muncul pesan|peringatan|400|401|403|404|409|422|429)/i;

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const stepSignature = (s: DraftScenario) =>
  [...s.given, ...s.when, ...s.then].map(norm).join('|');

export function validateScenario(s: DraftScenario): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (!s.title || s.title.trim().length < 5) {
    issues.push({ level: 'error', code: 'SHORT_TITLE', message: 'Judul skenario terlalu pendek (< 5 karakter).' });
  }
  if (!Array.isArray(s.when) || s.when.length === 0) {
    issues.push({ level: 'error', code: 'NO_ACTION', message: 'Tidak ada langkah When (aksi).' });
  }
  if (!Array.isArray(s.then) || s.then.length === 0) {
    issues.push({ level: 'error', code: 'NO_ASSERTION', message: 'Tidak ada langkah Then (assertion).' });
  }

  const allSteps = [...(s.given || []), ...(s.when || []), ...(s.then || [])];
  for (const st of allSteps) {
    if (HARDCODED_SECRET.test(st)) {
      issues.push({ level: 'warning', code: 'HARDCODED_SECRET', message: `Hindari hardcode kredensial di step: "${st}"` });
    }
  }
  for (const th of s.then || []) {
    if (VAGUE_ASSERT.test(th)) {
      issues.push({ level: 'warning', code: 'VAGUE_STEP', message: `Assertion kurang terukur: "${th}"` });
    }
  }

  if (s.bucket === 'Negative' && !(s.then || []).some((t) => ERROR_ASSERT.test(t))) {
    issues.push({
      level: 'warning',
      code: 'NEGATIVE_NO_ERROR_ASSERT',
      message: 'Skenario Negative sebaiknya menegaskan pesan error / kode penolakan yang spesifik.'
    });
  }

  if (typeof s.confidence === 'number' && s.confidence < 0.55) {
    issues.push({
      level: 'warning',
      code: 'LOW_CONFIDENCE',
      message: `Confidence AI rendah (${Math.round(s.confidence * 100)}%) — prioritaskan untuk direview.`
    });
  }

  return issues;
}

export interface BatchValidationResult {
  accepted: DraftScenario[];
  rejected: Array<{ raw: DraftScenario; issues: ValidationIssue[] }>;
}

export function validateScenarioBatch(
  incoming: DraftScenario[],
  existing: DraftScenario[] = []
): BatchValidationResult {
  const accepted: DraftScenario[] = [];
  const rejected: Array<{ raw: DraftScenario; issues: ValidationIssue[] }> = [];

  const seenTitles = new Set(existing.map((s) => norm(s.title)));
  const seenSigs = new Set(existing.map(stepSignature));

  for (const sc of incoming) {
    const issues = validateScenario(sc);
    if (seenTitles.has(norm(sc.title))) {
      issues.push({ level: 'error', code: 'DUP_TITLE', message: `Judul duplikat: "${sc.title}"` });
    }
    if (seenSigs.has(stepSignature(sc))) {
      issues.push({ level: 'error', code: 'DUP_SCENARIO', message: 'Langkah identik dengan skenario lain.' });
    }

    if (issues.some((i) => i.level === 'error')) {
      rejected.push({ raw: sc, issues });
    } else {
      seenTitles.add(norm(sc.title));
      seenSigs.add(stepSignature(sc));
      accepted.push({ ...sc, validationIssues: issues });
    }
  }

  return { accepted, rejected };
}

export function buildRepairPrompt(
  basePrompt: string,
  rejected: Array<{ raw: DraftScenario; issues: ValidationIssue[] }>,
  parseError?: string
): string {
  if (parseError) {
    return `${basePrompt}\n\nPrevious output was NOT valid JSON (${parseError}). Return ONLY a valid JSON object matching the schema.`;
  }
  const details = rejected
    .map(
      (r, i) =>
        `#${i + 1} "${r.raw.title}"\n   Errors:\n   - ${r.issues
          .filter((x) => x.level === 'error')
          .map((x) => `[${x.code}] ${x.message}`)
          .join('\n   - ')}`
    )
    .join('\n');

  return `${basePrompt}\n\nSome generated scenarios were REJECTED by the validator. Fix ONLY these items (do not repeat already valid scenarios) and return valid JSON in the exact same schema:\n${details}`;
}

export async function generateWithRetry(
  callAi: (prompt: string) => Promise<string>,
  parseFn: (raw: string) => { scenarios: DraftScenario[]; openQuestions: OpenQuestion[] },
  basePrompt: string,
  maxRetries = 2
): Promise<{
  accepted: DraftScenario[];
  failed: Array<{ raw: DraftScenario; issues: ValidationIssue[] }>;
  openQuestions: OpenQuestion[];
  attempts: number;
}> {
  const accepted: DraftScenario[] = [];
  const oqMap = new Map<string, OpenQuestion>();
  let pending: Array<{ raw: DraftScenario; issues: ValidationIssue[] }> = [];
  let prompt = basePrompt;
  let attempts = 0;

  for (let i = 0; i <= maxRetries; i++) {
    attempts++;
    let parsed: { scenarios: DraftScenario[]; openQuestions: OpenQuestion[] };
    try {
      const raw = await callAi(prompt);
      parsed = parseFn(raw);
    } catch (err: any) {
      if (i === maxRetries) {
        if (accepted.length > 0) break;
        throw err;
      }
      prompt = buildRepairPrompt(basePrompt, [], err?.message || 'JSON parse error');
      continue;
    }

    for (const oq of parsed.openQuestions || []) {
      const key = norm(oq.question);
      if (key && !oqMap.has(key)) oqMap.set(key, oq);
    }

    const batch = validateScenarioBatch(parsed.scenarios, accepted);
    accepted.push(...batch.accepted);
    pending = batch.rejected;

    if (pending.length === 0) break;
    prompt = buildRepairPrompt(basePrompt, pending);
  }

  return {
    accepted,
    failed: pending,
    openQuestions: Array.from(oqMap.values()),
    attempts
  };
}

/**
 * Scans all promoted features/<mod>/features/*.feature and flags any draft scenario
 * that closely resembles an already-promoted scenario in production features/.
 */
export function annotateExistingFeatureMatches(
  rootDir: string,
  draftFeature: string,
  scenarios: DraftScenario[],
  threshold = 0.72
): DraftScenario[] {
  const featuresDir = path.join(rootDir, 'features');
  const existingTitles: Array<{ feature: string; title: string }> = [];

  if (fs.existsSync(featuresDir)) {
    for (const entry of fs.readdirSync(featuresDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === draftFeature) continue;
      const fDir = path.join(featuresDir, entry.name, 'features');
      if (!fs.existsSync(fDir)) continue;
      for (const file of fs.readdirSync(fDir).filter((f) => f.endsWith('.feature'))) {
        const lines = fs.readFileSync(path.join(fDir, file), 'utf-8').split(/\r?\n/);
        for (const raw of lines) {
          const m = raw.trim().match(/^Scenario(?: Outline| Template)?:\s*(.+)/i);
          if (m && m[1]) existingTitles.push({ feature: entry.name, title: m[1].trim() });
        }
      }
    }
  }

  if (existingTitles.length === 0) return scenarios;

  return scenarios.map((sc) => {
    let best: ExistingFeatureMatch | null = null;
    for (const ex of existingTitles) {
      const sim = titleSimilarity(sc.title, ex.title);
      if (sim >= threshold && (!best || Math.round(sim * 100) > best.similarity)) {
        best = { feature: ex.feature, title: ex.title, similarity: Math.round(sim * 100) };
      }
    }
    return { ...sc, existingFeatureMatch: best };
  });
}
