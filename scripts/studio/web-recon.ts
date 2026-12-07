import fs from 'fs';
import path from 'path';

export interface DiscoveredWebElement {
  kind: 'input' | 'textarea' | 'select' | 'button' | 'link';
  selector: string;
  selectorSource: 'data-testid' | 'id' | 'name' | 'aria-label' | 'placeholder' | 'text';
  label: string;
  tokens: string[];
  inputType?: string;
  href?: string;
}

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
    dataTestId?: string;
    required?: boolean;
  }>;
  buttons: string[];
  headings: string[];
  internalLinks: string[];
  apiEndpoints: string[];
  anomalies: string[];
  elements: DiscoveredWebElement[];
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

function escapeSelectorAttr(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function tokenizeLabel(...parts: Array<string | undefined>): string[] {
  const stop = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'is', 'di', 'ke', 'yang', 'dan', 'atau']);
  const raw = parts
    .filter((p): p is string => Boolean(p))
    .join(' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();
  return Array.from(
    new Set(
      raw
        .split(/[^a-z0-9]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2 && !stop.has(t))
    )
  );
}

function resolveBestSelector(attrs: {
  tag: string;
  dataTestId?: string;
  id?: string;
  name?: string;
  ariaLabel?: string;
  placeholder?: string;
  text?: string;
}): { selector: string; source: DiscoveredWebElement['selectorSource'] } | null {
  if (attrs.dataTestId) {
    return { selector: `[data-testid="${escapeSelectorAttr(attrs.dataTestId)}"]`, source: 'data-testid' };
  }
  if (attrs.id) {
    return { selector: `#${attrs.id}`, source: 'id' };
  }
  if (attrs.name) {
    return { selector: `${attrs.tag}[name="${escapeSelectorAttr(attrs.name)}"]`, source: 'name' };
  }
  if (attrs.ariaLabel) {
    return { selector: `${attrs.tag}[aria-label="${escapeSelectorAttr(attrs.ariaLabel)}"]`, source: 'aria-label' };
  }
  if (attrs.placeholder) {
    return { selector: `${attrs.tag}[placeholder="${escapeSelectorAttr(attrs.placeholder)}"]`, source: 'placeholder' };
  }
  if (attrs.text && (attrs.tag === 'button' || attrs.tag === 'a')) {
    return { selector: `${attrs.tag}*=${attrs.text.slice(0, 40)}`, source: 'text' };
  }
  return null;
}

export function extractReconFromContent(url: string, httpStatus: number, html: string, jsBundles: string[] = []): Omit<WebReconResult, 'savedPath'> {
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.trim() || '(no title)';
  const lang = (html.match(/<html[^>]*\blang=["']([^"']+)["']/i) || [])[1] || 'unknown';

  const headings = Array.from(html.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi))
    .map((m) => stripTags(m[1]))
    .filter(Boolean)
    .slice(0, 15);

  const inputs: WebReconResult['inputs'] = [];
  const elements: DiscoveredWebElement[] = [];
  const seenSelectors = new Set<string>();

  for (const m of html.matchAll(/<(input|textarea|select)\b[^>]*>/gi)) {
    const tagHtml = m[0];
    const tag = m[1].toLowerCase() as 'input' | 'textarea' | 'select';
    const type = attr(tagHtml, 'type');
    if (type === 'hidden') continue;
    const id = attr(tagHtml, 'id');
    const name = attr(tagHtml, 'name');
    const placeholder = attr(tagHtml, 'placeholder');
    const maxLength = attr(tagHtml, 'maxlength');
    const ariaLabel = attr(tagHtml, 'aria-label');
    const dataTestId = attr(tagHtml, 'data-testid') || attr(tagHtml, 'data-test') || attr(tagHtml, 'data-cy');
    inputs.push({
      tag,
      id,
      name,
      type,
      placeholder,
      maxLength,
      ariaLabel,
      dataTestId,
      required: /\brequired\b/i.test(tagHtml)
    });

    const resolved = resolveBestSelector({ tag, dataTestId, id, name, ariaLabel, placeholder });
    if (resolved && !seenSelectors.has(resolved.selector)) {
      seenSelectors.add(resolved.selector);
      const label = ariaLabel || placeholder || name || id || dataTestId || `${tag}-${type || 'field'}`;
      elements.push({
        kind: tag,
        selector: resolved.selector,
        selectorSource: resolved.source,
        label,
        tokens: tokenizeLabel(dataTestId, id, name, ariaLabel, placeholder, type),
        inputType: type
      });
    }
  }

  const buttonTexts: string[] = [];
  for (const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
    const openAttrs = m[1];
    const ariaLabel = attr(openAttrs, 'aria-label');
    const id = attr(openAttrs, 'id');
    const name = attr(openAttrs, 'name');
    const dataTestId = attr(openAttrs, 'data-testid') || attr(openAttrs, 'data-test') || attr(openAttrs, 'data-cy');
    const text = stripTags(m[2]);
    const label = text || ariaLabel || id || dataTestId || '';
    if (!label) continue;
    buttonTexts.push(label);

    const resolved = resolveBestSelector({ tag: 'button', dataTestId, id, name, ariaLabel, text });
    if (resolved && !seenSelectors.has(resolved.selector)) {
      seenSelectors.add(resolved.selector);
      elements.push({
        kind: 'button',
        selector: resolved.selector,
        selectorSource: resolved.source,
        label,
        tokens: tokenizeLabel(text, ariaLabel, id, name, dataTestId, 'button', 'btn')
      });
    }
  }
  const buttons = Array.from(new Set(buttonTexts)).slice(0, 25);

  // Discover anchor links with visible text or test ids
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const openAttrs = m[1];
    const href = attr(openAttrs, 'href');
    const ariaLabel = attr(openAttrs, 'aria-label');
    const id = attr(openAttrs, 'id');
    const dataTestId = attr(openAttrs, 'data-testid') || attr(openAttrs, 'data-test') || attr(openAttrs, 'data-cy');
    const text = stripTags(m[2]);
    const label = text || ariaLabel || id || dataTestId || '';
    if (!label) continue;
    const resolved = resolveBestSelector({ tag: 'a', dataTestId, id, ariaLabel, text });
    if (resolved && !seenSelectors.has(resolved.selector)) {
      seenSelectors.add(resolved.selector);
      elements.push({
        kind: 'link',
        selector: resolved.selector,
        selectorSource: resolved.source,
        label,
        href,
        tokens: tokenizeLabel(text, ariaLabel, id, dataTestId, href, 'link')
      });
    }
  }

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
    elements,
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
