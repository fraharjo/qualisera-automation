import fs from 'fs';
import path from 'path';

export interface WebReconResult {
  url: string;
  httpStatus: number;
  title: string;
  lang: string;
  inputs: Array<{
    tag: string;
    id?: string;
    name?: string;
    type?: string;
    placeholder?: string;
    maxLength?: string;
    ariaLabel?: string;
    required?: boolean;
  }>;
  buttons: string[];
  headings: string[];
  internalLinks: string[];
  apiEndpoints: string[];
  anomalies: string[];
  specMarkdown: string;
  savedPath: string;
}

function attr(tagHtml: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = tagHtml.match(re);
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function extractReconFromContent(url: string, httpStatus: number, html: string, jsBundles: string[] = []): Omit<WebReconResult, 'savedPath'> {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.trim() || '(no title)';
  const lang = (html.match(/<html[^>]*\blang=["']([^"']+)["']/i) || [])[1] || 'unknown';

  const headings = Array.from(html.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi))
    .map((m) => stripTags(m[1]))
    .filter(Boolean)
    .slice(0, 15);

  const inputs: WebReconResult['inputs'] = [];
  for (const m of html.matchAll(/<(input|textarea|select)\b[^>]*>/gi)) {
    const tagHtml = m[0];
    const tag = m[1].toLowerCase();
    const type = attr(tagHtml, 'type');
    if (type === 'hidden') continue;
    inputs.push({
      tag,
      id: attr(tagHtml, 'id'),
      name: attr(tagHtml, 'name'),
      type,
      placeholder: attr(tagHtml, 'placeholder'),
      maxLength: attr(tagHtml, 'maxlength'),
      ariaLabel: attr(tagHtml, 'aria-label'),
      required: /\brequired\b/i.test(tagHtml)
    });
  }

  const buttons = Array.from(
    new Set(
      Array.from(html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi))
        .map((m) => {
          const aria = attr(m[1], 'aria-label');
          const text = stripTags(m[2]);
          return text || aria || '';
        })
        .filter(Boolean)
    )
  ).slice(0, 25);

  const internalLinks = Array.from(
    new Set(
      Array.from(html.matchAll(/href=["'](\/[a-zA-Z0-9/_?=&-]+)["']/g))
        .map((m) => m[1])
        .filter((href) => !href.startsWith('/_next/') && !href.startsWith('/favicon'))
    )
  ).slice(0, 25);

  // Extract additional client-side IDs, aria-labels, and /api/... endpoints from JS chunks
  const combinedJs = jsBundles.join('\n');
  const apiEndpoints = Array.from(
    new Set(Array.from(combinedJs.matchAll(/['"`](\/api\/[a-zA-Z0-9/_-]+)['"`]/g)).map((m) => m[1]))
  ).slice(0, 25);

  const clientIds = Array.from(
    new Set(Array.from(combinedJs.matchAll(/\bid\s*:\s*["']([a-zA-Z0-9_-]{3,40})["']/g)).map((m) => m[1]))
  ).slice(0, 30);

  const existingIds = new Set(inputs.map((i) => i.id).filter(Boolean));
  for (const cid of clientIds) {
    if (!existingIds.has(cid)) {
      inputs.push({ tag: 'client-field', id: cid });
    }
  }

  // Shift-left anomaly heuristics
  const anomalies: string[] = [];
  for (const inp of inputs) {
    if (inp.type === 'tel' && inp.maxLength && parseInt(inp.maxLength, 10) < 18) {
      anomalies.push(`Input #${inp.id || inp.name || 'tel'} memiliki maxLength="${inp.maxLength}" yang berisiko memotong nomor HP berformat internasional/spasi.`);
    }
    if ((inp.tag === 'input' || inp.tag === 'select') && !inp.id && !inp.name && !inp.ariaLabel) {
      anomalies.push(`Ditemukan elemen <${inp.tag}> tanpa id, name, maupun aria-label (disarankan tambah data-testid).`);
    }
  }
  if (httpStatus >= 400) {
    anomalies.push(`Halaman mengembalikan HTTP ${httpStatus}.`);
  }

  const lines: string[] = [
    `# Live Web Recon Specification`,
    ``,
    `- **Target URL**: ${url}`,
    `- **HTTP Status**: ${httpStatus}`,
    `- **Page Title**: ${title}`,
    `- **Language**: ${lang}`,
    ``,
    `## Headings Observed`,
    ...(headings.length ? headings.map((h) => `- ${h}`) : ['- (none detected in SSR HTML)']),
    ``,
    `## Interactive Inputs & Form Fields`,
    ...(inputs.length
      ? inputs.map(
          (i) =>
            `- \`<${i.tag}>\`${i.id ? ` id=\`#${i.id}\`` : ''}${i.name ? ` name=\`${i.name}\`` : ''}${i.type ? ` type=\`${i.type}\`` : ''}${i.placeholder ? ` placeholder="${i.placeholder}"` : ''}${i.maxLength ? ` maxLength=${i.maxLength}` : ''}${i.ariaLabel ? ` aria-label="${i.ariaLabel}"` : ''}${i.required ? ' (required)' : ''}`
        )
      : ['- (no form inputs detected in initial HTML)']),
    ``,
    `## Buttons & Actions`,
    ...(buttons.length ? buttons.map((b) => `- "${b}"`) : ['- (none detected)']),
    ``,
    `## Internal Routes / Links`,
    ...(internalLinks.length ? internalLinks.map((l) => `- \`${l}\``) : ['- (none detected)']),
    ``,
    `## Observed API Endpoints`,
    ...(apiEndpoints.length ? apiEndpoints.map((e) => `- \`${e}\``) : ['- (none detected in scanned chunks)']),
    ``,
    `## Shift-Left Anomalies / Early Observations`,
    ...(anomalies.length ? anomalies.map((a) => `- ⚠️ ${a}`) : ['- Tidak ada anomali HTML dasar yang terdeteksi.'])
  ];

  return {
    url,
    httpStatus,
    title,
    lang,
    inputs,
    buttons,
    headings,
    internalLinks,
    apiEndpoints,
    anomalies,
    specMarkdown: lines.join('\n')
  };
}

export async function runLiveWebRecon(rootDir: string, rawUrl: string, featureSlug: string): Promise<WebReconResult> {
  const parsed = new URL(rawUrl);
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('URL harus diawali http:// atau https://');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  let html = '';
  let status = 0;

  try {
    const res = await fetch(parsed.toString(), {
      method: 'GET',
      signal: controller.signal,
      headers: { 'User-Agent': 'Qualisera-Web-Recon/1.0' }
    });
    status = res.status;
    html = await res.text();
  } finally {
    clearTimeout(timer);
  }

  // Optionally fetch up to 2 page-specific Next.js app chunks to discover client fields & /api/ endpoints
  const chunkPaths = Array.from(
    new Set(Array.from(html.matchAll(/(\/_next\/static\/chunks\/app\/[^"']+\.js)/g)).map((m) => m[1]))
  ).slice(0, 2);

  const jsBundles: string[] = [];
  for (const cp of chunkPaths) {
    try {
      const cRes = await fetch(new URL(cp, parsed.origin).toString());
      if (cRes.ok) {
        jsBundles.push(await cRes.text());
      }
    } catch {
      // Ignore individual chunk fetch errors
    }
  }

  const recon = extractReconFromContent(parsed.toString(), status, html, jsBundles);
  const outDir = path.join(rootDir, 'requirements', 'inputs', featureSlug);
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'live-spec.md');
  fs.writeFileSync(outPath, recon.specMarkdown, 'utf-8');

  return {
    ...recon,
    savedPath: path.relative(rootDir, outPath)
  };
}
