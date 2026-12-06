import { execCommand } from "@getpaseo/plugin/server";
import os from "node:os";
import type { LanCandidate, TailscalePeer } from "../shared/types";
import { isLinkLocalIPv4, isLinkLocalIPv6, isPrivateIPv4, isTailnetIPv4, isUlaIPv6 } from "./network";

export interface TailscaleDetection {
  installed: boolean;
  connected: boolean;
  ip: string;
  dnsName: string;
  iosPeers: TailscalePeer[];
  error: string;
}

export type TailscaleRunner = (args: string[], timeoutMs: number) => Promise<{ ok: boolean; stdout?: string; error?: string }>;

const isLoopback = (ip: string): boolean => ip === "127.0.0.1" || ip === "::1";
const isMulticast = (ip: string): boolean => /^224\./.test(ip) || /^ff[0-9a-f]{2}:/i.test(ip);

export function interfaceKind(name: string, addresses: os.NetworkInterfaceInfo[] = []): string {
  const text = name.toLowerCase();
  if (text.includes("tailscale") || addresses.some((entry) => isTailnetIPv4(entry.address))) return "tailscale";
  if (text.includes("loopback") || addresses.some((entry) => entry.internal)) return "loopback";
  if (/wi-?fi|wlan|wireless|airport|无线/.test(text)) return "wifi";
  if (
    /docker|veth|vmware|virtualbox|vethernet|hyper-?v|wsl|tun|tap|utun|bridge|virbr|hamachi|zerotier|npcap|vpn|virtual/.test(
      text,
    )
  ) {
    return "virtual";
  }
  if (/ethernet|以太网|eth\d|local area|本地连接/.test(text)) return "ethernet";
  return "other";
}

export function lanCandidates(list = os.networkInterfaces()): LanCandidate[] {
  const result: LanCandidate[] = [];
  for (const [name, entries] of Object.entries(list || {})) {
    if (!entries?.length) continue;
    const kind = interfaceKind(name, entries);
    if (kind !== "wifi" && kind !== "ethernet" && kind !== "other") continue;
    const addresses: string[] = [];
    for (const entry of entries) {
      const ip = String(entry.address || "");
      if (!ip || isLoopback(ip) || isLinkLocalIPv4(ip) || isLinkLocalIPv6(ip) || isMulticast(ip)) continue;
      if (isPrivateIPv4(ip) || isUlaIPv6(ip)) {
        addresses.push(ip);
      }
    }
    if (addresses.length > 0) {
      result.push({ name, kind, addresses });
    }
  }
  return result;
}

export function localTailnetIP(list = os.networkInterfaces()): string {
  for (const entries of Object.values(list || {})) {
    for (const entry of entries || []) {
      const ip = String(entry.address || "");
      if ((entry.family === "IPv4" || (entry.family as unknown) === 4) && isTailnetIPv4(ip)) {
        return ip;
      }
    }
  }
  return "";
}

function peerPath(peer: Record<string, unknown>): string {
  if (peer.Online === false) return "offline";
  if (peer.PeerRelay) return "relay";
  if (peer.CurAddr) return "direct";
  if (peer.Relay) return "derp";
  return "unknown";
}

function trimDot(value: unknown): string {
  return typeof value === "string" ? value.replace(/\.$/, "") : "";
}

async function defaultRunner(
  args: string[],
  timeoutMs: number,
): Promise<{ ok: boolean; stdout?: string; error?: string }> {
  try {
    const result = await execCommand("tailscale", args, { timeout: timeoutMs });
    return { ok: true, stdout: result.stdout };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function detectTailscale(
  daemonListenHint = "",
  runner: TailscaleRunner = defaultRunner,
): Promise<TailscaleDetection> {
  const ifaceIP = localTailnetIP();
  const hintMatch = /^(100\.(?:6[4-9]|[789]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})(?::\d+)?$/.exec(
    daemonListenHint.trim(),
  );
  const fallbackIP = ifaceIP || hintMatch?.[1] || "";

  const statusResult = await runner(["status", "--json"], 6_000);
  if (!statusResult.ok || !statusResult.stdout) {
    return {
      installed: Boolean(fallbackIP),
      connected: Boolean(fallbackIP),
      ip: fallbackIP,
      dnsName: "",
      iosPeers: [],
      error: fallbackIP ? "" : statusResult.error || "Tailscale not detected on this host.",
    };
  }

  try {
    const data = JSON.parse(statusResult.stdout) as {
      BackendState?: string;
      Self?: { TailscaleIPs?: unknown[]; DNSName?: string };
      Peer?: Record<string, Record<string, unknown>>;
    };
    const ips = Array.isArray(data.Self?.TailscaleIPs) ? data.Self.TailscaleIPs : [];
    const cliIP = ips.map(String).find((ip) => isTailnetIPv4(ip)) || "";
    const ip = cliIP || fallbackIP;
    const rawDns = trimDot(data.Self?.DNSName);
    const dnsName = rawDns.endsWith(".ts.net") ? rawDns : "";
    const backendState = String(data.BackendState || "");
    const connected = Boolean(ip) && (!backendState || backendState === "Running");

    const iosPeers: TailscalePeer[] = Object.values(data.Peer || {})
      .filter((peer) => peer?.OS === "iOS")
      .map((peer) => {
        const peerDns = trimDot(peer.DNSName);
        const label = peerDns.endsWith(".ts.net") ? peerDns.slice(0, -".ts.net".length).split(".")[0] : "";
        const host = trimDot(peer.HostName);
        const generic = !host || /^(localhost|device-of-shared-to-user)$/i.test(host);
        const name = label && generic ? label : host || label || "iPhone";
        const peerIps = Array.isArray(peer.TailscaleIPs)
          ? peer.TailscaleIPs.map(String).filter((candidate) => isTailnetIPv4(candidate))
          : [];
        return {
          name,
          ips: peerIps,
          path: peerPath(peer),
          online: peer.Online !== false,
        };
      });

    return {
      installed: true,
      connected,
      ip,
      dnsName,
      iosPeers,
      error: connected ? "" : backendState ? `Tailscale state: ${backendState}` : "Tailscale is not running.",
    };
  } catch {
    return {
      installed: Boolean(fallbackIP),
      connected: Boolean(fallbackIP),
      ip: fallbackIP,
      dnsName: "",
      iosPeers: [],
      error: fallbackIP ? "" : "Failed to parse tailscale status output.",
    };
  }
}
