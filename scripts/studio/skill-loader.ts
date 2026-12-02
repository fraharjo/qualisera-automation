import fs from 'fs';
import path from 'path';

const ROOT_DIR = path.resolve(__dirname, '../..');
const SKILLS_DIR = path.join(ROOT_DIR, '.agents', 'skills');

/**
 * Extracts selected markdown sections (## or ###) from a SKILL.md file,
 * stripping YAML frontmatter so Studio prompts stay 100% synced with
 * .agents/skills/<skillName>/SKILL.md as the Single Source of Truth.
 */
export function loadSkillSections(
  skillName: string,
  includedHeadingPrefixes: string[],
  maxChars = 9000
): string {
  const skillPath = path.join(SKILLS_DIR, skillName, 'SKILL.md');
  if (!fs.existsSync(skillPath)) return '';

  const raw = fs.readFileSync(skillPath, 'utf-8');
  // Strip YAML frontmatter
  const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '');
  const lines = body.split(/\r?\n/);

  const selected: string[] = [];
  let capturing = false;
  let captureLevel = 0;

  for (const line of lines) {
    const headingMatch = line.match(/^(#{2,4})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const title = headingMatch[2].trim();
      const matchesIncluded = includedHeadingPrefixes.some((prefix) =>
        title.toLowerCase().startsWith(prefix.toLowerCase())
      );

      if (matchesIncluded) {
        capturing = true;
        captureLevel = level;
        selected.push(line);
      } else if (capturing && level > captureLevel) {
        // Keep sub-headings inside a captured section
        selected.push(line);
      } else {
        capturing = false;
        captureLevel = 0;
      }
      continue;
    }

    if (capturing) {
      selected.push(line);
    }
  }

  const text = selected.join('\n').trim();
  if (!text) return '';
  return text.length > maxChars ? text.slice(0, maxChars).trimEnd() + '\n...(truncated)' : text;
}

export function loadTestGeneratorSkillRules(): string {
  return loadSkillSections(
    'qualisera-test-generator',
    [
      'Ground rules',
      'Channel decision',
      'Phase 1 - Normalize',
      'Phase 2 - Review',
      'Phase 3 - Ideate',
      'Phase 4 - Triage',
      'Tag taxonomy'
    ],
    16000
  );
}

export function loadFailureTriageSkillRules(): string {
  return loadSkillSections(
    'allure-failure-triage',
    ['Scope & Boundaries', 'Step 3'],
    3500
  );
}
