export type AiProviderType = 'gemini' | 'anthropic' | 'openai' | 'cli' | 'manual';

export type LocalCliTool = 'agy' | 'claude' | 'codex' | 'gemini';

export type TargetPlatform = 'web' | 'android' | 'ios';

export type ScenarioBucket = 'Positive' | 'Negative' | 'Edge';

export type ScenarioPriority = 'p0' | 'p1' | 'p2';

export type ScenarioDisposition = 'automated' | 'manual';

export type ScenarioStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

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
  bucket: ScenarioBucket;
  technique: string; // e.g. "EP", "BVA", "Decision Table", "Security"
  channel: 'UI' | 'API';
  priority: ScenarioPriority;
  disposition: ScenarioDisposition;
  typeTag: string; // e.g. "@positive", "@negative", "@bva", "@security", "@functional"
  title: string;
  given: string[];
  when: string[];
  then: string[];
  contracts: string[]; // e.g. ["login-email-input", "login-submit-btn"]
  status: ScenarioStatus;
  rejectReason?: string;
  notes?: string;
}

export interface OpenQuestion {
  id: string; // e.g. "OQ-01"
  blocking: boolean;
  question: string;
  recommended: string;
  alternatives?: string;
  answer?: string;
}

export interface StudioDraft {
  feature: string;
  reqKey: string;
  platform: TargetPlatform;
  targetUrl?: string;
  apkFile?: string;
  inDevelopment: boolean;
  sourceFile?: string;
  sourceText: string;
  createdAt: string;
  updatedAt: string;
  scenarios: DraftScenario[];
  openQuestions: OpenQuestion[];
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
