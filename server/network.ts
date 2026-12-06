import { isIP } from "node:net";

const INTERNAL_SUFFIXES = [".localhost", ".local", ".lan", ".home.arpa", ".internal", ".ts.net"];

export const isLoopbackIPv4 = (ip: string): boolean => /^127\./.test(ip);
export const isPrivateIPv4 = (ip: string): boolean =>
  /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
export const isTailnetIPv4 = (ip: string): boolean =>
  /^100\.(?:6[4-9]|[789]\d|1[01]\d|12[0-7])\./.test(ip);
export const isLinkLocalIPv4 = (ip: string): boolean => /^169\.254\./.test(ip);
export const isUlaIPv6 = (ip: string): boolean => /^f[cd][0-9a-f]{2}:/i.test(ip);
export const isLinkLocalIPv6 = (ip: string): boolean => /^fe[89ab][0-9a-f]:/i.test(ip);

export const isTrustedIPv4 = (ip: string): boolean =>
  isLoopbackIPv4(ip) || isPrivateIPv4(ip) || isTailnetIPv4(ip) || isLinkLocalIPv4(ip);

export const isTrustedIPv6 = (ip: string): boolean =>
  ip === "::1" || isUlaIPv6(ip) || isLinkLocalIPv6(ip);

export function plainHost(host: string): string {
  return String(host || "")
    .toLowerCase()
    .replace(/^\[/, "")
    .replace(/\]$/, "");
}

export function isInternalName(host: string): boolean {
  const name = plainHost(host).replace(/\.$/, "");
  if (!name) return false;
  if (!name.includes(".")) return true;
  return INTERNAL_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

export function isTrustedAddress(host: string): boolean {
  const name = plainHost(host);
  const kind = isIP(name);
  if (kind === 4) return isTrustedIPv4(name);
  if (kind === 6) return isTrustedIPv6(name);
  return isInternalName(name);
}

export function defaultPort(scheme: string): number {
  return scheme === "https:" ? 443 : 80;
}

const PLAIN_TEXT_REFUSAL =
  "Plaintext HTTP on a public address is refused because tokens would travel unencrypted. Use HTTPS or a trusted private/Tailscale address.";

export type UrlCheckResult =
  | {
      ok: true;
      empty: true;
      url: "";
      origin: "";
      name: "";
      port: 0;
      scheme: "";
      secure: false;
    }
  | {
      ok: true;
      empty: false;
      url: string;
      origin: string;
      name: string;
      port: number;
      scheme: "http:" | "https:";
      secure: boolean;
    }
  | {
      ok: false;
      empty: false;
      error: string;
    };

/**
 * Validates a direct-mode external URL (custom HTTPS reverse proxy, Tailscale, or LAN).
 * Matches the Scriptable installer rules so client and server agree.
 */
export function checkExternalURL(value: unknown): UrlCheckResult {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) {
    return { ok: true, empty: true, url: "", origin: "", name: "", port: 0, scheme: "", secure: false };
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, empty: false, error: "Not a valid URL." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, empty: false, error: "Only http and https URLs are supported." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, empty: false, error: "URL must not contain embedded credentials." };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, empty: false, error: "URL must not contain query parameters or fragments." };
  }
  if (parsed.pathname && parsed.pathname !== "/") {
    return {
      ok: false,
      empty: false,
      error: "Custom paths are not supported for direct mode; map a dedicated hostname root to this plugin.",
    };
  }
  const host = plainHost(parsed.hostname);
  if (!host) return { ok: false, empty: false, error: "URL has no hostname." };
  const port = parsed.port ? Number(parsed.port) : defaultPort(parsed.protocol);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, empty: false, error: "Invalid port number." };
  }
  if (parsed.protocol === "http:" && !isTrustedAddress(host)) {
    return { ok: false, empty: false, error: PLAIN_TEXT_REFUSAL };
  }
  const url = `${parsed.protocol}//${parsed.host}`;
  return {
    ok: true,
    empty: false,
    url,
    origin: url,
    name: host,
    port,
    scheme: parsed.protocol,
    secure: parsed.protocol === "https:",
  };
}

/**
 * Validates a Cloud Snapshot Push/Pull URL (custom webhook or worker).
 * Allows HTTPS anywhere (paths and query strings permitted), and allows HTTP
 * strictly for loopback addresses (local tests/local proxies).
 */
export function checkCloudUrl(value: unknown): { ok: true; url: string } | { ok: false; error: string } {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return { ok: false, error: "URL is required." };
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, error: "Not a valid URL." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, empty: false, error: "Only https (or loopback http for testing) is supported." } as {
      ok: false;
      error: string;
    };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "URL must not contain embedded credentials." };
  }
  if (parsed.hash) {
    return { ok: false, error: "URL must not contain fragments." };
  }
  const host = plainHost(parsed.hostname);
  const loopback =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    (isIP(host) === 4 && isLoopbackIPv4(host)) ||
    (isIP(host) === 6 && (host === "::1" || host === "::ffff:127.0.0.1"));
  if (parsed.protocol === "http:" && !loopback) {
    return { ok: false, error: "Cloud snapshot endpoints must use HTTPS (cleartext HTTP is allowed only on loopback)." };
  }
  return { ok: true, url: parsed.toString() };
}

/**
 * Validates an optional external quota JSON feed URL (local/private gateway or HTTPS).
 * Paths and query strings are allowed; embedded credentials and public cleartext HTTP are refused.
 */
export function checkQuotaFeedUrl(
  value: unknown,
): { ok: true; empty: true; url: "" } | { ok: true; empty: false; url: string } | { ok: false; error: string } {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return { ok: true, empty: true, url: "" };
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return { ok: false, error: "Not a valid URL." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "Only http and https URLs are supported." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "URL must not contain embedded credentials." };
  }
  if (parsed.hash) {
    return { ok: false, error: "URL must not contain fragments." };
  }
  const host = plainHost(parsed.hostname);
  if (!host) {
    return { ok: false, error: "URL has no hostname." };
  }
  if (parsed.protocol === "http:" && !isTrustedAddress(host)) {
    return {
      ok: false,
      error: "Plaintext HTTP on a public host is refused. Use HTTPS or a local/private/Tailscale address.",
    };
  }
  return { ok: true, empty: false, url: parsed.toString() };
}
