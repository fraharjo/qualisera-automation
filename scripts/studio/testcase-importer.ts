import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { extractRequirementText } from '../extract-requirement';
import { DraftScenario, ScenarioBucket, ScenarioPriority } from './types';

export interface MergeReport {
  added: DraftScenario[];
  duplicates: Array<{ incomingTitle: string; matchedExistingTitle: string; similarity: number }>;
  totalParsed: number;
}

function normalizeText(str: string): string {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function titleSimilarity(a: string, b: string): number {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const setA = new Set(na.split(' ').filter((w) => w.length > 2));
  const setB = new Set(nb.split(' ').filter((w) => w.length > 2));
  if (setA.size === 0 || setB.size === 0) return na === nb ? 1 : 0;
  let inter = 0;
  for (const w of setA) {
    if (setB.has(w)) inter += 1;
  }
  return inter / (setA.size + setB.size - inter);
}

function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    const next = csvText[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function parseXlsxRows(filePath: string): string[][] {
  let sharedStrings: string[] = [];
  try {
    const ssXml = execFileSync('unzip', ['-p', filePath, 'xl/sharedStrings.xml'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
    sharedStrings = Array.from(ssXml.matchAll(/<si>([\s\S]*?)<\/si>/g)).map((m) =>
      decodeXmlEntities(
        Array.from(m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g))
          .map((t) => t[1])
          .join('')
      ).trim()
    );
  } catch {
    sharedStrings = [];
  }

  const sheetXml = execFileSync('unzip', ['-p', filePath, 'xl/worksheets/sheet1.xml'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
  const rows: string[][] = [];

  for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const cMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cMatch[1];
      const inner = cMatch[2];
      const typeMatch = attrs.match(/\bt=["']([^"']+)["']/);
      const cellType = typeMatch ? typeMatch[1] : '';
      let val = '';
      if (cellType === 's') {
        const idx = parseInt((inner.match(/<v>(\d+)<\/v>/) || [])[1] || '-1', 10);
        val = idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
      } else if (cellType === 'inlineStr') {
        val = decodeXmlEntities((inner.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1] || '');
      } else {
        val = decodeXmlEntities((inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || '');
      }
      cells.push(val.trim());
    }
    if (cells.some((c) => c.length > 0)) rows.push(cells);
  }
  return rows;
}

function inferBucket(raw: string): ScenarioBucket {
  const l = raw.toLowerCase();
  if (l.includes('neg') || l.includes('gagal') || l.includes('invalid') || l.includes('tolak') || l.includes('kosong')) return 'Negative';
  if (l.includes('edge') || l.includes('bva') || l.includes('batas') || l.includes('concurrent') || l.includes('offline')) return 'Edge';
  return 'Positive';
}

function inferPriority(raw: string): ScenarioPriority {
  const l = raw.toLowerCase();
  if (l.includes('p0') || l.includes('high') || l.includes('critical') || l.includes('smoke')) return 'p0';
  if (l.includes('p2') || l.includes('low')) return 'p2';
  return 'p1';
}

function rowsToScenarios(feature: string, rows: string[][]): DraftScenario[] {
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.toLowerCase().trim());
  const findCol = (patterns: string[]) => header.findIndex((h) => patterns.some((p) => h.includes(p)));

  const titleCol = findCol(['title', 'scenario', 'test case', 'judul', 'skenario', 'case', 'deskripsi', 'description']);
  const hasHeader = titleCol !== -1 || header.some((h) => ['id', 'steps', 'expected', 'priority', 'bucket', 'type'].some((k) => h.includes(k)));
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const effectiveTitleCol = titleCol !== -1 ? titleCol : rows[0].length > 1 ? 1 : 0;

  const bucketCol = hasHeader ? findCol(['bucket', 'type', 'kategori', 'tipe']) : -1;
  const prioCol = hasHeader ? findCol(['priority', 'prioritas', 'severity']) : -1;
  const acCol = hasHeader ? findCol(['ac', 'requirement', 'req']) : -1;
  const givenCol = hasHeader ? findCol(['given', 'precondition', 'prasyarat']) : -1;
  const whenCol = hasHeader ? findCol(['when', 'step', 'aksi', 'langkah']) : -1;
  const thenCol = hasHeader ? findCol(['then', 'expected', 'hasil', 'harapan']) : -1;

  const out: DraftScenario[] = [];
  dataRows.forEach((cols, idx) => {
    const title = (cols[effectiveTitleCol] || cols[0] || '').trim();
    if (!title || title.length < 3) return;
    const bucket = bucketCol >= 0 && cols[bucketCol] ? inferBucket(cols[bucketCol]) : inferBucket(title);
    const priority = prioCol >= 0 && cols[prioCol] ? inferPriority(cols[prioCol]) : 'p1';
    const rawAc = acCol >= 0 && cols[acCol] ? cols[acCol].trim().replace(/^@/, '') : 'AC-01';
    const acRef = /^AC-\d{2}$/.test(rawAc) || rawAc === 'derived' ? rawAc : 'AC-01';

    const splitSteps = (val: string | undefined, fallback: string) => {
      if (!val || !val.trim()) return [fallback];
      return val.split(/\n|;/).map((s) => s.trim()).filter(Boolean);
    };

    out.push({
      id: `${feature.toUpperCase()}-IMP${String(idx + 1).padStart(2, '0')}`,
      acRef,
      bucket,
      technique: 'Imported',
      channel: 'UI',
      priority,
      disposition: 'automated',
      typeTag: bucket === 'Negative' ? '@negative' : bucket === 'Edge' ? '@functional' : '@positive',
      title,
      given: splitSteps(givenCol >= 0 ? cols[givenCol] : undefined, `User berada pada halaman ${feature}`),
      when: splitSteps(whenCol >= 0 ? cols[whenCol] : undefined, `User menjalankan skenario ${title}`),
      then: splitSteps(thenCol >= 0 ? cols[thenCol] : undefined, `Sistem menampilkan hasil sesuai ekspektasi`),
      contracts: [],
      status: 'PENDING',
      notes: 'Imported from uploaded test case file'
    });
  });
  return out;
}

function textToScenarios(feature: string, text: string): DraftScenario[] {
  const out: DraftScenario[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // 1. Check Gherkin Scenario: blocks first
  const hasGherkin = lines.some((l) => /^Scenario( Outline)?:/i.test(l));
  if (hasGherkin) {
    let cur: DraftScenario | null = null;
    for (const l of lines) {
      const m = l.match(/^Scenario(?: Outline)?:\s*(.+)/i);
      if (m) {
        if (cur) out.push(cur);
        const title = m[1].trim();
        const bucket = inferBucket(title);
        cur = {
          id: `${feature.toUpperCase()}-IMP${String(out.length + 1).padStart(2, '0')}`,
          acRef: 'AC-01',
          bucket,
          technique: 'Imported',
          channel: 'UI',
          priority: 'p1',
          disposition: 'automated',
          typeTag: bucket === 'Negative' ? '@negative' : '@functional',
          title,
          given: [],
          when: [],
          then: [],
          contracts: [],
          status: 'PENDING',
          notes: 'Imported from Gherkin/document'
        };
      } else if (cur) {
        if (/^Given\s+/i.test(l)) cur.given.push(l.replace(/^Given\s+/i, ''));
        else if (/^When\s+/i.test(l)) cur.when.push(l.replace(/^When\s+/i, ''));
        else if (/^Then\s+/i.test(l)) cur.then.push(l.replace(/^Then\s+/i, ''));
        else if (/^And\s+/i.test(l)) {
          if (cur.then.length) cur.then.push(l.replace(/^And\s+/i, ''));
          else if (cur.when.length) cur.when.push(l.replace(/^And\s+/i, ''));
          else cur.given.push(l.replace(/^And\s+/i, ''));
        }
      }
    }
    if (cur) out.push(cur);
    return out.map((s) => ({
      ...s,
      given: s.given.length ? s.given : [`User berada pada halaman ${feature}`],
      when: s.when.length ? s.when : [`User menjalankan aksi pada ${feature}`],
      then: s.then.length ? s.then : [`Sistem menampilkan hasil sesuai ekspektasi`]
    }));
  }

  // 2. Otherwise parse numbered / bulleted / markdown table lines
  for (const l of lines) {
    if (l.startsWith('#') || /^[-|=:\s]+$/.test(l)) continue;
    const cleaned = l.replace(/^(?:[-*•]|\d+[.)]|TC[-_\s]?\d+[:.\s-]*)\s*/i, '').trim();
    if (cleaned.length < 6) continue;
    const bucket = inferBucket(cleaned);
    out.push({
      id: `${feature.toUpperCase()}-IMP${String(out.length + 1).padStart(2, '0')}`,
      acRef: 'AC-01',
      bucket,
      technique: 'Imported',
      channel: 'UI',
      priority: 'p1',
      disposition: 'automated',
      typeTag: bucket === 'Negative' ? '@negative' : '@functional',
      title: cleaned.slice(0, 180),
      given: [`User berada pada halaman ${feature}`],
      when: [`User menjalankan skenario ${cleaned.slice(0, 120)}`],
      then: [`Sistem menampilkan hasil sesuai ekspektasi`],
      contracts: [],
      status: 'PENDING',
      notes: 'Imported from uploaded document'
    });
  }
  return out;
}

export async function parseTestCaseFile(feature: string, filePath: string): Promise<DraftScenario[]> {
  const ext = path.extname(filePath).toLowerCase();

  if (ext === '.json') {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw.scenarios) ? raw.scenarios : [];
    return list.map((item: any, idx: number) => {
      const title = String(item.title || item.name || item.scenario || `Imported Case ${idx + 1}`).trim();
      const bucket = item.bucket && ['Positive', 'Negative', 'Edge'].includes(item.bucket) ? item.bucket : inferBucket(title);
      return {
        id: String(item.id || `${feature.toUpperCase()}-IMP${String(idx + 1).padStart(2, '0')}`),
        acRef: item.acRef || 'AC-01',
        bucket,
        technique: item.technique || 'Imported',
        channel: item.channel === 'API' ? 'API' : 'UI',
        priority: inferPriority(String(item.priority || 'p1')),
        disposition: item.disposition === 'manual' ? 'manual' : 'automated',
        typeTag: item.typeTag || (bucket === 'Negative' ? '@negative' : '@functional'),
        title,
        given: Array.isArray(item.given) && item.given.length ? item.given.map(String) : [`User berada pada halaman ${feature}`],
        when: Array.isArray(item.when) && item.when.length ? item.when.map(String) : [`User menjalankan aksi utama`],
        then: Array.isArray(item.then) && item.then.length ? item.then.map(String) : [`Sistem menampilkan hasil sesuai ekspektasi`],
        contracts: Array.isArray(item.contracts) ? item.contracts.map(String) : [],
        status: 'PENDING',
        notes: 'Imported from JSON'
      };
    });
  }

  if (ext === '.csv') {
    const rows = parseCsvRows(fs.readFileSync(filePath, 'utf-8'));
    return rowsToScenarios(feature, rows);
  }

  if (ext === '.xlsx') {
    const rows = parseXlsxRows(filePath);
    return rowsToScenarios(feature, rows);
  }

  if (ext === '.xls') {
    throw new Error('Format .xls (Excel binary lama) belum didukung langsung — simpan sebagai .xlsx atau .csv lalu upload kembali.');
  }

  // .docx, .pdf, .md, .txt, .html, .feature
  const text = await extractRequirementText(filePath);
  return textToScenarios(feature, text);
}

export function mergeScenariosWithDedup(
  feature: string,
  existing: DraftScenario[],
  incoming: DraftScenario[],
  similarityThreshold = 0.75
): MergeReport {
  const added: DraftScenario[] = [];
  const duplicates: MergeReport['duplicates'] = [];
  const pool = [...existing];
  let seq = existing.length + 1;

  for (const cand of incoming) {
    let bestMatch: { title: string; score: number } | null = null;
    for (const ex of pool) {
      const score = titleSimilarity(cand.title, ex.title);
      if (score >= similarityThreshold && (!bestMatch || score > bestMatch.score)) {
        bestMatch = { title: ex.title, score };
      }
    }

    if (bestMatch) {
      duplicates.push({
        incomingTitle: cand.title,
        matchedExistingTitle: bestMatch.title,
        similarity: Math.round(bestMatch.score * 100)
      });
    } else {
      const assigned: DraftScenario = {
        ...cand,
        id: `${feature.toUpperCase()}-ADD${String(seq++).padStart(2, '0')}`
      };
      added.push(assigned);
      pool.push(assigned);
    }
  }

  return { added, duplicates, totalParsed: incoming.length };
}
