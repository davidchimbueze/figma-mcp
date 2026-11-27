import { createSolidPaint } from "../helpers/color";
import { ensureFontLoaded } from "../helpers/font";

function assertFigJam(action: string) {
  if (figma.editorType !== "figjam") {
    throw new Error(
      `'${action}' is only supported in FigJam files (current editorType: '${figma.editorType}').`
    );
  }
}

async function setSublayerText(sublayer: TextSublayerNode, text: string) {
  const font =
    sublayer.fontName !== figma.mixed
      ? (sublayer.fontName as FontName)
      : { family: "Inter", style: "Regular" };
  try {
    await figma.loadFontAsync(font);
  } catch {
    await ensureFontLoaded("Inter", "Regular");
  }
  sublayer.characters = text;
}

export async function handleCreateStickyNote(params: {
  text: string;
  authorVisible?: boolean;
  isWideWidth?: boolean;
  color?: string;
  x?: number;
  y?: number;
}) {
  assertFigJam("create_sticky_note");

  const sticky = figma.createSticky();
  await setSublayerText(sticky.text, params.text);

  if (params.authorVisible !== undefined) {
    sticky.authorVisible = params.authorVisible;
  }
  if (params.isWideWidth !== undefined) {
    sticky.isWideWidth = params.isWideWidth;
  }
  if (params.color) {
    sticky.fills = [createSolidPaint(params.color)];
  }
  if (params.x !== undefined) sticky.x = params.x;
  if (params.y !== undefined) sticky.y = params.y;

  return {
    id: sticky.id,
    type: sticky.type,
    text: sticky.text.characters,
    authorVisible: sticky.authorVisible,
    isWideWidth: sticky.isWideWidth,
    x: sticky.x,
    y: sticky.y,
    width: sticky.width,
    height: sticky.height,
  };
}

export type ConnectorMagnet = "NONE" | "AUTO" | "TOP" | "LEFT" | "BOTTOM" | "RIGHT" | "CENTER";
export type ConnectorCap =
  | "NONE"
  | "ARROW_EQUILATERAL"
  | "ARROW_LINES"
  | "TRIANGLE_FILLED"
  | "DIAMOND_FILLED"
  | "CIRCLE_FILLED"
  | "ERD_ZERO_OR_ONE"
  | "ERD_EXACTLY_ONE"
  | "ERD_ZERO_OR_MORE"
  | "ERD_ONE_OR_MORE";

export async function handleCreateConnector(params: {
  startNodeId?: string;
  endNodeId?: string;
  startMagnet?: ConnectorMagnet;
  endMagnet?: ConnectorMagnet;
  startPosition?: { x: number; y: number };
  endPosition?: { x: number; y: number };
  lineType?: "ELBOWED" | "STRAIGHT" | "CURVED";
  startStrokeCap?: ConnectorCap;
  endStrokeCap?: ConnectorCap;
  strokeColor?: string;
  strokeWeight?: number;
  dashPattern?: number[];
  text?: string;
}) {
  assertFigJam("create_connector");

  const connector = figma.createConnector();

  if (params.startNodeId) {
    const startNode = await figma.getNodeByIdAsync(params.startNodeId);
    if (!startNode) throw new Error(`Start node '${params.startNodeId}' not found`);
    connector.connectorStart = {
      endpointNodeId: startNode.id,
      magnet: params.startMagnet || "AUTO",
    };
  } else if (params.startPosition) {
    connector.connectorStart = { position: params.startPosition };
  } else {
    throw new Error("Either 'startNodeId' or 'startPosition' is required");
  }

  if (params.endNodeId) {
    const endNode = await figma.getNodeByIdAsync(params.endNodeId);
    if (!endNode) throw new Error(`End node '${params.endNodeId}' not found`);
    connector.connectorEnd = {
      endpointNodeId: endNode.id,
      magnet: params.endMagnet || "AUTO",
    };
  } else if (params.endPosition) {
    connector.connectorEnd = { position: params.endPosition };
  } else {
    throw new Error("Either 'endNodeId' or 'endPosition' is required");
  }

  if (params.lineType) {
    connector.connectorLineType = params.lineType;
  }
  if (params.startStrokeCap) {
    connector.connectorStartStrokeCap = params.startStrokeCap;
  }
  if (params.endStrokeCap) {
    connector.connectorEndStrokeCap = params.endStrokeCap;
  }
  if (params.strokeColor) {
    connector.strokes = [createSolidPaint(params.strokeColor)];
  }
  if (params.strokeWeight !== undefined) {
    connector.strokeWeight = params.strokeWeight;
  }
  if (params.dashPattern) {
    connector.dashPattern = params.dashPattern;
  }
  if (params.text !== undefined) {
    await setSublayerText(connector.text, params.text);
  }

  return {
    id: connector.id,
    type: connector.type,
    lineType: connector.connectorLineType,
    start: connector.connectorStart,
    end: connector.connectorEnd,
    startStrokeCap: connector.connectorStartStrokeCap,
    endStrokeCap: connector.connectorEndStrokeCap,
    text: connector.text.characters,
  };
}

export async function handleCreateShapeWithText(params: {
  shapeType?: ShapeWithTextNode["shapeType"];
  text?: string;
  fill?: string;
  strokeColor?: string;
  strokeWeight?: number;
  width?: number;
  height?: number;
  x?: number;
  y?: number;
}) {
  assertFigJam("create_shape_with_text");

  const shape = figma.createShapeWithText();
  shape.shapeType = params.shapeType || "ROUNDED_RECTANGLE";

  if (params.text !== undefined) {
    await setSublayerText(shape.text, params.text);
  }
  if (params.fill) {
    shape.fills = [createSolidPaint(params.fill)];
  }
  if (params.strokeColor) {
    shape.strokes = [createSolidPaint(params.strokeColor)];
  }
  if (params.strokeWeight !== undefined) {
    shape.strokeWeight = params.strokeWeight;
  }
  if (params.width !== undefined && params.height !== undefined) {
    shape.resize(params.width, params.height);
  }
  if (params.x !== undefined) shape.x = params.x;
  if (params.y !== undefined) shape.y = params.y;

  return {
    id: shape.id,
    type: shape.type,
    shapeType: shape.shapeType,
    text: shape.text.characters,
    x: shape.x,
    y: shape.y,
    width: shape.width,
    height: shape.height,
  };
}
