declare const __FOLIO_VERSION__: string | undefined;

export function parsePdxInfoVersion(pdxInfoContent: string): string | null {
  const match = pdxInfoContent.match(/^\s*version\s*=\s*([^\r\n#]+)/m);
  if (!match) return null;
  const trimmed = match[1].trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function formatVersionLabel(version: string | null | undefined): string {
  const trimmed = (version ?? '').trim();
  if (!trimmed) return '';
  return /^v/i.test(trimmed) ? trimmed : `v${trimmed}`;
}

export const FOLIO_VERSION: string =
  typeof __FOLIO_VERSION__ === 'string' && __FOLIO_VERSION__.trim().length > 0
    ? __FOLIO_VERSION__.trim()
    : '1.1.6-a12';

export const FOLIO_VERSION_LABEL: string = formatVersionLabel(FOLIO_VERSION);
