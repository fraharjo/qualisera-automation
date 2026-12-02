import fs from 'fs';
import path from 'path';
import { callAiRaw } from './ai-provider';
import { loadFailureTriageSkillRules } from './skill-loader';
import { AiProviderConfig } from './types';

export type FailureCategory = 'app_bug' | 'locator' | 'data' | 'flaky' | 'env';

export interface TriageItem {
  scenario: string;
  status: string;
  failedStep: string;
  category: FailureCategory;
  severity: 'High' | 'Medium' | 'Low';
  summary: string;
  suggestion: string;
  screenshot?: string;
}

export interface TriageReport {
  mode: 'ai' | 'heuristic';
  totalFailures: number;
  items: TriageItem[];
}

function heuristicClassify(raw: { name: string; status: string; step: string; trace: string; screenshot: string }): TriageItem {
  const t = `${raw.trace} ${raw.step}`.toLowerCase();

  if (t.includes('invalid selector') || t.includes('not clickable') || t.includes('click intercepted') || t.includes('element wasn\'t found') || t.includes('still not displayed') || t.includes('is not defined')) {
    return {
      scenario: raw.name,
      status: raw.status,
      failedStep: raw.step,
      category: 'locator',
      severity: 'Medium',
      summary: 'Kemungkinan masalah selector, scroll viewport, atau step definition.',
      suggestion: 'Periksa selector di Screen Object (*.screen.ts), pastikan scrollIntoView atau waitForDisplayed digunakan, lalu cek apakah step sudah terdefinisi.',
      screenshot: raw.screenshot || undefined
    };
  }

  if (t.includes('429') || t.includes('enotfound') || t.includes('econnrefused') || t.includes('eperm') || t.includes('chromedriver') || t.includes('rate limit') || t.includes('terlalu banyak')) {
    return {
      scenario: raw.name,
      status: raw.status,
      failedStep: raw.step,
      category: 'env',
      severity: 'Low',
      summary: 'Masalah lingkungan, jaringan, driver, atau rate-limit staging (bukan bug aplikasi).',
      suggestion: 'Cek koneksi staging, ChromeDriver/Appium, atau tunggu jendela rate-limit sebelum re-run.',
      screenshot: raw.screenshot || undefined
    };
  }

  if (t.includes('stok') || t.includes('email atau password tidak sesuai') || t.includes('credentials') || t.includes('not found in db')) {
    return {
      scenario: raw.name,
      status: raw.status,
      failedStep: raw.step,
      category: 'data',
      severity: 'Low',
      summary: 'Kemungkinan data uji (.env kredensial atau stok staging) tidak valid/habis.',
      suggestion: 'Verifikasi kredensial akun QA di .env atau isi ulang data/stok uji di environment staging.',
      screenshot: raw.screenshot || undefined
    };
  }

  if (t.includes('expected:') && t.includes('received:')) {
    return {
      scenario: raw.name,
      status: raw.status,
      failedStep: raw.step,
      category: 'app_bug',
      severity: 'High',
      summary: 'Assertion mismatch (Expected vs Received) — indikasi kuat bug kontrak aplikasi/API.',
      suggestion: 'Bandingkan nilai Expected vs Received pada trace & screenshot, lalu laporkan ke developer jika kontrak bisnis dilanggar.',
      screenshot: raw.screenshot || undefined
    };
  }

  return {
    scenario: raw.name,
    status: raw.status,
    failedStep: raw.step,
    category: 'flaky',
    severity: 'Medium',
    summary: 'Kegagalan tidak deterministik / timing.',
    suggestion: 'Tambahkan explicit waitUntil sebelum assertion dan verifikasi ulang dengan re-run terisolasi.',
    screenshot: raw.screenshot || undefined
  };
}

export async function triageAllureFailures(
  rootDir: string,
  aiConfig: AiProviderConfig
): Promise<TriageReport> {
  const allureDir = path.join(rootDir, 'reports', 'allure-results');
  const rawFailures: Array<{ name: string; status: string; step: string; trace: string; screenshot: string }> = [];

  if (fs.existsSync(allureDir)) {
    for (const file of fs.readdirSync(allureDir)) {
      if (!file.endsWith('-result.json')) continue;
      try {
        const r = JSON.parse(fs.readFileSync(path.join(allureDir, file), 'utf-8'));
        const st = String(r.status || '').toLowerCase();
        if (st !== 'failed' && st !== 'broken') continue;
        const failedStep = (r.steps || []).find((s: any) => s.status === 'failed' || s.status === 'broken');
        const shot = failedStep?.attachments?.find((a: any) => a.type === 'image/png')?.source || '';
        rawFailures.push({
          name: r.name || '(unnamed)',
          status: st,
          step: failedStep?.name || '',
          trace: (r.statusDetails?.trace || r.statusDetails?.message || '').split('\n').slice(0, 8).join('\n'),
          screenshot: shot
        });
      } catch {
        // skip malformed
      }
    }
  }

  if (rawFailures.length === 0) {
    return { mode: 'heuristic', totalFailures: 0, items: [] };
  }

  // If AI provider is configured (not manual), ask AI to classify cleanly; fall back to heuristic on error
  if (aiConfig.provider !== 'manual') {
    try {
      const skillRules = loadFailureTriageSkillRules();
      const prompt = [
        `You are a QA Failure Triage Specialist. Classify each failed/broken WebdriverIO test below.`,
        ...(skillRules
          ? [
              ``,
              `AUTHORITATIVE TRIAGE RULES (synced from .agents/skills/allure-failure-triage/SKILL.md):`,
              `"""`,
              skillRules,
              `"""`,
              ``
            ]
          : []),
        `Output ONLY valid JSON: { "items": [ { "scenario": "...", "category": "app_bug|locator|data|flaky|env", "severity": "High|Medium|Low", "summary": "...", "suggestion": "..." } ] }`,
        `Write summary and suggestion concisely in Indonesian.`,
        ``,
        `FAILURES:`,
        JSON.stringify(rawFailures.slice(0, 20), null, 2)
      ].join('\n');

      const rawText = await callAiRaw(aiConfig, prompt);
      const cleaned = rawText.replace(/```(?:json)?/gi, '').trim();
      const start = cleaned.indexOf('{');
      const end = cleaned.lastIndexOf('}');
      if (start >= 0 && end > start) {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        if (Array.isArray(parsed.items) && parsed.items.length > 0) {
          const validCats = new Set(['app_bug', 'locator', 'data', 'flaky', 'env']);
          const items: TriageItem[] = parsed.items.map((it: any, idx: number) => {
            const orig = rawFailures[idx] || rawFailures.find((f) => f.name === it.scenario) || rawFailures[0];
            return {
              scenario: String(it.scenario || orig.name),
              status: orig.status,
              failedStep: orig.step,
              category: (validCats.has(it.category) ? it.category : 'flaky') as FailureCategory,
              severity: ['High', 'Medium', 'Low'].includes(it.severity) ? it.severity : 'Medium',
              summary: String(it.summary || ''),
              suggestion: String(it.suggestion || ''),
              screenshot: orig.screenshot || undefined
            };
          });
          return { mode: 'ai', totalFailures: rawFailures.length, items };
        }
      }
    } catch {
      // Fall back to deterministic heuristic triage
    }
  }

  return {
    mode: 'heuristic',
    totalFailures: rawFailures.length,
    items: rawFailures.map(heuristicClassify)
  };
}
