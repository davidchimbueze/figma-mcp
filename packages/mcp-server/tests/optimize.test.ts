import { describe, it, expect } from "vitest";
import {
  compactJson,
  pruneNodeData,
  parseToolProfiles,
  shouldRegisterTool,
} from "../src/optimize.js";

describe("Token Optimization Helpers", () => {
  it("compactJson omits indentation whitespace", () => {
    const out = compactJson({ ok: true, nested: { id: "1:2", items: [1, 2] } });
    expect(out).toBe('{"ok":true,"nested":{"id":"1:2","items":[1,2]}}');
    expect(out.includes("\n")).toBe(false);
  });

  it("pruneNodeData strips default values and empty noisy arrays", () => {
    const node = {
      id: "1:10",
      name: "Card",
      type: "FRAME",
      visible: true,
      locked: false,
      opacity: 1,
      effects: [],
      reactions: [],
      strokes: [],
      boundVariables: {},
      width: 320,
      height: 120,
      children: [],
    };

    const pruned = pruneNodeData(node) as Record<string, unknown>;
    expect(pruned).toEqual({
      id: "1:10",
      name: "Card",
      type: "FRAME",
      width: 320,
      height: 120,
    });
  });

  it("pruneNodeData preserves non-default visibility, opacity, and locked", () => {
    const node = {
      id: "1:11",
      name: "Overlay",
      type: "RECTANGLE",
      visible: false,
      locked: true,
      opacity: 0.5,
    };

    expect(pruneNodeData(node)).toEqual(node);
  });

  it("pruneNodeData enforces maxDepth and replaces deeper children with childrenCount", () => {
    const tree = {
      id: "1:1",
      name: "Screen",
      type: "FRAME",
      children: [
        {
          id: "1:2",
          name: "Header",
          type: "FRAME",
          children: [
            { id: "1:3", name: "Title", type: "TEXT" },
            { id: "1:4", name: "Icon", type: "VECTOR" },
          ],
        },
      ],
    };

    const pruned = pruneNodeData(tree, { maxDepth: 1 }) as any;
    expect(pruned.children).toHaveLength(1);
    expect(pruned.children[0].id).toBe("1:2");
    expect(pruned.children[0].children).toBeUndefined();
    expect(pruned.children[0].childrenCount).toBe(2);
  });

  it("pruneNodeData projects requested fields while keeping id, name, type", () => {
    const node = {
      id: "2:1",
      name: "CTA",
      type: "FRAME",
      width: 200,
      height: 48,
      cornerRadius: 12,
      fills: [{ type: "SOLID" }],
    };

    expect(pruneNodeData(node, { fields: ["width", "height"] })).toEqual({
      id: "2:1",
      name: "CTA",
      type: "FRAME",
      width: 200,
      height: 48,
    });
  });

  it("parseToolProfiles returns null by default and parses --tools / MCP_TOOLS", () => {
    expect(parseToolProfiles(["node", "index.js"], {})).toBeNull();
    expect(parseToolProfiles(["node", "index.js", "--tools=all"], {})).toBeNull();

    const fromArg = parseToolProfiles(["node", "index.js", "--tools=design,audit"], {});
    expect(fromArg).not.toBeNull();
    expect(shouldRegisterTool("get_figma_status", fromArg)).toBe(true); // core always included
    expect(shouldRegisterTool("generate_ui_tree", fromArg)).toBe(true);
    expect(shouldRegisterTool("lint_design_compliance", fromArg)).toBe(true);
    expect(shouldRegisterTool("create_sticky_note", fromArg)).toBe(false);

    const fromEnv = parseToolProfiles(["node", "index.js"], { MCP_TOOLS: "figjam" });
    expect(shouldRegisterTool("create_sticky_note", fromEnv)).toBe(true);
    expect(shouldRegisterTool("create_slide", fromEnv)).toBe(false);
  });
});
