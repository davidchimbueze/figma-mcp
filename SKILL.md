---
name: figma-ai-design-prototyping
description: Autonomous UI/UX design, AutoLayout screen generation, 5-state UI matrix, cognitive UX heuristic auditing, interactive prototyping, Figma Variables, FigJam/Slides, and Tailwind React export via @chimbuezedavid/figma-mcp (v2.1.1) and the Figma Companion Plugin.
version: "2.1.1"
---

# Figma AI Design & Prototyping Engine

Use this skill when designing, auditing, prototyping, or exporting UI/UX screens, FigJam diagrams, Figma Slides, or design tokens in Figma through the `@chimbuezedavid/figma-mcp` npm server (65 tools, 3 MCP resources, and 4 guided prompts).

---

## 1. Installation & Setup (First-Time Buyers)

If the user has not connected Figma MCP yet, walk them through these 4 steps:

1. **Verify Node.js 18+:**
   ```bash
   npx -y @chimbuezedavid/figma-mcp doctor
   ```
2. **Export & Install the Figma Desktop Companion Plugin:**
   ```bash
   npx -y @chimbuezedavid/figma-mcp export-plugin ./figma-companion-plugin
   ```
   - Open **Figma Desktop** (any design file) → right-click the canvas → **Plugins → Development → "Import plugin from manifest..."** → select `./figma-companion-plugin/manifest.json`.
   - Press `Ctrl + Alt + P` (Windows) or `Cmd + Opt + P` (Mac) to launch **Figma MCP Bridge**.
3. **Add the MCP Server to Your AI Client** (`claude_desktop_config.json`, `.cursor/mcp.json`, or Antigravity `mcp_config.json`):
   ```json
   {
     "mcpServers": {
       "figma": {
         "command": "npx",
         "args": ["-y", "@chimbuezedavid/figma-mcp"]
       }
     }
   }
   ```
   *(Optional: set `FIGMA_ACCESS_TOKEN` in `env` only if you want headless Figma Cloud REST tools; local canvas editing requires no token.)*
4. **Verify Connection:** The plugin window will show `● Connected (ws://localhost:3055)`. Call `get_figma_status` before editing.

---

## 2. Core Workflow & Phased Confirmation Protocol

Never dump sweeping, untracked changes across an existing artboard. Follow this structured workflow:

1. **Inspect Context First**: Call `get_figma_status` (and `select_figma_file` if multiple tabs are open), then `get_document_info` for pages and `suggestedNextPosition`. Use `get_design_context` (or `figma://document/summary`) for a semantic outline, `inspect_node` (depth-capped at 4) / `get_selection` for targeted elements, and `get_document_tokens` / `get_variables` (or `figma://tokens/active`) for styles and variables.
2. **Checkpoint Before Batch Edits**: Before destructive or large-scale modifications, call `create_checkpoint` so the user can roll back via `restore_checkpoint`.
3. **Plan & Confirm**: For multi-step redesigns or new flows, call `plan_screen_architecture` and present a concrete phase breakdown (target node IDs, layout adjustments, typography changes) for per-phase user confirmation.
4. **Generate Atomically**: Prefer `generate_ui_tree` over dozens of primitive calls. It builds nested AutoLayout hierarchies (`iPhone 16`, `iPhone 16 Pro Max`, `Android`, `Desktop`, `Tablet` presets) with semantic tags (`{ [tag]: nodeId }`), 8pt spatial grid snapping, proportional typography leading, 44x44px minimum touch targets, and zero-emoji enforcement.
5. **Visual Verification**: After generating or editing key screens, call `export_node_image` to inspect the 2x Retina PNG output and verify alignment, contrast, and spacing. Call `focus_viewport` to pan the user's canvas to the new work.

---

## 3. Specialized Capabilities

### UX Intelligence & Cognitive Architecture
- **5 States of UI (`generate_state_matrix`)**: Generate Ideal, Empty Onboarding, Loading Skeleton Shimmer, Empathetic Error (with 1-click retry), and Partial/Boundary stress-test states inside an organized Section or Component Set.
- **Cognitive Audit (`audit_ux_heuristics`)**: Evaluate screens against Hick's Law (choice overload), Fitts's Law (44px touch targets and destructive action spacing), Miller's Law (chunking), and Jakob's Law (conventions).
- **Journey Validation (`validate_user_journey`)**: Detect orphan screens, dead-end screens without back/exit affordances, and unprotected destructive actions.
- **Interactive Variants (`generate_interactive_variants`)**: Build Component Sets with Default, Hover, Pressed, Focused (WCAG 2.4.7 focus ring), and Disabled states pre-wired with `whileHover` and `whilePress` Smart Animate transitions.
- **Microcopy & Compliance (`lint_ux_microcopy`, `lint_design_compliance`)**: Replace placeholder text, vague CTAs, and blaming error messages; enforce 8pt grid, leading, and touch targets.

### Prototyping & Overlays
- Use `set_prototype_interaction`, `batch_link_prototype`, `set_overlay_interaction`, `set_flow_starting_point`, and `get_prototype_connections` (or `figma://prototype/flows`) to wire multi-screen flows (`ON_CLICK`, `ON_HOVER`, `ON_PRESS`, `AFTER_TIMEOUT` with `SMART_ANIMATE`, `DISSOLVE`, `SLIDE_IN`, `MOVE_IN`, `INSTANT`).

### Typography, Variables & Media
- **Typography Themes (`apply_typography_theme`)**: Only apply when the user requests a typography theme or archetype (`institutional`, `modern-saas`, `corporate`, `creative-editorial`, or custom `headingFont` / `bodyFont`).
- **Variables & Modes**: Use `create_variable_collection`, `add_variable_mode`, `create_variable`, `bind_variable`, `set_explicit_variable_mode`, and `set_variable_mode_action` to build and switch Light/Dark or brand themes.
- **Icons & Images**: Use `create_svg_icon` for crisp tinted vector icons (never emojis in UI) and `set_image_fill` for URL, base64, or local image fills.

### FigJam, Figma Slides & Code Export
- **FigJam**: `create_sticky_note`, `create_connector`, `create_shape_with_text` (when `editorType` is `figjam`).
- **Figma Slides**: `create_slide`, `get_slide_grid` (when `editorType` is `slides`).
- **Code Export**: `export_tailwind_react` to convert a Figma node tree into a React component with Tailwind CSS utility classes.
- **Cloud REST (Optional, requires `FIGMA_ACCESS_TOKEN`)**: `rest_get_file`, `rest_get_file_nodes`, `rest_get_images`, `rest_get_comments`, `rest_post_comment`, `rest_get_variables`, `rest_get_components`.

### Guided MCP Prompts
- `architect_ux_experience`, `design_product_flow`, `wire_interactive_prototype`, and `audit_ux_design` provide structured end-to-end workflows when invoked by the user.
