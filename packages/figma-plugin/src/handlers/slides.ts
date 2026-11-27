import { createSolidPaint } from "../helpers/color";
import { ensureFontLoaded } from "../helpers/font";

function assertSlides(action: string) {
  if (figma.editorType !== "slides") {
    throw new Error(
      `'${action}' is only supported in Figma Slides files (current editorType: '${figma.editorType}').`
    );
  }
}

export async function handleCreateSlide(params: {
  row?: number;
  col?: number;
  name?: string;
  title?: string;
  subtitle?: string;
  layout?: "TITLE" | "TITLE_AND_BODY" | "BLANK";
  fill?: string;
  textColor?: string;
  isSkippedSlide?: boolean;
}) {
  assertSlides("create_slide");

  const slide =
    params.row !== undefined || params.col !== undefined
      ? figma.createSlide(params.row, params.col)
      : figma.createSlide();

  if (params.name) {
    slide.name = params.name;
  } else if (params.title) {
    slide.name = params.title;
  }

  if (params.fill) {
    slide.fills = [createSolidPaint(params.fill)];
  }
  if (params.isSkippedSlide !== undefined) {
    slide.isSkippedSlide = params.isSkippedSlide;
  }

  const layout = params.layout || (params.title ? "TITLE_AND_BODY" : "BLANK");
  const textFill = createSolidPaint(params.textColor || "#111827");

  if (layout !== "BLANK" && params.title) {
    const titleFont = await ensureFontLoaded("Inter", "Bold");
    const titleNode = figma.createText();
    titleNode.fontName = titleFont;
    titleNode.fontSize = layout === "TITLE" ? 84 : 64;
    titleNode.characters = params.title;
    titleNode.fills = [textFill];
    titleNode.resize(Math.max(400, slide.width - 240), titleNode.height);
    titleNode.textAutoResize = "HEIGHT";
    titleNode.x = 120;
    titleNode.y = layout === "TITLE" ? Math.round(slide.height * 0.36) : 120;
    slide.appendChild(titleNode);

    if (params.subtitle) {
      const subFont = await ensureFontLoaded("Inter", "Regular");
      const subNode = figma.createText();
      subNode.fontName = subFont;
      subNode.fontSize = layout === "TITLE" ? 36 : 32;
      subNode.characters = params.subtitle;
      subNode.fills = [textFill];
      subNode.opacity = 0.8;
      subNode.resize(Math.max(400, slide.width - 240), subNode.height);
      subNode.textAutoResize = "HEIGHT";
      subNode.x = 120;
      subNode.y = titleNode.y + titleNode.height + 32;
      slide.appendChild(subNode);
    }
  }

  return {
    id: slide.id,
    type: slide.type,
    name: slide.name,
    width: slide.width,
    height: slide.height,
    x: slide.x,
    y: slide.y,
    isSkippedSlide: slide.isSkippedSlide,
  };
}

export async function handleGetSlideGrid() {
  assertSlides("get_slide_grid");

  const grid = figma.getSlideGrid();
  const rows = grid.map((row, rowIndex) =>
    row.map((slide, colIndex) => ({
      id: slide.id,
      name: slide.name,
      row: rowIndex,
      col: colIndex,
      width: slide.width,
      height: slide.height,
      isSkippedSlide: slide.isSkippedSlide,
    }))
  );

  return {
    rowCount: rows.length,
    totalSlides: rows.reduce((sum, r) => sum + r.length, 0),
    grid: rows,
  };
}
