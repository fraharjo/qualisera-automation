import { CandidateAC, CandidateBasis, CandidateStatus, InputSourceType, StudioDraft } from './types';

export interface GateCheckResult {
  allowed: boolean;
  reason?: string;
  pendingIds?: string[];
  approvedCount?: number;
}

export interface CandidateUpdatePatch {
  status?: CandidateStatus;
  expectedBehavior?: string;
  evidence?: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function normalizeBasis(raw: unknown): CandidateBasis {
  const s = String(raw || '').trim().toLowerCase();
  return s === 'inferred' ? 'inferred' : 'visible';
}

/**
 * Sort candidates so "inferred" items always appear at the top for higher-scrutiny review,
 * followed by "visible" items, preserving ID order within each group.
 */
export function sortCandidatesForReview(candidates: CandidateAC[]): CandidateAC[] {
  return [...candidates].sort((a, b) => {
    if (a.basis !== b.basis) {
      return a.basis === 'inferred' ? -1 : 1;
    }
    return a.id.localeCompare(b.id, undefined, { numeric: true });
  });
}

/**
 * Assign or maintain sequential AC-nn IDs for APPROVED candidates and clear them for non-approved ones.
 */
export function recalculateApprovedAcIds(candidates: CandidateAC[]): CandidateAC[] {
  let nextNum = 1;
  const usedNums = new Set<number>();

  for (const c of candidates) {
    if (c.status === 'APPROVED' && c.approvedAcId) {
      const m = c.approvedAcId.match(/^AC-(\d+)$/i);
      if (m) usedNums.add(Number(m[1]));
    }
  }

  return candidates.map((c) => {
    if (c.status === 'APPROVED') {
      let acId = c.approvedAcId;
      if (!acId) {
        while (usedNums.has(nextNum)) nextNum++;
        acId = `AC-${pad2(nextNum)}`;
        usedNums.add(nextNum);
      }
      return {
        ...c,
        approvedAcId: acId,
        sourceNote: `user-confirmed from ${c.id}`
      };
    }
    return {
      ...c,
      approvedAcId: undefined,
      sourceNote: undefined
    };
  });
}

/**
 * Parse Candidate ACs from either JSON output or structured markdown output of screenshot extraction.
 */
export function parseCandidatesFromText(rawText: string): CandidateAC[] {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return [];

  // 1. Try JSON block first
  const jsonMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const jsonCandidate = jsonMatch ? jsonMatch[1].trim() : trimmed.startsWith('{') || trimmed.startsWith('[') ? trimmed : '';
  if (jsonCandidate) {
    try {
      const parsed = JSON.parse(jsonCandidate);
      const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.candidates) ? parsed.candidates : [];
      if (arr.length > 0) {
        return sortCandidatesForReview(
          arr.map((item: any, idx: number) => ({
            id: /^CAND-\d+$/i.test(String(item.id || '')) ? String(item.id).toUpperCase() : `CAND-${pad2(idx + 1)}`,
            expectedBehavior: String(item.expectedBehavior || item.behavior || item.description || '').trim(),
            evidence: String(item.evidence || item.element || 'Observed on screen').trim(),
            basis: normalizeBasis(item.basis),
            status: 'PENDING' as CandidateStatus,
            updatedAt: new Date().toISOString()
          })).filter((c: CandidateAC) => c.expectedBehavior.length > 0)
        );
      }
    } catch {
      // fall through to markdown parsing
    }
  }

  // 2. Parse markdown lines containing CAND-nn or AC-nn or numbered/bullet items
  const lines = trimmed.split(/\r?\n/);
  const result: CandidateAC[] = [];
  let seq = 1;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Format: - CAND-01 [visible] (evidence: ...): expected behavior
    // Or: | CAND-01 | expected behavior | evidence | visible |
    if (line.startsWith('|') && /CAND-\d+/i.test(line)) {
      const cols = line.split('|').map((s) => s.trim()).filter(Boolean);
      if (cols.length >= 2 && /^CAND-\d+$/i.test(cols[0])) {
        result.push({
          id: cols[0].toUpperCase(),
          expectedBehavior: cols[1],
          evidence: cols[2] || 'Observed on screen',
          basis: normalizeBasis(cols[3]),
          status: 'PENDING',
          updatedAt: new Date().toISOString()
        });
        seq++;
        continue;
      }
    }

    const candMatch = line.match(/^(?:[-*]\s*|\d+\.\s*)?(?:\*\*)?(CAND-\d+|AC-\d+)(?:\*\*)?\s*(?:\[(visible|inferred)\])?\s*[:\-–]\s*(.+)$/i);
    if (candMatch) {
      const rawId = candMatch[1].toUpperCase();
      const id = rawId.startsWith('CAND-') ? rawId : `CAND-${pad2(seq)}`;
      const explicitBasis = candMatch[2];
      let body = candMatch[3].trim();
      let evidence = 'Observed on screen';
      let basis: CandidateBasis = explicitBasis ? normalizeBasis(explicitBasis) : 'visible';

      const evMatch = body.match(/\(evidence:\s*([^)]+)\)/i);
      if (evMatch) {
        evidence = evMatch[1].trim();
        body = body.replace(evMatch[0], '').trim();
      }
      const basisInline = body.match(/\[(visible|inferred)\]/i);
      if (basisInline) {
        basis = normalizeBasis(basisInline[1]);
        body = body.replace(basisInline[0], '').trim();
      } else if (!explicitBasis && /\b(inferred|assumed|implied|backend|server|session|token)\b/i.test(body)) {
        basis = 'inferred';
      }

      result.push({
        id,
        expectedBehavior: body,
        evidence,
        basis,
        status: 'PENDING',
        updatedAt: new Date().toISOString()
      });
      seq++;
    }
  }

  // Fallback: if no explicit CAND/AC lines found, create one inferred candidate summarizing the extracted text
  if (result.length === 0) {
    const firstNonHeader = lines.find((l) => l.trim().length > 10 && !l.trim().startsWith('#'))?.trim() || trimmed.slice(0, 200);
    result.push({
      id: 'CAND-01',
      expectedBehavior: firstNonHeader,
      evidence: 'Extracted screenshot/URL content',
      basis: 'inferred',
      status: 'PENDING',
      updatedAt: new Date().toISOString()
    });
  }

  return sortCandidatesForReview(result);
}

/**
 * Deterministically build Candidate ACs from a Live Web Recon scan result.
 */
export function extractCandidatesFromRecon(recon: {
  title: string;
  url: string;
  inputs: Array<{ name?: string; type?: string; label?: string; placeholder?: string; required?: boolean; maxLength?: number }>;
  buttons: Array<{ text?: string; type?: string; selector?: string }>;
  apiEndpoints: Array<{ method?: string; url?: string; status?: number }>;
  anomalies: string[];
}): CandidateAC[] {
  const candidates: CandidateAC[] = [];
  let seq = 1;
  const now = new Date().toISOString();

  for (const inp of recon.inputs.slice(0, 12)) {
    const label = inp.label || inp.placeholder || inp.name || inp.type || 'input field';
    const constraint = inp.required ? ' (required)' : '';
    const maxLen = inp.maxLength ? ` with maxLength ${inp.maxLength}` : '';
    candidates.push({
      id: `CAND-${pad2(seq++)}`,
      expectedBehavior: `User can enter valid input in "${label}"${constraint}${maxLen} and invalid input is validated.`,
      evidence: `DOM input: ${label} (type=${inp.type || 'text'}) on ${recon.url}`,
      basis: 'visible',
      status: 'PENDING',
      updatedAt: now
    });
  }

  for (const btn of recon.buttons.slice(0, 10)) {
    const text = (btn.text || '').trim();
    if (!text) continue;
    candidates.push({
      id: `CAND-${pad2(seq++)}`,
      expectedBehavior: `Clicking "${text}" triggers its intended action and displays deterministic feedback.`,
      evidence: `DOM button: "${text}" (${btn.selector || 'button'}) on ${recon.url}`,
      basis: 'visible',
      status: 'PENDING',
      updatedAt: now
    });
  }

  for (const api of recon.apiEndpoints.slice(0, 6)) {
    candidates.push({
      id: `CAND-${pad2(seq++)}`,
      expectedBehavior: `Backend endpoint ${api.method || 'GET'} ${api.url || ''} handles valid and error responses gracefully.`,
      evidence: `Observed network call: ${api.method || 'GET'} ${api.url || ''} (status ${api.status ?? 'unknown'})`,
      basis: 'inferred',
      status: 'PENDING',
      updatedAt: now
    });
  }

  for (const anomaly of recon.anomalies.slice(0, 5)) {
    candidates.push({
      id: `CAND-${pad2(seq++)}`,
      expectedBehavior: `Resolve or verify behavior for detected anomaly: ${anomaly}`,
      evidence: `Live Web Recon anomaly on ${recon.url}`,
      basis: 'inferred',
      status: 'PENDING',
      updatedAt: now
    });
  }

  if (candidates.length === 0) {
    candidates.push({
      id: 'CAND-01',
      expectedBehavior: `Page "${recon.title || recon.url}" loads without errors and renders its primary content.`,
      evidence: `URL: ${recon.url}`,
      basis: 'visible',
      status: 'PENDING',
      updatedAt: now
    });
  }

  return sortCandidatesForReview(candidates);
}

/**
 * Approve all PENDING candidates whose basis is "visible".
 * NEVER approves "inferred" candidates — those must be reviewed individually.
 */
export function approveAllVisibleCandidates(candidates: CandidateAC[]): CandidateAC[] {
  const now = new Date().toISOString();
  const updated = candidates.map((c) => {
    if (c.basis === 'visible' && c.status === 'PENDING') {
      return { ...c, status: 'APPROVED' as CandidateStatus, updatedAt: now };
    }
    return c;
  });
  return sortCandidatesForReview(recalculateApprovedAcIds(updated));
}

/**
 * Update a single candidate decision/text and mark related generated scenarios as STALE
 * if the candidate changed after scenarios were already generated.
 */
export function updateCandidateDecision(
  draft: StudioDraft,
  candId: string,
  patch: CandidateUpdatePatch
): { draft: StudioDraft; staledScenarioIds: string[] } {
  const candidates = draft.candidates || [];
  const target = candidates.find((c) => c.id === candId);
  if (!target) {
    return { draft, staledScenarioIds: [] };
  }

  const prevAcId = target.approvedAcId;
  const behaviorChanged =
    typeof patch.expectedBehavior === 'string' &&
    patch.expectedBehavior.trim() !== target.expectedBehavior.trim();
  const statusChanged = patch.status !== undefined && patch.status !== target.status;

  const updatedCandidates = recalculateApprovedAcIds(
    candidates.map((c) => {
      if (c.id !== candId) return c;
      return {
        ...c,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(typeof patch.expectedBehavior === 'string'
          ? { expectedBehavior: patch.expectedBehavior.trim() }
          : {}),
        ...(typeof patch.evidence === 'string' ? { evidence: patch.evidence.trim() } : {}),
        updatedAt: new Date().toISOString()
      };
    })
  );

  const afterTarget = updatedCandidates.find((c) => c.id === candId);
  const staledScenarioIds: string[] = [];

  let updatedScenarios = draft.scenarios;
  if ((behaviorChanged || statusChanged) && draft.scenarios.length > 0) {
    const matchRefs = new Set<string>(
      [candId, prevAcId, afterTarget?.approvedAcId]
        .filter((v): v is string => Boolean(v))
        .map((v) => v.toUpperCase())
    );

    updatedScenarios = draft.scenarios.map((sc) => {
      const ref = String(sc.acRef || '').replace(/^@/, '').toUpperCase();
      if (matchRefs.has(ref) && sc.status !== 'STALE') {
        staledScenarioIds.push(sc.id);
        return {
          ...sc,
          status: 'STALE' as const,
          notes: `${sc.notes ? sc.notes + ' | ' : ''}Marked STALE: candidate ${candId} was updated after scenario generation.`
        };
      }
      return sc;
    });
  }

  return {
    draft: {
      ...draft,
      candidates: sortCandidatesForReview(updatedCandidates),
      scenarios: updatedScenarios,
      updatedAt: new Date().toISOString()
    },
    staledScenarioIds
  };
}

/**
 * Backend gate check before generating scenarios.
 * For AC-based inputs (inputSourceType === 'ac' or undefined with no candidates), always allowed.
 * For screenshot/URL inputs in interactive mode, all candidates must be reviewed (0 PENDING)
 * and at least 1 must be APPROVED.
 */
export function validateCandidateGate(
  draft: StudioDraft | null,
  options?: {
    inputSourceType?: InputSourceType;
    candidates?: CandidateAC[];
    mode?: 'interactive' | 'batch';
  }
): GateCheckResult {
  if (options?.mode === 'batch') {
    return { allowed: true };
  }

  const sourceType = options?.inputSourceType || draft?.inputSourceType || 'ac';
  const candidates = options?.candidates ?? draft?.candidates ?? [];
  const requiresGate = sourceType === 'screenshot' || sourceType === 'url' || candidates.length > 0;

  if (!requiresGate) {
    return { allowed: true };
  }

  if (candidates.length === 0) {
    return {
      allowed: false,
      reason: 'Input screenshot/URL memerlukan ekstraksi dan review kandidat AC (CAND-nn) sebelum generate skenario.',
      pendingIds: [],
      approvedCount: 0
    };
  }

  const pending = candidates.filter((c) => c.status === 'PENDING');
  if (pending.length > 0) {
    return {
      allowed: false,
      reason: `Masih ada ${pending.length} kandidat AC yang belum direview (${pending.map((c) => c.id).join(', ')}). Approve, Edit, atau Reject semua kandidat terlebih dahulu.`,
      pendingIds: pending.map((c) => c.id),
      approvedCount: candidates.filter((c) => c.status === 'APPROVED').length
    };
  }

  const approved = candidates.filter((c) => c.status === 'APPROVED');
  if (approved.length === 0) {
    return {
      allowed: false,
      reason: 'Semua kandidat AC ditolak (0 Approved). Approve minimal 1 kandidat sebelum generate skenario.',
      pendingIds: [],
      approvedCount: 0
    };
  }

  return { allowed: true, pendingIds: [], approvedCount: approved.length };
}

/**
 * Build normalized requirement text from approved candidates only (omitting rejected candidates).
 */
export function buildApprovedAcRequirementText(candidates: CandidateAC[], baseContext?: string): string {
  const approved = recalculateApprovedAcIds(candidates).filter((c) => c.status === 'APPROVED');
  const lines = approved.map(
    (c) => `- ${c.approvedAcId} (source: user-confirmed from ${c.id}; basis: ${c.basis}; evidence: ${c.evidence}): ${c.expectedBehavior}`
  );
  const header = '## Approved Acceptance Criteria (User-Confirmed)\n';
  const ctx = baseContext ? `\n\n## Additional Context\n${baseContext.trim()}` : '';
  return `${header}${lines.join('\n')}${ctx}`;
}
