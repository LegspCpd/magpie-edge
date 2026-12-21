/**
 * The settings document: magpie's `settings.json`, with the defaults the Go
 * app ships (`internal/settings/settings.go`, 333 fields there).
 *
 * Only the fields this deployment reads are named; everything else in a
 * document is kept as it is, so a settings.json moved from a machine
 * round-trips through here without losing what this port doesn't use yet.
 */
import type { Store } from "./types.js";

export interface Settings {
  theme?: string;
  language?: string;
  colorblind?: boolean;
  reduceMotion?: boolean;
  currency?: string;
  /** The gateway's port on a machine; "" on a deployment, where the address is the host's. */
  port?: number;
  /** Settings → Network and sharing → Share on local network. */
  lan?: boolean;
  /** Settings → Network and sharing → Require a key on this computer. */
  localKey?: boolean;
  /** Settings → Privacy & Security → Subscription accounts. */
  accountsDiscovery?: boolean;
  /** Settings → Privacy & Security → Mask secrets in prompts. */
  maskSecrets?: boolean;
  /** Settings → General → Show request content. */
  showRequestText?: boolean;
  [field: string]: unknown;
}

export function defaultSettings(): Settings {
  return {
    theme: "system",
    language: "",
    colorblind: false,
    reduceMotion: false,
    currency: "usd",
    lan: false,
    localKey: true,
    accountsDiscovery: false,
    maskSecrets: false,
    showRequestText: false,
  };
}

export async function saveSettings(store: Store, settings: Settings): Promise<void> {
  await store.put("settings.json", settings);
}

/**
 * `MAGPIE_SETTINGS` lets a deployment set fields the way `settings.json`
 * would: `{"theme":"dark","maskSecrets":true}`. The file wins over it, as a
 * user's own file wins over a default in the Go app.
 */
export function settingsFromEnv(raw: string | undefined): Settings | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Settings;
  } catch {
    return undefined;
  }
  return undefined;
}
