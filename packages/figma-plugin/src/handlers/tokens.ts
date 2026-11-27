import { hexToFigmaColor } from "../helpers/color";

export async function handleCreateVariableCollection(params: {
  name: string;
  modes?: string[];
}) {
  const collection = figma.variables.createVariableCollection(params.name);

  if (params.modes && params.modes.length > 0) {
    const firstMode = collection.modes[0];
    if (firstMode) {
      collection.renameMode(firstMode.modeId, params.modes[0]);
    }
    for (let i = 1; i < params.modes.length; i++) {
      collection.addMode(params.modes[i]);
    }
  }

  return {
    id: collection.id,
    name: collection.name,
    defaultModeId: collection.defaultModeId,
    modes: collection.modes.map((m) => ({ modeId: m.modeId, name: m.name })),
  };
}

function parseVariableValue(
  resolvedType: VariableResolvedDataType,
  raw: string | number | boolean
): VariableValue {
  if (resolvedType === "COLOR") {
    if (typeof raw === "string") {
      const { rgb, opacity } = hexToFigmaColor(raw);
      return { r: rgb.r, g: rgb.g, b: rgb.b, a: opacity };
    }
    return raw as unknown as RGBA;
  }
  if (resolvedType === "FLOAT") {
    return typeof raw === "number" ? raw : Number(raw);
  }
  if (resolvedType === "BOOLEAN") {
    return typeof raw === "boolean" ? raw : raw === "true";
  }
  return String(raw);
}

export async function handleCreateVariable(params: {
  collectionId: string;
  name: string;
  resolvedType: "COLOR" | "FLOAT" | "STRING" | "BOOLEAN";
  valuesByMode?: Record<string, string | number | boolean>;
}) {
  const collection = await figma.variables.getVariableCollectionByIdAsync(params.collectionId);
  if (!collection) {
    throw new Error(`Variable collection '${params.collectionId}' not found`);
  }

  const variable = figma.variables.createVariable(params.name, collection, params.resolvedType);

  if (params.valuesByMode) {
    const modeByName = new Map(collection.modes.map((m) => [m.name.toLowerCase(), m.modeId]));
    for (const [modeKey, val] of Object.entries(params.valuesByMode)) {
      const modeId =
        collection.modes.some((m) => m.modeId === modeKey)
          ? modeKey
          : modeByName.get(modeKey.toLowerCase());

      if (!modeId) {
        throw new Error(
          `Mode '${modeKey}' not found in collection '${collection.name}'. Available modes: ${collection.modes
            .map((m) => `${m.name} (${m.modeId})`)
            .join(", ")}`
        );
      }

      variable.setValueForMode(modeId, parseVariableValue(params.resolvedType, val));
    }
  }

  return {
    id: variable.id,
    name: variable.name,
    resolvedType: variable.resolvedType,
    collectionId: variable.variableCollectionId,
    valuesByMode: variable.valuesByMode,
  };
}

export async function handleBindVariable(params: {
  nodeId: string;
  variableId: string;
  field: string;
}) {
  const node = await figma.getNodeByIdAsync(params.nodeId);
  if (!node) {
    throw new Error(`Node '${params.nodeId}' not found`);
  }

  const variable = await figma.variables.getVariableByIdAsync(params.variableId);
  if (!variable) {
    throw new Error(`Variable '${params.variableId}' not found`);
  }

  if (params.field === "fills" || params.field === "strokes") {
    if (!(params.field in node)) {
      throw new Error(`Node '${params.nodeId}' does not support '${params.field}'`);
    }
    const existing = Array.isArray((node as any)[params.field])
      ? ((node as any)[params.field] as Paint[]).slice()
      : [];
    const basePaint: SolidPaint =
      existing[0] && existing[0].type === "SOLID"
        ? (existing[0] as SolidPaint)
        : { type: "SOLID", color: { r: 0, g: 0, b: 0 } };
    const boundPaint = figma.variables.setBoundVariableForPaint(basePaint, "color", variable);
    (node as any)[params.field] = [boundPaint, ...existing.slice(1)];
  } else {
    if (typeof (node as any).setBoundVariable !== "function") {
      throw new Error(`Node '${params.nodeId}' does not support bound variables`);
    }
    (node as any).setBoundVariable(params.field as VariableBindableNodeField, variable);
  }

  return {
    nodeId: node.id,
    variableId: variable.id,
    field: params.field,
    bound: true,
  };
}

export async function handleGetVariables() {
  const collections = await figma.variables.getLocalVariableCollectionsAsync();
  const variables = await figma.variables.getLocalVariablesAsync();

  return {
    collections: collections.map((c) => ({
      id: c.id,
      name: c.name,
      defaultModeId: c.defaultModeId,
      modes: c.modes.map((m) => ({ modeId: m.modeId, name: m.name })),
      variableIds: c.variableIds,
    })),
    variables: variables.map((v) => ({
      id: v.id,
      name: v.name,
      resolvedType: v.resolvedType,
      collectionId: v.variableCollectionId,
      valuesByMode: v.valuesByMode,
    })),
  };
}

export async function handleSetExplicitVariableMode(params: {
  nodeId: string;
  collectionId: string;
  mode: string;
}) {
  const node = await figma.getNodeByIdAsync(params.nodeId);
  if (!node || !("setExplicitVariableModeForCollection" in node)) {
    throw new Error(`Node '${params.nodeId}' not found or does not support explicit variable modes`);
  }

  const collection = await figma.variables.getVariableCollectionByIdAsync(params.collectionId);
  if (!collection) {
    throw new Error(`Variable collection '${params.collectionId}' not found`);
  }

  const matched =
    collection.modes.find((m) => m.modeId === params.mode) ||
    collection.modes.find((m) => m.name.toLowerCase() === params.mode.toLowerCase());

  if (!matched) {
    throw new Error(
      `Mode '${params.mode}' not found in collection '${collection.name}'. Available modes: ${collection.modes
        .map((m) => `${m.name} (${m.modeId})`)
        .join(", ")}`
    );
  }

  (node as FrameNode).setExplicitVariableModeForCollection(collection, matched.modeId);

  return {
    nodeId: node.id,
    collectionId: collection.id,
    collectionName: collection.name,
    modeId: matched.modeId,
    modeName: matched.name,
  };
}

export async function handleAddVariableMode(params: {
  collectionId: string;
  name: string;
}) {
  const collection = await figma.variables.getVariableCollectionByIdAsync(params.collectionId);
  if (!collection) {
    throw new Error(`Variable collection '${params.collectionId}' not found`);
  }

  const existing = collection.modes.find(
    (m) => m.name.toLowerCase() === params.name.toLowerCase()
  );
  if (existing) {
    return {
      collectionId: collection.id,
      collectionName: collection.name,
      modeId: existing.modeId,
      modeName: existing.name,
      alreadyExisted: true,
      modes: collection.modes.map((m) => ({ modeId: m.modeId, name: m.name })),
    };
  }

  const modeId = collection.addMode(params.name);
  return {
    collectionId: collection.id,
    collectionName: collection.name,
    modeId,
    modeName: params.name,
    alreadyExisted: false,
    modes: collection.modes.map((m) => ({ modeId: m.modeId, name: m.name })),
  };
}
