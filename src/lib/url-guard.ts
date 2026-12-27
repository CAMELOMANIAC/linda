import { lookup } from "node:dns/promises";
import net from "node:net";

const BLOCKED_HOSTNAMES = new Set(["localhost", "ip6-localhost", "ip6-loopback"]);
const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal"];

export class UnsafeOutboundUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeOutboundUrlError";
  }
}

export function isPrivateUrlBlockingEnabled(): boolean {
  return process.env.LINDA_BLOCK_PRIVATE_URLS === "true";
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

export async function assertSafeOutboundUrl(
  rawUrl: string,
  options?: {
    enforce?: boolean;
    lookupFn?: (hostname: string) => Promise<string[]>;
  }
): Promise<URL> {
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
  if (!enforce) {
    return parsed;
  }

  const hostname = parsed.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");

  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    BLOCKED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    throw new UnsafeOutboundUrlError(
      "보안 정책(LINDA_BLOCK_PRIVATE_URLS)에 따라 내부망/사설 IP 주소로의 요청이 차단되었습니다."
    );
  }

  const ipVersion = net.isIP(hostname);
  if (ipVersion !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new UnsafeOutboundUrlError(
        "보안 정책(LINDA_BLOCK_PRIVATE_URLS)에 따라 내부망/사설 IP 주소로의 요청이 차단되었습니다."
      );
    }
    return parsed;
  }

  const lookupFn =
    options?.lookupFn ??
    (async (host: string) => {
      const records = await lookup(host, { all: true });
      return records.map((r) => r.address);
    });

  let addresses: string[];
  try {
    addresses = await lookupFn(hostname);
  } catch {
    throw new UnsafeOutboundUrlError(
      "보안 정책(LINDA_BLOCK_PRIVATE_URLS)에 따라 대상 호스트의 DNS 주소를 확인할 수 없습니다."
    );
  }

  if (!addresses || addresses.length === 0) {
    throw new UnsafeOutboundUrlError(
      "보안 정책(LINDA_BLOCK_PRIVATE_URLS)에 따라 내부망/사설 IP 주소로의 요청이 차단되었습니다."
    );
  }

  for (const addr of addresses) {
    if (isPrivateOrReservedIp(addr)) {
      throw new UnsafeOutboundUrlError(
        "보안 정책(LINDA_BLOCK_PRIVATE_URLS)에 따라 내부망/사설 IP 주소로의 요청이 차단되었습니다."
      );
    }
  }

  return parsed;
}

export async function assertSafeTaskAutomationUrls(
  task: {
    postActions?: Array<{ type: string; baseUrl?: string }>;
    codingAgent?: { baseUrl?: string } | null;
  },
  options?: {
    enforce?: boolean;
    lookupFn?: (hostname: string) => Promise<string[]>;
  }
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
