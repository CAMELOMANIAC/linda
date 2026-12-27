import type { LookupAddress, LookupOptions } from "node:dns";
import { lookup } from "node:dns/promises";
import net from "node:net";
import { Agent } from "undici";

const BLOCKED_HOSTNAMES = new Set(["localhost", "ip6-localhost", "ip6-loopback"]);
const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal"];

const BLOCKED_PRIVATE_MSG =
  "보안 정책(LINDA_BLOCK_PRIVATE_URLS)에 따라 내부망/사설 IP 주소로의 요청이 차단되었습니다.";
const DNS_FAILED_MSG =
  "보안 정책(LINDA_BLOCK_PRIVATE_URLS)에 따라 대상 호스트의 DNS 주소를 확인할 수 없습니다.";

export class UnsafeOutboundUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeOutboundUrlError";
  }
}

export function isPrivateUrlBlockingEnabled(): boolean {
  const flag = process.env.LINDA_BLOCK_PRIVATE_URLS?.trim().toLowerCase();
  return flag !== "false" && flag !== "0";
}

function normalizeHostname(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
}

export function getAllowedPrivateHosts(): string[] {
  const raw = process.env.LINDA_ALLOWED_PRIVATE_HOSTS;
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => normalizeHostname(entry))
    .filter(Boolean);
}

export function isHostAllowlisted(
  hostname: string,
  allowlist?: string[]
): boolean {
  const normalized = normalizeHostname(hostname);
  if (!normalized) return false;
  const entries = (allowlist ?? getAllowedPrivateHosts())
    .map((entry) => normalizeHostname(entry))
    .filter(Boolean);
  return entries.some((entry) => {
    if (entry.startsWith("*.")) {
      const suffix = entry.slice(1); // e.g. ".corp.internal"
      return (
        suffix.length > 1 &&
        normalized.endsWith(suffix) &&
        normalized.length > suffix.length
      );
    }
    return normalized === entry;
  });
}

function parseIpv4(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => {
    if (!/^\d{1,3}$/.test(p)) return NaN;
    return Number(p);
  });
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function isPrivateIpv4(ip: string): boolean {
  const octets = parseIpv4(ip);
  if (!octets) return true;
  const [a, b] = octets;

  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224) return true; // multicast (224.0.0.0/4) & reserved (240.0.0.0/4)
  return false;
}

function expandIpv6(ip: string): number[] | null {
  const lower = ip.toLowerCase();
  // Strip zone id if present (e.g., fe80::1%eth0)
  const clean = lower.split("%")[0];

  // Convert trailing IPv4 dotted quad if present (e.g., ::ffff:169.254.169.254)
  const lastColon = clean.lastIndexOf(":");
  if (lastColon !== -1 && clean.includes(".")) {
    const ipv4Part = clean.slice(lastColon + 1);
    const octets = parseIpv4(ipv4Part);
    if (!octets) return null;
    const h1 = ((octets[0] << 8) | octets[1]).toString(16);
    const h2 = ((octets[2] << 8) | octets[3]).toString(16);
    return expandIpv6(`${clean.slice(0, lastColon)}:${h1}:${h2}`);
  }

  const sides = clean.split("::");
  if (sides.length > 2) return null;

  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(":");
    const out: number[] = [];
    for (const t of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(t)) return null;
      out.push(parseInt(t, 16));
    }
    return out;
  };

  if (sides.length === 1) {
    const groups = parseGroups(sides[0]);
    if (!groups || groups.length !== 8) return null;
    return groups;
  }

  const left = parseGroups(sides[0]);
  const right = parseGroups(sides[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isPrivateIpv6(ip: string): boolean {
  const groups = expandIpv6(ip);
  if (!groups) return true;

  // :: (unspecified) and ::1 (loopback)
  const allZeroPrefix = groups.slice(0, 7).every((g) => g === 0);
  if (allZeroPrefix && (groups[7] === 0 || groups[7] === 1)) {
    return true;
  }

  // IPv4-mapped IPv6 (::ffff:0:0/96)
  const isV4Mapped =
    groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
  if (isV4Mapped) {
    const a = (groups[6] >> 8) & 0xff;
    const b = groups[6] & 0xff;
    const c = (groups[7] >> 8) & 0xff;
    const d = groups[7] & 0xff;
    return isPrivateIpv4(`${a}.${b}.${c}.${d}`);
  }

  const first = groups[0];
  // fc00::/7 (Unique Local Addresses)
  if ((first & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (Link-Local)
  if ((first & 0xffc0) === 0xfe80) return true;
  // ff00::/8 (Multicast)
  if ((first & 0xff00) === 0xff00) return true;
  return false;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, "");
  const version = net.isIP(clean);
  if (version === 4) return isPrivateIpv4(clean);
  if (version === 6) return isPrivateIpv6(clean);
  return true;
}

export interface OutboundUrlGuardOptions {
  enforce?: boolean;
  allowlist?: string[];
  lookupFn?: (hostname: string) => Promise<string[]>;
}

export interface SafeFetchOptions extends OutboundUrlGuardOptions {
  fetchImpl?: typeof fetch;
}

function parseAndValidateStaticOutboundUrl(
  rawUrl: string,
  options?: OutboundUrlGuardOptions
): { parsed: URL; hostname: string; shouldPinDns: boolean } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new UnsafeOutboundUrlError("올바른 URL 형식이 아닙니다.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new UnsafeOutboundUrlError(
      "URL은 http:// 또는 https://로 시작해야 합니다."
    );
  }

  const enforce = options?.enforce ?? isPrivateUrlBlockingEnabled();
  const hostname = normalizeHostname(parsed.hostname);
  if (!enforce || isHostAllowlisted(hostname, options?.allowlist)) {
    return { parsed, hostname, shouldPinDns: false };
  }

  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    throw new UnsafeOutboundUrlError(BLOCKED_PRIVATE_MSG);
  }

  const ipVersion = net.isIP(hostname);
  if (ipVersion !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new UnsafeOutboundUrlError(BLOCKED_PRIVATE_MSG);
    }
    return { parsed, hostname, shouldPinDns: false };
  }

  return { parsed, hostname, shouldPinDns: true };
}

async function resolveAndValidateAddresses(
  hostname: string,
  lookupFn?: (hostname: string) => Promise<string[]>
): Promise<LookupAddress[]> {
  const resolver =
    lookupFn ??
    (async (host: string) => {
      const records = await lookup(host, { all: true });
      return records.map((r) => r.address);
    });

  let addresses: string[];
  try {
    addresses = await resolver(hostname);
  } catch {
    throw new UnsafeOutboundUrlError(DNS_FAILED_MSG);
  }

  if (!addresses || addresses.length === 0) {
    throw new UnsafeOutboundUrlError(BLOCKED_PRIVATE_MSG);
  }

  const validated: LookupAddress[] = [];
  for (const addr of addresses) {
    if (isPrivateOrReservedIp(addr)) {
      throw new UnsafeOutboundUrlError(BLOCKED_PRIVATE_MSG);
    }
    const clean = addr.trim().replace(/^\[|\]$/g, "");
    const family = net.isIP(clean);
    if (family !== 4 && family !== 6) {
      throw new UnsafeOutboundUrlError(BLOCKED_PRIVATE_MSG);
    }
    validated.push({ address: clean, family });
  }

  return validated;
}

function createPinnedAgent(
  lookupFn?: (hostname: string) => Promise<string[]>
): Agent {
  return new Agent({
    connect: {
      lookup(
        hostname: string,
        opts: LookupOptions,
        cb: (
          err: NodeJS.ErrnoException | null,
          address: string | LookupAddress[],
          family?: number
        ) => void
      ) {
        const normalized = normalizeHostname(hostname);
        if (
          !normalized ||
          BLOCKED_HOSTNAMES.has(normalized) ||
          BLOCKED_HOST_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
        ) {
          cb(new UnsafeOutboundUrlError(BLOCKED_PRIVATE_MSG), "");
          return;
        }

        const ipVersion = net.isIP(normalized);
        if (ipVersion !== 0) {
          if (isPrivateOrReservedIp(normalized)) {
            cb(new UnsafeOutboundUrlError(BLOCKED_PRIVATE_MSG), "");
            return;
          }
          if (opts.all) {
            cb(null, [{ address: normalized, family: ipVersion }]);
          } else {
            cb(null, normalized, ipVersion);
          }
          return;
        }

        resolveAndValidateAddresses(normalized, lookupFn)
          .then((records) => {
            const filtered =
              opts.family === 4 || opts.family === 6
                ? records.filter((r) => r.family === opts.family)
                : records;
            if (filtered.length === 0) {
              cb(new UnsafeOutboundUrlError(DNS_FAILED_MSG), "");
              return;
            }
            if (opts.all) {
              cb(null, filtered);
            } else {
              cb(null, filtered[0].address, filtered[0].family);
            }
          })
          .catch((err) => {
            cb(
              err instanceof Error
                ? err
                : new UnsafeOutboundUrlError(DNS_FAILED_MSG),
              ""
            );
          });
      },
    },
  });
}

let defaultPinnedAgent: Agent | null = null;

function getDefaultPinnedAgent(): Agent {
  if (!defaultPinnedAgent) {
    defaultPinnedAgent = createPinnedAgent();
  }
  return defaultPinnedAgent;
}

function extractUnsafeOutboundUrlError(
  err: unknown
): UnsafeOutboundUrlError | null {
  let current: unknown = err;
  for (let depth = 0; depth < 6 && current; depth++) {
    if (current instanceof UnsafeOutboundUrlError) {
      return current;
    }
    if (typeof current === "object" && "cause" in current) {
      current = (current as { cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return null;
}

export async function assertSafeOutboundUrl(
  rawUrl: string,
  options?: OutboundUrlGuardOptions
): Promise<URL> {
  const { parsed, hostname, shouldPinDns } = parseAndValidateStaticOutboundUrl(
    rawUrl,
    options
  );
  if (shouldPinDns) {
    await resolveAndValidateAddresses(hostname, options?.lookupFn);
  }
  return parsed;
}

export async function safeFetch(
  input: string | URL,
  init: RequestInit = {},
  options?: SafeFetchOptions
): Promise<Response> {
  const rawUrl = typeof input === "string" ? input : input.toString();
  const { parsed, shouldPinDns } = parseAndValidateStaticOutboundUrl(
    rawUrl,
    options
  );

  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  let customAgent: Agent | null = null;
  let dispatcher: Agent | undefined;

  if (shouldPinDns) {
    if (options?.lookupFn) {
      customAgent = createPinnedAgent(options.lookupFn);
      dispatcher = customAgent;
    } else {
      dispatcher = getDefaultPinnedAgent();
    }
  }

  const requestInit: RequestInit & { dispatcher?: Agent } = {
    ...init,
    redirect: "error",
    ...(dispatcher ? { dispatcher } : {}),
  };

  try {
    return await fetchFn(parsed.toString(), requestInit);
  } catch (err) {
    const unsafeErr = extractUnsafeOutboundUrlError(err);
    if (unsafeErr) {
      throw unsafeErr;
    }
    throw err;
  } finally {
    if (customAgent) {
      await customAgent.close().catch(() => {});
    }
  }
}

export async function assertSafeTaskAutomationUrls(
  task: {
    postActions?: Array<{ type: string; baseUrl?: string }>;
    codingAgent?: { baseUrl?: string } | null;
  },
  options?: OutboundUrlGuardOptions
): Promise<void> {
  if (Array.isArray(task.postActions)) {
    for (const action of task.postActions) {
      if (action.type === "create_issue" && action.baseUrl) {
        await assertSafeOutboundUrl(action.baseUrl, options);
      }
    }
  }
  if (task.codingAgent?.baseUrl) {
    await assertSafeOutboundUrl(task.codingAgent.baseUrl, options);
  }
}
