import { parse as parseDomain } from "tldts";

export interface ValidatedWebUrl {
  url: URL;
  hostname: string;
  registrableDomain: string;
  normalizedPath: string;
  normalizedEntryUrl: string;
}

const DISALLOWED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".arpa"];

function isAllowedPort(protocol: string, port: string): boolean {
  if (!port) return true;
  if (protocol === "http:" && port === "80") return true;
  if (protocol === "https:" && port === "443") return true;
  return false;
}

export function normalizeHostname(raw: string): string {
  return raw.trim().toLowerCase().replace(/\.+$/, "");
}

export function extractRegistrableDomain(rawHost: string): string | null {
  const hostname = normalizeHostname(rawHost);
  if (!hostname || hostname === "localhost") return null;
  if (DISALLOWED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) return null;
  if (/[/?#:@\s]/.test(hostname)) return null;

  const parsed = parseDomain(hostname, { allowPrivateDomains: false });
  if (!parsed.hostname || parsed.isIp || !parsed.domain || !parsed.publicSuffix) {
    return null;
  }
  if (parsed.hostname === parsed.publicSuffix) {
    return null;
  }
  return parsed.domain.toLowerCase();
}

export function validatePublicWebUrl(rawUrl: string): ValidatedWebUrl | null {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (!isAllowedPort(url.protocol, url.port)) return null;

  const hostname = normalizeHostname(url.hostname);
  const registrableDomain = extractRegistrableDomain(hostname);
  if (!registrableDomain) return null;

  url.hash = "";
  url.hostname = hostname;
  if ((url.protocol === "http:" && url.port === "80") || (url.protocol === "https:" && url.port === "443")) {
    url.port = "";
  }
  const normalizedPath = url.pathname.replace(/\/+$/, "");
  const normalizedEntryUrl = `${url.protocol}//${hostname}${normalizedPath || "/"}`;

  return {
    url,
    hostname,
    registrableDomain,
    normalizedPath,
    normalizedEntryUrl,
  };
}

export function validateSameRegistrableHost(
  rawHost: string,
  baseRegistrableDomain: string,
): string | null {
  const hostname = normalizeHostname(rawHost);
  const domain = extractRegistrableDomain(hostname);
  if (!domain || domain !== baseRegistrableDomain.toLowerCase()) {
    return null;
  }
  return hostname;
}

export function validateSameRegistrableUrl(
  rawUrl: string,
  baseRegistrableDomain: string,
): ValidatedWebUrl | null {
  const validated = validatePublicWebUrl(rawUrl);
  if (!validated) return null;
  if (validated.registrableDomain !== baseRegistrableDomain.toLowerCase()) {
    return null;
  }
  return validated;
}

export function isHostAllowedByWhitelist(hostname: string, allowedHosts: string[]): boolean {
  const normalized = normalizeHostname(hostname);
  if (!extractRegistrableDomain(normalized)) return false;
  for (const rawAllowed of allowedHosts) {
    const allowed = normalizeHostname(rawAllowed);
    if (!allowed) continue;
    if (normalized === allowed || normalized.endsWith(`.${allowed}`)) {
      return true;
    }
  }
  return false;
}

export function buildWebSourceCanonicalKey(
  tenantId: string,
  hostname: string,
  normalizedPath: string,
): string {
  const cleanHost = normalizeHostname(hostname);
  const cleanPath = normalizedPath.replace(/\/+$/, "");
  return `web:${tenantId}:${cleanHost}${cleanPath}`;
}
