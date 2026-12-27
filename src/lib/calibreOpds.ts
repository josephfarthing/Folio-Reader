export interface NormalizedCalibreServer {
  rawUrl: string;
  origin: string;
  host: string;
  port: number | null;
  ssl: boolean;
  basePath: string;
  opdsPath: string;
  displayHost: string;
}

export interface CalibreNavItem {
  title: string;
  subtitle: string;
  path: string;
  url: string;
}

export interface CalibreBookItem {
  id: string;
  title: string;
  author: string;
  summary: string;
  ext: '.epub' | '.pdb' | '.txt' | '.xtc';
  formatLabel: string;
  downloadPath: string;
  downloadUrl: string;
  destPath: string;
}

export interface CalibreOpdsFeed {
  title: string;
  navItems: CalibreNavItem[];
  books: CalibreBookItem[];
  nextPath: string | null;
  prevPath: string | null;
  searchTemplate: string | null;
}

export type OpdsPresetId =
  | 'standard-ebooks-public'
  | 'standard-ebooks-patrons'
  | 'calibre'
  | 'gutenberg-opds'
  | 'custom';

export interface OpdsCataloguePreset {
  id: OpdsPresetId;
  name: string;
  defaultUrl: string;
  badge: string;
  subtitle: string;
  authHint: string;
  requiresAuth?: boolean;
}

export interface SavedOpdsCatalogue {
  id: string;
  name: string;
  url: string;
  username: string;
  presetId: OpdsPresetId;
}

export const MAX_OPDS_CATALOGUES = 6;

export const OPDS_CATALOGUE_PRESETS: OpdsCataloguePreset[] = [
  {
    id: 'standard-ebooks-public',
    name: 'Standard Ebooks',
    defaultUrl: 'https://standardebooks.org/feeds/atom/new-releases',
    badge: 'Free',
    subtitle: 'Public new-releases Atom feed (15 latest editions, no login).',
    authHint: 'No login required for public feed.',
  },
  {
    id: 'standard-ebooks-patrons',
    name: 'Standard Ebooks Patrons',
    defaultUrl: 'https://standardebooks.org/feeds/opds',
    badge: 'Patrons',
    subtitle: 'Full curated OPDS catalogue for Patrons Circle members.',
    authHint: 'Use Patrons Circle email as username; leave password blank.',
    requiresAuth: true,
  },
  {
    id: 'calibre',
    name: 'Calibre Sync',
    defaultUrl: '',
    badge: 'Wi-Fi',
    subtitle: 'Browse & download from your local Calibre Content Server.',
    authHint: 'Example: 192.168.1.50:8080 (optional username & password).',
  },
  {
    id: 'gutenberg-opds',
    name: 'Gutenberg OPDS',
    defaultUrl: 'https://www.gutenberg.org/ebooks/search.opds/',
    badge: 'OPDS',
    subtitle: 'Direct Project Gutenberg OPDS 1.2 catalogue feed.',
    authHint: 'No login required.',
  },
  {
    id: 'custom',
    name: 'Custom OPDS',
    defaultUrl: '',
    badge: 'OPDS',
    subtitle: 'Connect Kavita, Komga, Calibre-Web, COPS, or any OPDS 1.2 server.',
    authHint: 'Enter full OPDS feed URL + optional HTTP Basic Auth.',
  },
];

export function buildDefaultOpdsCatalogues(
  legacyCalibreUrl = '',
  legacyCalibreUser = ''
): SavedOpdsCatalogue[] {
  return [
    {
      id: 'standard-ebooks',
      name: 'Standard Ebooks',
      url: 'https://standardebooks.org/feeds/atom/new-releases',
      username: '',
      presetId: 'standard-ebooks-public',
    },
    {
      id: 'calibre',
      name: 'Calibre Sync',
      url: legacyCalibreUrl,
      username: legacyCalibreUser,
      presetId: 'calibre',
    },
  ];
}

export const DEFAULT_OPDS_CATALOGUES: SavedOpdsCatalogue[] = buildDefaultOpdsCatalogues();

/**
 * Splits a catalogue name cleanly into two short lines for 68x96 1-bit shelf cards.
 */
export function splitCatalogueCardLines(name: string): [string, string] {
  const clean = (name || 'OPDS Server').trim().replace(/\s+/g, ' ');
  const parts = clean.split(' ');
  if (parts.length >= 2) {
    return [parts[0].slice(0, 12), parts.slice(1).join(' ').slice(0, 12)];
  }
  return [clean.slice(0, 12), 'Catalogue'];
}

function unescapeXml(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function unescapeAttr(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .trim();
}

function cleanFileSegment(raw: string, maxLen: number): string {
  let out = (raw || '')
    .replace(/[/\\:*?"<>|\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  if (out.length > maxLen) {
    out = out.slice(0, maxLen).replace(/[\s.]+$/g, '');
  }
  return out;
}

export function buildCalibreDestPath(
  title: string,
  author: string,
  ext: '.epub' | '.pdb' | '.txt' | '.xtc',
  fallbackId: string
): string {
  const tPart = cleanFileSegment(title, 46);
  const aPart =
    author && author !== 'Unknown Author' ? cleanFileSegment(author, 22) : '';
  let stem = tPart;
  if (stem && aPart) {
    stem = `${stem} - ${aPart}`;
  } else if (!stem) {
    const safeId = cleanFileSegment(fallbackId, 18) || 'book';
    stem = `Calibre_${safeId}`;
  }
  return `books/${stem}${ext}`;
}

/**
 * Normalises a user-entered Calibre Content Server address such as:
 *   - `192.168.1.50:8080` -> `http://192.168.1.50:8080` (OPDS `/opds`)
 *   - `http://my-mac.local:8080/opds` -> `http://my-mac.local:8080` (OPDS `/opds`)
 *   - `https://books.example.com/calibre` -> `https://books.example.com/calibre` (OPDS `/calibre/opds`)
 */
export function normalizeCalibreServerUrl(rawInput: string): NormalizedCalibreServer | null {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return null;

  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
      ? null
      : `http://${trimmed}`;
  if (!withScheme) return null;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.trim();
  if (!host || /\s/.test(host)) return null;

  const ssl = parsed.protocol === 'https:';
  const port = parsed.port ? Number(parsed.port) : null;
  if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    return null;
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const querySuffix = parsed.search || '';
  let basePath = cleanPath;
  let opdsPath: string;

  if (/\/opds$/i.test(cleanPath)) {
    opdsPath = `${cleanPath}${querySuffix}`;
    basePath = cleanPath.slice(0, -5);
  } else if (/\/opds\//i.test(cleanPath)) {
    const idx = cleanPath.toLowerCase().indexOf('/opds/');
    basePath = cleanPath.slice(0, idx);
    opdsPath = `${cleanPath}${querySuffix}`;
  } else if (/\/(?:feeds|catalog)\b|\.(?:opds|xml|atom)$/i.test(cleanPath)) {
    // Explicit OPDS / Atom feed path (e.g. Standard Ebooks /feeds/atom/new-releases or Gutenberg /ebooks/search.opds)
    const preserveSlash = parsed.pathname.endsWith('/') && !cleanPath.endsWith('/') ? '/' : '';
    opdsPath = `${cleanPath}${preserveSlash}${querySuffix}`;
    basePath = cleanPath.replace(/\/[^/]*$/, '');
  } else {
    opdsPath = `${cleanPath}/opds${querySuffix}`;
  }

  const origin = `${ssl ? 'https' : 'http'}://${host}${port ? `:${port}` : ''}`;
  const displayHost = port ? `${host}:${port}` : host;

  return {
    rawUrl: `${origin}${basePath}`,
    origin,
    host,
    port,
    ssl,
    basePath,
    opdsPath,
    displayHost,
  };
}

/**
 * Resolves a relative or same-host OPDS href against the configured Calibre server.
 * Strictly blocks redirects/links to unrelated hosts.
 */
export function resolveCalibreOpdsUrl(
  server: NormalizedCalibreServer,
  rawHref: string,
  currentPath?: string
): { path: string; url: string } | null {
  const cleanHref = unescapeAttr(rawHref);
  if (!cleanHref) return null;

  if (cleanHref.startsWith('/')) {
    return { path: cleanHref, url: `${server.origin}${cleanHref}` };
  }

  if (/^https?:\/\//i.test(cleanHref)) {
    try {
      const target = new URL(cleanHref);
      if (target.hostname.toLowerCase() !== server.host.toLowerCase()) {
        return null;
      }
      const path = `${target.pathname || '/'}${target.search || ''}`;
      return { path, url: `${target.origin}${path}` };
    } catch {
      return null;
    }
  }

  // Relative path without leading slash (e.g. "navcatalog/...")
  const baseDir = (currentPath || server.opdsPath).replace(/\/[^/]*$/, '/');
  const joined = `${baseDir}${cleanHref}`.replace(/\/{2,}/g, '/');
  return { path: joined, url: `${server.origin}${joined}` };
}

export function buildCalibreSearchPath(
  server: NormalizedCalibreServer,
  rawQuery: string,
  searchTemplate?: string | null
): string {
  const encoded = encodeURIComponent((rawQuery || '').trim());
  if (searchTemplate && searchTemplate.includes('{searchTerms}')) {
    return searchTemplate.replace(/\{searchTerms\}/g, encoded);
  }
  const opdsRoot = server.basePath ? `${server.basePath}/opds` : '/opds';
  return `${opdsRoot}/search/${encoded}`;
}

export function encodeBasicAuthHeader(username: string, password: string): string | null {
  const user = (username || '').trim();
  if (!user && !password) return null;
  const creds = `${user}:${password || ''}`;
  const bytes = new TextEncoder().encode(creds);
  if (typeof btoa === 'function') {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return `Basic ${btoa(bin)}`;
  }
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b1 = bytes[i] ?? 0;
    const has2 = i + 1 < bytes.length;
    const has3 = i + 2 < bytes.length;
    const b2 = has2 ? bytes[i + 1] : 0;
    const b3 = has3 ? bytes[i + 2] : 0;
    const n = (b1 << 16) | (b2 << 8) | b3;
    out += alphabet[(n >> 18) & 63];
    out += alphabet[(n >> 12) & 63];
    out += has2 ? alphabet[(n >> 6) & 63] : '=';
    out += has3 ? alphabet[n & 63] : '=';
  }
  return `Basic ${out}`;
}

interface ParsedLinkTag {
  rel: string;
  type: string;
  href: string;
  title: string;
}

function extractLinkTags(xmlChunk: string): ParsedLinkTag[] {
  const links: ParsedLinkTag[] = [];
  const tagRe = /<link\b([^>]*?)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xmlChunk)) !== null) {
    const attrs = m[1];
    const rel = unescapeAttr(
      attrs.match(/\brel\s*=\s*"([^"]*)"/i)?.[1] ??
        attrs.match(/\brel\s*=\s*'([^']*)'/i)?.[1] ??
        ''
    );
    const type = unescapeAttr(
      attrs.match(/\btype\s*=\s*"([^"]*)"/i)?.[1] ??
        attrs.match(/\btype\s*=\s*'([^']*)'/i)?.[1] ??
        ''
    );
    const href = unescapeAttr(
      attrs.match(/\bhref\s*=\s*"([^"]*)"/i)?.[1] ??
        attrs.match(/\bhref\s*=\s*'([^']*)'/i)?.[1] ??
        ''
    );
    const title = unescapeAttr(
      attrs.match(/\btitle\s*=\s*"([^"]*)"/i)?.[1] ??
        attrs.match(/\btitle\s*=\s*'([^']*)'/i)?.[1] ??
        ''
    );
    if (href) {
      links.push({ rel, type, href, title });
    }
  }
  return links;
}

function detectBookFormat(
  link: ParsedLinkTag
): { ext: '.epub' | '.pdb' | '.txt' | '.xtc'; label: string; priority: number } | null {
  const relL = link.rel.toLowerCase();
  const typeL = link.type.toLowerCase();
  const hrefL = link.href.toLowerCase();
  const isAcq =
    relL.includes('opds-spec.org/acquisition') ||
    relL === 'acquisition' ||
    relL === 'enclosure' ||
    hrefL.includes('/get/epub/') ||
    hrefL.includes('/get/txt/') ||
    hrefL.includes('/get/pdb/') ||
    hrefL.includes('/opds/download/');

  if (!isAcq) return null;

  if (typeL.includes('application/epub+zip') || hrefL.includes('/epub/') || /\.epub(?:$|\?)/i.test(hrefL)) {
    // Prefer standard compatible .epub over Kobo/advanced variants (e.g. Standard Ebooks enclosures)
    const isVariant =
      hrefL.includes('_advanced.epub') ||
      hrefL.includes('.kepub.epub') ||
      hrefL.includes('advanced.epub');
    return { ext: '.epub', label: 'EPUB', priority: isVariant ? 1.5 : 1 };
  }
  if (typeL.includes('application/vnd.palm') || hrefL.includes('/pdb/') || /\.pdb(?:$|\?)/i.test(hrefL)) {
    return { ext: '.pdb', label: 'PDB', priority: 2 };
  }
  if (typeL.includes('text/plain') || hrefL.includes('/txt/') || /\.txt(?:$|\?)/i.test(hrefL)) {
    return { ext: '.txt', label: 'TXT', priority: 3 };
  }
  if (/\.xtc(?:$|\?)/i.test(hrefL)) {
    return { ext: '.xtc', label: 'XTC', priority: 4 };
  }
  return null;
}

/**
 * Parses Calibre Content Server & Calibre-Web OPDS 1.2 Atom XML feeds into
 * structured navigation folders and Folio-compatible downloadable book entries.
 */
export function parseCalibreOpdsXml(
  xml: string,
  server: NormalizedCalibreServer,
  currentPath?: string
): CalibreOpdsFeed | null {
  if (!xml || !/<(?:[a-z0-9_-]+:)?feed\b/i.test(xml)) {
    return null;
  }

  const firstEntryIdx = xml.search(/<entry\b/i);
  const feedHead = firstEntryIdx >= 0 ? xml.slice(0, firstEntryIdx) : xml;

  const titleMatch = feedHead.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const feedTitle = titleMatch ? unescapeXml(titleMatch[1]) : 'Calibre Library';

  const headLinks = extractLinkTags(feedHead);
  let nextPath: string | null = null;
  let prevPath: string | null = null;
  let searchTemplate: string | null = null;

  for (const l of headLinks) {
    const relL = l.rel.toLowerCase();
    if (relL === 'next' && !nextPath) {
      const resolved = resolveCalibreOpdsUrl(server, l.href, currentPath);
      if (resolved) nextPath = resolved.path;
    } else if ((relL === 'previous' || relL === 'prev') && !prevPath) {
      const resolved = resolveCalibreOpdsUrl(server, l.href, currentPath);
      if (resolved) prevPath = resolved.path;
    } else if (relL === 'search' && l.href.includes('{searchTerms}')) {
      const resolved = resolveCalibreOpdsUrl(server, l.href, currentPath);
      if (resolved) searchTemplate = resolved.path;
    }
  }

  const navItems: CalibreNavItem[] = [];
  const books: CalibreBookItem[] = [];

  const entryRe = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  let em: RegExpExecArray | null;
  let seq = 0;

  while ((em = entryRe.exec(xml)) !== null) {
    seq++;
    const entryXml = em[1];
    const rawTitle = entryXml.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '';
    const title = unescapeXml(rawTitle);
    if (!title) continue;

    const rawId = entryXml.match(/<id[^>]*>([\s\S]*?)<\/id>/i)?.[1] ?? `entry-${seq}`;
    const id = unescapeXml(rawId) || `entry-${seq}`;

    const authorNames: string[] = [];
    const authorRe = /<author\b[^>]*>([\s\S]*?)<\/author>/gi;
    let am: RegExpExecArray | null;
    while ((am = authorRe.exec(entryXml)) !== null) {
      const nameRaw = am[1].match(/<name[^>]*>([\s\S]*?)<\/name>/i)?.[1] ?? '';
      const cleanName = unescapeXml(nameRaw);
      if (cleanName) authorNames.push(cleanName);
    }
    const author = authorNames.length > 0 ? authorNames.join(', ') : 'Unknown Author';

    const rawSummary =
      entryXml.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i)?.[1] ??
      entryXml.match(/<content[^>]*>([\s\S]*?)<\/content>/i)?.[1] ??
      '';
    const summary = unescapeXml(rawSummary);

    const entryLinks = extractLinkTags(entryXml);

    // 1. Check for Folio-compatible downloadable book link (EPUB > PDB > TXT > XTC)
    let bestAcq: {
      link: ParsedLinkTag;
      ext: '.epub' | '.pdb' | '.txt' | '.xtc';
      label: string;
      priority: number;
    } | null = null;
    let bestNav: ParsedLinkTag | null = null;

    for (const l of entryLinks) {
      const fmt = detectBookFormat(l);
      if (fmt) {
        if (!bestAcq || fmt.priority < bestAcq.priority) {
          bestAcq = { link: l, ...fmt };
        }
        continue;
      }

      const typeL = l.type.toLowerCase();
      const relL = l.rel.toLowerCase();
      if (
        !bestNav &&
        (typeL.includes('application/atom+xml') ||
          relL === 'subsection' ||
          relL.includes('opds-spec.org/sort/') ||
          relL.includes('opds-spec.org/crawlable'))
      ) {
        bestNav = l;
      }
    }

    if (bestAcq) {
      const resolved = resolveCalibreOpdsUrl(server, bestAcq.link.href, currentPath);
      if (resolved) {
        books.push({
          id,
          title,
          author,
          summary,
          ext: bestAcq.ext,
          formatLabel: bestAcq.label,
          downloadPath: resolved.path,
          downloadUrl: resolved.url,
          destPath: buildCalibreDestPath(title, author, bestAcq.ext, String(seq)),
        });
      }
    } else if (bestNav) {
      const resolved = resolveCalibreOpdsUrl(server, bestNav.href, currentPath);
      if (resolved) {
        navItems.push({
          title,
          subtitle: summary,
          path: resolved.path,
          url: resolved.url,
        });
      }
    }
  }

  return {
    title: feedTitle,
    navItems,
    books,
    nextPath,
    prevPath,
    searchTemplate,
  };
}

export async function fetchCalibreOpdsFeed(
  server: NormalizedCalibreServer,
  path: string,
  options?: {
    username?: string;
    password?: string;
    signal?: AbortSignal;
  }
): Promise<CalibreOpdsFeed> {
  const resolved = resolveCalibreOpdsUrl(server, path);
  if (!resolved) {
    throw new Error('Blocked untrusted Calibre redirect address.');
  }

  const headers: Record<string, string> = {
    Accept: 'application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5',
  };
  const auth = encodeBasicAuthHeader(options?.username ?? '', options?.password ?? '');
  if (auth) {
    headers.Authorization = auth;
  }

  let resp: Response;
  try {
    resp = await fetch(resolved.url, {
      headers,
      signal: options?.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    const isHttpsPage =
      typeof window !== 'undefined' && window.location?.protocol === 'https:';
    if (isHttpsPage && !server.ssl) {
      throw new Error(
        'Browser blocked HTTP LAN request from HTTPS page. Playdate hardware connects directly over Wi-Fi without CORS or HTTPS limits.'
      );
    }
    throw new Error(
      'Browser could not reach server (check URL or CORS). Playdate hardware connects directly over local Wi-Fi.'
    );
  }

  if (resp.status === 401) {
    throw new Error('Authentication required (HTTP 401). Add username & password in Server tab.');
  }
  if (!resp.ok) {
    throw new Error(`Calibre server returned HTTP ${resp.status}.`);
  }

  const xml = await resp.text();
  const parsed = parseCalibreOpdsXml(xml, server, resolved.path);
  if (!parsed) {
    throw new Error('Server did not return a valid Calibre OPDS XML catalogue.');
  }
  return parsed;
}
