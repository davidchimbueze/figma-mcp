import { logger } from "./logger.js";

export interface UpdateInfo {
  current: string;
  latest: string;
  upgradeCommand: string;
  note: string;
}

let cachedUpdateInfo: UpdateInfo | null = null;

/**
 * Compare two SemVer strings (major.minor.patch) and return true if `latest` > `current`.
 */
export function isNewerVersion(current: string, latest: string): boolean {
  const parse = (v: string) =>
    v
      .replace(/^v/, "")
      .split("-")[0]
      .split(".")
      .map((n) => parseInt(n, 10) || 0);

  const [cMaj = 0, cMin = 0, cPat = 0] = parse(current);
  const [lMaj = 0, lMin = 0, lPat = 0] = parse(latest);

  if (lMaj !== cMaj) return lMaj > cMaj;
  if (lMin !== cMin) return lMin > cMin;
  return lPat > cPat;
}

/**
 * Query npm registry for the latest published version with a short timeout.
 * Never throws; returns null on network/timeout errors or when already up to date.
 */
export async function checkForPackageUpdate(
  currentVersion: string,
  packageName = "@chimbuezedavid/figma-mcp",
  fetchFn: typeof fetch = fetch
): Promise<UpdateInfo | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);

  try {
    const encoded = encodeURIComponent(packageName);
    const res = await fetchFn(`https://registry.npmjs.org/${encoded}/latest`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;

    const data = (await res.json()) as { version?: string };
    if (!data?.version || !isNewerVersion(currentVersion, data.version)) {
      return null;
    }

    return {
      current: currentVersion,
      latest: data.version,
      upgradeCommand: `npx -y ${packageName}@latest`,
      note: "If the companion plugin changed, also re-import plugin-dist/manifest.json in Figma Desktop.",
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fire-and-forget startup check that caches any available update for `get_figma_status`.
 */
export function startBackgroundUpdateCheck(currentVersion: string): void {
  if (process.env.VITEST || process.env.FIGMA_MCP_DISABLE_UPDATE_CHECK === "true") {
    return;
  }

  void checkForPackageUpdate(currentVersion).then((info) => {
    if (info) {
      cachedUpdateInfo = info;
      logger.warn(
        { current: info.current, latest: info.latest },
        `Update available for @chimbuezedavid/figma-mcp (${info.current} -> ${info.latest}). Run: ${info.upgradeCommand}`
      );
    }
  });
}

export function getCachedUpdateInfo(): UpdateInfo | null {
  return cachedUpdateInfo;
}
