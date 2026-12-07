import http from 'http';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { ChildProcess, execSync, spawn } from 'child_process';
import { extractRequirementText } from '../extract-requirement';
import {
  buildGenerationPrompt,
  buildStaleRegenerationPrompt,
  DEFAULT_MODELS,
  detectInstalledClis,
  generateWithProvider,
  listProviderModels,
  parseDraftJson,
  PROMPT_VERSION,
  extractFlowsFromScreenshot
} from './ai-provider';
import { compileApprovedSuite, extractContractsFromScenarios } from './suite-compiler';
import { previewPromoteDiff, promoteFeatureSuite } from './promoter';
import { ensurePlatformPrerequisites } from './preflight';
import { runLiveWebRecon } from './web-recon';
import { mergeScenariosWithDedup, parseTestCaseFile, titleSimilarity } from './testcase-importer';
import { annotateExistingFeatureMatches, validateScenario } from './validator';
import { triageAllureFailures } from './failure-triage';
import {
  approveAllVisibleCandidates,
  buildApprovedAcRequirementText,
  extractCandidatesFromRecon,
  parseCandidatesFromText,
  updateCandidateDecision,
  validateCandidateGate
} from './candidate-gate';
import { AiProviderConfig, AiProviderType, DraftScenario, GenerationRunMeta, InputSourceType, LocalCliTool, RejectCategory, ScenarioDisposition, StudioDraft, TargetPlatform } from './types';

const ROOT_DIR = path.resolve(__dirname, '../..');
const ENV_PATH = path.join(ROOT_DIR, '.env');
const GENERATED_DIR = path.join(ROOT_DIR, 'generated');
const FEATURES_DIR = path.join(ROOT_DIR, 'features');
const ALLURE_RESULTS_DIR = path.join(ROOT_DIR, 'reports', 'allure-results');
const REQ_INPUTS_DIR = path.join(ROOT_DIR, 'requirements', 'inputs');
const APPS_DIR = path.join(ROOT_DIR, 'apps');

interface RunState {
  running: boolean;
  command: string;
  startedAt: string;
  finishedAt?: string;
  exitCode?: number | null;
  logs: string;
  proc: ChildProcess | null;
}

const activeRun: RunState = {
  running: false,
  command: '',
  startedAt: '',
  logs: '',
  proc: null
};

dotenv.config({ path: ENV_PATH });

function resolveRequestedPort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '--port' || args[i] === '-p') && args[i + 1]) {
      const p = parseInt(args[i + 1], 10);
      if (!Number.isNaN(p) && p > 0 && p < 65536) return p;
    }
    if (args[i].startsWith('--port=')) {
      const p = parseInt(args[i].split('=')[1], 10);
      if (!Number.isNaN(p) && p > 0 && p < 65536) return p;
    }
  }
  const envPort = parseInt(process.env.STUDIO_PORT || '3333', 10);
  return !Number.isNaN(envPort) && envPort > 0 && envPort < 65536 ? envPort : 3333;
}

function sanitizeSlug(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'untitled-feature';
}

function readEnvFile(): Record<string, string> {
  if (!fs.existsSync(ENV_PATH)) return {};
  return dotenv.parse(fs.readFileSync(ENV_PATH, 'utf-8'));
}

function upsertEnvVars(updates: Record<string, string>): void {
  let content = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, 'utf-8') : '';
  const lines = content ? content.split(/\r?\n/) : [];

  for (const [key, value] of Object.entries(updates)) {
    const safeVal = value.replace(/\r?\n/g, '').replace(/"/g, '\\"');
    const formatted = `${key}="${safeVal}"`;
    const idx = lines.findIndex((l) => new RegExp(`^\\s*${key}\\s*=`).test(l));
    if (idx >= 0) {
      lines[idx] = formatted;
    } else {
      lines.push(formatted);
    }
    process.env[key] = value;
  }

  fs.writeFileSync(ENV_PATH, lines.join('\n').trimEnd() + '\n', 'utf-8');
}

function getActiveAiConfig(): AiProviderConfig {
  const env = { ...readEnvFile(), ...process.env };
  const provider = (['gemini', 'anthropic', 'openai', 'cli', 'manual'].includes(env.AI_PROVIDER || '')
    ? env.AI_PROVIDER
    : env.GEMINI_API_KEY
      ? 'gemini'
      : env.ANTHROPIC_API_KEY
        ? 'anthropic'
        : env.OPENAI_API_KEY
          ? 'openai'
          : 'manual') as AiProviderType;

  const cliTool = (['agy', 'claude', 'codex', 'gemini'].includes(env.AI_CLI_TOOL || '')
    ? env.AI_CLI_TOOL
    : 'agy') as LocalCliTool;

  const apiKey =
    provider === 'gemini'
      ? env.GEMINI_API_KEY
      : provider === 'anthropic'
        ? env.ANTHROPIC_API_KEY
        : provider === 'openai'
          ? env.OPENAI_API_KEY
          : undefined;

  return {
    provider,
    model: env.AI_MODEL || DEFAULT_MODELS[provider],
    baseUrl: env.AI_BASE_URL || (provider === 'openai' ? 'https://api.openai.com/v1' : ''),
    apiKey,
    cliTool
  };
}

function draftFilePath(feature: string): string {
  return path.join(GENERATED_DIR, sanitizeSlug(feature), 'draft-scenarios.json');
}

function loadDraft(feature: string): StudioDraft | null {
  const file = draftFilePath(feature);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf-8')) as StudioDraft;
}

function saveDraft(draft: StudioDraft): void {
  const dir = path.join(GENERATED_DIR, sanitizeSlug(draft.feature));
  fs.mkdirSync(dir, { recursive: true });
  draft.updatedAt = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'draft-scenarios.json'), JSON.stringify(draft, null, 2), 'utf-8');
}

function listDrafts(): Array<{
  feature: string;
  platform: TargetPlatform;
  total: number;
  approved: number;
  rejected: number;
  pending: number;
  updatedAt: string;
}> {
  if (!fs.existsSync(GENERATED_DIR)) return [];
  const entries = fs.readdirSync(GENERATED_DIR, { withFileTypes: true });
  const results = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const d = loadDraft(e.name);
    if (!d) continue;
    results.push({
      feature: d.feature,
      platform: d.platform,
      total: d.scenarios.length,
      approved: d.scenarios.filter((s) => s.status === 'APPROVED').length,
      rejected: d.scenarios.filter((s) => s.status === 'REJECTED').length,
      pending: d.scenarios.filter((s) => s.status === 'PENDING').length,
      updatedAt: d.updatedAt
    });
  }
  return results.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readBody(req: http.IncomingMessage, maxBytes = 60 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload terlalu besar (maks 60MB).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

export function createStudioServer(): http.Server {
  return http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    try {
      // Serve Studio Web UI
      if ((pathname === '/' || pathname === '/index.html') && req.method === 'GET') {
        const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf-8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      // GET /api/config (masked keys only)
      if (pathname === '/api/config' && req.method === 'GET') {
        const env = { ...readEnvFile(), ...process.env };
        const active = getActiveAiConfig();
        sendJson(res, 200, {
          port: resolveRequestedPort(),
          provider: active.provider,
          model: active.model,
          baseUrl: active.baseUrl || '',
          cliTool: active.cliTool || 'gemini',
          installedClis: detectInstalledClis(),
          keys: {
            gemini: Boolean(env.GEMINI_API_KEY),
            anthropic: Boolean(env.ANTHROPIC_API_KEY),
            openai: Boolean(env.OPENAI_API_KEY)
          },
          defaultModels: DEFAULT_MODELS
        });
        return;
      }

      // POST /api/models (Fetch live available models for the selected AI provider)
      if (pathname === '/api/models' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req));
        const active = getActiveAiConfig();
        const provider = (body.provider || active.provider) as AiProviderType;
        const env = { ...readEnvFile(), ...process.env };
        const fallbackKey =
          provider === 'gemini'
            ? env.GEMINI_API_KEY
            : provider === 'anthropic'
              ? env.ANTHROPIC_API_KEY
              : provider === 'openai'
                ? env.OPENAI_API_KEY
                : undefined;

        const models = await listProviderModels({
          provider,
          model: '',
          baseUrl: body.baseUrl || active.baseUrl,
          apiKey: body.apiKey ? String(body.apiKey).trim() : fallbackKey,
          cliTool: (body.cliTool || active.cliTool) as LocalCliTool
        });
        sendJson(res, 200, { provider, models });
        return;
      }

      // POST /api/config
      if (pathname === '/api/config' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req));
        const updates: Record<string, string> = {};
        if (body.provider) updates.AI_PROVIDER = String(body.provider);
        if (body.model !== undefined) updates.AI_MODEL = String(body.model);
        if (body.baseUrl !== undefined) updates.AI_BASE_URL = String(body.baseUrl);
        if (body.cliTool) updates.AI_CLI_TOOL = String(body.cliTool);
        if (body.studioPort) updates.STUDIO_PORT = String(body.studioPort);
        if (body.geminiApiKey) updates.GEMINI_API_KEY = String(body.geminiApiKey).trim();
        if (body.anthropicApiKey) updates.ANTHROPIC_API_KEY = String(body.anthropicApiKey).trim();
        if (body.openaiApiKey) updates.OPENAI_API_KEY = String(body.openaiApiKey).trim();
        upsertEnvVars(updates);
        sendJson(res, 200, { success: true });
        return;
      }

      // POST /api/requirements/extract
      if (pathname === '/api/requirements/extract' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req));
        const feature = sanitizeSlug(body.feature || 'draft');
        const filename = path.basename(String(body.filename || 'requirement.txt'));
        const contentBase64 = String(body.contentBase64 || '');
        if (!contentBase64) {
          sendJson(res, 400, { error: 'File kosong.' });
          return;
        }
        const dir = path.join(REQ_INPUTS_DIR, feature);
        fs.mkdirSync(dir, { recursive: true });
        const savedPath = path.join(dir, filename);
        fs.writeFileSync(savedPath, Buffer.from(contentBase64, 'base64'));
        const ext = path.extname(filename).toLowerCase();
        const isImage = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
        if (isImage) {
          const visionRes = await extractFlowsFromScreenshot(savedPath, getActiveAiConfig());
          const extractedText = visionRes.text;

          if (!visionRes.visionExtracted) {
            // Provider without Vision API key (e.g., cli/manual): do not create fake candidates or block the gate
            const existing = loadDraft(feature);
            if (existing && existing.scenarios.length === 0) {
              saveDraft({
                ...existing,
                inputSourceType: 'ac',
                candidates: [],
                sourceFile: path.relative(ROOT_DIR, savedPath),
                sourceText: extractedText,
                updatedAt: new Date().toISOString()
              });
            }
            sendJson(res, 200, {
              savedPath: path.relative(ROOT_DIR, savedPath),
              extractedText,
              inputSourceType: 'ac',
              visionExtracted: false,
              candidates: []
            });
            return;
          }

          const candidates = parseCandidatesFromText(extractedText);
          const existing = loadDraft(feature);
          const draft: StudioDraft = existing
            ? {
                ...existing,
                inputSourceType: 'screenshot',
                candidates,
                sourceFile: path.relative(ROOT_DIR, savedPath),
                sourceText: extractedText,
                updatedAt: new Date().toISOString()
              }
            : {
                feature,
                reqKey: `REQ-${feature.toUpperCase()}`,
                platform: 'android',
                inDevelopment: true,
                inputSourceType: 'screenshot',
                candidates,
                sourceFile: path.relative(ROOT_DIR, savedPath),
                sourceText: extractedText,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                scenarios: [],
                openQuestions: []
              };
          saveDraft(draft);
          sendJson(res, 200, {
            savedPath: path.relative(ROOT_DIR, savedPath),
            extractedText,
            inputSourceType: 'screenshot',
            visionExtracted: true,
            candidates,
            draft
          });
          return;
        }

        const extractedText = await extractRequirementText(savedPath);
        sendJson(res, 200, {
          savedPath: path.relative(ROOT_DIR, savedPath),
          extractedText,
          inputSourceType: 'ac'
        });
        return;
      }

      // POST /api/apps/upload
      if (pathname === '/api/apps/upload' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req));
        const filename = path.basename(String(body.filename || ''));
        const ext = path.extname(filename).toLowerCase();
        if (!['.apk', '.ipa'].includes(ext)) {
          sendJson(res, 400, { error: 'Hanya file .apk atau .ipa yang didukung.' });
          return;
        }
        fs.mkdirSync(APPS_DIR, { recursive: true });
        const savedPath = path.join(APPS_DIR, filename);
        fs.writeFileSync(savedPath, Buffer.from(String(body.contentBase64 || ''), 'base64'));
        sendJson(res, 200, { savedPath: path.relative(ROOT_DIR, savedPath), filename });
        return;
      }

      // POST /api/recon/web (Live Web Recon without PRD)
      if (pathname === '/api/recon/web' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req));
        const url = String(body.url || '').trim();
        const feature = sanitizeSlug(body.feature || 'web-recon');
        if (!url) {
          sendJson(res, 400, { error: 'URL website wajib diisi untuk Live Web Recon.' });
          return;
        }
        const recon = await runLiveWebRecon(ROOT_DIR, url, feature);
        const candidates = extractCandidatesFromRecon(recon);
        const existing = loadDraft(feature);
        const draft: StudioDraft = existing
          ? {
              ...existing,
              platform: 'web',
              targetUrl: url,
              inputSourceType: 'url',
              candidates,
              sourceFile: recon.savedPath,
              sourceText: recon.specMarkdown,
              updatedAt: new Date().toISOString()
            }
          : {
              feature,
              reqKey: `REQ-${feature.toUpperCase()}`,
              platform: 'web',
              targetUrl: url,
              inDevelopment: false,
              inputSourceType: 'url',
              candidates,
              sourceFile: recon.savedPath,
              sourceText: recon.specMarkdown,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              scenarios: [],
              openQuestions: []
            };
        saveDraft(draft);
        sendJson(res, 200, {
          savedPath: recon.savedPath,
          specMarkdown: recon.specMarkdown,
          inputSourceType: 'url',
          candidates,
          draft,
          summary: {
            title: recon.title,
            httpStatus: recon.httpStatus,
            inputsCount: recon.inputs.length,
            buttonsCount: recon.buttons.length,
            apiCount: recon.apiEndpoints.length,
            anomaliesCount: recon.anomalies.length
          }
        });
        return;
      }

      // POST /api/generate
      if (pathname === '/api/generate' && req.method === 'POST') {
        const body = JSON.parse(await readBody(req));
        const feature = sanitizeSlug(body.feature || '');
        const reqKey = String(body.reqKey || `REQ-${feature.toUpperCase()}`).replace(/^@/, '');
        const platform = (['web', 'android', 'ios'].includes(body.platform) ? body.platform : 'android') as TargetPlatform;
        let requirementText = String(body.requirementText || '').trim();
        const inDevelopment = Boolean(body.inDevelopment);
        const targetUrl = body.targetUrl ? String(body.targetUrl).trim() : undefined;
        const apkFile = body.apkFile ? String(body.apkFile).trim() : undefined;
        let sourceFile = body.sourceFile ? String(body.sourceFile).trim() : undefined;

        if (!feature) {
          sendJson(res, 400, { error: 'Nama fitur wajib diisi.' });
          return;
        }

        const existingBeforeGen = loadDraft(feature);
        let inputSourceType: InputSourceType =
          (body.inputSourceType as InputSourceType) || existingBeforeGen?.inputSourceType || 'ac';
        const genMode: 'interactive' | 'batch' = body.mode === 'batch' ? 'batch' : 'interactive';

        // Auto-run Live Web Recon when user only provides a Web URL with no PRD text
        if (!requirementText && platform === 'web' && targetUrl) {
          const recon = await runLiveWebRecon(ROOT_DIR, targetUrl, feature);
          requirementText = recon.specMarkdown;
          sourceFile = recon.savedPath;
          inputSourceType = 'url';
          if (genMode !== 'batch' && !(existingBeforeGen?.candidates && existingBeforeGen.candidates.length > 0)) {
            const candidates = extractCandidatesFromRecon(recon);
            const pendingDraft: StudioDraft = existingBeforeGen
              ? {
                  ...existingBeforeGen,
                  platform: 'web',
                  targetUrl,
                  inputSourceType: 'url',
                  candidates,
                  sourceFile: recon.savedPath,
                  sourceText: recon.specMarkdown,
                  updatedAt: new Date().toISOString()
                }
              : {
                  feature,
                  reqKey,
                  platform: 'web',
                  targetUrl,
                  apkFile,
                  inDevelopment,
                  inputSourceType: 'url',
                  candidates,
                  sourceFile: recon.savedPath,
                  sourceText: recon.specMarkdown,
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                  scenarios: [],
                  openQuestions: []
                };
            saveDraft(pendingDraft);
            sendJson(res, 400, {
              error: `Ditemukan ${candidates.length} kandidat AC dari URL. Review (Approve/Edit/Reject) semua kandidat terlebih dahulu sebelum generate skenario.`,
              code: 'CANDIDATE_GATE_BLOCKED',
              pendingIds: candidates.map((c) => c.id),
              draft: pendingDraft
            });
            return;
          }
        }

        // Backend Candidate AC Gate enforcement (never rely on frontend disabled button alone)
        const gateCheck = validateCandidateGate(existingBeforeGen, {
          inputSourceType,
          mode: genMode
        });
        if (!gateCheck.allowed) {
          sendJson(res, 400, {
            error: gateCheck.reason || 'Kandidat AC harus direview sebelum generate skenario.',
            code: 'CANDIDATE_GATE_BLOCKED',
            pendingIds: gateCheck.pendingIds || []
          });
          return;
        }

        // If approved candidates exist, build requirement text exclusively from approved candidates
        if (genMode !== 'batch' && existingBeforeGen?.candidates && existingBeforeGen.candidates.length > 0) {
          requirementText = buildApprovedAcRequirementText(existingBeforeGen.candidates);
        }

        if (!requirementText) {
          sendJson(res, 400, { error: 'Isi Teks Requirement/PRD atau masukkan URL Web untuk Auto-Scan.' });
          return;
        }

        const prompt = buildGenerationPrompt({
          feature,
          reqKey,
          platform,
          targetUrl,
          inDevelopment,
          requirementText
        });

        const cfg = getActiveAiConfig();
        const overrideProvider = body.provider as AiProviderType | undefined;
        const overrideModel = body.model ? String(body.model).trim() : undefined;
        const overrideCliTool = body.cliTool as LocalCliTool | undefined;
        const activeCfg: AiProviderConfig = {
          ...cfg,
          ...(overrideProvider ? { provider: overrideProvider } : {}),
          ...(overrideModel ? { model: overrideModel } : {}),
          ...(overrideCliTool ? { cliTool: overrideCliTool } : {})
        };

        const result = await generateWithProvider(activeCfg, prompt);

        if (result.mode === 'manual') {
          const existing = loadDraft(feature);
          const skeleton: StudioDraft = existing || {
            feature,
            reqKey,
            platform,
            targetUrl,
            apkFile,
            inDevelopment,
            sourceFile,
            sourceText: requirementText,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            scenarios: [],
            openQuestions: []
          };
          skeleton.sourceText = requirementText;
          skeleton.platform = platform;
          skeleton.inDevelopment = inDevelopment;
          skeleton.targetUrl = targetUrl;
          skeleton.apkFile = apkFile;
          saveDraft(skeleton);
          sendJson(res, 200, { mode: 'manual', feature, prompt: result.prompt });
          return;
        }

        const annotated = annotateExistingFeatureMatches(ROOT_DIR, feature, result.payload.scenarios);
        const existingDraft = loadDraft(feature);
        const runMeta: GenerationRunMeta = {
          id: `gen-${Date.now().toString().slice(-6)}`,
          provider: activeCfg.provider,
          model: activeCfg.model || activeCfg.cliTool || '',
          cliTool: activeCfg.cliTool,
          promptVersion: result.meta.promptVersion,
          attempts: result.meta.attempts,
          acceptedCount: result.meta.acceptedCount,
          failedCount: result.meta.failedCount,
          createdAt: new Date().toISOString()
        };

        const draft: StudioDraft = {
          feature,
          reqKey,
          platform,
          targetUrl,
          apkFile,
          inDevelopment,
          inputSourceType: existingDraft?.inputSourceType || inputSourceType,
          candidates: existingDraft?.candidates,
          sourceFile,
          sourceText: requirementText,
          createdAt: existingDraft?.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          scenarios: annotated,
          openQuestions: result.payload.openQuestions,
          generationHistory: [...(existingDraft?.generationHistory || []), runMeta]
        };
        saveDraft(draft);
        sendJson(res, 200, { mode: 'api', draft, meta: runMeta });
        return;
      }

      // GET /api/drafts
      if (pathname === '/api/drafts' && req.method === 'GET') {
        sendJson(res, 200, { drafts: listDrafts() });
        return;
      }

      // /api/drafts/:feature/*
      const draftMatch = pathname.match(
        /^\/api\/drafts\/([^/]+)(?:\/(import|review|candidates|build|contracts|promote|promote-preview|merge-file|regenerate-stale))?$/
      );
      if (draftMatch) {
        const feature = sanitizeSlug(decodeURIComponent(draftMatch[1]));
        const sub = draftMatch[2];

        if (!sub && req.method === 'GET') {
          const draft = loadDraft(feature);
          if (!draft) {
            sendJson(res, 404, { error: `Draft "${feature}" tidak ditemukan.` });
            return;
          }
          sendJson(res, 200, { draft });
          return;
        }

        if (sub === 'import' && req.method === 'POST') {
          const body = JSON.parse(await readBody(req));
          const payload = parseDraftJson(String(body.rawJson || ''));
          const validatedScenarios = payload.scenarios.map((s) => ({
            ...s,
            validationIssues: validateScenario(s)
          }));
          const annotated = annotateExistingFeatureMatches(ROOT_DIR, feature, validatedScenarios);
          const existing = loadDraft(feature);
          const isMergeStale = body.mergeMode === 'merge_stale' && Boolean(existing);

          let finalScenarios = annotated;
          let finalOpenQuestions = payload.openQuestions;

          if (isMergeStale && existing) {
            const incomingById = new Map(annotated.map((s) => [s.id, { ...s, status: 'PENDING' as const }]));
            const matchedIds = new Set<string>();
            finalScenarios = existing.scenarios.map((old) => {
              if (old.status === 'STALE' && incomingById.has(old.id)) {
                matchedIds.add(old.id);
                return incomingById.get(old.id)!;
              }
              return old;
            });
            for (const s of annotated) {
              if (!matchedIds.has(s.id)) {
                finalScenarios.push({ ...s, status: 'PENDING' });
              }
            }
            finalOpenQuestions = existing.openQuestions;
          }

          const draft: StudioDraft = {
            feature,
            reqKey: existing?.reqKey || String(body.reqKey || `REQ-${feature.toUpperCase()}`).replace(/^@/, ''),
            platform: existing?.platform || ((body.platform as TargetPlatform) || 'android'),
            targetUrl: existing?.targetUrl || body.targetUrl,
            apkFile: existing?.apkFile || body.apkFile,
            inDevelopment: existing?.inDevelopment ?? Boolean(body.inDevelopment ?? true),
            sourceFile: existing?.sourceFile,
            sourceText: existing?.sourceText || String(body.requirementText || ''),
            createdAt: existing?.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            scenarios: finalScenarios,
            openQuestions: finalOpenQuestions,
            generationHistory: existing?.generationHistory
          };
          saveDraft(draft);
          sendJson(res, 200, { draft });
          return;
        }

        if (sub === 'candidates' && req.method === 'PATCH') {
          const draft = loadDraft(feature);
          if (!draft) {
            sendJson(res, 404, { error: `Draft "${feature}" tidak ditemukan.` });
            return;
          }
          const body = JSON.parse(await readBody(req));
          let staledScenarioIds: string[] = [];
          let updatedDraft = draft;

          if (body.action === 'approve_all_visible') {
            updatedDraft = {
              ...draft,
              candidates: approveAllVisibleCandidates(draft.candidates || []),
              updatedAt: new Date().toISOString()
            };
          } else if (body.candId) {
            const statusMap: Record<string, 'APPROVED' | 'REJECTED' | 'PENDING' | undefined> = {
              approve: 'APPROVED',
              reject: 'REJECTED',
              reset: 'PENDING'
            };
            const nextStatus = statusMap[String(body.action || '')] ?? body.status;
            const result = updateCandidateDecision(draft, String(body.candId), {
              ...(nextStatus ? { status: nextStatus } : {}),
              ...(typeof body.expectedBehavior === 'string' ? { expectedBehavior: body.expectedBehavior } : {}),
              ...(typeof body.evidence === 'string' ? { evidence: body.evidence } : {})
            });
            updatedDraft = result.draft;
            staledScenarioIds = result.staledScenarioIds;
          } else {
            sendJson(res, 400, { error: 'Action atau candId wajib diisi.' });
            return;
          }

          saveDraft(updatedDraft);
          sendJson(res, 200, { draft: updatedDraft, staledScenarioIds });
          return;
        }

        if (sub === 'review' && req.method === 'PATCH') {
          const draft = loadDraft(feature);
          if (!draft) {
            sendJson(res, 404, { error: `Draft "${feature}" tidak ditemukan.` });
            return;
          }
          const body = JSON.parse(await readBody(req));

          if (body.action === 'approve_all') {
            for (const s of draft.scenarios) {
              if (body.includeRejected || s.status === 'PENDING' || s.status === 'STALE') {
                s.status = 'APPROVED';
                s.rejectReason = '';
              }
            }
          } else if (body.action === 'reset_all') {
            for (const s of draft.scenarios) {
              s.status = 'PENDING';
              s.rejectReason = '';
            }
          } else if (body.action === 'answer_oq') {
            const oq = draft.openQuestions.find((q) => q.id === body.oqId);
            if (oq) {
              const prevAns = oq.answer || '';
              oq.answer = String(body.answer || '').trim();
              oq.status = oq.answer ? 'answered' : 'open';
              if (oq.answer && oq.answer !== prevAns) {
                // Mark linked scenarios as STALE so reviewer can regenerate only impacted TCs
                for (const sc of draft.scenarios) {
                  const linked = (sc.clarificationIds || []).includes(oq.id);
                  if (linked && sc.status !== 'REJECTED') {
                    sc.status = 'STALE';
                  }
                }
              }
            }
          } else if (body.action === 'add') {
            const title = String(body.title || '').trim();
            if (!title) {
              sendJson(res, 400, { error: 'Judul skenario wajib diisi.' });
              return;
            }
            if (!body.force) {
              const dup = draft.scenarios.find((s) => titleSimilarity(s.title, title) >= 0.78);
              if (dup) {
                sendJson(res, 409, {
                  error: `Skenario mirip sudah ada: "${dup.title}" (${dup.id}).`,
                  duplicateOf: dup.title
                });
                return;
              }
            }
            const bucket = ['Positive', 'Negative', 'Edge'].includes(body.bucket) ? body.bucket : 'Positive';
            const priority = ['p0', 'p1', 'p2'].includes(body.priority) ? body.priority : 'p1';
            const disposition: ScenarioDisposition = body.disposition === 'manual' ? 'manual' : 'automated';
            const rawAc = String(body.acRef || 'AC-01').trim().replace(/^@/, '');
            const acRef = /^AC-\d{2}$/.test(rawAc) || rawAc === 'derived' ? rawAc : 'AC-01';
            const splitLines = (v: unknown, fallback: string) =>
              Array.isArray(v)
                ? v.map(String).filter(Boolean)
                : String(v || '')
                    .split(/\r?\n/)
                    .map((x) => x.trim())
                    .filter(Boolean).length
                  ? String(v)
                      .split(/\r?\n/)
                      .map((x) => x.trim())
                      .filter(Boolean)
                  : [fallback];

            let parsedGiven: string[];
            let parsedWhen: string[];
            let parsedThen: string[];

            if (typeof body.gherkinText === 'string' && body.gherkinText.trim()) {
              const g: string[] = [];
              const w: string[] = [];
              const t: string[] = [];
              let active: 'given' | 'when' | 'then' | null = null;
              const lines = body.gherkinText
                .split(/\r?\n/)
                .map((l: string) => l.trim())
                .filter(Boolean);

              for (const line of lines) {
                if (/^(?:given|dengan|diberikan)\s+/i.test(line)) {
                  active = 'given';
                  g.push(line.replace(/^(?:given|dengan|diberikan)\s+/i, '').trim());
                } else if (/^(?:when|ketika|saat)\s+/i.test(line)) {
                  active = 'when';
                  w.push(line.replace(/^(?:when|ketika|saat)\s+/i, '').trim());
                } else if (/^(?:then|maka)\s+/i.test(line)) {
                  active = 'then';
                  t.push(line.replace(/^(?:then|maka)\s+/i, '').trim());
                } else if (/^(?:and|but|dan|tetapi|\*)\s+/i.test(line)) {
                  const text = line.replace(/^(?:and|but|dan|tetapi|\*)\s+/i, '').trim();
                  if (active === 'given') g.push(text);
                  else if (active === 'then') t.push(text);
                  else w.push(text);
                } else if (active === 'given') {
                  g.push(line);
                } else if (active === 'when') {
                  w.push(line);
                } else if (active === 'then') {
                  t.push(line);
                } else if (g.length === 0) {
                  active = 'given';
                  g.push(line);
                } else if (w.length === 0) {
                  active = 'when';
                  w.push(line);
                } else {
                  active = 'then';
                  t.push(line);
                }
              }

              parsedGiven = g.length ? g : [`User berada pada halaman ${draft.feature}`];
              parsedWhen = w.length ? w : [`User menjalankan aksi ${title}`];
              parsedThen = t.length ? t : [`Sistem menampilkan hasil sesuai ekspektasi`];
            } else {
              parsedGiven = splitLines(body.given, `User berada pada halaman ${draft.feature}`);
              parsedWhen = splitLines(body.when, `User menjalankan aksi ${title}`);
              parsedThen = splitLines(body.then, `Sistem menampilkan hasil sesuai ekspektasi`);
            }

            const newScenario: DraftScenario = {
              id: `${draft.feature.toUpperCase()}-M${String(draft.scenarios.length + 1).padStart(2, '0')}`,
              acRef,
              bucket,
              technique: 'Manual Authoring',
              channel: body.channel === 'API' ? 'API' : 'UI',
              priority,
              disposition,
              typeTag: bucket === 'Negative' ? '@negative' : bucket === 'Edge' ? '@bva' : '@positive',
              title,
              given: parsedGiven,
              when: parsedWhen,
              then: parsedThen,
              contracts: String(body.contracts || '')
                .split(',')
                .map((c) => c.trim())
                .filter(Boolean),
              status: 'APPROVED',
              notes: 'Added manually in QA Studio'
            };
            const annotated = annotateExistingFeatureMatches(ROOT_DIR, draft.feature, [
              { ...newScenario, validationIssues: validateScenario(newScenario) }
            ]);
            draft.scenarios.push(annotated[0]);
          } else if (body.action === 'update') {
            const sc = draft.scenarios.find((s) => s.id === body.scenarioId);
            if (!sc) {
              sendJson(res, 404, { error: `Skenario "${body.scenarioId}" tidak ditemukan.` });
              return;
            }
            if (body.status && ['PENDING', 'APPROVED', 'REJECTED', 'STALE'].includes(body.status)) {
              sc.status = body.status;
            }
            if (body.rejectCategory !== undefined) {
              sc.rejectCategory = body.rejectCategory as RejectCategory;
            }
            if (body.rejectReason !== undefined) sc.rejectReason = String(body.rejectReason);
            if (body.title !== undefined) sc.title = String(body.title).trim();
            if (Array.isArray(body.given)) sc.given = body.given.map(String).filter(Boolean);
            if (Array.isArray(body.when)) sc.when = body.when.map(String).filter(Boolean);
            if (Array.isArray(body.then)) sc.then = body.then.map(String).filter(Boolean);
            if (body.bucket && ['Positive', 'Negative', 'Edge'].includes(body.bucket)) {
              sc.bucket = body.bucket;
            }
            if (body.disposition && ['automated', 'manual'].includes(body.disposition)) {
              sc.disposition = body.disposition;
            }
            if (body.priority && ['p0', 'p1', 'p2'].includes(body.priority)) {
              sc.priority = body.priority;
            }
            sc.validationIssues = validateScenario(sc);
          }

          saveDraft(draft);
          sendJson(res, 200, { draft });
          return;
        }

        if (sub === 'build' && req.method === 'POST') {
          const draft = loadDraft(feature);
          if (!draft) {
            sendJson(res, 404, { error: `Draft "${feature}" tidak ditemukan.` });
            return;
          }
          let discoveredElements: import('./web-recon').DiscoveredWebElement[] = [];
          let reconError: string | undefined;
          if (draft.platform === 'web' && draft.targetUrl) {
            try {
              const recon = await runLiveWebRecon(ROOT_DIR, draft.targetUrl, feature);
              discoveredElements = recon.elements || [];
            } catch (e: any) {
              reconError = `Gagal memindai DOM ${draft.targetUrl}: ${e?.message || String(e)}`;
            }
          }
          const buildRes = compileApprovedSuite(ROOT_DIR, draft, {
            discoveredElements,
            reconError
          });
          draft.lastBuiltAt = new Date().toISOString();
          draft.lastCheckPassed = buildRes.checkPassed;
          draft.lastCheckOutput = buildRes.checkOutput;
          saveDraft(draft);
          sendJson(res, 200, { ...buildRes, draft });
          return;
        }

        if (sub === 'contracts' && req.method === 'GET') {
          const draft = loadDraft(feature);
          if (!draft) {
            sendJson(res, 404, { error: `Draft "${feature}" tidak ditemukan.` });
            return;
          }
          const approved = draft.scenarios.filter((s) => s.status === 'APPROVED');
          const contracts = extractContractsFromScenarios(draft.feature, approved.length ? approved : draft.scenarios);
          sendJson(res, 200, { contracts });
          return;
        }

        if (sub === 'promote-preview' && req.method === 'GET') {
          const draft = loadDraft(feature);
          if (!draft) {
            sendJson(res, 404, { error: `Draft "${feature}" tidak ditemukan.` });
            return;
          }
          const preview = previewPromoteDiff(ROOT_DIR, draft.feature, draft.platform);
          sendJson(res, 200, preview);
          return;
        }

        if (sub === 'regenerate-stale' && req.method === 'POST') {
          const draft = loadDraft(feature);
          if (!draft) {
            sendJson(res, 404, { error: `Draft "${feature}" tidak ditemukan.` });
            return;
          }
          const staleList = draft.scenarios.filter((s) => s.status === 'STALE');
          if (staleList.length === 0) {
            sendJson(res, 400, { error: 'Tidak ada skenario berstatus STALE untuk diregenerate.' });
            return;
          }
          const cfg = getActiveAiConfig();
          const regenPrompt = buildStaleRegenerationPrompt(draft, staleList);
          const result = await generateWithProvider(cfg, regenPrompt);
          if (result.mode === 'manual') {
            sendJson(res, 200, { mode: 'manual', prompt: result.prompt });
            return;
          }
          const updatedMap = new Map(result.payload.scenarios.map((s) => [s.id, s]));
          draft.scenarios = draft.scenarios.map((sc) => {
            if (sc.status !== 'STALE') return sc;
            const replacement = updatedMap.get(sc.id) || result.payload.scenarios.shift();
            if (!replacement) return { ...sc, status: 'PENDING' };
            return {
              ...sc,
              title: replacement.title,
              given: replacement.given,
              when: replacement.when,
              then: replacement.then,
              contracts: replacement.contracts.length ? replacement.contracts : sc.contracts,
              confidence: replacement.confidence ?? sc.confidence,
              validationIssues: replacement.validationIssues || [],
              status: 'PENDING',
              version: (sc.version || 1) + 1
            };
          });
          draft.scenarios = annotateExistingFeatureMatches(ROOT_DIR, draft.feature, draft.scenarios);
          draft.generationHistory = [
            ...(draft.generationHistory || []),
            {
              id: `regen-${Date.now().toString().slice(-6)}`,
              provider: cfg.provider,
              model: cfg.model || cfg.cliTool || '',
              cliTool: cfg.cliTool,
              promptVersion: PROMPT_VERSION,
              attempts: result.meta.attempts,
              acceptedCount: result.meta.acceptedCount,
              failedCount: result.meta.failedCount,
              createdAt: new Date().toISOString()
            }
          ];
          saveDraft(draft);
          sendJson(res, 200, { mode: 'api', draft, regeneratedCount: staleList.length });
          return;
        }

        if (sub === 'promote' && req.method === 'POST') {
          const draft = loadDraft(feature);
          if (!draft) {
            sendJson(res, 404, { error: `Draft "${feature}" tidak ditemukan.` });
            return;
          }
          const promoted = promoteFeatureSuite(ROOT_DIR, draft.feature, draft.platform);
          sendJson(res, 200, promoted);
          return;
        }

        if (sub === 'merge-file' && req.method === 'POST') {
          const draft = loadDraft(feature);
          if (!draft) {
            sendJson(res, 404, { error: `Draft "${feature}" tidak ditemukan.` });
            return;
          }
          const body = JSON.parse(await readBody(req));
          const filename = path.basename(String(body.filename || 'testcases.csv'));
          const contentBase64 = String(body.contentBase64 || '');
          if (!contentBase64) {
            sendJson(res, 400, { error: 'File kosong.' });
            return;
          }
          const dir = path.join(REQ_INPUTS_DIR, feature);
          fs.mkdirSync(dir, { recursive: true });
          const savedPath = path.join(dir, `imported-${Date.now()}-${filename}`);
          fs.writeFileSync(savedPath, Buffer.from(contentBase64, 'base64'));

          const incoming = await parseTestCaseFile(draft.feature, savedPath);
          const report = mergeScenariosWithDedup(draft.feature, draft.scenarios, incoming);
          if (report.added.length > 0) {
            draft.scenarios.push(...report.added);
            saveDraft(draft);
          }
          sendJson(res, 200, { draft, report });
          return;
        }
      }

      // GET /api/features/count?platform=web&module=&tagFilter=all
      if (pathname === '/api/features/count' && req.method === 'GET') {
        const platform = (['web', 'android', 'ios'].includes(parsedUrl.searchParams.get('platform') || '')
          ? parsedUrl.searchParams.get('platform')
          : 'web') as TargetPlatform;
        const mod = parsedUrl.searchParams.get('module') ? sanitizeSlug(parsedUrl.searchParams.get('module') || '') : '';
        const tagFilter = String(parsedUrl.searchParams.get('tagFilter') || 'all');

        const requiredTags = ['@automated', `@${platform}`];
        if (mod) requiredTags.push(`@feature-${mod}`);
        if (['smoke', 'regression', 'security', 'api'].includes(tagFilter)) {
          requiredTags.push(`@${tagFilter}`);
        }

        let matchedScenarios = 0;
        let matchedRows = 0;

        if (fs.existsSync(FEATURES_DIR)) {
          const mods = fs
            .readdirSync(FEATURES_DIR, { withFileTypes: true })
            .filter((e) => e.isDirectory())
            .map((e) => e.name);

          for (const m of mods) {
            const featDir = path.join(FEATURES_DIR, m, 'features');
            if (!fs.existsSync(featDir)) continue;
            for (const f of fs.readdirSync(featDir).filter((n) => n.endsWith('.feature'))) {
              const lines = fs.readFileSync(path.join(featDir, f), 'utf-8').split(/\r?\n/);
              let featureTags: string[] = [];
              let pendingTags: string[] = [];
              let inHeader = true;
              let currentMatched = false;
              let currentIsOutline = false;
              let inExamples = false;
              let examplesHeaderSeen = false;
              let currentExampleRows = 0;

              const flushScenario = () => {
                if (currentMatched) {
                  matchedScenarios += 1;
                  matchedRows += currentIsOutline ? Math.max(1, currentExampleRows) : 1;
                }
                currentMatched = false;
                currentIsOutline = false;
                inExamples = false;
                examplesHeaderSeen = false;
                currentExampleRows = 0;
              };

              for (const raw of lines) {
                const l = raw.trim();
                if (!l || l.startsWith('#')) continue;
                if (l.startsWith('@')) {
                  const tags = l.split(/\s+/).filter((t) => t.startsWith('@'));
                  if (inHeader) featureTags.push(...tags);
                  else pendingTags.push(...tags);
                } else if (/^Feature:/i.test(l)) {
                  inHeader = false;
                } else if (/^Scenario( Outline| Template)?:/i.test(l)) {
                  flushScenario();
                  const effective = new Set([...featureTags, ...pendingTags]);
                  pendingTags = [];
                  const excluded = effective.has('@manual') || effective.has('@blocked');
                  const allReq = requiredTags.every((t) => effective.has(t));
                  currentMatched = !excluded && allReq;
                  currentIsOutline = /^Scenario (Outline|Template):/i.test(l);
                } else if (/^Examples:|^Scenarios:/i.test(l)) {
                  inExamples = true;
                  examplesHeaderSeen = false;
                } else if (inExamples && l.startsWith('|')) {
                  if (!examplesHeaderSeen) examplesHeaderSeen = true;
                  else currentExampleRows += 1;
                }
              }
              flushScenario();
            }
          }
        }

        sendJson(res, 200, {
          matchedScenarios,
          matchedRows,
          requiredTags
        });
        return;
      }

      // GET /api/features (List promoted modules in features/)
      if (pathname === '/api/features' && req.method === 'GET') {
        const modules: string[] = fs.existsSync(FEATURES_DIR)
          ? fs
              .readdirSync(FEATURES_DIR, { withFileTypes: true })
              .filter((e) => e.isDirectory() && fs.existsSync(path.join(FEATURES_DIR, e.name, 'features')))
              .map((e) => e.name)
              .sort()
          : [];
        sendJson(res, 200, {
          modules,
          configs: {
            web: fs.existsSync(path.join(ROOT_DIR, 'wdio.web.conf.ts')),
            android: fs.existsSync(path.join(ROOT_DIR, 'wdio.android.conf.ts')),
            ios: fs.existsSync(path.join(ROOT_DIR, 'wdio.ios.conf.ts'))
          }
        });
        return;
      }

      // POST /api/run/start
      if (pathname === '/api/run/start' && req.method === 'POST') {
        if (activeRun.running) {
          sendJson(res, 409, { error: 'Masih ada test yang sedang berjalan. Tunggu selesai atau klik Stop.' });
          return;
        }
        const body = JSON.parse(await readBody(req));
        const platform = (['web', 'android', 'ios'].includes(body.platform) ? body.platform : 'web') as TargetPlatform;
        const confFile =
          platform === 'web'
            ? 'wdio.web.conf.ts'
            : platform === 'ios'
              ? 'wdio.ios.conf.ts'
              : 'wdio.android.conf.ts';
        if (!fs.existsSync(path.join(ROOT_DIR, confFile))) {
          sendJson(res, 400, { error: `File konfigurasi "${confFile}" belum ada di root project.` });
          return;
        }

        const mod = body.module ? sanitizeSlug(String(body.module)) : '';
        const tagFilter = String(body.tagFilter || 'all');
        const headless = body.headless !== false;

        const tagParts = ['@automated', `@${platform}`, 'not @manual', 'not @blocked'];
        if (mod) tagParts.unshift(`@feature-${mod}`);
        if (tagFilter === 'smoke') tagParts.unshift('@smoke');
        else if (tagFilter === 'regression') tagParts.unshift('@regression');
        else if (tagFilter === 'security') tagParts.unshift('@security');
        else if (tagFilter === 'api') tagParts.unshift('@api');

        const tagExpr = tagParts.join(' and ');
        const wdioArgs = ['wdio', 'run', confFile, `--cucumberOpts.tags=${tagExpr}`];

        activeRun.running = true;
        activeRun.command = `npx ${wdioArgs.join(' ')}`;
        activeRun.startedAt = new Date().toISOString();
        activeRun.finishedAt = undefined;
        activeRun.exitCode = undefined;
        activeRun.logs = '';

        const appendText = (txt: string) => {
          activeRun.logs += txt;
          if (activeRun.logs.length > 140000) {
            activeRun.logs = activeRun.logs.slice(-110000);
          }
        };

        // Run Pre-Flight check & auto-install asynchronously before spawning WDIO
        (async () => {
          try {
            await ensurePlatformPrerequisites(ROOT_DIR, platform, appendText);
            appendText(`$ ${activeRun.command}\n\n`);
            const child = spawn('npx', wdioArgs, {
              cwd: ROOT_DIR,
              env: { ...process.env, HEADLESS: headless ? 'true' : 'false' },
              stdio: ['ignore', 'pipe', 'pipe']
            });
            activeRun.proc = child;
            child.stdout.on('data', (chunk: Buffer) => appendText(chunk.toString('utf-8')));
            child.stderr.on('data', (chunk: Buffer) => appendText(chunk.toString('utf-8')));
            child.on('close', (code) => {
              activeRun.running = false;
              activeRun.exitCode = code;
              activeRun.finishedAt = new Date().toISOString();
              activeRun.proc = null;
            });
            child.on('error', (err) => {
              appendText(`\n[ERROR] ${err.message}\n`);
              activeRun.running = false;
              activeRun.exitCode = 1;
              activeRun.finishedAt = new Date().toISOString();
              activeRun.proc = null;
            });
          } catch (err: any) {
            appendText(`\n[Pre-Flight ERROR] ${err?.message || err}\n`);
            activeRun.running = false;
            activeRun.exitCode = 1;
            activeRun.finishedAt = new Date().toISOString();
            activeRun.proc = null;
          }
        })();

        sendJson(res, 200, { started: true, command: activeRun.command });
        return;
      }

      // GET /api/run/status
      if (pathname === '/api/run/status' && req.method === 'GET') {
        sendJson(res, 200, {
          running: activeRun.running,
          command: activeRun.command,
          startedAt: activeRun.startedAt,
          finishedAt: activeRun.finishedAt,
          exitCode: activeRun.exitCode,
          logs: activeRun.logs
        });
        return;
      }

      // POST /api/run/stop
      if (pathname === '/api/run/stop' && req.method === 'POST') {
        if (activeRun.proc) {
          activeRun.proc.kill('SIGINT');
          activeRun.logs += '\n[Studio] Mengirim SIGINT untuk menghentikan test...\n';
        }
        sendJson(res, 200, { stopped: true });
        return;
      }

      // GET /api/allure/summary
      if (pathname === '/api/allure/summary' && req.method === 'GET') {
        const counts = { passed: 0, failed: 0, broken: 0, skipped: 0, total: 0 };
        const items: Array<{
          name: string;
          status: string;
          feature: string;
          durationMs: number;
          failedStep: string;
          errorMessage: string;
          screenshot: string;
        }> = [];

        if (fs.existsSync(ALLURE_RESULTS_DIR)) {
          for (const file of fs.readdirSync(ALLURE_RESULTS_DIR)) {
            if (!file.endsWith('-result.json')) continue;
            try {
              const r = JSON.parse(fs.readFileSync(path.join(ALLURE_RESULTS_DIR, file), 'utf-8'));
              const st = String(r.status || 'skipped').toLowerCase();
              counts.total += 1;
              if (st === 'passed') counts.passed += 1;
              else if (st === 'failed') counts.failed += 1;
              else if (st === 'broken') counts.broken += 1;
              else counts.skipped += 1;

              const failedStep = (r.steps || []).find((s: any) => s.status === 'failed' || s.status === 'broken');
              const featLabel = (r.labels || []).find((l: any) => l.name === 'feature')?.value || '';
              const shot = failedStep?.attachments?.find((a: any) => a.type === 'image/png')?.source || '';
              items.push({
                name: r.name || '(unnamed)',
                status: st,
                feature: featLabel,
                durationMs: typeof r.stop === 'number' && typeof r.start === 'number' ? r.stop - r.start : 0,
                failedStep: failedStep?.name || '',
                errorMessage: (r.statusDetails?.trace || r.statusDetails?.message || '').split('\n').slice(0, 6).join('\n'),
                screenshot: shot
              });
            } catch {
              // Skip malformed result JSON
            }
          }
        }

        // Show failed/broken first
        const rank: Record<string, number> = { failed: 0, broken: 1, skipped: 2, passed: 3 };
        items.sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9));
        sendJson(res, 200, { counts, items });
        return;
      }

      // POST /api/allure/triage (AI / Heuristic failure classification)
      if (pathname === '/api/allure/triage' && req.method === 'POST') {
        const report = await triageAllureFailures(ROOT_DIR, getActiveAiConfig());
        sendJson(res, 200, report);
        return;
      }

      // GET /api/metrics (Approval rate, reject reason breakdown, generation history)
      if (pathname === '/api/metrics' && req.method === 'GET') {
        const summaries = listDrafts();
        let total = 0;
        let approved = 0;
        let rejected = 0;
        let pending = 0;
        let stale = 0;
        const rejectReasons: Record<string, number> = {};
        const recentRuns: Array<GenerationRunMeta & { feature: string }> = [];

        for (const s of summaries) {
          const d = loadDraft(s.feature);
          if (!d) continue;
          for (const sc of d.scenarios) {
            total += 1;
            if (sc.status === 'APPROVED') approved += 1;
            else if (sc.status === 'REJECTED') {
              rejected += 1;
              const cat = sc.rejectCategory || 'other';
              rejectReasons[cat] = (rejectReasons[cat] || 0) + 1;
            } else if (sc.status === 'STALE') stale += 1;
            else pending += 1;
          }
          for (const g of d.generationHistory || []) {
            recentRuns.push({ ...g, feature: d.feature });
          }
        }
        recentRuns.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        const reviewed = approved + rejected;
        const approvalRate = reviewed > 0 ? Math.round((approved / reviewed) * 100) : 0;

        sendJson(res, 200, {
          total,
          approved,
          rejected,
          pending,
          stale,
          approvalRate,
          rejectReasons,
          recentRuns: recentRuns.slice(0, 10)
        });
        return;
      }

      // POST /api/allure/open (Generate & open full interactive Allure HTML report in browser)
      if (pathname === '/api/allure/open' && req.method === 'POST') {
        if (!fs.existsSync(ALLURE_RESULTS_DIR)) {
          sendJson(res, 400, { error: 'Folder reports/allure-results belum ada. Jalankan test terlebih dahulu.' });
          return;
        }
        execSync('npx allure generate ./reports/allure-results --clean -o ./reports/allure-report', {
          cwd: ROOT_DIR,
          stdio: 'ignore'
        });
        const opener = spawn('npx', ['allure', 'open', './reports/allure-report'], {
          cwd: ROOT_DIR,
          detached: true,
          stdio: 'ignore'
        });
        opener.unref();
        sendJson(res, 200, { opened: true });
        return;
      }

      // GET /api/allure/attachment/:filename
      if (pathname.startsWith('/api/allure/attachment/') && req.method === 'GET') {
        const filename = path.basename(pathname);
        const filePath = path.join(ALLURE_RESULTS_DIR, filename);
        if (fs.existsSync(filePath) && filename.endsWith('.png')) {
          res.writeHead(200, { 'Content-Type': 'image/png' });
          res.end(fs.readFileSync(filePath));
          return;
        }
        sendJson(res, 404, { error: 'Screenshot not found' });
        return;
      }

      // POST /api/docs/export
      if (pathname === '/api/docs/export' && req.method === 'POST') {
        const output = execSync('npx ts-node scripts/generate-docs.ts --include-generated', {
          cwd: ROOT_DIR,
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'pipe']
        });
        sendJson(res, 200, {
          success: true,
          output,
          files: ['docs/test-case-specification.md', 'docs/test-cases.csv', 'docs/test-cases.xlsx']
        });
        return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err: any) {
      sendJson(res, 500, { error: err?.message || 'Internal Server Error' });
    }
  });
}

function startServerWithFallback(preferredPort: number, maxRetries = 10): void {
  const server = createStudioServer();
  let currentPort = preferredPort;
  let attempts = 0;

  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE' && attempts < maxRetries) {
      attempts += 1;
      const nextPort = currentPort + 1;
      console.warn(`⚠️  Port ${currentPort} sedang dipakai. Mencoba port ${nextPort}...`);
      currentPort = nextPort;
      server.listen(currentPort);
      return;
    }
    console.error(`❌ Gagal menjalankan Qualisera QA Studio pada port ${currentPort}:`, err.message);
    process.exit(1);
  });

  server.on('listening', () => {
    console.log(`\n=============================================================`);
    console.log(`🚀 Qualisera QA Studio (HITL Local Web UI) is RUNNING!`);
    console.log(`🔗 Open in browser: http://localhost:${currentPort}`);
    console.log(`⚙️  Ganti port kapan saja: STUDIO_PORT=4000 npm run studio`);
    console.log(`    atau: npm run studio -- --port 4000`);
    console.log(`=============================================================\n`);
  });

  server.listen(currentPort);
}

if (require.main === module) {
  startServerWithFallback(resolveRequestedPort());
}
