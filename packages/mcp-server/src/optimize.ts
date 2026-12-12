/**
 * Token-optimization utilities for the Figma MCP Server:
 * 1. Compact JSON serialization (removes pretty-print whitespace).
 * 2. Recursive payload pruning & field projection for node trees.
 * 3. Optional `--tools` / `MCP_TOOLS` profile filtering to cut per-turn schema overhead.
 */

export interface PruneOptions {
  /** Maximum children nesting depth to keep (undefined = no extra truncation). */
  maxDepth?: number;
  /** Optional allowlist of node fields to retain (always keeps id, name, type). */
  fields?: string[];
  /** Internal recursion depth tracker. */
  currentDepth?: number;
}

const NOISY_EMPTY_ARRAY_KEYS = new Set([
  "effects",
  "reactions",
  "strokes",
  "exportSettings",
  "children",
  "styles",
]);

const ALWAYS_KEEP_HIERARCHY_KEYS = new Set(["id", "name", "type"]);

/**
 * Serialize tool output as compact single-line JSON to eliminate indentation token overhead.
 */
export function compactJson(data: unknown): string {
  return JSON.stringify(data);
}

/**
 * Prune default/empty properties and optionally enforce depth or field projection
 * on Figma node payloads returned to the LLM.
 */
export function pruneNodeData(value: unknown, options: PruneOptions = {}): unknown {
  const { maxDepth, fields, currentDepth = 0 } = options;
  const fieldSet = fields && fields.length > 0 ? new Set(fields) : null;

  if (value === null || value === undefined) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => pruneNodeData(item, { maxDepth, fields, currentDepth }));
  }

  if (typeof value !== "object") {
    return value;
  }

  const record = value as Record<string, unknown>;
  const isNodeLike = typeof record.id === "string" && typeof record.type === "string";
  const out: Record<string, unknown> = {};

  for (const [key, rawVal] of Object.entries(record)) {
    if (rawVal === undefined || rawVal === null) continue;

    // Strip redundant default booleans/numbers on node objects
    if (isNodeLike) {
      if (key === "visible" && rawVal === true) continue;
      if (key === "locked" && rawVal === false) continue;
      if (key === "opacity" && rawVal === 1) continue;
    }

    // Strip empty noisy arrays
    if (Array.isArray(rawVal) && rawVal.length === 0 && NOISY_EMPTY_ARRAY_KEYS.has(key)) {
      continue;
    }

    // Strip empty plain objects for boundVariables
    if (
      key === "boundVariables" &&
      typeof rawVal === "object" &&
      !Array.isArray(rawVal) &&
      Object.keys(rawVal as Record<string, unknown>).length === 0
    ) {
      continue;
    }

    // Enforce maxDepth on nested children
    if (key === "children" && Array.isArray(rawVal)) {
      if (maxDepth !== undefined && currentDepth >= maxDepth) {
        out.childrenCount = rawVal.length;
        continue;
      }
      out.children = rawVal.map((child) =>
        pruneNodeData(child, { maxDepth, fields, currentDepth: currentDepth + 1 })
      );
      continue;
    }

    // Apply field projection only to node-like objects (never strip top-level wrapper keys)
    if (fieldSet && isNodeLike && !ALWAYS_KEEP_HIERARCHY_KEYS.has(key) && !fieldSet.has(key)) {
      continue;
    }

    out[key] = pruneNodeData(rawVal, { maxDepth, fields, currentDepth });
  }

  return out;
}

/**
 * Tool profile groups for `--tools=<comma-separated-profiles>` or `MCP_TOOLS=...`.
 * `core` tools are always enabled when any profile filter is active.
 */
export const TOOL_PROFILES: Record<string, string[]> = {
  core: [
    "get_figma_status",
    "select_figma_file",
    "ping_figma",
    "get_document_info",
    "manage_page",
    "focus_viewport",
    "create_checkpoint",
    "restore_checkpoint",
  ],
  design: [
    "create_frame",
    "create_rectangle",
    "create_text",
    "set_autolayout",
    "update_node",
    "batch_update_nodes",
    "apply_typography_theme",
    "delete_nodes",
    "duplicate_node",
    "set_stroke",
    "set_text_content",
    "find_nodes",
    "inspect_node",
    "get_selection",
    "get_design_context",
    "generate_ui_tree",
    "plan_screen_architecture",
    "create_svg_icon",
    "create_ellipse",
    "create_component",
    "create_component_instance",
    "set_effects",
    "create_section",
    "set_image_fill",
  ],
  prototype: [
    "set_prototype_interaction",
    "set_flow_starting_point",
    "get_prototype_connections",
    "batch_link_prototype",
    "set_overlay_interaction",
  ],
  audit: [
    "lint_design_compliance",
    "generate_state_matrix",
    "audit_ux_heuristics",
    "validate_user_journey",
    "generate_interactive_variants",
    "lint_ux_microcopy",
  ],
  tokens: [
    "get_document_tokens",
    "create_variable_collection",
    "create_variable",
    "bind_variable",
    "get_variables",
    "set_explicit_variable_mode",
    "add_variable_mode",
    "set_variable_mode_action",
  ],
  figjam: [
    "create_sticky_note",
    "create_connector",
    "create_shape_with_text",
  ],
  slides: [
    "create_slide",
    "get_slide_grid",
  ],
  export: [
    "export_node_image",
    "export_tailwind_react",
  ],
  rest: [
    "rest_get_file",
    "rest_get_file_nodes",
    "rest_get_images",
    "rest_get_comments",
    "rest_post_comment",
    "rest_get_variables",
    "rest_get_components",
  ],
};

/**
 * Parse `--tools=...` CLI flag or `MCP_TOOLS` env var into an active profile set.
 * Returns `null` when all tools should be registered (default).
 */
export function parseToolProfiles(
  argv: string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env
): Set<string> | null {
  const arg = argv.find((a) => a.startsWith("--tools="));
  const raw = arg ? arg.slice("--tools=".length) : env.MCP_TOOLS;
  if (!raw || !raw.trim()) {
    return null;
  }

  const profiles = raw
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);

  if (profiles.length === 0 || profiles.includes("all")) {
    return null;
  }

  const active = new Set<string>(["core"]);
  for (const p of profiles) {
    if (p in TOOL_PROFILES) {
      active.add(p);
    }
  }
  return active;
}

/**
 * Check whether a tool should be registered given the active profile filter.
 */
export function shouldRegisterTool(
  toolName: string,
  activeProfiles: Set<string> | null
): boolean {
  if (!activeProfiles) return true;
  for (const profile of activeProfiles) {
    const tools = TOOL_PROFILES[profile];
    if (tools && tools.includes(toolName)) {
      return true;
    }
  }
  return false;
}
