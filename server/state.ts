import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DeviceSummary } from "../shared/types";

export const PAIRING_TTL_MS = 10 * 60 * 1000;
export const ACCESS_WRITE_MIN_MS = 5 * 60 * 1000;
const DEVICE_NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._*'-]{0,31}$/u;

export interface PairingState {
  code: string;
  createdAt: string;
  expiresAt: string;
}

export interface StoredDevice {
  id: string;
  name: string;
  hash: string;
  createdAt: string;
  lastAccessAt: string | null;
  revokedAt: string | null;
}

export interface StoredSecrets {
  githubToken?: string;
  webhookPushToken?: string;
  webhookPullToken?: string;
  extraQuotaToken?: string;
  extraQuotaTokens?: Record<string, string>;
}

export function resolveFeedToken(
  secrets: StoredSecrets,
  feedId: string,
  isSingleLegacy = false,
): string | undefined {
  const perFeed = secrets.extraQuotaTokens?.[feedId]?.trim();
  if (perFeed) return perFeed;
  if (feedId === "legacy" || isSingleLegacy) {
    const legacy = secrets.extraQuotaToken?.trim();
    if (legacy) return legacy;
  }
  return undefined;
}

export interface CloudMetaState {
  autoGistId?: string;
  lastPushAt?: string | null;
  lastPushOk?: boolean | null;
  lastPushError?: string;
  lastPushHash?: string;
}

export interface PluginPersistedState {
  version: 1;
  pairing: PairingState;
  paired: Array<{ at: string; address: string; name: string }>;
  devices: StoredDevice[];
  secrets: StoredSecrets;
  cloudMeta: CloudMetaState;
}

export function resolvePluginDataDir(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  const paseoHome = env.PASEO_HOME?.trim() || path.join(home, ".paseo");
  return path.join(paseoHome, "plugin-data", "iphone-token-widget");
}

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function newPairingCode(): string {
  return randomBytes(12).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(String(token), "utf8").digest("hex");
}

export function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function sanitizeDeviceName(value: unknown, fallback = "iPhone"): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return DEVICE_NAME_RE.test(trimmed) ? trimmed : fallback;
}

const writeQueues = new Map<string, Promise<void>>();

export async function writeAtomicJson(file: string, data: unknown, mode = 0o600): Promise<void> {
  const previous = writeQueues.get(file) ?? Promise.resolve();
  const next = previous.then(async () => {
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(temp, JSON.stringify(data, null, 2), { encoding: "utf8", mode });
    try {
      await rename(temp, file);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  });
  writeQueues.set(
    file,
    next.catch(() => {}),
  );
  return next;
}

export async function readJsonFile<T>(file: string): Promise<T | null> {
  try {
    const raw = await readFile(file, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function rotatePairing(state: PluginPersistedState, now = Date.now()): PairingState {
  state.pairing = {
    code: newPairingCode(),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + PAIRING_TTL_MS).toISOString(),
  };
  return state.pairing;
}

export function pairingUsable(state: PluginPersistedState, code: string, now = Date.now()): boolean {
  const pairing = state.pairing;
  if (!code || !pairing?.code) return false;
  if (!sameSecret(pairing.code, code)) return false;
  const expires = Date.parse(pairing.expiresAt || "");
  return Number.isFinite(expires) && expires > now;
}

export function pairingExpiresInSec(state: PluginPersistedState, now = Date.now()): number {
  const expires = Date.parse(state.pairing?.expiresAt || "");
  if (!Number.isFinite(expires)) return 0;
  return Math.max(0, Math.round((expires - now) / 1000));
}

export function addDevice(
  state: PluginPersistedState,
  input: { name?: unknown; token: string; now?: number },
): StoredDevice {
  const now = input.now ?? Date.now();
  const device: StoredDevice = {
    id: randomBytes(6).toString("base64url"),
    name: sanitizeDeviceName(input.name),
    hash: hashToken(input.token),
    createdAt: new Date(now).toISOString(),
    lastAccessAt: null,
    revokedAt: null,
  };
  state.devices.push(device);
  return device;
}

export function verifyDeviceToken(state: PluginPersistedState, token: string): StoredDevice | null {
  if (!token) return null;
  const target = hashToken(token);
  for (const device of state.devices) {
    if (!device || device.revokedAt) continue;
    if (device.hash && sameSecret(device.hash, target)) return device;
  }
  return null;
}

export function deviceOfToken(state: PluginPersistedState, token: string): StoredDevice | null {
  if (!token) return null;
  const target = hashToken(token);
  for (const device of state.devices) {
    if (device?.hash && sameSecret(device.hash, target)) return device;
  }
  return null;
}

export function noteDeviceAccess(device: StoredDevice, now = Date.now()): boolean {
  const last = Date.parse(device.lastAccessAt || "");
  if (Number.isFinite(last) && now - last < ACCESS_WRITE_MIN_MS) return false;
  device.lastAccessAt = new Date(now).toISOString();
  return true;
}

export function notePairing(state: PluginPersistedState, address: string, name: string): void {
  state.paired = [
    { at: new Date().toISOString(), address: String(address || ""), name: String(name || "") },
    ...(state.paired || []),
  ].slice(0, 10);
}

export function revokeDevice(state: PluginPersistedState, id: string): StoredDevice | null {
  const device = state.devices.find((entry) => entry.id === id);
  if (!device) return null;
  if (!device.revokedAt) device.revokedAt = new Date().toISOString();
  return device;
}

export function renameDevice(state: PluginPersistedState, id: string, name: string): StoredDevice | null {
  const device = state.devices.find((entry) => entry.id === id);
  if (!device) return null;
  device.name = sanitizeDeviceName(name, device.name);
  return device;
}

export function deleteDevice(state: PluginPersistedState, id: string): StoredDevice | null {
  const index = state.devices.findIndex((entry) => entry.id === id);
  if (index < 0) return null;
  const [removed] = state.devices.splice(index, 1);
  return removed ?? null;
}

export function deviceList(state: PluginPersistedState): DeviceSummary[] {
  return (state.devices || []).map((device) => ({
    id: device.id,
    name: device.name,
    createdAt: device.createdAt || null,
    lastAccessAt: device.lastAccessAt || null,
    revokedAt: device.revokedAt || null,
  }));
}

export async function ensureState(file: string, now = Date.now()): Promise<PluginPersistedState> {
  const saved = await readJsonFile<Partial<PluginPersistedState>>(file);
  if (saved && saved.version === 1) {
    const state: PluginPersistedState = {
      version: 1,
      pairing:
        saved.pairing && typeof saved.pairing.code === "string" && saved.pairing.code
          ? saved.pairing
          : {
              code: newPairingCode(),
              createdAt: new Date(now).toISOString(),
              expiresAt: new Date(now + PAIRING_TTL_MS).toISOString(),
            },
      paired: Array.isArray(saved.paired) ? saved.paired : [],
      devices: Array.isArray(saved.devices) ? saved.devices : [],
      secrets: saved.secrets && typeof saved.secrets === "object" ? saved.secrets : {},
      cloudMeta: saved.cloudMeta && typeof saved.cloudMeta === "object" ? saved.cloudMeta : {},
    };
    if (!state.pairing.expiresAt) {
      const born = Date.parse(state.pairing.createdAt || "") || now;
      state.pairing.expiresAt = new Date(born + PAIRING_TTL_MS).toISOString();
    }
    const rawSecrets = state.secrets as Record<string, unknown>;
    if ("zhipuApiKey" in rawSecrets) {
      delete rawSecrets.zhipuApiKey;
      await writeAtomicJson(file, state);
    }
    return state;
  }
  const fresh: PluginPersistedState = {
    version: 1,
    pairing: {
      code: newPairingCode(),
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + PAIRING_TTL_MS).toISOString(),
    },
    paired: [],
    devices: [],
    secrets: {},
    cloudMeta: {},
  };
  await writeAtomicJson(file, fresh);
  return fresh;
}
