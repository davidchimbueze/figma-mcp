import { ensureFontLoaded } from "../helpers/font";

export async function handleSetImageFill(params: {
  nodeId: string;
  url?: string;
  imageData?: string;
  scaleMode?: "FILL" | "FIT" | "CROP" | "TILE";
}) {
  const node = await figma.getNodeByIdAsync(params.nodeId);
  if (!node) {
    throw new Error(`Node '${params.nodeId}' not found`);
  }
  if (!("fills" in node)) {
    throw new Error(`Node '${params.nodeId}' (${node.type}) does not support fills`);
  }

  let image: Image;
  if (params.imageData) {
    const base64 = params.imageData.includes(",")
      ? params.imageData.split(",")[1]
      : params.imageData;
    const bytes = figma.base64Decode(base64.trim());
    image = figma.createImage(bytes);
  } else if (params.url) {
    image = await figma.createImageAsync(params.url);
  } else {
    throw new Error("Either 'url' or 'imageData' is required");
  }

  const scaleMode = params.scaleMode || "FILL";
  const imagePaint: ImagePaint = {
    type: "IMAGE",
    imageHash: image.hash,
    scaleMode,
  };

  (node as GeometryMixin).fills = [imagePaint];

  return {
    nodeId: node.id,
    imageHash: image.hash,
    scaleMode,
  };
}

function rgbToHex(color: RGB, opacity = 1): string {
  const toHex = (v: number) =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, "0");
  const hex = `#${toHex(color.r)}${toHex(color.g)}${toHex(color.b)}`;
  if (opacity < 0.99) {
    return `${hex}${toHex(opacity)}`;
  }
  return hex;
}

function getSolidHex(paints: readonly Paint[] | typeof figma.mixed): string | null {
  if (!Array.isArray(paints)) return null;
  const solid = paints.find((p): p is SolidPaint => p.type === "SOLID" && p.visible !== false);
  if (!solid) return null;
  return rgbToHex(solid.color, solid.opacity ?? 1);
}

function pxClass(prefix: string, val: number | undefined): string | null {
  if (!val || val <= 0) return null;
  const rounded = Math.round(val);
  return `${prefix}-[${rounded}px]`;
}

function nodeToJsx(
  node: SceneNode,
  indent: number,
  useCssVariables: boolean,
  counter: { count: number }
): string {
  counter.count++;
  const pad = "  ".repeat(indent);
  const classes: string[] = [];

  if ("layoutMode" in node && node.layoutMode !== "NONE") {
    classes.push("flex");
    classes.push(node.layoutMode === "HORIZONTAL" ? "flex-row" : "flex-col");
    if (node.itemSpacing > 0) classes.push(`gap-[${Math.round(node.itemSpacing)}px]`);
    if (node.primaryAxisAlignItems === "CENTER") classes.push("justify-center");
    else if (node.primaryAxisAlignItems === "MAX") classes.push("justify-end");
    else if (node.primaryAxisAlignItems === "SPACE_BETWEEN") classes.push("justify-between");
    if (node.counterAxisAlignItems === "CENTER") classes.push("items-center");
    else if (node.counterAxisAlignItems === "MAX") classes.push("items-end");

    const pt = Math.round(node.paddingTop);
    const pr = Math.round(node.paddingRight);
    const pb = Math.round(node.paddingBottom);
    const pl = Math.round(node.paddingLeft);
    if (pt === pr && pr === pb && pb === pl && pt > 0) {
      classes.push(`p-[${pt}px]`);
    } else {
      if (pt > 0) classes.push(`pt-[${pt}px]`);
      if (pr > 0) classes.push(`pr-[${pr}px]`);
      if (pb > 0) classes.push(`pb-[${pb}px]`);
      if (pl > 0) classes.push(`pl-[${pl}px]`);
    }
  }

  if ("width" in node && "height" in node && node.type !== "TEXT") {
    classes.push(`w-[${Math.round(node.width)}px]`, `h-[${Math.round(node.height)}px]`);
  }

  if ("cornerRadius" in node && typeof node.cornerRadius === "number" && node.cornerRadius > 0) {
    classes.push(`rounded-[${Math.round(node.cornerRadius)}px]`);
  }

  if ("opacity" in node && typeof node.opacity === "number" && node.opacity < 0.99) {
    classes.push(`opacity-${Math.round(node.opacity * 100)}`);
  }

  if (node.type === "TEXT") {
    const textColor = getSolidHex(node.fills);
    if (textColor) {
      classes.push(useCssVariables ? `text-[var(--color-text,${textColor})]` : `text-[${textColor}]`);
    }
    if (typeof node.fontSize === "number") {
      classes.push(`text-[${Math.round(node.fontSize)}px]`);
    }
    if (node.fontName !== figma.mixed) {
      const style = node.fontName.style.toLowerCase();
      if (style.includes("bold")) classes.push("font-bold");
      else if (style.includes("semibold")) classes.push("font-semibold");
      else if (style.includes("medium")) classes.push("font-medium");
    }
    const escaped = node.characters.replace(/[{}<>]/g, (ch) => `{"${ch}"}`);
    return `${pad}<span className="${classes.join(" ")}">${escaped}</span>`;
  }

  if ("fills" in node) {
    const bgHex = getSolidHex(node.fills);
    if (bgHex) {
      classes.push(useCssVariables ? `bg-[var(--color-bg,${bgHex})]` : `bg-[${bgHex}]`);
    }
  }

  if ("strokes" in node && Array.isArray(node.strokes) && node.strokes.length > 0) {
    const strokeHex = getSolidHex(node.strokes);
    const weight = "strokeWeight" in node && typeof node.strokeWeight === "number" ? Math.round(node.strokeWeight) : 1;
    if (strokeHex && weight > 0) {
      classes.push(`border-[${weight}px]`, `border-[${strokeHex}]`);
    }
  }

  const classAttr = classes.length > 0 ? ` className="${classes.join(" ")}"` : "";

  if ("children" in node && node.children.length > 0) {
    const childrenJsx = node.children
      .filter((c) => c.visible)
      .map((c) => nodeToJsx(c, indent + 1, useCssVariables, counter))
      .join("\n");
    return `${pad}<div${classAttr}>\n${childrenJsx}\n${pad}</div>`;
  }

  return `${pad}<div${classAttr} />`;
}

export async function handleExportTailwindReact(params: {
  nodeId?: string;
  componentName?: string;
  useCssVariables?: boolean;
}) {
  let root: SceneNode | undefined;
  if (params.nodeId) {
    const found = await figma.getNodeByIdAsync(params.nodeId);
    if (!found || found.type === "DOCUMENT" || found.type === "PAGE") {
      throw new Error(`Scene node '${params.nodeId}' not found`);
    }
    root = found as SceneNode;
  } else {
    root = figma.currentPage.selection[0];
    if (!root) {
      throw new Error("Provide 'nodeId' or select a node on the canvas to export");
    }
  }

  const safeName =
    (params.componentName || root.name || "ExportedComponent")
      .replace(/[^a-zA-Z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join("") || "ExportedComponent";

  const counter = { count: 0 };
  const jsx = nodeToJsx(root, 2, params.useCssVariables ?? false, counter);
  const code = `import React from "react";\n\nexport function ${safeName}() {\n  return (\n${jsx}\n  );\n}\n`;

  return {
    componentName: safeName,
    sourceNodeId: root.id,
    nodeCount: counter.count,
    code,
  };
}

interface NodeSnapshot {
  id: string;
  name: string;
  visible: boolean;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  opacity?: number;
  fills?: Paint[];
  strokes?: Paint[];
  strokeWeight?: number;
  cornerRadius?: number;
  characters?: string;
  fontName?: FontName;
  layoutMode?: "NONE" | "HORIZONTAL" | "VERTICAL";
  itemSpacing?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
}

const checkpoints = new Map<string, { label: string; createdAt: number; nodes: NodeSnapshot[] }>();

export async function handleCreateCheckpoint(params: {
  nodeIds?: string[];
  label?: string;
}) {
  const targets: SceneNode[] = [];
  if (params.nodeIds && params.nodeIds.length > 0) {
    for (const id of params.nodeIds) {
      const n = await figma.getNodeByIdAsync(id);
      if (n && n.type !== "DOCUMENT" && n.type !== "PAGE") {
        targets.push(n as SceneNode);
      }
    }
  } else if (figma.currentPage.selection.length > 0) {
    targets.push(...figma.currentPage.selection);
  } else {
    targets.push(...figma.currentPage.children);
  }

  const snapshots: NodeSnapshot[] = targets.map((node) => {
    const snap: NodeSnapshot = {
      id: node.id,
      name: node.name,
      visible: node.visible,
    };
    if ("x" in node) snap.x = node.x;
    if ("y" in node) snap.y = node.y;
    if ("width" in node) snap.width = node.width;
    if ("height" in node) snap.height = node.height;
    if ("opacity" in node) snap.opacity = node.opacity;
    if ("fills" in node && Array.isArray(node.fills)) snap.fills = JSON.parse(JSON.stringify(node.fills));
    if ("strokes" in node && Array.isArray(node.strokes)) snap.strokes = JSON.parse(JSON.stringify(node.strokes));
    if ("strokeWeight" in node && typeof node.strokeWeight === "number") snap.strokeWeight = node.strokeWeight;
    if ("cornerRadius" in node && typeof node.cornerRadius === "number") snap.cornerRadius = node.cornerRadius;
    if (node.type === "TEXT") {
      snap.characters = node.characters;
      if (node.fontName !== figma.mixed) snap.fontName = node.fontName;
    }
    if ("layoutMode" in node) {
      snap.layoutMode = node.layoutMode as NodeSnapshot["layoutMode"];
      snap.itemSpacing = node.itemSpacing;
      snap.paddingTop = node.paddingTop;
      snap.paddingRight = node.paddingRight;
      snap.paddingBottom = node.paddingBottom;
      snap.paddingLeft = node.paddingLeft;
    }
    return snap;
  });

  const checkpointId = `ckpt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const label = params.label || `Checkpoint (${snapshots.length} nodes)`;
  checkpoints.set(checkpointId, { label, createdAt: Date.now(), nodes: snapshots });

  return {
    checkpointId,
    label,
    nodeCount: snapshots.length,
  };
}

export async function handleRestoreCheckpoint(params: { checkpointId: string }) {
  const entry = checkpoints.get(params.checkpointId);
  if (!entry) {
    throw new Error(`Checkpoint '${params.checkpointId}' not found`);
  }

  let restoredCount = 0;
  const missingNodeIds: string[] = [];

  for (const snap of entry.nodes) {
    const node = await figma.getNodeByIdAsync(snap.id);
    if (!node || node.type === "DOCUMENT" || node.type === "PAGE") {
      missingNodeIds.push(snap.id);
      continue;
    }
    const scene = node as SceneNode;
    scene.name = snap.name;
    scene.visible = snap.visible;
    if (snap.x !== undefined && "x" in scene) scene.x = snap.x;
    if (snap.y !== undefined && "y" in scene) scene.y = snap.y;
    if (snap.width !== undefined && snap.height !== undefined && "resize" in scene) {
      try {
        scene.resize(snap.width, snap.height);
      } catch {}
    }
    if (snap.opacity !== undefined && "opacity" in scene) scene.opacity = snap.opacity;
    if (snap.fills !== undefined && "fills" in scene) (scene as any).fills = snap.fills;
    if (snap.strokes !== undefined && "strokes" in scene) (scene as any).strokes = snap.strokes;
    if (snap.strokeWeight !== undefined && "strokeWeight" in scene) (scene as any).strokeWeight = snap.strokeWeight;
    if (snap.cornerRadius !== undefined && "cornerRadius" in scene) (scene as any).cornerRadius = snap.cornerRadius;
    if (scene.type === "TEXT" && snap.characters !== undefined) {
      if (snap.fontName) {
        await ensureFontLoaded(snap.fontName.family, snap.fontName.style);
      } else {
        await ensureFontLoaded("Inter", "Regular");
      }
      scene.characters = snap.characters;
    }
    if ("layoutMode" in scene && snap.layoutMode !== undefined) {
      (scene as FrameNode).layoutMode = snap.layoutMode;
      if (snap.itemSpacing !== undefined) (scene as FrameNode).itemSpacing = snap.itemSpacing;
      if (snap.paddingTop !== undefined) (scene as FrameNode).paddingTop = snap.paddingTop;
      if (snap.paddingRight !== undefined) (scene as FrameNode).paddingRight = snap.paddingRight;
      if (snap.paddingBottom !== undefined) (scene as FrameNode).paddingBottom = snap.paddingBottom;
      if (snap.paddingLeft !== undefined) (scene as FrameNode).paddingLeft = snap.paddingLeft;
    }
    restoredCount++;
  }

  return {
    checkpointId: params.checkpointId,
    label: entry.label,
    restoredCount,
    missingNodeIds,
  };
}
