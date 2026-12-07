import { execFileSync, spawn } from 'child_process';
import { AiProviderConfig, DraftScenario, LocalCliTool, OpenQuestion, StudioDraft, TargetPlatform } from './types';
import { generateWithRetry } from './validator';
import { loadTestGeneratorSkillRules } from './skill-loader';

export const PROMPT_VERSION = 'v2.1-skill';

export interface GenerateInput {
  feature: string;
  reqKey: string;
  platform: TargetPlatform;
  targetUrl?: string;
  inDevelopment: boolean;
  requirementText: string;
}

export interface GeneratedDraftPayload {
  scenarios: DraftScenario[];
  openQuestions: OpenQuestion[];
}

export const DEFAULT_MODELS: Record<string, string> = {
  gemini: 'gemini-3.5-flash-lite',
  anthropic: 'claude-sonnet-4-20250514',
  openai: 'gpt-4o-mini',
  cli: 'agy',
  manual: 'chat-bridge'
};

export function detectInstalledClis(): Record<LocalCliTool, boolean> {
  const checkCmd = process.platform === 'win32' ? 'where' : 'which';
  const tools: LocalCliTool[] = ['agy', 'claude', 'codex', 'gemini'];
  const result: Record<LocalCliTool, boolean> = { agy: false, claude: false, codex: false, gemini: false };
  for (const tool of tools) {
    try {
      execFileSync(checkCmd, [tool], { stdio: 'ignore' });
      result[tool] = true;
    } catch {
      result[tool] = false;
    }
  }
  return result;
}

function runLocalCli(tool: LocalCliTool, prompt: string, model?: string, timeoutMs = 180000): Promise<string> {
  return new Promise((resolve, reject) => {
    const cleanModel = model && !['agy', 'claude', 'codex', 'gemini', 'chat-bridge'].includes(model) ? model.trim() : '';
    const modelArgs = cleanModel ? ['--model', cleanModel] : [];
    const args =
      tool === 'agy'
        ? [...modelArgs, '-p', prompt, '--disable-slash-commands']
        : tool === 'claude'
          ? [...modelArgs, '-p', prompt]
          : tool === 'codex'
            ? ['exec', ...modelArgs, prompt]
            : [...modelArgs, '-p', prompt];

    const child = spawn(tool, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Local CLI "${tool}" timeout setelah ${Math.round(timeoutMs / 1000)} detik.`));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf-8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Gagal menjalankan CLI "${tool}": ${err.message}. Pastikan CLI sudah terinstall dan login.`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`CLI "${tool}" berhenti dengan kode ${code}: ${(stderr || stdout).trim().slice(0, 300)}`));
        return;
      }
      resolve(stdout);
    });
  });
}

export async function listProviderModels(
  config: AiProviderConfig
): Promise<Array<{ id: string; label: string }>> {
  if (config.provider === 'manual') return [];

  if (config.provider === 'cli') {
    const tool = config.cliTool || 'agy';
    if (tool === 'agy') {
      try {
        const out = execFileSync('agy', ['models'], { encoding: 'utf-8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] });
        const models: Array<{ id: string; label: string }> = [];
        for (const rawLine of out.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || line.startsWith('Available') || line.startsWith('---') || line.startsWith('===') || /^[IEFW]\d{4}\s/.test(line)) continue;
          // Parse lines like "  gemini-4-neon   Gemini 4 Neon" or "* model-id (label)"
          const cleaned = line.replace(/^[\*\-\•]\s*/, '');
          const parts = cleaned.split(/\s{2,}|\t|\s+—\s+|\s+-\s+/);
          const id = (parts[0] || '').trim().split(/\s+/)[0];
          if (id && /^[a-zA-Z0-9._:/-]+$/.test(id) && id.length >= 2) {
            const label = parts.length > 1 ? `${id} — ${parts.slice(1).join(' ').trim()}` : cleaned;
            if (!models.some((m) => m.id === id)) {
              models.push({ id, label });
            }
          }
        }
        return models;
      } catch {
        return [
          { id: 'flash', label: 'flash — Fast / Lightweight' },
          { id: 'pro', label: 'pro — High Reasoning' }
        ];
      }
    }
    if (tool === 'claude') {
      return [
        { id: 'sonnet', label: 'sonnet — Claude Sonnet (Recommended)' },
        { id: 'opus', label: 'opus — Claude Opus (Complex PRD)' },
        { id: 'haiku', label: 'haiku — Claude Haiku (Fast)' }
      ];
    }
    if (tool === 'codex') {
      return [
        { id: 'o4-mini', label: 'o4-mini — Fast Reasoning' },
        { id: 'gpt-5', label: 'gpt-5 — Flagship' }
      ];
    }
    return [
      { id: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite — Fast' },
      { id: 'gemini-3.5-pro', label: 'gemini-3.5-pro — Pro' }
    ];
  }

  if (config.provider === 'gemini') {
    if (!config.apiKey) throw new Error('Isi GEMINI_API_KEY terlebih dahulu untuk mengambil daftar model.');
    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(config.apiKey)}`;
    const res = await fetch(url);
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Gemini Models API error (${res.status}): ${data?.error?.message || res.statusText}`);
    }
    const items: Array<{ id: string; label: string }> = (data.models || [])
      .filter((m: any) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m: any) => {
        const id = String(m.name || '').replace(/^models\//, '');
        const display = m.displayName ? `${id} — ${m.displayName}` : id;
        return { id, label: display };
      })
      .filter((m: any) => m.id.includes('gemini'));
    return items;
  }

  if (config.provider === 'anthropic') {
    if (!config.apiKey) throw new Error('Isi ANTHROPIC_API_KEY terlebih dahulu untuk mengambil daftar model.');
    const res = await fetch('https://api.anthropic.com/v1/models', {
      headers: {
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01'
      }
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Anthropic Models API error (${res.status}): ${data?.error?.message || res.statusText}`);
    }
    return (data.data || []).map((m: any) => ({
      id: String(m.id),
      label: m.display_name ? `${m.id} — ${m.display_name}` : String(m.id)
    }));
  }

  if (config.provider === 'openai') {
    const baseUrl = (config.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    const headers: Record<string, string> = {};
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
    const res = await fetch(`${baseUrl}/models`, { headers });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`OpenAI-Compatible Models API error (${res.status}): ${data?.error?.message || res.statusText}`);
    }
    return (data.data || [])
      .map((m: any) => ({ id: String(m.id), label: String(m.id) }))
      .sort((a: any, b: any) => a.id.localeCompare(b.id));
  }

  return [];
}

export function buildGenerationPrompt(input: GenerateInput): string {
  const targetDesc = input.inDevelopment
    ? `App is still IN DEVELOPMENT (no live build/APK yet). Use semantic UI contract IDs (kebab-case like "${input.feature}-email-input", "${input.feature}-submit-btn") for every UI element needed.`
    : input.targetUrl
      ? `Target live/staging URL: ${input.targetUrl}`
      : `Target platform: ${input.platform}`;

  const skillRules = loadTestGeneratorSkillRules();

  return [
    `You are a Principal QA Engineer following the Qualisera Test Generator (ISTQB / ISO 29119) standard.`,
    `Follow the authoritative SKILL.md rules below to maximize test coverage, precision, and requirement traceability, then output ONLY a valid JSON object (no markdown commentary outside JSON).`,
    ``,
    `CONTEXT:`,
    `- Feature slug: ${input.feature}`,
    `- Requirement Key: ${input.reqKey}`,
    `- Platform: ${input.platform}`,
    `- Build Status: ${targetDesc}`,
    ``,
    `REQUIREMENT / ACCEPTANCE CRITERIA:`,
    `"""`,
    input.requirementText.trim(),
    `"""`,
    ...(skillRules
      ? [
          ``,
          `AUTHORITATIVE QUALISERA SKILL RULES (synced from .agents/skills/qualisera-test-generator/SKILL.md):`,
          `"""`,
          skillRules,
          `"""`
        ]
      : []),
    ``,
    `STUDIO OUTPUT RULES (MUST OVERRIDE ANY MARKDOWN/FILE OUTPUT INSTRUCTIONS ABOVE):`,
    `1. Do NOT ask to pause or write markdown/files. Return ONLY the single valid JSON object matching the schema below.`,
    `2. Enumerate thorough Positive, Negative, and Edge/BVA/Security scenarios per AC following Phase 3 & Phase 4 above (do not artificially cap coverage; cover every AC thoroughly while keeping @derived <= 5).`,
    `3. Every "then" assertion MUST be concrete, deterministic, and measurable (never vague phrases like "handled safely" or "as expected").`,
    `4. Write scenario titles and Given/When/Then steps in the same language as the requirement text.`,
    `5. Map each scenario to an explicit or user-confirmed AC ID ("AC-01", "AC-02", ...) from the requirement. NEVER fabricate "AC-01"/"AC-02" if the requirement has no explicit/confirmed ACs (use "SCREENSHOT-01" for unapproved screenshot/URL element-backed scenarios). Only use "derived" (max 5 derived scenarios total) for extra high-risk non-functional checks without a linked AC or UI element.`,
    `6. Flag any ambiguities, missing limits, or unconfirmed backend rules in "openQuestions" and link impacted scenarios via "clarificationIds".`,
    `7. For each UI scenario, include semantic kebab-case UI element contract IDs in "contracts" (e.g. "${input.feature}-submit-btn") so developers can add data-testid / accessibilityId early.`,
    `8. Confidence score rubric (0.0–1.0):`,
    `   - 0.85–1.00 (High): ONLY when the scenario and expected outcome are directly backed by an explicit or user-confirmed AC.`,
    `   - 0.60–0.84 (Medium): Backed by visible UI elements or standard convention with minor assumptions.`,
    `   - 0.00–0.54 (Low): Inferred behavior, unconfirmed business rules, or scenarios linked to blocking open questions (triggers review warning).`,
    ``,
    `REQUIRED JSON SCHEMA:`,
    `{`,
    `  "scenarios": [`,
    `    {`,
    `      "id": "${input.feature.toUpperCase()}-P01",`,
    `      "acRef": "AC-01",`,
    `      "bucket": "Positive",`,
    `      "technique": "EP",`,
    `      "channel": "UI",`,
    `      "priority": "p0",`,
    `      "disposition": "automated",`,
    `      "typeTag": "@positive",`,
    `      "title": "Exact concise business scenario title",`,
    `      "given": ["User is on the feature screen"],`,
    `      "when": ["User submits valid required fields"],`,
    `      "then": ["System displays concrete expected state or message"],`,
    `      "contracts": ["${input.feature}-primary-input", "${input.feature}-submit-btn"],`,
    `      "clarificationIds": ["OQ-01"],`,
    `      "confidence": 0.9,`,
    `      "notes": "Short QA rationale"`,
    `    }`,
    `  ],`,
    `  "openQuestions": [`,
    `    {`,
    `      "id": "OQ-01",`,
    `      "blocking": true,`,
    `      "question": "Clear question about ambiguous requirement or backend rule",`,
    `      "recommended": "Best technical default",`,
    `      "alternatives": "Other valid option(s)"`,
    `    }`,
    `  ]`,
    `}`,
    ``,
    `Allowed values:`,
    `- bucket: "Positive" | "Negative" | "Edge"`,
    `- channel: "UI" | "API"`,
    `- priority: "p0" | "p1" | "p2"`,
    `- disposition: "automated" | "manual"`,
    `- typeTag: "@positive" | "@negative" | "@edge" | "@bva" | "@functional" | "@security" | "@permission" | "@lifecycle" | "@network" | "@concurrency" | "@localization" | "@accessibility"`
  ].join('\n');
}

export function parseDraftJson(rawText: string): GeneratedDraftPayload {
  let cleaned = rawText.trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1) {
    throw new Error('Output AI tidak mengandung objek JSON yang valid.');
  }
  const parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));

  if (!Array.isArray(parsed.scenarios) || parsed.scenarios.length === 0) {
    throw new Error('JSON harus berisi array "scenarios" minimal 1 skenario.');
  }

  const allowedTypeTags = new Set([
    '@positive', '@negative', '@bva', '@functional', '@security',
    '@permission', '@lifecycle', '@network', '@concurrency', '@localization', '@accessibility'
  ]);

  const scenarios: DraftScenario[] = parsed.scenarios.map((s: any, idx: number) => {
    const bucket = ['Positive', 'Negative', 'Edge'].includes(s.bucket) ? s.bucket : 'Positive';
    const priority = ['p0', 'p1', 'p2'].includes(String(s.priority).toLowerCase())
      ? (String(s.priority).toLowerCase() as 'p0' | 'p1' | 'p2')
      : 'p1';
    const disposition = s.disposition === 'manual' ? 'manual' : 'automated';
    const rawTypeTag = typeof s.typeTag === 'string' && s.typeTag.startsWith('@') ? s.typeTag : `@${s.typeTag || 'functional'}`;
    const typeTag = allowedTypeTags.has(rawTypeTag) ? rawTypeTag : bucket === 'Negative' ? '@negative' : '@functional';
    const acRef = typeof s.acRef === 'string' && (/^AC-\d{2}$/.test(s.acRef) || s.acRef === 'derived')
      ? s.acRef
      : 'AC-01';

    return {
      id: String(s.id || `SC-${String(idx + 1).padStart(2, '0')}`),
      acRef,
      bucket,
      technique: String(s.technique || 'EP'),
      channel: s.channel === 'API' ? 'API' : 'UI',
      priority,
      disposition,
      typeTag,
      title: String(s.title || `Scenario ${idx + 1}`).trim(),
      given: Array.isArray(s.given) && s.given.length ? s.given.map(String) : ['User berada pada halaman fitur'],
      when: Array.isArray(s.when) && s.when.length ? s.when.map(String) : ['User menjalankan aksi utama'],
      then: Array.isArray(s.then) && s.then.length ? s.then.map(String) : ['Sistem menampilkan hasil sesuai kriteria'],
      contracts: Array.isArray(s.contracts) ? s.contracts.map((c: any) => String(c).trim()).filter(Boolean) : [],
      clarificationIds: Array.isArray(s.clarificationIds) ? s.clarificationIds.map(String) : [],
      confidence: typeof s.confidence === 'number' && s.confidence >= 0 && s.confidence <= 1 ? s.confidence : 0.85,
      status: 'PENDING',
      version: 1,
      notes: s.notes ? String(s.notes) : ''
    };
  });

  // Auto-assign AC-01, AC-02, ... if AI still marks >5 scenarios as "derived"
  // Prioritize keeping up to 5 high-value non-functional/edge/security scenarios as "derived"
  const derivedIndices = scenarios
    .map((s, i) => (s.acRef === 'derived' ? i : -1))
    .filter((i) => i !== -1);
  if (derivedIndices.length > 5) {
    const scoreDerived = (s: DraftScenario) =>
      (s.typeTag === '@security' ? 4 : 0) +
      (s.bucket === 'Edge' ? 2 : 0) +
      (s.priority === 'p0' ? 2 : s.priority === 'p1' ? 1 : 0);
    const sorted = [...derivedIndices].sort((a, b) => scoreDerived(scenarios[b]) - scoreDerived(scenarios[a]));
    const keepSet = new Set(sorted.slice(0, 5));
    let acCounter = 0;
    for (const idx of derivedIndices) {
      if (!keepSet.has(idx)) {
        const acNum = Math.floor(acCounter / 4) + 1;
        scenarios[idx].acRef = `AC-${String(acNum).padStart(2, '0')}`;
        acCounter++;
      }
    }
  }

  const openQuestions: OpenQuestion[] = Array.isArray(parsed.openQuestions)
    ? parsed.openQuestions.map((oq: any, idx: number) => ({
        id: String(oq.id || `OQ-${String(idx + 1).padStart(2, '0')}`),
        blocking: Boolean(oq.blocking),
        question: String(oq.question || ''),
        recommended: String(oq.recommended || ''),
        alternatives: oq.alternatives ? String(oq.alternatives) : '',
        answer: oq.answer ? String(oq.answer) : '',
        status: oq.answer ? 'answered' : 'open'
      }))
    : [];

  return { scenarios, openQuestions };
}

export function buildStaleRegenerationPrompt(draft: StudioDraft, staleScenarios: DraftScenario[]): string {
  const decisions = draft.openQuestions
    .filter((q) => q.answer && q.answer.trim())
    .map((q) => `- [${q.id}] ${q.question} => CONFIRMED DECISION: ${q.answer}`)
    .join('\n');

  const rejectFeedback = draft.scenarios
    .filter((s) => s.status === 'REJECTED')
    .map((s) => `- Rejected "${s.title}" [${s.rejectCategory || 'other'}]: ${s.rejectReason || 'No note'}`)
    .join('\n');

  const staleJson = JSON.stringify(
    staleScenarios.map((s) => ({
      id: s.id,
      acRef: s.acRef,
      title: s.title,
      given: s.given,
      when: s.when,
      then: s.then,
      clarificationIds: s.clarificationIds || []
    })),
    null,
    2
  );

  return [
    `You are a Principal QA Engineer updating STALE test scenarios after stakeholder clarifications.`,
    `Output ONLY a valid JSON object matching { "scenarios": [...], "openQuestions": [] }.`,
    ``,
    `FEATURE: ${draft.feature} (${draft.platform})`,
    `CONFIRMED DECISIONS (Decision Log):`,
    decisions || '- (none)',
    ``,
    `PREVIOUS REVIEWER REJECT FEEDBACK (avoid these mistakes):`,
    rejectFeedback || '- (none)',
    ``,
    `STALE SCENARIOS TO UPDATE (keep the exact same "id" for each scenario, update title/steps/contracts to reflect the confirmed decisions):`,
    staleJson
  ].join('\n');
}

export async function callAiRaw(config: AiProviderConfig, prompt: string): Promise<string> {
  if (config.provider === 'cli') {
    const tool = config.cliTool || 'agy';
    const installed = detectInstalledClis();
    if (!installed[tool]) {
      const installHints: Record<LocalCliTool, string> = {
        agy: 'Install Antigravity CLI dari https://antigravity.google',
        claude: 'npm install -g @anthropic-ai/claude-code && claude',
        codex: 'npm install -g @openai/codex && codex login',
        gemini: 'npm install -g @google/gemini-cli && gemini'
      };
      throw new Error(`CLI "${tool}" belum terpasang di laptop ini. Install & login dulu: ${installHints[tool]}`);
    }
    return runLocalCli(tool, prompt, config.model);
  }

  const model = config.model || DEFAULT_MODELS[config.provider];

  if (config.provider === 'gemini') {
    if (!config.apiKey) throw new Error('GEMINI_API_KEY belum diisi di Settings / .env.');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json'
        }
      })
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Gemini API error (${res.status}): ${data?.error?.message || res.statusText}`);
    }
    return data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }

  if (config.provider === 'anthropic') {
    if (!config.apiKey) throw new Error('ANTHROPIC_API_KEY belum diisi di Settings / .env.');
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        temperature: 0.2,
        messages: [{ role: 'user', content: prompt }]
      })
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Anthropic API error (${res.status}): ${data?.error?.message || res.statusText}`);
    }
    return data?.content?.[0]?.text || '';
  }

  if (config.provider === 'openai') {
    const baseUrl = (config.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.apiKey) {
      headers.Authorization = `Bearer ${config.apiKey}`;
    }
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: 'You are a Principal QA Engineer. Always reply with strict valid JSON only.' },
          { role: 'user', content: prompt }
        ]
      })
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`OpenAI-compatible API error (${res.status}): ${data?.error?.message || res.statusText}`);
    }
    return data?.choices?.[0]?.message?.content || '';
  }

  throw new Error(`Provider tidak dikenal: ${config.provider}`);
}

export async function generateWithProvider(
  config: AiProviderConfig,
  prompt: string
): Promise<
  | {
      mode: 'api';
      payload: GeneratedDraftPayload;
      meta: { attempts: number; acceptedCount: number; failedCount: number; promptVersion: string };
    }
  | { mode: 'manual'; prompt: string }
> {
  if (config.provider === 'manual') {
    return { mode: 'manual', prompt };
  }

  const res = await generateWithRetry(
    (p) => callAiRaw(config, p),
    parseDraftJson,
    prompt,
    2
  );

  return {
    mode: 'api',
    payload: {
      scenarios: res.accepted,
      openQuestions: res.openQuestions
    },
    meta: {
      attempts: res.attempts,
      acceptedCount: res.accepted.length,
      failedCount: res.failed.length,
      promptVersion: PROMPT_VERSION
    }
  };
}

export async function extractFlowsFromScreenshot(
  imagePath: string,
  config: AiProviderConfig
): Promise<{ text: string; visionExtracted: boolean }> {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const ext = path.extname(imagePath).toLowerCase();
  const mime =
    ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  const base64 = fs.readFileSync(imagePath).toString('base64');

  const visionPrompt = [
    'Analyze this UI screenshot carefully for QA test planning.',
    'STRICT GROUNDING RULE: Focus ONLY on the exact screen, components, labels, buttons, inputs, tabs, filters, prices, and interactive flows actually visible in this screenshot.',
    'Do NOT invent login/registration/auth flows unless a login/auth form is actually visible in the screenshot.',
    'Do NOT label items as confirmed AC-01/AC-02. Output Candidate ACs (CAND-01, CAND-02, ...) that a human reviewer must Approve, Edit, or Reject first.',
    'Return a fenced JSON block with this exact schema:',
    '```json',
    '{',
    '  "candidates": [',
    '    {',
    '      "id": "CAND-01",',
    '      "expectedBehavior": "Concrete, testable expected behavior",',
    '      "evidence": "Exact visible element, label, button, or UI state on screen",',
    '      "basis": "visible" | "inferred"',
    '    }',
    '  ]',
    '}',
    '```',
    'Use basis="visible" ONLY for directly observable UI elements/labels/states. Use basis="inferred" for deduced business rules, validations, or backend behaviors not explicitly shown on screen.'
  ].join('\n');

  if (config.provider === 'gemini' && config.apiKey) {
    const model = config.model || 'gemini-2.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${config.apiKey}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: visionPrompt },
              { inline_data: { mime_type: mime, data: base64 } }
            ]
          }
        ]
      })
    });
    const data: any = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (text) return { text: text.trim(), visionExtracted: true };
  }

  if (config.provider === 'anthropic' && config.apiKey) {
    const model = config.model || 'claude-sonnet-4-20250514';
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model,
        max_tokens: 2048,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: mime, data: base64 } },
              { type: 'text', text: visionPrompt }
            ]
          }
        ]
      })
    });
    const data: any = await res.json();
    const text = data?.content?.[0]?.text;
    if (text) return { text: text.trim(), visionExtracted: true };
  }

  if (config.provider === 'openai' && config.apiKey) {
    const baseUrl = (config.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    const model = config.model || 'gpt-4o-mini';
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: visionPrompt },
              { type: 'image_url', image_url: { url: `data:${mime};base64,${base64}` } }
            ]
          }
        ]
      })
    });
    const data: any = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (text) return { text: text.trim(), visionExtracted: true };
  }

  return {
    visionExtracted: false,
    text: [
      `[Screenshot tersimpan di: ${path.basename(imagePath)}]`,
      `Mode saat ini (${config.provider}) tidak memakai Vision API key.`,
      `Silakan lampirkan/upload screenshot ini langsung saat paste prompt ke Claude / ChatGPT / Gemini web,`,
      `atau tambahkan ringkasan flow yang terlihat di screenshot di bawah ini:`,
      ``,
      `AC-01: ...`,
      `AC-02: ...`
    ].join('\n')
  };
}
