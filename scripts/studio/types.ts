export type AiProviderType = 'gemini' | 'anthropic' | 'openai' | 'cli' | 'manual';

export type LocalCliTool = 'agy' | 'claude' | 'codex' | 'gemini';

export type TargetPlatform = 'web' | 'android' | 'ios';

export type InputSourceType = 'ac' | 'screenshot' | 'url';

export type CandidateBasis = 'visible' | 'inferred';

export type CandidateStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface CandidateAC {
  id: string; // e.g. "CAND-01"
  expectedBehavior: string;
  evidence: string; // observed element / label / route
  basis: CandidateBasis;
  status: CandidateStatus;
  approvedAcId?: string; // e.g. "AC-01" once approved
  sourceNote?: string; // e.g. "user-confirmed from CAND-01"
  updatedAt?: string;
}

export type ScenarioBucket = 'Positive' | 'Negative' | 'Edge';

export type ScenarioPriority = 'p0' | 'p1' | 'p2';

export type ScenarioDisposition = 'automated' | 'manual';

export type ScenarioStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'STALE';

export type RejectCategory = 'duplicate' | 'out_of_scope' | 'wrong_assumption' | 'too_generic' | 'other';

export interface ValidationIssue {
  level: 'error' | 'warning';
  code: string;
  message: string;
}

export interface ExistingFeatureMatch {
  feature: string;
  title: string;
  similarity: number; // 0..100
}

export interface AiProviderConfig {
  provider: AiProviderType;
  model: string;
  baseUrl?: string;
  apiKey?: string;
  cliTool?: LocalCliTool;
}

export interface DraftScenario {
  id: string;
  acRef: string; // e.g. "AC-01" or "derived"
  clarificationIds?: string[]; // linked OQ IDs
  bucket: ScenarioBucket;
  technique: string;
  channel: 'UI' | 'API';
  priority: ScenarioPriority;
  disposition: ScenarioDisposition;
  typeTag: string; // e.g. "@positive", "@negative", "@bva", "@security", "@functional"
  title: string;
  given: string[];
  when: string[];
  then: string[];
  contracts: string[];
  confidence?: number; // 0..1
  validationIssues?: ValidationIssue[];
  existingFeatureMatch?: ExistingFeatureMatch | null;
  status: ScenarioStatus;
  rejectCategory?: RejectCategory;
  rejectReason?: string;
  notes?: string;
  version?: number;
}

export interface OpenQuestion {
  id: string; // e.g. "OQ-01"
  blocking: boolean;
  question: string;
  recommended: string;
  alternatives?: string;
  answer?: string;
  status?: 'open' | 'answered' | 'assumed';
  affectedScenarioIds?: string[];
}

export interface GenerationRunMeta {
  id: string;
  provider: AiProviderType;
  model: string;
  cliTool?: LocalCliTool;
  promptVersion: string;
  attempts: number;
  acceptedCount: number;
  failedCount: number;
  createdAt: string;
}

export interface StudioDraft {
  feature: string;
  reqKey: string;
  platform: TargetPlatform;
  targetUrl?: string;
  apkFile?: string;
  inDevelopment: boolean;
  inputSourceType?: InputSourceType;
  candidates?: CandidateAC[];
  sourceFile?: string;
  sourceText: string;
  createdAt: string;
  updatedAt: string;
  scenarios: DraftScenario[];
  openQuestions: OpenQuestion[];
  generationHistory?: GenerationRunMeta[];
  lastBuiltAt?: string;
  lastCheckOutput?: string;
  lastCheckPassed?: boolean;
}

export interface ContractItem {
  contractId: string;
  screenName: string;
  getter: string;
  androidAttr: string;
  iosAttr: string;
  webAttr: string;
}
