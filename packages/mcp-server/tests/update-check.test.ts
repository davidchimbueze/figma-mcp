import { describe, it, expect } from "vitest";
import { isNewerVersion, checkForPackageUpdate } from "../src/update-check.js";

describe("Update Check", () => {
  it("isNewerVersion compares major, minor, and patch accurately", () => {
    expect(isNewerVersion("2.1.0", "2.1.1")).toBe(true);
    expect(isNewerVersion("2.1.1", "2.2.0")).toBe(true);
    expect(isNewerVersion("2.1.1", "3.0.0")).toBe(true);
    expect(isNewerVersion("2.1.1", "2.1.1")).toBe(false);
    expect(isNewerVersion("2.1.1", "2.1.0")).toBe(false);
    expect(isNewerVersion("2.1.1", "1.9.9")).toBe(false);
  });

  it("checkForPackageUpdate returns UpdateInfo when a newer version exists", async () => {
    const mockFetch = (async () =>
      ({
        ok: true,
        json: async () => ({ version: "2.2.0" }),
      }) as Response) as typeof fetch;

    const info = await checkForPackageUpdate("2.1.1", "@chimbuezedavid/figma-mcp", mockFetch);
    expect(info).toEqual({
      current: "2.1.1",
      latest: "2.2.0",
      upgradeCommand: "npx -y @chimbuezedavid/figma-mcp@latest",
      note: "If the companion plugin changed, also re-import plugin-dist/manifest.json in Figma Desktop.",
    });
  });

  it("checkForPackageUpdate returns null when up to date or on network failure", async () => {
    const sameVersionFetch = (async () =>
      ({
        ok: true,
        json: async () => ({ version: "2.1.1" }),
      }) as Response) as typeof fetch;
    expect(await checkForPackageUpdate("2.1.1", "@chimbuezedavid/figma-mcp", sameVersionFetch)).toBeNull();

    const failingFetch = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    expect(await checkForPackageUpdate("2.1.1", "@chimbuezedavid/figma-mcp", failingFetch)).toBeNull();
  });
});
