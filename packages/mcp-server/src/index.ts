#!/usr/bin/env node
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { bridge } from "./bridge.js";
import { logger } from "./logger.js";
import { restClient } from "./rest-client.js";
import {
  compactJson,
  pruneNodeData,
  parseToolProfiles,
  shouldRegisterTool,
} from "./optimize.js";
import {
  startBackgroundUpdateCheck,
  getCachedUpdateInfo,
} from "./update-check.js";

const SERVER_VERSION = "2.1.1";

function loadServerIcons() {
  try {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const logoPath = path.resolve(__dirname, "../assets/logo.png");
    if (fs.existsSync(logoPath)) {
      const b64 = fs.readFileSync(logoPath).toString("base64");
      return [
        {
          src: `data:image/png;base64,${b64}`,
          mimeType: "image/png",
          sizes: ["128x128"],
        },
      ];
    }
  } catch {
    // Non-fatal if logo asset is unavailable
  }
  return undefined;
}

// Initialize the Figma MCP server
const server = new McpServer(
  {
    name: "figma-mcp",
    title: "Figma MCP",
    version: SERVER_VERSION,
    description:
      "Model Context Protocol server & Figma Desktop Companion Plugin by Chimbueze David",
    websiteUrl: "https://github.com/davidchimbueze/figma-mcp",
    icons: loadServerIcons(),
  },
  {
    instructions:
      "Token-efficiency rules: (1) Prefer generate_ui_tree, batch_update_nodes, and batch_link_prototype over single-node calls. (2) Inspect with get_design_context or inspect_node using shallow maxDepth (1-2) and fields projection rather than dumping full pages. (3) Do not re-read nodes after a write if the write already returned IDs. (4) Keep summaries concise; never echo raw node JSON.",
  }
);

const activeToolProfiles = parseToolProfiles();
startBackgroundUpdateCheck(SERVER_VERSION);
const registerTool = server.tool.bind(server);
server.tool = ((name: string, ...rest: unknown[]) => {
  if (!shouldRegisterTool(name, activeToolProfiles)) {
    return undefined as any;
  }
  return (registerTool as any)(name, ...rest);
}) as typeof server.tool;

// Tool: Check bridge status
server.tool(
  "get_figma_status",
  "Check whether the Figma Desktop companion plugin is connected, bridge mode (hub/spoke), and all open Figma tabs",
  {},
  async () => {
    const status = bridge.getStatus();
    const updateAvailable = getCachedUpdateInfo();
    return {
      content: [
        {
          type: "text",
          text: compactJson(updateAvailable ? { ...status, updateAvailable } : status),
        },
      ],
    };
  }
);

// Tool: Switch active Figma file when multiple tabs are connected
server.tool(
  "select_figma_file",
  "Switch the active target Figma document when multiple Figma tabs are connected to the bridge",
  {
    clientId: z.string().describe("The clientId of the connected Figma tab from get_figma_status"),
  },
  async ({ clientId }) => {
    const status = await bridge.selectActiveClient(clientId);
    return {
      content: [
        {
          type: "text",
          text: compactJson(status),
        },
      ],
    };
  }
);

// Tool: Ping Figma plugin to test latency and round-trip communication
server.tool(
  "ping_figma",
  "Ping the connected Figma companion plugin to verify live canvas communication",
  {
    message: z.string().optional().describe("Optional message to echo back"),
  },
  async ({ message }) => {
    const startTime = Date.now();
    const result = await bridge.sendCommand<{ echo?: string; timestamp: number }>("ping", {
      message: message || "Hello from MCP Server",
    });
    const roundtripMs = Date.now() - startTime;

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              status: "success",
              roundtripMs,
              response: result,
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

// Tool: Get Figma document details and current selection
server.tool(
  "get_document_info",
  "Retrieve the active Figma document name, all pages, current page, and currently selected nodes",
  {},
  async () => {
    const result = await bridge.sendCommand("get_document_info", {});
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Create a frame on the canvas or within a parent frame
server.tool(
  "create_frame",
  "Create a new frame (container or artboard) on the Figma canvas",
  {
    name: z.string().optional().describe("Name of the frame (e.g., 'Home Screen', 'Card')"),
    width: z.number().optional().describe("Width in pixels (defaults to 375 for mobile screens)"),
    height: z.number().optional().describe("Height in pixels (defaults to 812 for mobile screens)"),
    x: z.number().optional().describe("X coordinate on canvas"),
    y: z.number().optional().describe("Y coordinate on canvas"),
    fill: z.string().optional().describe("Hex color fill, e.g. '#FFFFFF' or '#F3F4F6'"),
    cornerRadius: z.number().optional().describe("Corner radius in pixels"),
    parentId: z.string().optional().describe("Parent Frame node ID, or omit for canvas root"),
  },
  async (params) => {
    const result = await bridge.sendCommand("create_frame", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Create a rectangle shape
server.tool(
  "create_rectangle",
  "Create a rectangle or box element (useful for cards, buttons, visual dividers)",
  {
    name: z.string().optional().describe("Name of the rectangle"),
    width: z.number().optional().describe("Width in pixels"),
    height: z.number().optional().describe("Height in pixels"),
    x: z.number().optional().describe("X coordinate"),
    y: z.number().optional().describe("Y coordinate"),
    fill: z.string().optional().describe("Hex color fill, e.g. '#3B82F6'"),
    cornerRadius: z.number().optional().describe("Corner radius in pixels"),
    parentId: z.string().optional().describe("Parent Frame node ID"),
  },
  async (params) => {
    const result = await bridge.sendCommand("create_rectangle", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Create a text layer
server.tool(
  "create_text",
  "Create a styled text element on the Figma canvas or inside a container. Strictly disallows emojis (use 'create_svg_icon' for vector icons). Automatically calculates and applies calibrated proportional leading (line-height) and optical tracking (letter-spacing) according to typographic hierarchy.",
  {
    text: z.string().describe("The text content to display (must NOT contain emojis; use clean UI copy)"),
    fontSize: z.number().optional().describe("Font size in pixels (defaults to 16)"),
    fontFamily: z.string().optional().describe("Font family (defaults to 'Inter')"),
    fontWeight: z.string().optional().describe("Font weight: 'Regular', 'Medium', 'Bold'"),
    fill: z.string().optional().describe("Text color in hex, e.g. '#111827'"),
    x: z.number().optional().describe("X coordinate"),
    y: z.number().optional().describe("Y coordinate"),
    width: z.number().optional().describe("Optional fixed width (auto-height wrapping)"),
    parentId: z.string().optional().describe("Parent Frame node ID"),
  },
  async (params) => {
    const result = await bridge.sendCommand("create_text", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Helper to resolve local file paths or base64 image strings into sanitized data URIs
function resolveLocalImage(imageStr?: string): string | undefined {
  if (!imageStr) return undefined;
  if (imageStr.startsWith("http://") || imageStr.startsWith("https://")) {
    return imageStr;
  }
  if (imageStr.startsWith("data:")) {
    // Strip extraneous whitespace/newlines from base64
    const [header, data] = imageStr.split(",");
    if (data) {
      return `${header},${data.replace(/\s+/g, "")}`;
    }
    return imageStr.replace(/\s+/g, "");
  }
  // Check local filesystem
  try {
    const cleanPath = imageStr.trim().replace(/^file:\/\/\/?/, "");
    if (fs.existsSync(cleanPath)) {
      const ext = path.extname(cleanPath).toLowerCase();
      let mime = "image/png";
      if (ext === ".jpg" || ext === ".jpeg") mime = "image/jpeg";
      else if (ext === ".svg") mime = "image/svg+xml";
      else if (ext === ".webp") mime = "image/webp";
      const buffer = fs.readFileSync(cleanPath);
      return `data:${mime};base64,${buffer.toString("base64")}`;
    }
  } catch (err: any) {
    logger.warn(`Could not resolve local image path "${imageStr}": ${err?.message || err}`);
  }
  return imageStr;
}

function resolveSpecImages(node: any) {
  if (!node || typeof node !== "object") return;
  if (typeof node.image === "string") {
    node.image = resolveLocalImage(node.image);
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      resolveSpecImages(child);
    }
  }
}

// Tool: Set AutoLayout on a Frame
server.tool(
  "set_autolayout",
  "Configure Flexbox/AutoLayout rules (direction, padding, gap, alignment, wrapping) on an existing frame",
  {
    nodeId: z.string().describe("The Frame node ID to apply AutoLayout to"),
    direction: z.enum(["HORIZONTAL", "VERTICAL", "NONE"]).describe("Layout direction"),
    spacing: z.number().optional().describe("Gap/spacing between child items in pixels"),
    padding: z.number().optional().describe("Uniform padding on all sides in pixels"),
    paddingTop: z.number().optional().describe("Top padding in pixels"),
    paddingBottom: z.number().optional().describe("Bottom padding in pixels"),
    paddingLeft: z.number().optional().describe("Left padding in pixels"),
    paddingRight: z.number().optional().describe("Right padding in pixels"),
    primaryAxisAlignItems: z
      .enum(["MIN", "CENTER", "MAX", "SPACE_BETWEEN"])
      .optional()
      .describe("Alignment along the primary axis"),
    counterAxisAlignItems: z
      .enum(["MIN", "CENTER", "MAX", "BASELINE"])
      .optional()
      .describe("Alignment along the cross axis"),
    primaryAxisSizing: z.enum(["FIXED", "AUTO"]).optional().describe("FIXED or AUTO (Hug)"),
    counterAxisSizing: z.enum(["FIXED", "AUTO"]).optional().describe("FIXED or AUTO (Hug)"),
    wrap: z.boolean().optional().describe("Enable multi-line flex wrapping (layoutWrap = 'WRAP') for pill/badge clouds"),
    counterAxisSpacing: z.number().optional().describe("Cross-axis gap between wrapped rows in pixels"),
  },
  async (params) => {
    const result = await bridge.sendCommand("set_autolayout", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

const updateNodePropsShape = {
  nodeId: z.string().describe("Target node ID"),
  name: z.string().optional().describe("New name for the node"),
  x: z.number().optional().describe("New X coordinate"),
  y: z.number().optional().describe("New Y coordinate"),
  width: z.number().optional().describe("New width in pixels"),
  height: z.number().optional().describe("New height in pixels"),
  fill: z.string().optional().describe("New hex color fill (e.g. '#FFFFFF')"),
  image: z.string().optional().describe("New image URL, local file path, or base64 data URI"),
  cornerRadius: z.number().optional().describe("New corner radius"),
  opacity: z.number().optional().describe("Opacity from 0 to 1"),
  visible: z.boolean().optional().describe("Visibility boolean"),
  layoutAlign: z.enum(["INHERIT", "STRETCH", "MIN", "CENTER", "MAX"]).optional().describe("Layout alignment in parent flex container"),
  layoutGrow: z.number().optional().describe("Flex grow factor (0 or 1)"),
  textAutoResize: z.enum(["NONE", "WIDTH_AND_HEIGHT", "HEIGHT", "TRUNCATE"]).optional().describe("Text auto-resize mode"),
  primaryAxisAlignItems: z.enum(["MIN", "CENTER", "MAX", "SPACE_BETWEEN"]).optional().describe("Primary axis alignment for frames"),
  counterAxisAlignItems: z.enum(["MIN", "CENTER", "MAX", "BASELINE"]).optional().describe("Counter axis alignment for frames"),
  itemSpacing: z.number().optional().describe("AutoLayout gap between children"),
  fontFamily: z.string().optional().describe("New font family for text nodes (e.g. 'Playfair Display', 'Inter')"),
  fontWeight: z.string().optional().describe("New font weight/style for text nodes (e.g. 'Bold', 'Regular', 'SemiBold')"),
  fontSize: z.number().optional().describe("New font size in pixels"),
};

// Tool: Update properties of an existing node
server.tool(
  "update_node",
  "Update dimensions, coordinates, fills, images (supports local file paths), corner radius, opacity, layout alignment, or text auto-resize of an existing node",
  updateNodePropsShape,
  async (params) => {
    if (params.image) {
      params.image = resolveLocalImage(params.image);
    }
    const result = await bridge.sendCommand("update_node", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Batch update multiple nodes in a single round-trip
server.tool(
  "batch_update_nodes",
  "Update multiple existing nodes in one tool call to minimize LLM round-trips",
  {
    updates: z
      .array(z.object(updateNodePropsShape))
      .min(1)
      .describe("List of node updates to apply"),
  },
  async ({ updates }) => {
    const results: Array<{ nodeId: string; ok: boolean; error?: string }> = [];
    for (const item of updates) {
      const payload = { ...item };
      if (payload.image) {
        payload.image = resolveLocalImage(payload.image);
      }
      try {
        await bridge.sendCommand("update_node", payload);
        results.push({ nodeId: payload.nodeId, ok: true });
      } catch (err) {
        results.push({
          nodeId: payload.nodeId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const failed = results.filter((r) => !r.ok).length;
    return {
      content: [
        {
          type: "text",
          text: compactJson({
            updated: results.length - failed,
            failed,
            results: failed > 0 ? results : undefined,
          }),
        },
      ],
    };
  }
);

// Tool: Apply typography theme across artboard
server.tool(
  "apply_typography_theme",
  "Batch apply heading and body typography system across all text nodes inside a frame or artboard",
  {
    rootNodeId: z.string().describe("Root frame or artboard ID (e.g. '16:506')"),
    headingFont: z.string().default("Playfair Display").describe("Font family for headings"),
    bodyFont: z.string().default("Inter").describe("Font family for body text, badges, and controls"),
  },
  async (params) => {
    const result = await bridge.sendCommand("apply_typography_theme", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Delete one or multiple nodes
server.tool(
  "delete_nodes",
  "Delete one or more nodes from the Figma canvas by their IDs",
  {
    nodeIds: z.array(z.string()).describe("Array of node IDs to remove"),
  },
  async (params) => {
    const result = await bridge.sendCommand("delete_nodes", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Duplicate a node
server.tool(
  "duplicate_node",
  "Duplicate an existing node or screen (e.g. for creating variant states for prototyping)",
  {
    nodeId: z.string().describe("ID of the node to duplicate"),
    offsetX: z.number().optional().describe("Horizontal offset for the duplicate (defaults to +40)"),
    offsetY: z.number().optional().describe("Vertical offset for the duplicate (defaults to 0)"),
    name: z.string().optional().describe("Optional new name for the duplicate"),
  },
  async (params) => {
    const result = await bridge.sendCommand("duplicate_node", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Set Stroke (border) on a node
server.tool(
  "set_stroke",
  "Add or update border stroke on a frame, card, button, or rectangle",
  {
    nodeId: z.string().describe("Target node ID"),
    color: z.string().describe("Hex stroke color (e.g. '#E2E8F0')"),
    weight: z.number().optional().describe("Stroke border width in pixels (defaults to 1)"),
    strokeAlign: z.enum(["INSIDE", "OUTSIDE", "CENTER"]).optional().describe("Border alignment"),
  },
  async (params) => {
    const result = await bridge.sendCommand("set_stroke", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Set Text Content
server.tool(
  "set_text_content",
  "Update the characters of an existing text layer. Emojis are strictly sanitized and proportional leading and tracking are automatically recalibrated.",
  {
    nodeId: z.string().describe("Text node ID"),
    text: z.string().describe("New text content (must NOT contain emojis)"),
  },
  async (params) => {
    const result = await bridge.sendCommand("set_text_content", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Find Nodes by name or type
server.tool(
  "find_nodes",
  "Search for nodes on the current page by name keyword or node type (FRAME, TEXT, RECTANGLE, etc.)",
  {
    query: z.string().optional().describe("Name substring to search for (case-insensitive)"),
    type: z.string().optional().describe("Node type filter (e.g., 'FRAME', 'TEXT', 'COMPONENT')"),
    limit: z.number().optional().describe("Max number of matches to return (defaults to 50)"),
  },
  async (params) => {
    const result = await bridge.sendCommand("find_nodes", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Manage Pages
server.tool(
  "manage_page",
  "Create a new page in the document or switch the active page",
  {
    action: z.enum(["create", "set_active"]).describe("Action to perform"),
    name: z.string().optional().describe("Page name to create or switch to"),
    pageId: z.string().optional().describe("Page ID to switch to"),
  },
  async (params) => {
    const result = await bridge.sendCommand("manage_page", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Export Node Image (returns real MCP image content block for visual inspection)
server.tool(
  "export_node_image",
  "Render a PNG screenshot of a frame, component, selection, or current page and return the image for visual inspection",
  {
    nodeId: z.string().optional().describe("Node ID to export (defaults to first selected node, or current page)"),
    scale: z.number().optional().describe("Export scale (defaults to 2 for sharp Retina display)"),
  },
  async (params) => {
    const result = await bridge.sendCommand<{
      nodeId: string;
      name: string;
      format: string;
      base64?: string;
      base64Data?: string;
    }>("export_node_image", params);

    const rawBase64 =
      result.base64 ||
      (result.base64Data ? result.base64Data.replace(/^data:image\/\w+;base64,/, "") : "");

    const content: Array<
      | { type: "text"; text: string }
      | { type: "image"; data: string; mimeType: string }
    > = [
      {
        type: "text",
        text: JSON.stringify(
          {
            nodeId: result.nodeId,
            name: result.name,
            format: result.format,
          },
          null,
          2
        ),
      },
    ];

    if (rawBase64) {
      content.push({
        type: "image",
        data: rawBase64,
        mimeType: "image/png",
      });
    }

    return { content };
  }
);

// Tool: Inspect a node
server.tool(
  "inspect_node",
  "Inspect detailed properties, layout settings, dimensions, and children of any node by ID",
  {
    nodeId: z.string().describe("The Figma node ID to inspect"),
    maxDepth: z.number().optional().describe("Maximum hierarchy depth to inspect (defaults to 2)"),
    fields: z.array(z.string()).optional().describe("Optional list of node fields to return (e.g. ['width','height','fills'])"),
  },
  async ({ nodeId, maxDepth = 2, fields }) => {
    const result = await bridge.sendCommand("inspect_node", { nodeId, maxDepth });
    return {
      content: [
        {
          type: "text",
          text: compactJson(pruneNodeData(result, { maxDepth, fields })),
        },
      ],
    };
  }
);

// Tool: Get current canvas selection
server.tool(
  "get_selection",
  "Inspect currently selected elements on the Figma canvas",
  {
    fields: z.array(z.string()).optional().describe("Optional list of node fields to return"),
  },
  async ({ fields }) => {
    const result = await bridge.sendCommand("get_selection", {});
    return {
      content: [
        {
          type: "text",
          text: compactJson(pruneNodeData(result, { fields })),
        },
      ],
    };
  }
);

// Tool: Get Design Context (Enterprise Data Minimization)
server.tool(
  "get_design_context",
  "Retrieve a token-efficient semantic outline of the active document page or a specific screen (screens, buttons, cards, inputs, and flow starting points) without heavy vector noise",
  {
    screenId: z.string().optional().describe("Optional Screen/Frame node ID to inspect. If omitted, outlines all screens on the current page."),
    maxDepth: z.number().optional().describe("Optional max child depth to return (defaults to 3)"),
    fields: z.array(z.string()).optional().describe("Optional list of node fields to retain"),
  },
  async ({ screenId, maxDepth = 3, fields }) => {
    const result = await bridge.sendCommand("get_design_context", { screenId });
    return {
      content: [
        {
          type: "text",
          text: compactJson(pruneNodeData(result, { maxDepth, fields })),
        },
      ],
    };
  }
);

// Tool: Declarative UI Screen Generator
server.tool(
  "generate_ui_tree",
  "Generate a complete UI screen or component hierarchy in a single atomic pass from a structured JSON specification. Enforces enterprise UI/UX & HCI standards: strictly disallows emojis (use 'create_svg_icon' for icons), snaps spacing to 8pt grid, enforces minimum 44px interactive touch targets per Apple HIG / WCAG (Fitts's Law), and applies calibrated typography leading and tracking.",
  {
    spec: z
      .record(z.any())
      .describe(
        "Declarative ScreenSpec object containing name, preset ('iPhone 16', 'Desktop', etc.), fill, padding, spacing, and children array with typed elements ('frame', 'card', 'button', 'text', 'divider', 'spacer') and optional 'tag' identifiers for interaction linking. Note: Do NOT use emojis in buttons or text."
      ),
  },
  async ({ spec }) => {
    let resolvedSpec = spec;
    if (spec.specFilePath) {
      const cleanPath = String(spec.specFilePath).trim().replace(/^file:\/\/\/?/, "");
      if (fs.existsSync(cleanPath)) {
        resolvedSpec = JSON.parse(fs.readFileSync(cleanPath, "utf-8"));
      } else {
        throw new Error(`ScreenSpec file not found at path: ${spec.specFilePath}`);
      }
    }
    resolveSpecImages(resolvedSpec);
    const result = await bridge.sendCommand("generate_ui_tree", resolvedSpec, 90000);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Plan Screen Architecture & Decompose Sequential Execution (Create or Edit)
server.tool(
  "plan_screen_architecture",
  "Architect and plan a multi-section UI screen creation OR design edit/refactor before code generation. Decomposes the UI into an ordered sequence of structured steps, establishes typography scale, 8pt grid dimensions, and layout constraints (wrapping, auto-layout directions, stretch alignment) to guarantee zero overflow/overlap. MANDATORY PROTOCOL GATE: Once this tool returns, the LLM MUST present the generated roadmap to the user for explicit confirmation before executing any canvas mutations.",
  {
    mode: z
      .enum(["create", "edit"])
      .default("create")
      .describe("Planning mode: 'create' for new screens from scratch, 'edit' for refactoring/improving existing nodes"),
    screenName: z.string().describe("Screen or component name, e.g. 'Institutional Consulting Landing Page' or 'Hero Section Refactor'"),
    preset: z
      .enum(["Desktop", "iPhone 16", "iPhone 16 Pro Max", "Android", "Tablet", "Custom"])
      .optional()
      .describe("Target frame preset (required for 'create', optional for 'edit')"),
    archetype: z
      .enum(["institutional", "modern-saas", "corporate", "creative-editorial"])
      .default("institutional")
      .describe("Typography archetype"),
    palette: z
      .object({
        background: z.string().optional().describe("Background hex, e.g. '#FBF9F5'"),
        surface: z.string().optional().describe("Surface/card hex, e.g. '#FFFFFF'"),
        primary: z.string().optional().describe("Primary brand color, e.g. '#0A192F'"),
        accent: z.string().optional().describe("Accent/gold color, e.g. '#C5A880'"),
        textPrimary: z.string().optional().describe("High-contrast text, e.g. '#0A192F'"),
        textSecondary: z.string().optional().describe("Muted copy, e.g. '#4A5568'"),
        border: z.string().optional().describe("Subtle border, e.g. '#E2DCD2'"),
      })
      .optional()
      .describe("Color token palette"),
    sections: z
      .array(
        z.object({
          id: z.string().describe("Unique section identifier (e.g. '01-hero')"),
          name: z.string().describe("Descriptive section name"),
          layout: z.enum(["horizontal", "vertical", "grid", "dual-column"]).describe("Layout pattern"),
          estimatedHeight: z.number().describe("Estimated height in pixels (8pt multiple)"),
          elements: z.array(z.string()).describe("Content items and elements in this section"),
          antiOverflowRules: z.array(z.string()).describe("Rules to eliminate overflow: e.g. 'wrap=true on tag cloud', 'text layoutAlign=STRETCH', 'crossAlignItems=min'"),
        })
      )
      .optional()
      .describe("Ordered array of sections to build sequentially (for 'create' mode)"),
    // Edit mode specific parameters
    targetNodeIds: z.array(z.string()).optional().describe("Figma node IDs to be edited/refactored (for 'edit' mode)"),
    refactorGoals: z.array(z.string()).optional().describe("Key refactoring objectives (e.g. 'Fix tag row overflow', 'Elevate typography to 8pt scale')"),
    changes: z
      .array(
        z.object({
          targetNodeId: z.string().describe("Specific node ID to modify"),
          nodeName: z.string().optional().describe("Name of the node in Figma"),
          action: z.enum([
            "modify_layout",
            "restyle_typography",
            "adjust_spacing",
            "insert_elements",
            "remove_elements",
            "fix_overflow",
            "replace_image",
          ]).describe("Type of refactoring action"),
          currentIssues: z.array(z.string()).describe("Observed defects (e.g. overlapping text, hardcoded width, missing wrap)"),
          proposedSolution: z.string().describe("Proposed structural/property modification"),
          proposedProperties: z.record(z.any()).optional().describe("Explicit properties to apply (e.g. { layoutWrap: 'WRAP', itemSpacing: 12 })"),
          antiRegressionRules: z.array(z.string()).describe("Rules to ensure parent/sibling frames do not break"),
        })
      )
      .optional()
      .describe("Ordered array of atomic modifications (for 'edit' mode)"),
  },
  async ({ mode, screenName, preset, archetype, palette, sections, targetNodeIds, refactorGoals, changes }) => {
    const widthMap: Record<string, number> = {
      Desktop: 1440,
      "iPhone 16": 393,
      "iPhone 16 Pro Max": 440,
      Android: 360,
      Tablet: 834,
      Custom: 1440,
    };
    const targetPreset = preset || "Desktop";
    const screenWidth = widthMap[targetPreset] || 1440;
    const contentMaxWidth = targetPreset === "Desktop" ? 1200 : screenWidth - 32;

    const fontPairing = {
      institutional: { heading: "Playfair Display", body: "Inter", accent: "Cinzel" },
      "modern-saas": { heading: "Inter", body: "Inter", accent: "Inter" },
      corporate: { heading: "Roboto", body: "Inter", accent: "Roboto Mono" },
      "creative-editorial": { heading: "Playfair Display", body: "Inter", accent: "Playfair Display" },
    }[archetype];

    const typographyScale = {
      display: { variant: "display-xl", size: 48, lineHeight: 56, weight: "Bold", role: "Hero headline" },
      sectionHeading: { variant: "h1", size: 30, lineHeight: 38, weight: "SemiBold", role: "Major section headers" },
      cardTitle: { variant: "h2", size: 24, lineHeight: 32, weight: "SemiBold", role: "Card titles & modal headers" },
      subheading: { variant: "subheading", size: 18, lineHeight: 26, weight: "Medium", role: "Pillar titles, lead paragraphs" },
      body: { variant: "body-md", size: 14, lineHeight: 22, weight: "Regular", role: "Descriptions, bullet points" },
      caption: { variant: "caption", size: 12, lineHeight: 16, weight: "Medium", role: "Metadata, pills, tags" },
    };

    const antiOverflowProtocol = [
      "1. Never use single-line textAutoResize in vertical cards or containers. Set text width='fill' or layoutAlign='STRETCH'.",
      "2. Any horizontal row of dynamic items (pills, badges, logos, metrics) must specify wrap=true and counterAxisSpacing=8.",
      "3. Multi-column sections with unequal heights must use crossAlignItems='min' (top-aligned) to prevent bottom card drift.",
      "4. All images must be resolved via local file paths or sanitized base64; fallbacks must use branded surface fills (#EDE8DC) instead of empty fills.",
    ];

    if (mode === "edit") {
      const editPlan = {
        meta: {
          mode: "edit",
          screenName,
          targetNodeIds: targetNodeIds || [],
          refactorGoals: refactorGoals || [],
          gridUnit: "8pt",
        },
        requiresUserConfirmation: true,
        executionGate: "LOCKED - Present this plan to the user and obtain explicit confirmation before executing canvas mutations.",
        confirmationPrompt: `Please confirm: Proceed with the ${changes?.length || 0}-step refactoring plan for '${screenName}'?`,
        typography: {
          archetype,
          fontPairing,
          scale: typographyScale,
        },
        antiOverflowProtocol,
        sequentialRoadmap: (changes || []).map((c, index) => ({
          step: index + 1,
          targetNodeId: c.targetNodeId,
          nodeName: c.nodeName || `Node ${c.targetNodeId}`,
          action: c.action,
          diagnosis: c.currentIssues,
          solution: c.proposedSolution,
          proposedProperties: c.proposedProperties || {},
          antiRegressionGuarantees: c.antiRegressionRules,
          executionInstruction: `Apply ${c.action} on node '${c.targetNodeId}' with constraints: ${c.proposedSolution}`,
        })),
      };

      return {
        content: [
          {
            type: "text",
            text: compactJson(editPlan),
          },
        ],
      };
    }

    // Default: "create" mode
    const totalEstimatedHeight = (sections || []).reduce((sum, s) => sum + s.estimatedHeight, 0);

    const blueprint = {
      meta: {
        mode: "create",
        screenName,
        preset: targetPreset,
        canvasWidth: screenWidth,
        contentMaxWidth,
        totalEstimatedHeight,
        gridUnit: "8pt",
      },
      requiresUserConfirmation: true,
      executionGate: "LOCKED - Present this plan to the user and obtain explicit confirmation before executing canvas mutations.",
      confirmationPrompt: `Please confirm: Proceed with generating the ${(sections || []).length}-section screen '${screenName}'?`,
      typography: {
        archetype,
        fontPairing,
        scale: typographyScale,
      },
      palette: palette || {
        background: "#FBF9F5",
        surface: "#FFFFFF",
        primary: "#0A192F",
        accent: "#C5A880",
        textPrimary: "#0A192F",
        textSecondary: "#4A5568",
        border: "#E2DCD2",
      },
      antiOverflowProtocol,
      sequentialRoadmap: (sections || []).map((s, index) => ({
        step: index + 1,
        sectionId: s.id,
        name: s.name,
        targetDimensions: { width: contentMaxWidth, estimatedHeight: s.estimatedHeight },
        layoutMode: s.layout,
        antiOverflowConstraints: s.antiOverflowRules,
        executionInstruction: `Generate section '${s.name}' as a vertical or horizontal container with width='fill' or ${contentMaxWidth}px, applying 8pt spacing and typography scale tokens.`,
      })),
    };

    return {
      content: [
        {
          type: "text",
          text: compactJson(blueprint),
        },
      ],
    };
  }
);

// Tool: Set Prototype Interaction
server.tool(
  "set_prototype_interaction",
  "Wire an interactive prototype transition from a clickable element (button, card) to a target screen or modal",
  {
    sourceNodeId: z.string().describe("The clickable node ID (e.g. button, icon, row)"),
    destinationNodeId: z.string().optional().describe("The destination Frame ID to navigate to"),
    triggerType: z
      .enum(["ON_CLICK", "ON_HOVER", "ON_PRESS", "ON_DRAG", "AFTER_TIMEOUT"])
      .optional()
      .describe("User trigger, defaults to ON_CLICK"),
    timeout: z.number().optional().describe("Timeout delay in milliseconds (for AFTER_TIMEOUT)"),
    navigation: z
      .enum(["NAVIGATE", "OVERLAY", "SWAP", "BACK", "CLOSE", "SCROLL_TO"])
      .optional()
      .describe("Navigation type, defaults to NAVIGATE"),
    transitionType: z
      .enum(["SMART_ANIMATE", "DISSOLVE", "SLIDE_IN", "MOVE_IN", "INSTANT"])
      .optional()
      .describe("Animation transition, defaults to SMART_ANIMATE"),
    direction: z.enum(["LEFT", "RIGHT", "TOP", "BOTTOM"]).optional().describe("Slide/move direction"),
    duration: z.number().optional().describe("Transition duration in seconds, defaults to 0.3"),
    easing: z
      .enum(["EASE_IN_AND_OUT", "EASE_IN", "EASE_OUT", "LINEAR"])
      .optional()
      .describe("Transition easing"),
    resetScrollPosition: z.boolean().optional().describe("Reset scroll position on destination"),
  },
  async (params) => {
    const result = await bridge.sendCommand("set_prototype_interaction", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Set Flow Starting Point
server.tool(
  "set_flow_starting_point",
  "Mark a screen frame as a named prototype flow starting point (e.g. 'Onboarding Flow', 'Purchase Flow')",
  {
    nodeId: z.string().describe("Frame node ID to designate as entrypoint"),
    name: z.string().describe("User-facing name of the prototype flow"),
  },
  async (params) => {
    const result = await bridge.sendCommand("set_flow_starting_point", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Get Prototype Connections & Flows
server.tool(
  "get_prototype_connections",
  "Inspect all flow starting points and interactive prototype wiring across the current page",
  {},
  async () => {
    const result = await bridge.sendCommand("get_prototype_connections", {});
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Batch Link Prototype
server.tool(
  "batch_link_prototype",
  "Link multiple prototype transitions in a single call (e.g. wiring up an entire user journey)",
  {
    links: z
      .array(
        z.object({
          sourceId: z.string().describe("Clickable node ID"),
          destinationId: z.string().describe("Target screen node ID"),
          trigger: z.enum(["ON_CLICK", "ON_HOVER", "ON_PRESS", "AFTER_TIMEOUT"]).optional(),
          timeout: z.number().optional(),
          transition: z.enum(["SMART_ANIMATE", "DISSOLVE", "SLIDE_IN", "MOVE_IN", "INSTANT"]).optional(),
          direction: z.enum(["LEFT", "RIGHT", "TOP", "BOTTOM"]).optional(),
        })
      )
      .describe("Array of prototype links to establish"),
  },
  async (params) => {
    const result = await bridge.sendCommand("batch_link_prototype", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Get Document Tokens
server.tool(
  "get_document_tokens",
  "Extract active design tokens from the document (local paint color styles, text typography styles, and effect styles)",
  {},
  async () => {
    const result = await bridge.sendCommand("get_document_tokens", {});
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Create SVG Icon
server.tool(
  "create_svg_icon",
  "Render and insert scalable SVG vector graphics (icons, logos, custom vector shapes) onto the canvas",
  {
    svg: z.string().describe("Raw SVG XML markup string"),
    name: z.string().optional().describe("Optional name for the created SVG frame/icon"),
    width: z.number().optional().describe("Optional target width in pixels"),
    height: z.number().optional().describe("Optional target height in pixels"),
    x: z.number().optional().describe("X coordinate on canvas"),
    y: z.number().optional().describe("Y coordinate on canvas"),
    fill: z.string().optional().describe("Optional hex color to tint vector elements (e.g. '#3B82F6')"),
    parentId: z.string().optional().describe("Optional parent frame ID to insert into"),
  },
  async (params) => {
    const result = await bridge.sendCommand("create_svg_icon", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Create Ellipse
server.tool(
  "create_ellipse",
  "Create an ellipse or circular shape node on the canvas (ideal for user avatars, status badges, circular buttons, and indicator dots)",
  {
    name: z.string().optional().describe("Name of the ellipse node"),
    width: z.number().optional().describe("Width in pixels (default: 100)"),
    height: z.number().optional().describe("Height in pixels (default: 100)"),
    x: z.number().optional().describe("X coordinate on canvas"),
    y: z.number().optional().describe("Y coordinate on canvas"),
    fill: z.string().optional().describe("Hex color fill (e.g. '#3B82F6')"),
    stroke: z
      .object({
        color: z.string().describe("Stroke hex color"),
        width: z.number().optional().describe("Stroke width in pixels"),
      })
      .optional()
      .describe("Optional border stroke"),
    parentId: z.string().optional().describe("Optional parent frame ID to insert into"),
  },
  async (params) => {
    const result = await bridge.sendCommand("create_ellipse", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Create Component
server.tool(
  "create_component",
  "Create a reusable Figma component master on the canvas, or convert an existing frame/node into a component",
  {
    name: z.string().describe("Component name (e.g. 'Button/Primary', 'Card/Product')"),
    width: z.number().optional().describe("Component width in pixels"),
    height: z.number().optional().describe("Component height in pixels"),
    x: z.number().optional().describe("X coordinate on canvas"),
    y: z.number().optional().describe("Y coordinate on canvas"),
    fill: z.string().optional().describe("Hex color fill"),
    cornerRadius: z.number().optional().describe("Corner radius"),
    fromNodeId: z.string().optional().describe("Optional ID of an existing node/frame to convert into a master component"),
    parentId: z.string().optional().describe("Optional parent frame or section ID"),
  },
  async (params) => {
    const result = await bridge.sendCommand("create_component", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Create Component Instance
server.tool(
  "create_component_instance",
  "Instantiate a reusable component instance from a master component ID, retaining link to the main component",
  {
    componentId: z.string().describe("Node ID of the master component to instantiate"),
    name: z.string().optional().describe("Optional override name for the instance"),
    x: z.number().optional().describe("X coordinate on canvas"),
    y: z.number().optional().describe("Y coordinate on canvas"),
    parentId: z.string().optional().describe("Optional parent frame ID to insert the instance into"),
  },
  async (params) => {
    const result = await bridge.sendCommand("create_component_instance", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Set Effects
server.tool(
  "set_effects",
  "Apply elevation shadows, inner shadows, and blurs to a node (DROP_SHADOW, INNER_SHADOW, LAYER_BLUR, BACKGROUND_BLUR)",
  {
    nodeId: z.string().describe("Target node ID to apply visual effects to"),
    effects: z
      .array(
        z.object({
          type: z.enum(["DROP_SHADOW", "INNER_SHADOW", "LAYER_BLUR", "BACKGROUND_BLUR"]).describe("Effect type"),
          color: z.string().optional().describe("Hex color with optional opacity (e.g. '#00000025') for shadows"),
          offset: z
            .object({
              x: z.number().describe("Horizontal offset"),
              y: z.number().describe("Vertical offset"),
            })
            .optional()
            .describe("Shadow offset"),
          radius: z.number().describe("Blur radius in pixels"),
          spread: z.number().optional().describe("Spread radius in pixels for shadows"),
          visible: z.boolean().optional().describe("Whether effect is visible (default: true)"),
        })
      )
      .describe("List of visual effects to apply"),
  },
  async (params) => {
    const result = await bridge.sendCommand("set_effects", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Create Section
server.tool(
  "create_section",
  "Create a Figma Section to organize related artboards, user journeys, or screen flows on the canvas",
  {
    name: z.string().describe("Section title (e.g. 'Authentication Flow', 'Settings')"),
    width: z.number().optional().describe("Width of the section container (default: 1200)"),
    height: z.number().optional().describe("Height of the section container (default: 800)"),
    x: z.number().optional().describe("X coordinate on canvas"),
    y: z.number().optional().describe("Y coordinate on canvas"),
    fill: z.string().optional().describe("Optional hex background fill color for section"),
    childNodeIds: z.array(z.string()).optional().describe("Optional array of frame/node IDs to place inside this section"),
  },
  async (params) => {
    const result = await bridge.sendCommand("create_section", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Focus Viewport
server.tool(
  "focus_viewport",
  "Pan and zoom the Figma canvas viewport to focus on specific nodes, with optional selection",
  {
    nodeIds: z.array(z.string()).describe("Array of node IDs to focus and zoom into"),
    select: z.boolean().optional().describe("Whether to also select the nodes (default: true)"),
  },
  async (params) => {
    const result = await bridge.sendCommand("focus_viewport", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Set Overlay Interaction
server.tool(
  "set_overlay_interaction",
  "Configure interactive overlay prototype interactions (modals, dialogs, bottom sheets, slide-over panels, and dropdowns)",
  {
    sourceNodeId: z.string().describe("Node ID that triggers the overlay (e.g. button or menu item)"),
    destinationNodeId: z.string().describe("Frame node ID to display as an overlay (e.g. modal or drawer)"),
    triggerType: z.enum(["ON_CLICK", "ON_HOVER", "ON_PRESS"]).optional().describe("Trigger type (default: ON_CLICK)"),
    position: z
      .enum(["CENTER", "TOP_LEFT", "TOP_CENTER", "TOP_RIGHT", "BOTTOM_LEFT", "BOTTOM_CENTER", "BOTTOM_RIGHT", "MANUAL"])
      .optional()
      .describe("Overlay alignment on screen (default: CENTER)"),
    closeOnClickOutside: z.boolean().optional().describe("Dismiss overlay when clicking outside backdrop (default: true)"),
    backgroundOverlay: z.boolean().optional().describe("Show dimming background backdrop (default: true)"),
    overlayColor: z.string().optional().describe("Hex backdrop overlay color (default: '#00000066')"),
    transitionType: z.enum(["SMART_ANIMATE", "DISSOLVE", "SLIDE_IN", "MOVE_IN", "INSTANT"]).optional().describe("Transition animation (default: DISSOLVE)"),
    direction: z.enum(["LEFT", "RIGHT", "TOP", "BOTTOM"]).optional().describe("Slide direction when using SLIDE_IN/MOVE_IN"),
    duration: z.number().optional().describe("Transition duration in seconds (default: 0.25)"),
    easing: z.enum(["EASE_IN_AND_OUT", "EASE_IN", "EASE_OUT", "LINEAR"]).optional().describe("Animation easing"),
  },
  async (params) => {
    const result = await bridge.sendCommand("set_overlay_interaction", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Lint Design Compliance (HCI & UI/UX Guardian)
server.tool(
  "lint_design_compliance",
  "Audit and score any screen or the active canvas page against enterprise UI/UX and HCI compliance standards (Fitts's Law 44px touch targets, 8pt grid spacing consistency, proportional typography leading, and zero emojis)",
  {
    nodeId: z
      .string()
      .optional()
      .describe(
        "Optional Frame or Component node ID to audit. If omitted, audits the entire active canvas page."
      ),
  },
  async (params) => {
    const result = await bridge.sendCommand("lint_design_compliance", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// ==========================================
// UX Intelligence & Cognitive Architecture Tools
// ==========================================

// Tool: Generate State Matrix (The 5 States of UI)
server.tool(
  "generate_state_matrix",
  "Generate the complete 5 States of UI (Ideal, Empty with onboarding CTA, Loading/Skeleton shimmer, Empathetic Error with 1-click retry, and Partial/Boundary stress-test) as a Figma Section or Component Set",
  {
    title: z.string().describe("Component or screen title (e.g. 'Payment Methods', 'Recent Invoices', 'User Profile')"),
    componentType: z.enum(["card", "screen", "list", "form", "button"]).optional().describe("Component archetype (default: 'card')"),
    device: z.enum(["mobile", "desktop"]).optional().describe("Target device form factor (default: 'mobile')"),
    theme: z.enum(["light", "dark"]).optional().describe("Color aesthetic theme (default: 'light')"),
    x: z.number().optional().describe("X position on canvas"),
    y: z.number().optional().describe("Y position on canvas"),
  },
  async (params) => {
    const result = await bridge.sendCommand("generate_state_matrix", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Audit UX Heuristics & Cognitive Load
server.tool(
  "audit_ux_heuristics",
  "Audit visual design and interaction architecture against empirical cognitive psychology and Laws of UX (Hick's Law choice overload, Fitts's Law touch target reach & destructive action proximity, Miller's Law chunking, and Jakob's Law conventions)",
  {
    nodeId: z
      .string()
      .optional()
      .describe("Optional frame or screen node ID to audit. If omitted, audits current selection or page."),
  },
  async (params) => {
    const result = await bridge.sendCommand("audit_ux_heuristics", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Validate User Journey Continuum
server.tool(
  "validate_user_journey",
  "Verify user journey continuum and prototype interaction completeness across canvas artboards, flagging orphan screens, dead-end traps, and unprotected destructive actions without confirmation safeguards",
  {},
  async () => {
    const result = await bridge.sendCommand("validate_user_journey", {});
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Generate Interactive Variants & Affordance Set
server.tool(
  "generate_interactive_variants",
  "Generate a complete interactive Component Set with Default, Hover, Pressed, Focused (WCAG 2.4.7 accessible focus ring), and Disabled states with pre-wired prototype Smart Animate transitions",
  {
    element: z.enum(["button", "input", "toggle", "tab", "card"]).optional().describe("Element type to generate (default: 'button')"),
    label: z.string().optional().describe("Element label text (default: 'Confirm & Continue')"),
    size: z.enum(["small", "medium", "large"]).optional().describe("Size scale (default: 'medium')"),
    variantStyle: z.enum(["primary", "secondary", "destructive", "outline"]).optional().describe("Visual intent style (default: 'primary')"),
    x: z.number().optional().describe("X coordinate on canvas"),
    y: z.number().optional().describe("Y coordinate on canvas"),
  },
  async (params) => {
    const result = await bridge.sendCommand("generate_interactive_variants", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// Tool: Lint UX Microcopy & Empathetic Writing
server.tool(
  "lint_ux_microcopy",
  "Audit text copy across screens for UX writing anti-patterns (Lorem Ipsum placeholders, ambiguous/lazy CTAs like 'Submit', robotic blaming error messages, and cognitive strain all-caps text), recommending empathetic high-converting alternatives",
  {
    nodeId: z
      .string()
      .optional()
      .describe("Optional node ID to audit. If omitted, audits current selection or active page."),
  },
  async (params) => {
    const result = await bridge.sendCommand("lint_ux_microcopy", params);
    return {
      content: [
        {
          type: "text",
          text: compactJson(result),
        },
      ],
    };
  }
);

// ==========================================
// Figma REST API Tools (Headless / Cloud Access)
// ==========================================

// Tool: REST Get File
server.tool(
  "rest_get_file",
  "Headless read of full Figma file metadata, version history, components, styles, and document tree from Figma Cloud via REST API (requires FIGMA_ACCESS_TOKEN)",
  {
    fileKey: z.string().describe("Figma file key from URL (e.g., 'a1b2c3d4' in figma.com/design/a1b2c3d4/...)"),
    depth: z.number().optional().describe("Hierarchy depth limit (default: 2 to preserve LLM context)"),
  },
  async ({ fileKey, depth }) => {
    const data = await restClient.getFile(fileKey, depth ?? 2);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              name: data.name,
              lastModified: data.lastModified,
              version: data.version,
              thumbnailUrl: data.thumbnailUrl,
              document: data.document,
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

// Tool: REST Get File Nodes
server.tool(
  "rest_get_file_nodes",
  "Fetch specific nodes by ID directly from the cloud via REST API without loading the entire document",
  {
    fileKey: z.string().describe("Figma file key"),
    nodeIds: z.array(z.string()).describe("Array of node IDs to fetch"),
    depth: z.number().optional().describe("Depth limit for child nodes (default: 2)"),
  },
  async ({ fileKey, nodeIds, depth }) => {
    const data = await restClient.getFileNodes(fileKey, nodeIds, depth ?? 2);
    return {
      content: [
        {
          type: "text",
          text: compactJson(data.nodes || data),
        },
      ],
    };
  }
);

// Tool: REST Render Images
server.tool(
  "rest_get_images",
  "Render high-resolution cloud images/exports of frames or components using Figma Cloud rendering engine",
  {
    fileKey: z.string().describe("Figma file key"),
    nodeIds: z.array(z.string()).describe("Array of frame/component node IDs to render"),
    format: z.enum(["png", "svg", "jpg", "pdf"]).optional().describe("Image export format (defaults to 'png')"),
    scale: z.number().optional().describe("Render scale from 1 to 4 (defaults to 2 for Retina)"),
  },
  async ({ fileKey, nodeIds, format, scale }) => {
    const data = await restClient.getImages(fileKey, nodeIds, format ?? "png", scale ?? 2);
    return {
      content: [
        {
          type: "text",
          text: compactJson(data.images || data),
        },
      ],
    };
  }
);

// Tool: REST Get Comments
server.tool(
  "rest_get_comments",
  "Read collaboration feedback, review threads, and pins left on the file from Figma Cloud",
  {
    fileKey: z.string().describe("Figma file key"),
  },
  async ({ fileKey }) => {
    const data = await restClient.getComments(fileKey);
    return {
      content: [
        {
          type: "text",
          text: compactJson(data.comments || data),
        },
      ],
    };
  }
);

// Tool: REST Post Comment
server.tool(
  "rest_post_comment",
  "Post a review comment or design critique directly to a Figma screen or pin via REST API",
  {
    fileKey: z.string().describe("Figma file key"),
    message: z.string().describe("Review feedback or comment message"),
    nodeId: z.string().optional().describe("Optional node ID to pin comment to"),
  },
  async ({ fileKey, message, nodeId }) => {
    const data = await restClient.postComment(fileKey, message, nodeId ? { nodeId } : undefined);
    return {
      content: [
        {
          type: "text",
          text: compactJson(data),
        },
      ],
    };
  }
);

// Tool: REST Get Variables (Design Tokens)
server.tool(
  "rest_get_variables",
  "Read Figma Enterprise / Organization Variables and token collections (color palettes, spacing, modes) via REST API",
  {
    fileKey: z.string().describe("Figma file key"),
  },
  async ({ fileKey }) => {
    const data = await restClient.getVariables(fileKey);
    return {
      content: [
        {
          type: "text",
          text: compactJson(data.meta || data),
        },
      ],
    };
  }
);

// Tool: REST Get Components
server.tool(
  "rest_get_components",
  "List published component library definitions, component sets, and documentation links in the file",
  {
    fileKey: z.string().describe("Figma file key"),
  },
  async ({ fileKey }) => {
    const data = await restClient.getComponents(fileKey);
    return {
      content: [
        {
          type: "text",
          text: compactJson(data.meta?.components || data),
        },
      ],
    };
  }
);

// ==========================================
// MCP Resources (URI-Addressable Design State)
// ==========================================

// Resource: Document Summary
server.resource(
  "document_summary",
  "figma://document/summary",
  {
    description: "Active Figma document name, all pages, current page, and selection count",
    mimeType: "application/json",
  },
  async () => {
    const data = await bridge.sendCommand("get_document_info", {});
    return {
      contents: [
        {
          uri: "figma://document/summary",
          mimeType: "application/json",
          text: compactJson(data),
        },
      ],
    };
  }
);

// Resource: Active Design Tokens
server.resource(
  "active_tokens",
  "figma://tokens/active",
  {
    description: "Active design tokens extracted from the document (color styles, typography styles, effects)",
    mimeType: "application/json",
  },
  async () => {
    const data = await bridge.sendCommand("get_document_tokens", {});
    return {
      contents: [
        {
          uri: "figma://tokens/active",
          mimeType: "application/json",
          text: compactJson(data),
        },
      ],
    };
  }
);

// Resource: Prototype Flows & Connections
server.resource(
  "prototype_flows",
  "figma://prototype/flows",
  {
    description: "Interactive prototype flow starting points and connection graph on the current page",
    mimeType: "application/json",
  },
  async () => {
    const data = await bridge.sendCommand("get_prototype_connections", {});
    return {
      contents: [
        {
          uri: "figma://prototype/flows",
          mimeType: "application/json",
          text: compactJson(data),
        },
      ],
    };
  }
);

// ==========================================
// MCP Prompts & Skills (Guided Workflows)
// ==========================================

// Prompt: Design Product Flow
server.prompt(
  "design_product_flow",
  "Guide the AI assistant to design a multi-screen product flow with AutoLayout and wire interactive prototyping",
  {
    productName: z.string().describe("Name and type of product or feature (e.g. 'Ride Share Onboarding')"),
    screenCount: z.string().optional().describe("Number of screens to generate (defaults to 3)"),
    theme: z.string().optional().describe("Design aesthetic or color theme (e.g. 'Clean Light', 'Modern Dark')"),
  },
  async ({ productName, screenCount, theme }) => {
    return {
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Design an interactive UI/UX prototype for "${productName}" (${screenCount || "3"} screens, theme: ${theme || "Modern Clean Light"}).

Workflow (minimize round-trips):
1. Only call 'get_document_tokens' if reusing existing file styles; otherwise use the requested theme directly.
2. Build each screen in one call with 'generate_ui_tree' ('iPhone 16' or 'Desktop' preset):
   - No emojis in copy (use 'create_svg_icon' if icons are needed).
   - 8pt spacing grid; >=44px interactive touch targets; semantic 'tag' IDs for wiring.
3. Set entry screen with 'set_flow_starting_point' and wire all transitions together using 'batch_link_prototype'.
4. Run 'lint_design_compliance' once at the end only if fixes are needed, and return a concise summary (screen IDs, flow links, and any warnings).`,
          },
        },
      ],
    };
  }
);

// Prompt: Wire Interactive Prototype
server.prompt(
  "wire_interactive_prototype",
  "Instruct the AI assistant to inspect existing screens and wire up user journey transitions",
  {
    userJourney: z.string().describe("Description of the user journey (e.g. 'Tap login -> Navigate to Dashboard -> Tap send money')"),
  },
  async ({ userJourney }) => {
    return {
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Wire an interactive prototype for: "${userJourney}".

1. Call 'get_design_context' (shallow maxDepth) to get screen and interactive node IDs.
2. Wire all transitions in one call via 'batch_link_prototype' ('SMART_ANIMATE', 'SLIDE_IN', or 'DISSOLVE').
3. Summarize the wired source->target links concisely; only call 'get_prototype_connections' if verification is requested.`,
          },
        },
      ],
    };
  }
);

// Prompt: Audit UX Design
server.prompt(
  "audit_ux_design",
  "Instruct the AI assistant to perform an automated HCI, typography, and UX design compliance audit",
  {
    screenName: z.string().optional().describe("Optional screen name to audit"),
  },
  async ({ screenName }) => {
    return {
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Perform a UX & HCI compliance audit on ${screenName ? `"${screenName}"` : "the active design page"}.

1. Call 'lint_design_compliance' to check touch targets (<44px), emojis, 4pt/8pt spacing, and typography scale.
2. Only call 'get_design_context' if node hierarchy context is missing.
3. Summarize the score and violations by node ID, and apply fixes in one batch with 'batch_update_nodes' (or 'set_autolayout' where needed).`,
          },
        },
      ],
    };
  }
);

// Prompt: Architect UX Experience (5 States, Heuristics & Journey)
server.prompt(
  "architect_ux_experience",
  "Instruct the AI assistant to conduct a comprehensive UX architectural review, generate the 5 UI states, audit cognitive heuristics, and validate user journey flow continuity",
  {
    featureName: z.string().describe("Name of the feature or user journey (e.g. 'Checkout Flow', 'Subscription Management')"),
  },
  async ({ featureName }) => {
    return {
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Architect and audit the UX for "${featureName}".

1. Call 'generate_state_matrix' (title="${featureName}") for the 5 states (Ideal, Empty, Loading, Error, Partial).
2. Call 'generate_interactive_variants' only for primary controls that lack state variants.
3. Run 'audit_ux_heuristics', 'lint_ux_microcopy', and 'validate_user_journey' (in parallel where supported by your client).
4. Return a concise scorecard (top issues + node IDs) without echoing raw tool JSON.`,
          },
        },
      ],
    };
  }
);

const textResult = (data: unknown) => ({
  content: [{ type: "text" as const, text: compactJson(data) }],
});

// ========================================================================
// FigJam Native Tools
// ========================================================================

server.tool(
  "create_sticky_note",
  "Create a native FigJam sticky note with text, author visibility, color, and position (requires FigJam file)",
  {
    text: z.string().describe("Text content of the sticky note"),
    authorVisible: z.boolean().optional().describe("Show or hide the author attribution"),
    isWideWidth: z.boolean().optional().describe("Use wide rectangular sticky note instead of square"),
    color: z.string().optional().describe("Hex background color, e.g. '#FEF08A'"),
    x: z.number().optional().describe("X coordinate on canvas"),
    y: z.number().optional().describe("Y coordinate on canvas"),
  },
  async (params) => textResult(await bridge.sendCommand("create_sticky_note", params))
);

server.tool(
  "create_connector",
  "Create a native FigJam connector between two nodes or coordinates with magnet sides, line style, and arrow/ERD caps",
  {
    startNodeId: z.string().optional().describe("Starting node ID to attach to"),
    endNodeId: z.string().optional().describe("Ending node ID to attach to"),
    startMagnet: z
      .enum(["NONE", "AUTO", "TOP", "LEFT", "BOTTOM", "RIGHT", "CENTER"])
      .optional()
      .describe("Magnet side on start node (defaults to 'AUTO')"),
    endMagnet: z
      .enum(["NONE", "AUTO", "TOP", "LEFT", "BOTTOM", "RIGHT", "CENTER"])
      .optional()
      .describe("Magnet side on end node (defaults to 'AUTO')"),
    startPosition: z
      .object({ x: z.number(), y: z.number() })
      .optional()
      .describe("Explicit start coordinates if startNodeId is omitted"),
    endPosition: z
      .object({ x: z.number(), y: z.number() })
      .optional()
      .describe("Explicit end coordinates if endNodeId is omitted"),
    lineType: z
      .enum(["ELBOWED", "STRAIGHT", "CURVED"])
      .optional()
      .describe("Connector routing style"),
    startStrokeCap: z
      .enum([
        "NONE",
        "ARROW_EQUILATERAL",
        "ARROW_LINES",
        "TRIANGLE_FILLED",
        "DIAMOND_FILLED",
        "CIRCLE_FILLED",
        "ERD_ZERO_OR_ONE",
        "ERD_EXACTLY_ONE",
        "ERD_ZERO_OR_MORE",
        "ERD_ONE_OR_MORE",
      ])
      .optional()
      .describe("Start endpoint cap style"),
    endStrokeCap: z
      .enum([
        "NONE",
        "ARROW_EQUILATERAL",
        "ARROW_LINES",
        "TRIANGLE_FILLED",
        "DIAMOND_FILLED",
        "CIRCLE_FILLED",
        "ERD_ZERO_OR_ONE",
        "ERD_EXACTLY_ONE",
        "ERD_ZERO_OR_MORE",
        "ERD_ONE_OR_MORE",
      ])
      .optional()
      .describe("End endpoint cap style"),
    strokeColor: z.string().optional().describe("Hex stroke color"),
    strokeWeight: z.number().optional().describe("Stroke weight in pixels"),
    dashPattern: z.array(z.number()).optional().describe("Dash pattern, e.g. [8, 8] for dashed"),
    text: z.string().optional().describe("Optional label on the connector"),
  },
  async (params) => textResult(await bridge.sendCommand("create_connector", params))
);

server.tool(
  "create_shape_with_text",
  "Create a native FigJam diagram shape with text (flowchart nodes, diamonds, cylinders, rounded rectangles, etc.)",
  {
    shapeType: z
      .enum([
        "SQUARE",
        "ELLIPSE",
        "ROUNDED_RECTANGLE",
        "DIAMOND",
        "TRIANGLE_UP",
        "TRIANGLE_DOWN",
        "PARALLELOGRAM_RIGHT",
        "PARALLELOGRAM_LEFT",
        "ENG_DATABASE",
        "ENG_QUEUE",
        "ENG_FILE",
        "ENG_FOLDER",
        "TRAPEZOID",
        "PREDEFINED_PROCESS",
        "SHIELD",
        "DOCUMENT_SINGLE",
        "DOCUMENT_MULTIPLE",
        "MANUAL_INPUT",
        "HEXAGON",
        "CHEVRON",
        "PENTAGON",
        "OCTAGON",
        "STAR",
        "PLUS",
        "ARROW_LEFT",
        "ARROW_RIGHT",
        "SUMMING_JUNCTION",
      ])
      .optional()
      .describe("Diagram shape type (defaults to 'ROUNDED_RECTANGLE')"),
    text: z.string().optional().describe("Label text inside the shape"),
    fill: z.string().optional().describe("Hex fill color"),
    strokeColor: z.string().optional().describe("Hex stroke color"),
    strokeWeight: z.number().optional().describe("Stroke weight in pixels"),
    width: z.number().optional().describe("Width in pixels"),
    height: z.number().optional().describe("Height in pixels"),
    x: z.number().optional().describe("X coordinate"),
    y: z.number().optional().describe("Y coordinate"),
  },
  async (params) => textResult(await bridge.sendCommand("create_shape_with_text", params))
);

// ========================================================================
// Figma Slides Native Tools
// ========================================================================

server.tool(
  "create_slide",
  "Create a native 16:9 slide in Figma Slides with optional title, subtitle, layout preset, and grid position",
  {
    row: z.number().int().min(0).optional().describe("Target row index in the slide grid"),
    col: z.number().int().min(0).optional().describe("Target column index in the slide grid"),
    name: z.string().optional().describe("Slide name"),
    title: z.string().optional().describe("Optional slide title text"),
    subtitle: z.string().optional().describe("Optional slide subtitle text"),
    layout: z
      .enum(["TITLE", "TITLE_AND_BODY", "BLANK"])
      .optional()
      .describe("Slide layout preset"),
    fill: z.string().optional().describe("Hex background fill color"),
    textColor: z.string().optional().describe("Hex color for title/subtitle text"),
    isSkippedSlide: z.boolean().optional().describe("Whether to mark the slide as skipped"),
  },
  async (params) => textResult(await bridge.sendCommand("create_slide", params))
);

server.tool(
  "get_slide_grid",
  "Inspect the current Figma Slides deck structure, rows, columns, and slide ordering",
  {},
  async () => textResult(await bridge.sendCommand("get_slide_grid", {}))
);

// ========================================================================
// Variables & Token Authoring
// ========================================================================

server.tool(
  "create_variable_collection",
  "Create a Figma variable collection with optional modes (e.g. ['Light', 'Dark'])",
  {
    name: z.string().describe("Collection name (e.g. 'Semantic Colors')"),
    modes: z.array(z.string()).optional().describe("Optional mode names (e.g. ['Light', 'Dark'])"),
  },
  async (params) => textResult(await bridge.sendCommand("create_variable_collection", params))
);

server.tool(
  "create_variable",
  "Create a Figma variable (COLOR, FLOAT, STRING, BOOLEAN) inside a collection and optionally set mode values",
  {
    collectionId: z.string().describe("Target VariableCollection ID"),
    name: z.string().describe("Variable name (e.g. 'bg/surface')"),
    resolvedType: z.enum(["COLOR", "FLOAT", "STRING", "BOOLEAN"]).describe("Variable data type"),
    valuesByMode: z
      .record(z.union([z.string(), z.number(), z.boolean()]))
      .optional()
      .describe("Map of mode name or modeId to value (hex strings for COLOR)"),
  },
  async (params) => textResult(await bridge.sendCommand("create_variable", params))
);

server.tool(
  "bind_variable",
  "Bind a Figma variable to a node property (e.g. 'fills', 'strokes', 'cornerRadius', 'itemSpacing', 'opacity')",
  {
    nodeId: z.string().describe("Target node ID"),
    variableId: z.string().describe("Variable ID to bind"),
    field: z.string().describe("Property field to bind (e.g. 'fills', 'strokes', 'cornerRadius', 'itemSpacing')"),
  },
  async (params) => textResult(await bridge.sendCommand("bind_variable", params))
);

server.tool(
  "get_variables",
  "List all local Figma Variable Collections, their modes (e.g. Light/Dark), and variables",
  {},
  async () => textResult(await bridge.sendCommand("get_variables", {}))
);

server.tool(
  "set_explicit_variable_mode",
  "Switch a frame or node's explicit variable mode for a collection (e.g. switch a frame between 'Dark' and 'Light' mode)",
  {
    nodeId: z.string().describe("Target frame or node ID"),
    collectionId: z.string().describe("VariableCollection ID"),
    mode: z.string().describe("Mode name (e.g. 'Dark', 'Light') or modeId"),
  },
  async (params) => textResult(await bridge.sendCommand("set_explicit_variable_mode", params))
);

server.tool(
  "add_variable_mode",
  "Add a new mode (e.g. 'Dark' or 'Light') to an existing Figma Variable Collection",
  {
    collectionId: z.string().describe("Target VariableCollection ID"),
    name: z.string().describe("Mode name to add (e.g. 'Dark', 'Light')"),
  },
  async (params) => textResult(await bridge.sendCommand("add_variable_mode", params))
);

server.tool(
  "set_variable_mode_action",
  "Attach a 'Set Variable Mode' prototype interaction to a node (e.g. switch Dark/Light mode on click in Figma Present mode)",
  {
    sourceNodeId: z.string().describe("Interactive source node ID (e.g. theme toggle button)"),
    collectionId: z.string().describe("Target VariableCollection ID"),
    mode: z.string().describe("Target mode name (e.g. 'Dark', 'Light') or modeId"),
    triggerType: z
      .enum(["ON_CLICK", "ON_HOVER", "ON_PRESS", "ON_DRAG", "AFTER_TIMEOUT"])
      .optional()
      .describe("Interaction trigger (defaults to 'ON_CLICK')"),
    timeout: z.number().optional().describe("Timeout in ms when triggerType is AFTER_TIMEOUT"),
    append: z.boolean().optional().describe("Append to existing reactions instead of replacing (defaults to true)"),
  },
  async (params) => textResult(await bridge.sendCommand("set_variable_mode_action", params))
);

// ========================================================================
// Real Image & Media Fills
// ========================================================================

server.tool(
  "set_image_fill",
  "Apply a real image fill to a Figma node from a URL, base64 data URI, or local file path",
  {
    nodeId: z.string().describe("Target node ID supporting fills"),
    url: z.string().optional().describe("External image URL (domain must be allowed in manifest.json)"),
    imageData: z.string().optional().describe("Base64 data URI or local image file path"),
    scaleMode: z.enum(["FILL", "FIT", "CROP", "TILE"]).optional().describe("Image scale mode (defaults to 'FILL')"),
  },
  async (params) => {
    const resolvedData = params.imageData ? resolveLocalImage(params.imageData) : undefined;
    return textResult(
      await bridge.sendCommand("set_image_fill", {
        ...params,
        imageData: resolvedData,
      })
    );
  }
);

// ========================================================================
// Design-to-Code Export
// ========================================================================

server.tool(
  "export_tailwind_react",
  "Convert a Figma node tree into a React component with Tailwind CSS utility classes and optional CSS variable fallbacks",
  {
    nodeId: z.string().optional().describe("Root node ID to export (defaults to first selected node)"),
    componentName: z.string().optional().describe("Exported React component name"),
    useCssVariables: z.boolean().optional().describe("Emit CSS variable fallbacks for colors"),
  },
  async (params) => textResult(await bridge.sendCommand("export_tailwind_react", params))
);

// ========================================================================
// Undo / Checkpoints
// ========================================================================

server.tool(
  "create_checkpoint",
  "Snapshot node properties before destructive batch edits so they can be restored later",
  {
    nodeIds: z.array(z.string()).optional().describe("Specific node IDs to snapshot (defaults to selection or page)"),
    label: z.string().optional().describe("Human-readable label for the checkpoint"),
  },
  async (params) => textResult(await bridge.sendCommand("create_checkpoint", params))
);

server.tool(
  "restore_checkpoint",
  "Restore node properties from a previously created checkpointId",
  {
    checkpointId: z.string().describe("Checkpoint ID returned by create_checkpoint"),
  },
  async (params) => textResult(await bridge.sendCommand("restore_checkpoint", params))
);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function handleCliCommands(args: string[]): boolean {
  const cmd = args[0]?.toLowerCase();

  if (cmd === "--help" || cmd === "-h" || cmd === "help") {
    console.log(`
========================================================================
🎨 Figma MCP Server — AI-Powered UI/UX Prototyping & Design Bridge
========================================================================

Usage:
  npx figma-mcp [command] [options]

Commands:
  (default)            Start the MCP Server on STDIO transport
  export-plugin [dir]  Export the ready-to-use Figma Companion Plugin
  get-plugin [dir]     Alias for export-plugin
  config               Print ready-to-copy configs for Claude Desktop, Cursor, etc.
  doctor               Verify local system environment and port availability
  help, --help, -h     Show this help documentation

Options:
  --transport=sse      Run in remote HTTP / SSE transport mode
  --port=<port>        Port for HTTP / SSE server (default: 3000)

Examples:
  npx figma-mcp export-plugin ./my-figma-plugin
  npx figma-mcp config
  npx figma-mcp doctor
  npx figma-mcp --transport=sse --port=3000
========================================================================
`);
    return true;
  }

  if (cmd === "config" || cmd === "setup") {
    console.log(`
========================================================================
🚀 Figma MCP Client Configuration
========================================================================

📌 1. Claude Desktop (claude_desktop_config.json):
{
  "mcpServers": {
    "figma": {
      "command": "npx",
      "args": ["-y", "figma-mcp"],
      "env": {
        "FIGMA_ACCESS_TOKEN": "your_optional_figma_personal_token"
      }
    }
  }
}

📌 2. Cursor (.cursor/mcp.json):
{
  "mcpServers": {
    "figma": {
      "command": "npx",
      "args": ["-y", "figma-mcp"],
      "env": {
        "FIGMA_ACCESS_TOKEN": "your_optional_figma_personal_token"
      }
    }
  }
}

📌 3. Antigravity / Gemini / Custom MCP Client:
Command: npx -y figma-mcp
Transport: STDIO

Note: FIGMA_ACCESS_TOKEN is only required if using headless Figma Cloud REST tools.
Local canvas manipulation through the companion desktop plugin requires NO token!
========================================================================
`);
    return true;
  }

  if (cmd === "export-plugin" || cmd === "get-plugin") {
    const targetDir = path.resolve(process.cwd(), args[1] || "./figma-companion-plugin");

    // Locate bundled plugin files (supports npm package and monorepo structure)
    const candidateDirs = [
      path.resolve(__dirname, "../plugin-dist"),
      path.resolve(__dirname, "../../figma-plugin/dist"),
      path.resolve(__dirname, "plugin-dist"),
    ];

    const sourceDir = candidateDirs.find(
      (dir) => fs.existsSync(dir) && fs.existsSync(path.join(dir, "code.js"))
    );

    if (!sourceDir) {
      console.error("❌ Error: Could not locate pre-bundled plugin files.");
      console.error("Please run 'npm run package' or build the figma-plugin workspace first.");
      process.exit(1);
    }

    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const manifest = {
      name: "Figma MCP Bridge",
      id: "figma-mcp-bridge",
      api: "1.0.0",
      main: "code.js",
      ui: "ui.html",
      editorType: ["figma"],
      networkAccess: {
        allowedDomains: ["*"],
        devAllowedDomains: ["http://localhost:3055"],
        reasoning:
          "Connects to the local Figma MCP Server WebSocket bridge to receive design and prototyping instructions.",
      },
    };

    fs.writeFileSync(
      path.join(targetDir, "manifest.json"),
      JSON.stringify(manifest, null, 2),
      "utf8"
    );
    fs.copyFileSync(path.join(sourceDir, "code.js"), path.join(targetDir, "code.js"));
    fs.copyFileSync(path.join(sourceDir, "ui.html"), path.join(targetDir, "ui.html"));

    const readmeText = `====================================================
🎨 FIGMA MCP COMPANION PLUGIN
====================================================

HOW TO INSTALL IN FIGMA DESKTOP (Takes 10 seconds):

1. Open the Figma Desktop App.
2. Open any design file (or create a new draft).
3. Right-click anywhere on the canvas.
4. Navigate to: Plugins > Development > "Import plugin from manifest..."
5. Select the "manifest.json" file in this folder.
6. Click Open.

The plugin is now installed!
Press Ctrl+Alt+P (Windows) or Cmd+Opt+P (Mac) to launch it.
It connects automatically to your local Figma MCP Server on ws://localhost:3055.
====================================================
`;
    fs.writeFileSync(path.join(targetDir, "README.txt"), readmeText, "utf8");

    console.log(`
========================================================================
✔ Figma Companion Plugin exported successfully!
========================================================================
📁 Location: ${targetDir}

Files created:
  - manifest.json
  - code.js
  - ui.html
  - README.txt

👉 Next Steps in Figma Desktop:
  1. Open Figma Desktop and right-click on the canvas.
  2. Select: Plugins > Development > "Import plugin from manifest..."
  3. Pick: ${path.join(targetDir, "manifest.json")}
  4. Run your MCP client (Claude Desktop, Cursor, Antigravity).
========================================================================
`);
    return true;
  }

  if (cmd === "doctor") {
    const nodeMajor = parseInt(process.versions.node.split(".")[0], 10);
    console.log(`
========================================================================
🩺 Figma MCP System Doctor
========================================================================
- Node.js Version: ${process.version} ${nodeMajor >= 18 ? "✔ (Supported)" : "❌ (Requires Node >= 18)"}
- Platform: ${process.platform} (${process.arch})
- Figma REST Token: ${process.env.FIGMA_ACCESS_TOKEN ? "✔ Configured" : "⚪ Not set (Optional for cloud REST tools)"}
- Default Bridge Port: 3055 (WebSocket)
========================================================================
`);
    return true;
  }

  return false;
}

async function main() {
  const cliArgs = process.argv.slice(2);
  if (handleCliCommands(cliArgs)) {
    process.exit(0);
  }

  // Start WebSocket bridge server for Figma Desktop Plugin
  await bridge.start();

  const isHttpTransport =
    process.argv.includes("--transport=sse") ||
    process.argv.includes("--transport=http") ||
    process.env.MCP_TRANSPORT === "sse" ||
    process.env.MCP_TRANSPORT === "http";

  if (isHttpTransport) {
    const httpPort = parseInt(process.env.PORT || process.env.MCP_PORT || "3000", 10);
    const httpHost = process.env.MCP_HOST || "127.0.0.1";
    const authToken = process.env.MCP_AUTH_TOKEN;
    const sseTransports = new Map<string, SSEServerTransport>();
    const streamableTransports = new Map<string, StreamableHTTPServerTransport>();

    const readJsonBody = (req: http.IncomingMessage): Promise<unknown> =>
      new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const maxBytes = 4 * 1024 * 1024;
        req.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            reject(new Error("Request body too large"));
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        req.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8").trim();
          if (!raw) {
            resolve(undefined);
            return;
          }
          try {
            resolve(JSON.parse(raw));
          } catch (err) {
            reject(err);
          }
        });
        req.on("error", reject);
      });

    const isAuthorized = (req: http.IncomingMessage): boolean => {
      if (!authToken) return true;
      const header = req.headers.authorization || "";
      const provided = header.startsWith("Bearer ") ? header.slice(7) : "";
      const a = Buffer.from(provided);
      const b = Buffer.from(authToken);
      return a.length === b.length && timingSafeEqual(a, b);
    };

    const httpServer = http.createServer(async (req, res) => {
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

      // Scoped CORS headers (restrict to local/configured origin unless explicitly opened)
      const requestOrigin = req.headers.origin;
      const allowedOrigin = process.env.MCP_CORS_ORIGIN;
      if (process.env.MCP_ALLOW_ALL_ORIGINS === "true") {
        res.setHeader("Access-Control-Allow-Origin", "*");
      } else if (allowedOrigin) {
        res.setHeader("Access-Control-Allow-Origin", allowedOrigin);
      } else if (
        requestOrigin &&
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(requestOrigin)
      ) {
        res.setHeader("Access-Control-Allow-Origin", requestOrigin);
      }
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization, X-Figma-Token, mcp-session-id"
      );
      res.setHeader("Access-Control-Expose-Headers", "mcp-session-id");

      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      // Health / Readiness Endpoint (unauthenticated for container probes)
      if (url.pathname === "/health" || url.pathname === "/healthz") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "healthy",
            uptime: process.uptime(),
            figmaBridge: bridge.getStatus(),
            restApiConfigured: restClient.isConfigured(),
            activeSseSessions: sseTransports.size,
            activeStreamableSessions: streamableTransports.size,
            timestamp: new Date().toISOString(),
          })
        );
        return;
      }

      if (!isAuthorized(req)) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized: valid Bearer token required" }));
        return;
      }

      // Streamable HTTP Transport Endpoint (MCP 2025-03-26 spec)
      if (url.pathname === "/mcp") {
        const sessionIdHeader = req.headers["mcp-session-id"];
        const sessionId = typeof sessionIdHeader === "string" ? sessionIdHeader : undefined;

        if (req.method === "POST") {
          let parsedBody: any;
          try {
            parsedBody = await readJsonBody(req);
          } catch {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                error: { code: -32700, message: "Parse error: invalid JSON body" },
                id: null,
              })
            );
            return;
          }

          if (sessionId && streamableTransports.has(sessionId)) {
            const transport = streamableTransports.get(sessionId)!;
            await transport.handleRequest(req, res, parsedBody);
            return;
          }

          const isInitRequest =
            (parsedBody && !Array.isArray(parsedBody) && parsedBody.method === "initialize") ||
            (Array.isArray(parsedBody) && parsedBody.some((m: any) => m?.method === "initialize"));

          if (!sessionId && isInitRequest) {
            const transport = new StreamableHTTPServerTransport({
              sessionIdGenerator: () => randomUUID(),
              onsessioninitialized: (sid) => {
                streamableTransports.set(sid, transport);
                logger.info({ sessionId: sid }, "Initialized Streamable HTTP MCP session");
              },
            });

            transport.onclose = () => {
              if (transport.sessionId) {
                streamableTransports.delete(transport.sessionId);
                logger.info({ sessionId: transport.sessionId }, "Streamable HTTP MCP session closed");
              }
            };

            await server.connect(transport);
            await transport.handleRequest(req, res, parsedBody);
            return;
          }

          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              error: { code: -32000, message: "Bad Request: No valid mcp-session-id provided" },
              id: null,
            })
          );
          return;
        }

        if (req.method === "GET" || req.method === "DELETE") {
          if (!sessionId || !streamableTransports.has(sessionId)) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                error: { code: -32000, message: "Bad Request: Invalid or missing mcp-session-id" },
                id: null,
              })
            );
            return;
          }
          const transport = streamableTransports.get(sessionId)!;
          await transport.handleRequest(req, res);
          return;
        }

        res.writeHead(405, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Method Not Allowed" }));
        return;
      }

      // SSE Stream Endpoint
      if (url.pathname === "/sse" && req.method === "GET") {
        const transport = new SSEServerTransport("/messages", res);
        sseTransports.set(transport.sessionId, transport);
        logger.info({ sessionId: transport.sessionId }, "Established remote SSE client connection");

        transport.onclose = () => {
          logger.info({ sessionId: transport.sessionId }, "SSE client disconnected");
          sseTransports.delete(transport.sessionId);
        };

        await server.connect(transport);
        return;
      }

      // POST Messages Endpoint
      if (url.pathname === "/messages" && req.method === "POST") {
        const sessionId = url.searchParams.get("sessionId");
        const transport = sessionId ? sseTransports.get(sessionId) : undefined;
        if (!transport) {
          res.writeHead(404, { "Content-Type": "text/plain" });
          res.end(`Session '${sessionId}' not found.`);
          return;
        }
        await transport.handlePostMessage(req, res);
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: "Not Found",
          endpoints: ["/health", "/mcp", "/sse", "/messages"],
        })
      );
    });

    httpServer.listen(httpPort, httpHost, () => {
      logger.info({ port: httpPort, host: httpHost }, "Figma MCP Server listening on Streamable HTTP (/mcp) & SSE (/sse)");
    });
  } else {
    // Default STDIO Transport (for Cursor, Claude Desktop, Antigravity IDE)
    const transport = new StdioServerTransport();
    await server.connect(transport);
    logger.info("Figma MCP Server initialized on STDIO transport");
  }
}

const shutdown = async () => {
  await bridge.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

main().catch((error) => {
  logger.fatal({ err: error }, "Fatal error starting Figma MCP Server");
  process.exit(1);
});
