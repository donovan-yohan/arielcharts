import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { DiagramLink } from '../lib/diagram-mutations';
import type { MermaidPresentation } from '../lib/mermaid-presentation';
import type { SvgHitMap } from '../lib/svg-hit-map';
import { getCanvasEdgeMarker } from '../lib/mermaid-presentation';
import { getConnectModeSourceId } from '../lib/diagram-connect-state';
import type { CanvasContextMenuActions, CanvasContextMenuCapabilities, CanvasContextMenuHit, CanvasContextMenuTarget } from './diagram-canvas';
import type { CanvasContextMenuEntry } from './canvas-context-menu';
import { areMermaidPresentationsEqual, areSvgHitMapsEqual, buildCanvasContextMenuEntries, CANVAS_PAN_EXCLUSION_SELECTOR, getCanvasContextMenuLabel, resolveCanvasContextMenuTarget, getCanvasHistoryShortcut, getCanonicalSelectionAttribute, getControlledConnectSessionTransition, getFlowEdgePresentation, getFlowSelectionChange, getGraphMembershipKey, getMeasuredSemanticPanelPlacement, getNodeClickSelection, getPacketFieldControlLabel, getPacketFieldFormKey, getRendererInteractionMode, getSankeyLinkControlLabel, getSemanticControlsSafeBottom, isSameNodeSelection, pruneInactivePersistentDrafts, shouldEnableCanvasMarquee, shouldHandleCanvasShortcut, shouldHandleCanvasSingleKeyShortcut, shouldHandleGlobalCanvasRenameShortcut, shouldRejectCanvasShortcut, shouldRestoreCanvasFocusAfterPaste, syncCanvasToolbarSafeLane } from './diagram-canvas';
import { getDirtyDraftFields, reconcileCanonicalDraft } from '../lib/canonical-draft';

const canvasSource = readFileSync(new URL('./diagram-canvas.tsx', import.meta.url), 'utf8');
const workspaceSource = readFileSync(new URL('./session-workspace.tsx', import.meta.url), 'utf8');
const e2eWorkspaceSupportSource = readFileSync(new URL('../../../../e2e/support/workspace.ts', import.meta.url), 'utf8');
const e2eYjsSessionSource = readFileSync(new URL('../../../../e2e/support/yjs-session.ts', import.meta.url), 'utf8');
const workspaceE2eSource = readFileSync(new URL('../../../../e2e-workspace-ux-validate.ts', import.meta.url), 'utf8');

describe('canvas cursor callback lifecycle', () => {
  it('withdraws cursor and editing presence only on true canvas unmount and keeps preview gating behind a stable publisher ref', () => {
    expect(canvasSource).toMatch(/onCanvasCursorChangeRef\.current = onCanvasCursorChange;[^]*?onNodeEditingChangeRef\.current = onNodeEditingChange;[^]*?useEffect\(\(\) => \(\) => \{\s*onCanvasCursorChangeRef\.current\?\.\(null\);\s*onNodeEditingChangeRef\.current\?\.\(null\);\s*\}, \[\]\);/u);
    expect(workspaceSource).toMatch(/historyPreviewRef\.current = historyPreview;[^]*?if \(!collaboration \|\| !diagramId \|\| historyPreviewRef\.current !== null\)[^]*?\}, \[collaboration\]\);/u);
  });

  it('derives remote edit indicators independently from selection and clears a removed edited node', () => {
    expect(canvasSource).toMatch(/const remoteEditorsByNodeId = useMemo/u);
    expect(canvasSource).toMatch(/remoteEditors: remoteEditorsByNodeId\.get\(node\.id\) \?\? \[\]/u);
    expect(canvasSource).toMatch(/if \(editingNodeId && !nodeById\.has\(editingNodeId\)\) \{\s*setEditingNodeId\(null\);/u);
    expect(canvasSource).toMatch(/if \(readOnly && editingNodeId\) \{\s*setEditingNodeId\(null\);/u);
    expect(canvasSource).not.toMatch(/cancelNodeEditWhenInactive/u);
    expect(workspaceSource).toMatch(/if \(connectionState === 'reconnecting' \|\| connectionState === 'disconnected'\) \{\s*clearCanvasPresence\(true\);/u);
    expect(workspaceSource).toMatch(/historyPreview !== null \|\| connectionState === 'disconnected'/u);
    expect(workspaceSource).toMatch(/window\.addEventListener\('focus', resumeCanvasPresence\);/u);
    expect(canvasSource).toMatch(/data-testid=\{remoteEditor \? `remote-node-editing-\$\{id\}` : `remote-node-selection-\$\{id\}`\}/u);
    expect(canvasSource).toMatch(/!presence\.canvas\.editing_node_id \? \(\s*<span/u);
  });
});

describe('canvas pan exclusions', () => {
  it('keeps complete forms and marked overlays out of touch, middle-mouse, and Space pan starts', () => {
    expect(CANVAS_PAN_EXCLUSION_SELECTOR).toContain('form');
    expect(CANVAS_PAN_EXCLUSION_SELECTOR).toContain('[data-canvas-pan-exclusion="true"]');
    expect(CANVAS_PAN_EXCLUSION_SELECTOR).toContain('[data-subgraph-drag-target="true"]');
    expect(canvasSource).toMatch(/handActive[^]*?CANVAS_PAN_EXCLUSION_SELECTOR[^]*?return !target\.closest\(exclusion\);/u);
    expect(canvasSource).toMatch(/className="diagram-canvas-shell"[^]*?<div[^]*?className="diagram-canvas"[^]*?data-testid="diagram-canvas"/u);
    const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
    expect(css).toMatch(/^\.diagram-canvas \{[^}]*overflow: clip;[^}]*touch-action: none;/mu);
    expect(canvasSource).toMatch(/<WorkspaceRecord[^>]*className="canvas-sequence-participant-form" data-canvas-pan-exclusion="true"/u);
  });
});

describe('overlay toolbar safe-lane ownership', () => {
  function elementWithBounds(top: number, bottom: number) {
    const values = new Map<string, string>();
    return {
      dataset: {} as DOMStringMap,
      getBoundingClientRect: () => ({ bottom, top }) as DOMRect,
      style: {
        getPropertyValue: (name: string) => values.get(name) ?? '',
        removeProperty: (name: string) => { values.delete(name); },
        setProperty: (name: string, value: string) => { values.set(name, value); },
      },
    } as unknown as HTMLElement;
  }

  it('publishes, grows for a contextual toolbar row, and clears the portal-toolbar lane at the canvas boundary', () => {
    const canvas = elementWithBounds(100, 700);
    const shell = elementWithBounds(100, 700);
    const diagramPane = elementWithBounds(100, 700);
    Object.defineProperty(canvas, 'parentElement', { value: shell });
    Object.defineProperty(shell, 'parentElement', { value: diagramPane });
    const toolbar = elementWithBounds(0, 146);

    expect(syncCanvasToolbarSafeLane(canvas, null)).toBe(false);
    canvas.style.setProperty('--overlay-toolbar-safe-top', '54px');
    expect(syncCanvasToolbarSafeLane(canvas, toolbar)).toBe(true);
    expect(canvas.dataset.overlayToolbarSafeTop).toBe('true');
    expect(canvas.style.getPropertyValue('--overlay-toolbar-safe-top')).toBe('54px');
    expect(shell.style.getPropertyValue('--overlay-toolbar-safe-top')).toBe('54px');
    expect(diagramPane.style.getPropertyValue('--overlay-toolbar-safe-top')).toBe('54px');

    toolbar.getBoundingClientRect = () => ({ bottom: 186, top: 0 }) as DOMRect;
    expect(syncCanvasToolbarSafeLane(canvas, toolbar)).toBe(true);
    expect(canvas.style.getPropertyValue('--overlay-toolbar-safe-top')).toBe('94px');

    // A selected overlay adds the contextual action row below the primary
    // strip; the semantic editor must receive that new bottom immediately.
    toolbar.getBoundingClientRect = () => ({ bottom: 238, top: 0 }) as DOMRect;
    expect(syncCanvasToolbarSafeLane(canvas, toolbar)).toBe(true);
    expect(canvas.style.getPropertyValue('--overlay-toolbar-safe-top')).toBe('146px');

    // Toolbar removal and canvas unmount share the same cleanup contract.
    expect(syncCanvasToolbarSafeLane(canvas, null)).toBe(true);
    expect(canvas.dataset.overlayToolbarSafeTop).toBeUndefined();
    expect(canvas.style.getPropertyValue('--overlay-toolbar-safe-top')).toBe('');
    expect(shell.style.getPropertyValue('--overlay-toolbar-safe-top')).toBe('');
    expect(diagramPane.style.getPropertyValue('--overlay-toolbar-safe-top')).toBe('');
  });

  it('does not retain an undefined parent host when a canvas is detached', () => {
    const canvas = elementWithBounds(100, 700);
    Object.defineProperty(canvas, 'parentElement', { value: null });
    const toolbar = elementWithBounds(0, 146);
    expect(() => syncCanvasToolbarSafeLane(canvas, toolbar)).not.toThrow();
    expect(canvas.style.getPropertyValue('--overlay-toolbar-safe-top')).toBe('54px');
  });

  it('keeps portal discovery and measurement with DiagramCanvas, the semantic-layout owner', () => {
    expect(canvasSource).toMatch(/function findToolbar\(\)[^]*?toolbar\.dataset\.overlayDiagramId === diagramId/u);
    expect(canvasSource).toMatch(/const portalMutationObserver = new MutationObserver\(update\);[^]*?const toolbarMutationObserver = new MutationObserver\(update\);/u);
    expect(canvasSource).toMatch(/toolbarMutationObserver\.disconnect\(\);[^]*?toolbarMutationObserver\.observe\(observedToolbar, \{[^]*?childList: true,[^]*?subtree: true,/u);
    expect(canvasSource).toMatch(/portalMutationObserver\.observe\(document\.body, \{ childList: true \}\);/u);
    expect(canvasSource).toMatch(/const canvasElement: HTMLElement = canvas;[^]*?return observeCanvasToolbarSafeLane\(canvasElement, overlay\?\.diagramId,/u);
    expect(canvasSource).toMatch(/toolbarMutationObserver\.disconnect\(\);[^]*?toolbarResizeObserver\.disconnect\(\);[^]*?canvasResizeObserver\.disconnect\(\);[^]*?syncCanvasToolbarSafeLane\(canvas, null\);/u);
    expect(canvasSource).toMatch(/data-overlay-toolbar-safe-top=\{hasOverlayToolbarSafeLane \|\| undefined\}/u);
    expect(canvasSource).toMatch(/const controlsVisible = canShowCanvasControls\([^]*?const semanticControlsHeight = controlsToolbarHeight > 0 \? controlsToolbarHeight : 54;[^]*?const semanticControlsSafeBottom = getSemanticControlsSafeBottom\([^]*?controlsVisible,[^]*?canvasToolbarStack\.bottom,[^]*?semanticControlsHeight,/u);
    expect(canvasSource).toMatch(/const erEditorBottom = semanticControlsSafeBottom;/u);
    expect(canvasSource).not.toMatch(/publishedControlsSafeBottom/u);
    expect(canvasSource).not.toMatch(/observeCanvasControlsSafeBottom|syncCanvasControlsSafeBottom|getRenderedCanvasControlsSafeBottom|IntersectionObserver\(update, \{ root: canvas/u);
    expect(canvasSource).toMatch(/className="diagram-canvas-shell"[^]*?'--canvas-controls-toolbar-safe-bottom': `\$\{semanticControlsSafeBottom\}px`,/u);
    expect(canvasSource).toMatch(/<OverlayCanvasLayer[^]*?controlsSafeBottom=\{semanticControlsSafeBottom\}/u);
  });

  it('routes the supported landscape E2E slice through the full mobile-landscape contract', () => {
    expect(workspaceE2eSource).toMatch(/if \(slice === 'landscape' \|\| slice === 'mobile-390' \|\| slice === 'mobile-320'\) \{[^]*?const label = slice === 'landscape' \? 'mobile-landscape' : slice;[^]*?const viewport = slice === 'landscape'\s*\? MOBILE_LANDSCAPE_VIEWPORT/u);
    expect(workspaceE2eSource).toMatch(/if \(label === 'mobile-landscape'\) \{[^]*?centerSequenceEditorTarget\(page, target, `\$\{label\} sequence \$\{targetLabel\}`\);/u);
  });

  it('requires settled mobile toolbar controls to be both center-hit and enabled', () => {
    expect(workspaceE2eSource).toMatch(/async function settleCenterHitPoint\([^]*?enabled:\s*!\(element instanceof HTMLButtonElement && element\.disabled\) && element\.getAttribute\('aria-disabled'\) !== 'true',[^]*?latest\.enabled && latest\.ownsCenterHit && latest\.rect\.width >= 44 && latest\.rect\.height >= 44/u);
  });

  it('resets the mobile direct toolbar from a prevent-scroll Select focus anchor', () => {
    expect(workspaceE2eSource).toMatch(/const resetToFirstTool = await firstTool\.evaluate\(async \(button\) => \{[^]*?candidate\.tabIndex = candidate === button \? 0 : -1;[^]*?button\.focus\(\{ preventScroll: true \}\);[^]*?rail\.scrollLeft = 0;[^]*?await new Promise<void>\(\(resolve\) => requestAnimationFrame\(\(\) => resolve\(\)\)\);[^]*?rail\.scrollLeft = 0;[^]*?return document\.activeElement === button;[^]*?\}\);[^]*?assert\(resetToFirstTool,[^]*?await settleCenterHitPoint\(page, firstTool, `\$\{label\} first direct toolbar tool after reset`\);/u);
  });

  it('uses visible camera rails intersecting the canvas for inspector camera-safe E2E bounds', () => {
    const boundedCameraTop = (canvasTop: number, canvasBottom: number, cameraTop: number, cameraBottom: number) => (
      cameraBottom <= canvasTop || cameraTop >= canvasBottom
        ? undefined
        : Math.max(canvasTop, Math.min(canvasBottom, cameraTop))
    );
    // A clipped rail still blocks the overlapping canvas edge; only a rail
    // outside the canvas entirely may use the bottom breathing gap.
    expect(boundedCameraTop(100, 700, 80, 130)).toBe(100);
    expect(boundedCameraTop(100, 700, 660, 730)).toBe(660);
    expect(boundedCameraTop(100, 700, 20, 100)).toBeUndefined();
    expect(boundedCameraTop(100, 700, 700, 760)).toBeUndefined();
    expect(workspaceE2eSource).toMatch(/function visibleCanvasCameraTop\([^]*?camera\.display === 'none' \|\| camera\.visibility === 'hidden'[^]*?camera\.bottom <= canvasTop \|\| camera\.top >= canvasBottom[^]*?return undefined;[^]*?return Math\.max\(canvasTop, Math\.min\(canvasBottom, camera\.top\)\);/u);
    expect(workspaceE2eSource).toMatch(/selectedInspectorLaneEvidence[^]*?visibleCanvasCameraTop\([^]*?selectedInspectorLaneEvidence\.camera/u);
    expect(workspaceE2eSource).toMatch(/inspectorLaneEvidence[^]*?visibleCanvasCameraTop\([^]*?inspectorLaneEvidence\.camera/u);
  });
});

describe('new semantic families', () => {
  it('keeps Mindmap, TreeView, and Ishikawa controls in the measured semantic layer with canonical drafts', () => {
    const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
    expect(canvasSource).toMatch(/data-testid="mindmap-editor-controls"/u);
    expect(canvasSource).toMatch(/data-testid="treeview-editor-controls"/u);
    expect(canvasSource).toMatch(/data-testid="ishikawa-editor-controls"/u);
    expect(canvasSource).toMatch(/MindmapNodeForm[^]*?useCanonicalDraft\(node\)/u);
    expect(canvasSource).toMatch(/TreeViewNodeForm[^]*?useCanonicalDraft\(node\)/u);
    expect(canvasSource).toMatch(/IshikawaCauseForm[^]*?useCanonicalDraft\(cause\)/u);
    expect(canvasSource).toMatch(/WorkspaceInput aria-label="New Mindmap/u);
    expect(canvasSource).toMatch(/export function getMeasuredSemanticPanelPlacement\(canvas: \{ height: number \}, viewport: ViewportRect, requestedBottom: number\)/u);
    expect(canvasSource).toMatch(/const top = Math\.max\(0, viewport\.y\) \+ SEMANTIC_PANEL_TOP_INSET;/u);
    expect(canvasSource).toMatch(/const bottom = Math\.min\(Math\.max\(0, requestedBottom\), Math\.max\(0, canvas\.height - top - 44\)\);/u);
    expect(canvasSource).toMatch(/const semanticPanelPlacement = getMeasuredSemanticPanelPlacement\(canvasSize, canvasViewport, erEditorBottom\);/u);
    expect(canvasSource).toMatch(/MindmapEditorControls bottom=\{semanticPanelPlacement\.bottom\}[^]*?maxHeight=\{semanticPanelPlacement\.maxHeight\}/u);
    expect(canvasSource).toMatch(/function hierarchyPath[^]*?join\(' \/ '\)/u);
    expect(canvasSource).toMatch(/function isInvalidHierarchyParent[^]*?candidateAncestors\.length >= nodePath\.length/u);
    expect(canvasSource).toMatch(/canvas-hierarchy-editor[^]*?New Mindmap parent[^]*?hierarchyPath\(item\)/u);
    expect(canvasSource).toMatch(/const label = `Mindmap node \$\{node\.label\}`;[^]*?disabled=\{isInvalidHierarchyParent/u);
    expect(canvasSource).toMatch(/const label = `TreeView node \$\{node\.label\}`;[^]*?disabled=\{isInvalidHierarchyParent/u);
    expect(canvasSource).toMatch(/isSafeHierarchyIdentity\(identity\)/u);
    expect(workspaceSource).toMatch(/onAddMindmapNode[^]*?mutateCanvasSource/u);
    expect(workspaceSource).toMatch(/onAddTreeViewNode[^]*?mutateCanvasSource/u);
    expect(workspaceSource).toMatch(/onSetIshikawaEffect[^]*?mutateCanvasSource/u);
  });

  it('keeps every Railroad dialect in the measured semantic layer with separate canonical production drafts', () => {
    expect(canvasSource).toMatch(/data-testid="railroad-editor-controls"/u);
    expect(canvasSource).toMatch(/function railroadDialectLabel\(notation: RailroadDiagramSnapshot\['notation'\]\)/u);
    expect(canvasSource).toMatch(/Railroad <small>\{dialect\} safe subset<\/small>/u);
    expect(canvasSource).toMatch(/RailroadEditorControls[^]*?data-canvas-pan-exclusion="true"[^]*?maxHeight/u);
    expect(canvasSource).toMatch(/RailroadRuleForm[^]*?useCanonicalDraft\(rule\)/u);
    expect(canvasSource).toMatch(/getRailroadRuleIdentity\(rule, rules, notation\)/u);
    expect(canvasSource).toMatch(/onEdit\?\.\(identity, \{ definition: draft\.definition \}\)/u);
    expect(canvasSource).toMatch(/onRename\?\.\(identity, draft\.name\)/u);
    expect(canvasSource).toMatch(/onMove\?\.\(identity, 'up'\)/u);
    expect(canvasSource).toMatch(/onDelete\?\.\(identity\)/u);
    expect(canvasSource).toMatch(/isRailroad && !readOnly && railroadDiagram \? <RailroadEditorControls[^]*?maxHeight=\{semanticPanelPlacement\.maxHeight\}/u);
  });

  it('keeps numeric families source-backed, bounded, canonical, and independently validated', () => {
    for (const id of ['pie', 'quadrant', 'xychart', 'radar']) expect(canvasSource).toContain(`data-testid="${id}-editor-controls"`);
    expect(canvasSource).toMatch(/canvas-numeric-editor[^]*?maxHeight/u);
    expect(canvasSource).toMatch(/PieSliceForm[^]*?value: String\(item\.value\)[^]*?useCanonicalDraft\(canonical\)/u);
    expect(canvasSource).toMatch(/QuadrantPointForm[^]*?x: String\(item\.x\)[^]*?y: String\(item\.y\)[^]*?useCanonicalDraft\(canonical\)/u);
    expect(canvasSource).toMatch(/QuadrantLabelForm[^]*?useCanonicalDraft\(\{ value: value \?\? '' \}\)/u);
    expect(canvasSource).toMatch(/XySeriesForm[^]*?useCanonicalDraft\(canonical\)/u);
    expect(canvasSource).toMatch(/RadarCurveForm[^]*?useCanonicalDraft\(canonical\)/u);
    expect(canvasSource).toMatch(/function parseSemanticNumber[^]*?Number\.isFinite/u);
    expect(canvasSource).toMatch(/function runSemanticForm[^]*?const result = action\(\)[^]*?!result\.applied[^]*?setError\(result\.error/u);
    expect(canvasSource).toMatch(/PieSliceForm[^]*?if \(runNumericForm[^]*?resetDraft\(\)/u);
    expect(canvasSource).toMatch(/RadarOptionsForm[^]*?graticule: value\.graticule \?\? 'circle'[^]*?showLegend: value\.showLegend \?\? true/u);
    expect(canvasSource).toMatch(/max: draft\.maxPresent \? parseSemanticNumber[^]*?: undefined/u);
    expect(canvasSource).toMatch(/aria-label="Radar set maximum"[^]*?maxPresent: event\.target\.checked/u);
    expect(canvasSource).toMatch(/WorkspaceInput[^]*?aria-label="Pie show data"[^]*?type="checkbox"/u);
    expect(canvasSource).toMatch(/WorkspaceInput[^]*?aria-label="Radar show legend"[^]*?type="checkbox"/u);
    expect(canvasSource).toMatch(/NumericEditorError[^]*?WorkspaceRecordError error=\{error\}/u);
    expect(canvasSource).toMatch(/isPie && !readOnly && pieDiagram[^]*?bottom=\{semanticPanelPlacement\.bottom\}[^]*?maxHeight=\{semanticPanelPlacement\.maxHeight\}/u);
    expect(canvasSource).toMatch(/isRadar && !readOnly && radarDiagram[^]*?bottom=\{semanticPanelPlacement\.bottom\}[^]*?maxHeight=\{semanticPanelPlacement\.maxHeight\}/u);
    expect(workspaceSource).toMatch(/onAddPieSlice[^]*?mutateCanvasSource/u);
    expect(workspaceSource).toMatch(/onAddQuadrantPoint[^]*?mutateCanvasSource/u);
    expect(workspaceSource).toMatch(/onAddXySeries[^]*?mutateCanvasSource/u);
    expect(workspaceSource).toMatch(/onAddRadarCurve[^]*?mutateCanvasSource/u);
    expect(e2eWorkspaceSupportSource).toMatch(/codeMirrorContent\.cmView\?\.rootView\?\.view\?\.state\?\.doc/u);
    expect(e2eWorkspaceSupportSource).toMatch(/return documentState\.toString\(\);/u);
    expect(e2eWorkspaceSupportSource).not.toMatch(/locator\('\.cm-line'\)\.evaluateAll/u);
    expect(e2eWorkspaceSupportSource).toContain('.diagram-canvas-svg > svg');
    expect(e2eWorkspaceSupportSource).not.toContain('.diagram-canvas-svg svg');
    expect(workspaceE2eSource).toContain('.diagram-canvas-svg > svg');
    expect(workspaceE2eSource).not.toContain('.diagram-canvas-svg svg');
    expect(workspaceE2eSource).toMatch(/function expectResponsiveNumericPanel[^]*?Pie show data[^]*?keyboard\.press\(["']Backspace["']\);[^]*?keyboard\.type\(["']pie["']\);[^]*?keyboard\.press\(["']Enter["']\);[^]*?keyboard\.type\(["']\s\stitle Keyboard source["']\);[^]*?Radar show legend/u);
  });

  it('keeps Sankey and Packet source-backed with stable identities, dirty-draft recovery, and 44px bounded controls', () => {
    for (const id of ['sankey', 'packet']) expect(canvasSource).toContain(`data-testid="${id}-editor-controls"`);
    expect(canvasSource).toMatch(/SankeyEditorControls[^]*?useCanonicalDraft\(canonicalLink\)/u);
    expect(canvasSource).toMatch(/SankeyLinkForm[^]*?getSankeyLinkIdentity\(item, items\)[^]*?if \(runNumericForm[^]*?resetDraft\(\)/u);
    expect(canvasSource).toMatch(/SankeyNodeForm[^]*?getSankeyNodeIdentity\(node, links\)[^]*?if \(runNumericForm[^]*?resetDraft\(\)/u);
    expect(canvasSource).toMatch(/New Sankey link source[^]*?New Sankey link target[^]*?New Sankey link weight/u);
    expect(canvasSource).toMatch(/PacketEditorControls[^]*?useCanonicalDraft\(canonicalField\)/u);
    expect(canvasSource).toMatch(/PacketFieldForm[^]*?getPacketFieldIdentity\(field, fields\)[^]*?start \+ width - 1[^]*?if \(runNumericForm[^]*?resetDraft\(\)/u);
    expect(canvasSource).toMatch(/const safe = identity\.occurrenceCount === 1;[^]*?disabled=\{!safe\}[^]*?Delete/u);
    expect(canvasSource).toMatch(/key=\{getPacketFieldFormKey\(field, diagram\.fields\)\}/u);
    expect(canvasSource).toMatch(/New Packet field label[^]*?New Packet field start[^]*?New Packet field width/u);
    expect(canvasSource).toMatch(/isSankey && !readOnly && sankeyDiagram[^]*?bottom=\{semanticPanelPlacement\.bottom\}[^]*?maxHeight=\{semanticPanelPlacement\.maxHeight\}/u);
    expect(canvasSource).toMatch(/isPacket && !readOnly && packetDiagram[^]*?bottom=\{semanticPanelPlacement\.bottom\}[^]*?maxHeight=\{semanticPanelPlacement\.maxHeight\}/u);
    expect(canvasSource).toMatch(/SankeyEditorControls[^]*?data-canvas-pan-exclusion="true"[^]*?WorkspaceInput/u);
    expect(canvasSource).toMatch(/PacketEditorControls[^]*?data-canvas-pan-exclusion="true"[^]*?WorkspaceInput/u);
    expect(workspaceSource).toMatch(/canUseSemanticFamilyControls\(renderedMermaidText, renderedPreview, 'sankey'\)/u);
    expect(workspaceSource).toMatch(/canUseSemanticFamilyControls\(renderedMermaidText, renderedPreview, 'packet'\)/u);
    expect(workspaceSource).toMatch(/onAddSankeyLink[^]*?mutateCanvasSource/u);
    expect(workspaceSource).toMatch(/onRenameSankeyNode[^]*?mutateCanvasSource/u);
    expect(workspaceSource).toMatch(/onAddPacketField[^]*?mutateCanvasSource/u);
    expect(workspaceSource).toMatch(/onEditPacketField[^]*?mutateCanvasSource/u);
    expect(workspaceSource).toMatch(/const nextText = mutate\(previousText\);\s*setMutationError\(null\);\s*if \(nextText === previousText\) return \{ applied: true \};/u);
    const sourceBackedForms = canvasSource.slice(canvasSource.indexOf('function SankeyEditorControls'), canvasSource.indexOf('function PieEditorControls'));
    expect(sourceBackedForms).not.toMatch(/ReactFlow|svgContainer|mermaidPresentation/u);
    expect(workspaceE2eSource).toMatch(/function expectFlowSemanticEditors[^]*?Archive, "cold"[^]*?Hub, "central"[^]*?expectedSankey[^]*?Sankey link A to B weight 1 \(1 of 2\)[^]*?Packet overlap rejection[^]*?Packet exact no-op recovery control[^]*?expectedPacket[^]*?Packet field Reserved bits 0-3 \(1 of 2\)[^]*?toBeDisabled[^]*?react-flow__node/u);
    expect(workspaceE2eSource).toMatch(/function expectResponsiveNumericPanel[^]*?Sankey panel did not provide internal scrolling[^]*?invalid Sankey weight[^]*?Sankey mutation-error coexistence[^]*?Packet panel did not provide internal scrolling[^]*?Packet mutation-error coexistence/u);
  });

  it('keeps Wardley source-backed, current-preview gated, persistent, and independent from SVG semantics', () => {
    expect(canvasSource).toContain('data-testid="wardley-editor-controls"');
    expect(canvasSource).toMatch(/aria-label="Wardley editor"[^]*?data-canvas-pan-exclusion="true"[^]*?maxHeight/u);
    expect(canvasSource).toMatch(/isWardley && !readOnly && wardleyDiagram[^]*?bottom=\{semanticPanelPlacement\.bottom\}[^]*?maxHeight=\{semanticPanelPlacement\.maxHeight\}/u);
    expect(canvasSource).toMatch(/wardleyNodeRenderKeys = useSemanticRenderIdentityKeys[^]*?wardleyLinkRenderKeys = useSemanticRenderIdentityKeys[^]*?wardleyEvolutionRenderKeys = useSemanticRenderIdentityKeys[^]*?wardleyNoteRenderKeys = useSemanticRenderIdentityKeys/u);
    expect(canvasSource).toMatch(/WardleyNodeForm[^]*?usePersistentCanonicalDraft\(canonical, renderKey, cache\)/u);
    expect(canvasSource).toMatch(/WardleyLinkForm[^]*?usePersistentCanonicalDraft\(item, renderKey, cache\)/u);
    expect(canvasSource).toMatch(/WardleyEvolutionForm[^]*?usePersistentCanonicalDraft\(canonical, renderKey, cache\)/u);
    expect(canvasSource).toMatch(/WardleyNoteForm[^]*?usePersistentCanonicalDraft\(canonical, renderKey, cache\)/u);
    expect(canvasSource).toMatch(/New Wardley node visibility[^]*?New Wardley node evolution[^]*?New Wardley node strategy[^]*?New Wardley node inertia/u);
    expect(canvasSource).toMatch(/New Wardley link source[^]*?New Wardley link kind[^]*?New Wardley link target/u);
    expect(canvasSource).toMatch(/New Wardley evolution component[^]*?New Wardley evolution target/u);
    expect(canvasSource).toMatch(/New Wardley note text[^]*?New Wardley note visibility[^]*?New Wardley note evolution/u);
    expect(workspaceSource).toMatch(/canUseSemanticFamilyControls\(renderedMermaidText, renderedPreview, 'wardley'\)/u);
    for (const action of ['AddWardleyNode', 'EditWardleyNode', 'RenameWardleyNode', 'DeleteWardleyNode', 'MoveWardleyNode', 'AddWardleyLink', 'EditWardleyLink', 'DeleteWardleyLink', 'MoveWardleyLink', 'AddWardleyEvolution', 'EditWardleyEvolution', 'DeleteWardleyEvolution', 'AddWardleyNote', 'EditWardleyNote', 'DeleteWardleyNote', 'MoveWardleyNote', 'AddWardleyPipeline', 'DeleteWardleyPipeline']) {
      expect(workspaceSource).toMatch(new RegExp(`on${action}[^]*?mutateCanvasSourceDetailed`, 'u'));
    }
    const wardleyForms = canvasSource.slice(canvasSource.indexOf('function WardleyEditorControls'), canvasSource.indexOf('function C4EditorControls'));
    expect(wardleyForms).not.toMatch(/ReactFlow|svgContainer|mermaidPresentation/u);
    expect(workspaceE2eSource).toMatch(/function expectWardleySemanticEditor[^]*?Wardley invalid coordinate[^]*?Wardley node add[^]*?Wardley atomic node rename[^]*?Wardley flow add[^]*?Wardley note reorder[^]*?Wardley node and dependent-flow delete[^]*?Wardley undo source[^]*?Wardley · source only/u);
    expect(workspaceE2eSource).toMatch(/function expectRemoteWardleyDraftReconciliation[^]*?writeMcpSourceAndAssertRemoteIsolation[^]*?Dirty local name[^]*?Wardley component Service visibility/u);
    expect(workspaceE2eSource).toMatch(/function expectResponsiveNumericPanel[^]*?Wardley semantic panel[^]*?Wardley invalid coordinate no-write[^]*?Wardley mutation-error coexistence[^]*?Wardley scrolled-last delete control[^]*?Wardley · source only[^]*?expectRemoteWardleyDraftReconciliation/u);
    expect(workspaceE2eSource).toMatch(/expectThemeStableDiagramAndPanelGeometry\(page, panel, 'wardley'/u);
  });

  it('prunes converted Wardley drafts only after a current representable snapshot arrives', () => {
    const cache = new Map([
      ['wardley-node:active', { draft: 'dirty' }],
      ['wardley-node:deleted', { draft: 'stale' }],
    ]);
    pruneInactivePersistentDrafts(cache, ['wardley-node:active'], false);
    expect([...cache.keys()]).toEqual(['wardley-node:active', 'wardley-node:deleted']);
    pruneInactivePersistentDrafts(cache, ['wardley-node:active'], true);
    expect([...cache.keys()]).toEqual(['wardley-node:active']);
    expect(canvasSource).toMatch(/pruneInactivePersistentDrafts\(\s*wardleyNodeDraftCacheRef\.current[^]*?wardleyDiagram !== null[^]*?wardleyEvolutionDraftCacheRef\.current[^]*?wardleyNoteDraftCacheRef\.current/u);
  });

  it('keeps Cynefin source-backed with fixed domains, safe identities, canonical drafts, and deterministic rendering', () => {
    expect(canvasSource).toContain('data-testid="cynefin-editor-controls"');
    expect(canvasSource).toMatch(/aria-label="Cynefin editor"/u);
    expect(canvasSource).toMatch(/CynefinEditorControls[^]*?data-canvas-pan-exclusion="true"[^]*?maxHeight/u);
    expect(canvasSource).toMatch(/diagram\.domains\.map[^]*?<h3>\{formatCynefinDomain\(domain\.name\)\}<\/h3>/u);
    expect(canvasSource).toMatch(/CYNEFIN_DOMAIN_NAMES\.map[^]*?WorkspaceSelect/u);
    expect(canvasSource).toMatch(/CynefinItemForm[^]*?getCynefinItemIdentity\(item, allItems\)[^]*?const safe = identity\.occurrenceCount === 1[^]*?disabled=\{!safe\}/u);
    expect(canvasSource).toMatch(/CynefinTransitionForm[^]*?getCynefinTransitionIdentity\(transition, transitions\)[^]*?const safe = identity\.occurrenceCount === 1[^]*?disabled=\{!safe\}/u);
    expect(canvasSource).toMatch(/useCanonicalDraft<CynefinItem>[^]*?useCanonicalDraft<CynefinTransition>/u);
    expect(canvasSource).toMatch(/cynefinRenderIdentityKeys = useCynefinRenderIdentityKeys\(\s*cynefinDiagram,\s*isCynefinSourceRepresentable/u);
    expect(canvasSource).toMatch(/key=\{itemKeys\.get\(item\)\}/u);
    expect(canvasSource).toMatch(/key=\{transitionKeys\.get\(transition\)\}/u);
    expect(canvasSource).toMatch(/CynefinItemForm[^]*?usePersistentCanonicalDraft\(item, renderKey, draftCache\)/u);
    expect(canvasSource).toMatch(/CynefinTransitionForm[^]*?usePersistentCanonicalDraft\(transition, renderKey, draftCache\)/u);
    expect(canvasSource).toMatch(/itemDraftCacheRef = useRef[^]*?if \(!diagram\)[^]*?itemDraftCache: itemDraftCacheRef\.current/u);
    expect(canvasSource).toMatch(/if \(!sourceRepresentable\)[^]*?itemDraftCacheRef\.current\.clear\(\)[^]*?transitionDraftCacheRef\.current\.clear\(\)/u);
    expect(canvasSource).toMatch(/isCynefin && !readOnly && cynefinDiagram[^]*?bottom=\{semanticPanelPlacement\.bottom\}[^]*?maxHeight=\{semanticPanelPlacement\.maxHeight\}/u);
    expect(workspaceSource).toMatch(/cynefin: \{ seed: 55 \}/u);
    expect(workspaceSource).toMatch(/canUseSemanticFamilyControls\(renderedMermaidText, renderedPreview, 'cynefin'\)/u);
    expect(workspaceSource).toMatch(/if \(nextText === previousText\) return \{ applied: true \};\s*collaboration\.doc\.transact[^]*?collaborationOrigins\.visual\);/u);
    for (const action of ['AddCynefinItem', 'EditCynefinItem', 'DeleteCynefinItem', 'MoveCynefinItem', 'AddCynefinTransition', 'EditCynefinTransition', 'DeleteCynefinTransition', 'MoveCynefinTransition']) {
      expect(workspaceSource).toMatch(new RegExp(`on${action}[^]*?mutateCanvasSource`, 'u'));
    }
    expect(canvasSource).not.toMatch(/on(Add|Delete|Move|Edit)CynefinDomain/u);
    const cynefinForms = canvasSource.slice(canvasSource.indexOf('function CynefinEditorControls'), canvasSource.indexOf('function PieEditorControls'));
    expect(cynefinForms).not.toMatch(/ReactFlow|svgContainer|mermaidPresentation/u);
    expect(workspaceE2eSource).toMatch(/function expectCynefinSemanticEditor[^]*?Cynefin item Complicated Prototype[^]*?Cynefin transition Complex to Clear Simplify[^]*?ControlOrMeta\+z[^]*?cynefinBoundaryPaths[^]*?cynefin-beta:[^]*?complex --> complex/u);
    expect(workspaceE2eSource).toMatch(/function expectResponsiveNumericPanel[^]*?Cynefin panel did not provide internal scrolling[^]*?Mobile transition[^]*?Cynefin mutation-error coexistence[^]*?closed overlay toggle after Cynefin panel scroll/u);
    expect(workspaceE2eSource).toContain(".diagram-canvas-svg > svg");

  });

  it('keeps Treemap and Venn controls source-backed, current-preview gated, and safe for remote form drafts', () => {
    expect(canvasSource).toContain('data-testid="treemap-editor-controls"');
    expect(canvasSource).toContain('data-testid="venn-editor-controls"');
    expect(canvasSource).toMatch(/isTreemap && !readOnly && treemapDiagram[^]*?maxHeight=\{semanticPanelPlacement\.maxHeight\}/u);
    expect(canvasSource).toMatch(/isVenn && !readOnly && vennDiagram[^]*?maxHeight=\{semanticPanelPlacement\.maxHeight\}/u);
    expect(canvasSource).toMatch(/TreemapNodeForm[^]*?getTreemapNodeIdentity\(node, allNodes\)[^]*?occurrenceCount === 1/u);
    expect(canvasSource).toMatch(/VennSubsetForm[^]*?getVennSubsetIdentity\(item, all\)[^]*?occurrenceCount === 1/u);
    expect(canvasSource).toMatch(/VennStyleForm[^]*?getVennStyleIdentity\(item, all\)[^]*?occurrenceCount === 1/u);
    expect(canvasSource).toMatch(/useSemanticRenderIdentityKeys[^]*?if \(!sourceRepresentable\)[^]*?draftCacheRef\.current\.clear/u);
    expect(canvasSource).toMatch(/useSemanticRenderIdentityKeys[^]*?if \(records === null\)[^]*?draftCache: draftCacheRef\.current, keys: new Map/u);
    expect(canvasSource).toMatch(/treemapDiagram\?\.nodes \?\? null[^]*?vennDiagram\?\.subsets \?\? null[^]*?vennDiagram\?\.styles \?\? null/u);
    expect(canvasSource).toMatch(/treemapRenderIdentityKeys = useSemanticRenderIdentityKeys[^]*?\[node\.label, node\.value\][^]*?\[\.\.\.node\.ancestorLabels, node\.label\]/u);
    expect(canvasSource).toMatch(/treemapPathKey[^]*?node\.opaqueId \?\? JSON\.stringify/u);
    expect(canvasSource).toMatch(/treemapPathLabel[^]*?JSON\.stringify\(segment\)/u);
    expect(canvasSource).toMatch(/const peers = allNodes\.filter[^]*?peerIndex === peers\.length - 1/u);
    expect(canvasSource).toMatch(/Delete \$\{label\} subtree containing \$\{descendants\.length \+ 1\}/u);
    expect(canvasSource).toMatch(/TreemapNodeForm[^]*?parseSemanticNumber\(valueDraft\.value, 'Treemap value'\)/u);
    expect(canvasSource).toMatch(/VennSubsetForm[^]*?parseSemanticNumber\(valueDraft\.value, 'Venn subset value'\)/u);
    expect(canvasSource).toMatch(/valueDraft\.value !== String\(item\.value\)[^]*?patch\.value = parseSemanticNumber/u);
    expect(canvasSource).toMatch(/usePersistentCanonicalDraft\(\{ value: item\.sets\.length === 1[^]*?\$\{renderKey\}:rename/u);
    expect(canvasSource).toMatch(/subset\.sets\.length === 1[^]*?A Venn overlap requires at least two authored sets/u);
    expect(canvasSource).toMatch(/New Venn overlap sets[^]*?const sets = \[\.\.\.event\.currentTarget\.selectedOptions\][^]*?setSubset\(\(current\) => \(\{ \.\.\.current, sets \}\)\)/u);
    expect(canvasSource).toMatch(/VennSubsetForm[^]*?const sets = \[\.\.\.event\.currentTarget\.selectedOptions\][^]*?updateDraft\(\(current\) => \(\{ \.\.\.current, sets \}\)\)/u);
    expect(canvasSource).not.toMatch(/(setSubset|updateDraft)\(\(current\) => \(\{[^}]*event\.currentTarget\.selectedOptions/u);
    expect(canvasSource).toMatch(/const peers = all\.filter[^]*?peerIndex === peers\.length - 1/u);
    expect(canvasSource).toMatch(/VENN_STYLE_PROPERTIES = \['color', 'fill', 'fill-opacity', 'opacity', 'stroke', 'stroke-opacity', 'stroke-width'\]/u);
    expect(canvasSource).toMatch(/New Venn style target[^]*?diagram\.subsets\.map/u);
    expect(canvasSource).toMatch(/VennStyleForm[^]*?targets: VennSubset\[\][^]*?\$\{label\} target/u);
    expect(workspaceSource).toMatch(/canUseSemanticFamilyControls\(renderedMermaidText, renderedPreview, 'treemap'\)/u);
    expect(workspaceSource).toMatch(/canUseSemanticFamilyControls\(renderedMermaidText, renderedPreview, 'venn'\)/u);
    for (const action of ['AddTreemapNode', 'EditTreemapNode', 'DeleteTreemapNode', 'MoveTreemapNode', 'ReparentTreemapNode', 'AddVennSubset', 'EditVennSubset', 'DeleteVennSubset', 'MoveVennSubset', 'RenameVennSet', 'AddVennStyle', 'EditVennStyle', 'DeleteVennStyle', 'MoveVennStyle']) expect(workspaceSource).toMatch(new RegExp(`on${action}[^]*?mutateCanvasSourceDetailed`, 'u'));
    expect(workspaceSource).toMatch(/mutateCanvasSourceDetailed[^]*?setMutationError\(message\)[^]*?\{ applied: false, error: message \}/u);
    expect(canvasSource).toMatch(/initialCamera\?: CanvasCameraState[^]*?hasAutoFitInitialRenderRef = useRef\(initialCamera !== undefined\)[^]*?useState<ViewportState>\(initialCamera \?\?/u);
    expect(workspaceSource).toMatch(/diagramCameraSessionRef = useRef\(\{ cameras: new Map<string, CanvasCameraState>\(\), sessionId \}\)[^]*?sessionId !== sessionId[^]*?handleCanvasCameraChange[^]*?diagramCameraSessionRef\.current\.cameras\.set\(activeDiagramId, camera\)[^]*?presenterFollow\.onCameraChange\(camera\)/u);
    expect(workspaceSource).toMatch(/initialCamera=\{activeDiagramId \? diagramCameraSessionRef\.current\.cameras\.get\(activeDiagramId\) : undefined\}[^]*?onCameraChange=\{handleCanvasCameraChange\}/u);
    expect(workspaceE2eSource).toMatch(/function expectTreemapAndVennSemanticEditors[^]*?Treemap branch add[^]*?Treemap edit leaf[^]*?Treemap reorder subtree[^]*?Treemap delete subtree[^]*?Treemap · source only[^]*?Venn omitted-size label-only edit[^]*?Venn atomic set rename[^]*?Venn whitelisted style add[^]*?Venn style delete[^]*?Venn · source only/u);
    expect(workspaceE2eSource).toMatch(/Venn overlap delete[^]*?vennAfterOverlapDelete[^]*?Venn post-overlap-delete canonical source[^]*?currentVenn\.waitFor[^]*?Venn overlap A and GammaSet[^]*?toHaveCount\(0[^]*?waitForSemanticMode\(page, "Venn · editable · form"\)[^]*?reconciledVenn\.waitFor[^]*?deleteGammaSet[^]*?Venn authored set delete/u);
    expect(workspaceE2eSource).toMatch(/advancedTreemap = 'treemap-beta\\n  "Root":::important\\n    "Leaf": 1'[^]*?waitForSource\(page, advancedTreemap\)[^]*?Treemap · source only[^]*?expect\(treemap\)\.toHaveCount\(0\)/u);
    expect(workspaceE2eSource).toMatch(/advancedVenn = 'venn-beta\\n  title Advanced\\n  set A: 1'[^]*?waitForSource\(page, advancedVenn\)[^]*?Venn · source only[^]*?expect\(venn\)\.toHaveCount\(0\)/u);
    expect(workspaceE2eSource).toMatch(/function expectRemoteTreemapVennDraftReconciliation[^]*?const returnDiagramName = await activeTabName\(page\)[^]*?remote Treemap ancestor rename[^]*?Dirty descendant[^]*?rejected one-set Venn overlap[^]*?remote Venn clean rename[^]*?Dirty set rename/u);
    expect(workspaceE2eSource).toMatch(/writeMcpSourceAndAssertRemoteIsolation[^]*?trackDiagramSnapshot\(diagramId\)[^]*?remote undo isolation/u);
    expect(e2eYjsSessionSource).toMatch(/function readYjsDiagramSnapshot[^]*?activity: snapshot\.activity\.filter\(\(event\) => event\.diagramId === diagramId\)[^]*?trackYjsDiagramSnapshot/u);
    expect(workspaceE2eSource).toMatch(/originalASave[^]*?scrollErControlIntoView\(originalASave\)[^]*?deleteSetA[^]*?scrollErControlIntoView\(deleteSetA\)[^]*?saveSetA[^]*?scrollErControlIntoView\(saveSetA\)[^]*?addSubset[^]*?scrollErControlIntoView\(addSubset\)/u);
    expect(workspaceE2eSource).toMatch(/expectRemoteTreemapVennDraftReconciliation[^]*?waitForSource\(page, advancedVenn\)[^]*?waitForCanvas\(page, 'generic'\)[^]*?Venn · source only/u);
    expect(workspaceE2eSource).toMatch(/Treemap\/Venn original-tab camera restoration[^]*?toBe\(transformBefore\)/u);
    expect(workspaceE2eSource).toMatch(/function mermaidThemeEvidence[^]*?viewBox[^]*?geometryFingerprint[^]*?fillColors[^]*?textColors/u);
    expect(workspaceE2eSource).toMatch(/function expectThemeStableDiagramAndPanelGeometry[^]*?\.diagram-canvas-svg > svg[^]*?issue-55-\$\{family\}-light[^]*?geometryFingerprint[^]*?issue-55-\$\{family\}-dark[^]*?geometryFingerprint/u);
    expect(workspaceE2eSource).toMatch(/expectThemeStableDiagramAndPanelGeometry\(page, treemap, 'treemap'[^]*?expectThemeStableDiagramAndPanelGeometry\(page, venn, 'venn'/u);
    expect(workspaceE2eSource).toMatch(/function expectResponsiveNumericPanel[^]*?Treemap semantic panel[^]*?Treemap scrolled-last delete control[^]*?Venn semantic panel[^]*?Venn scrolled-last delete control[^]*?expectRemoteTreemapVennDraftReconciliation/u);
    expect(workspaceE2eSource).toMatch(/function resetFixedWorkspaceOrigin[^]*?requestAnimationFrame[^]*?requestAnimationFrame[^]*?window\.scrollTo\(0, 0\)[^]*?semantic-panel acceptance did not begin at the fixed workspace origin[^]*?toBe\(0\)/u);
    expect(workspaceE2eSource).toMatch(/function expectResponsiveNumericPanel[^]*?resetFixedWorkspaceOrigin\(page, label\)[^]*?resetFixedWorkspaceOrigin\(page, `\$\{label\} Treemap`\)[^]*?responsiveTreemap[^]*?resetFixedWorkspaceOrigin\(page, `\$\{label\} Venn`\)[^]*?responsiveVenn/u);
    expect(workspaceE2eSource).toMatch(/Treemap · editable · form[^]*?closeFlyout\(page, "source"\)[^]*?treemapPanel\.waitFor[^]*?resetFixedWorkspaceOrigin\(page, `\$\{label\} Treemap visible panel`\)[^]*?Treemap semantic panel/u);
    expect(workspaceE2eSource).toMatch(/Venn · editable · form[^]*?closeFlyout\(page, "source"\)[^]*?vennPanel\.waitFor[^]*?resetFixedWorkspaceOrigin\(page, `\$\{label\} Venn visible panel`\)[^]*?Venn semantic panel/u);
    expect(workspaceE2eSource).toMatch(/function expectResponsiveNumericPanel[^]*?advancedTreemap =[^]*?"Root":::important[^]*?Treemap · source only[^]*?advancedVenn = "venn-beta\\n  title Advanced\\n  set A: 1"[^]*?Venn · source only/u);
    expect(workspaceE2eSource).toMatch(/function scrollErControlIntoView[^]*?scrollIntoView[^]*?window\.scrollTo\(0, 0\)/u);
    expect(workspaceE2eSource).toMatch(/function waitForCatalogStarterCameraReady[^]*?requestAnimationFrame[^]*?requestAnimationFrame[^]*?expect\.poll[^]*?requestAnimationFrame[^]*?current === previous[^]*?toBe\(true\)/u);
    expect(workspaceE2eSource).toContain('async function waitForCatalogStarterReadiness(');
    expect(workspaceE2eSource).toContain('return latest.activeTab === name && latest.mode.includes(`${family.label} · editable`);');
    expect(workspaceE2eSource).toContain('timeout: 15_000,');
    expect(workspaceE2eSource).toContain('catalog readiness failed:');
    expect(workspaceE2eSource).toContain('sourceFlyout.isVisible()');
    expect(workspaceE2eSource).toMatch(/function expectCatalogStarterMobileSweep[^]*?selectTabByName\(page, name\)[^]*?waitForCatalogStarterReadiness\(page, family, name[^]*?const currentSvg = page\.locator\('\.diagram-canvas-svg > svg'\)[^]*?currentSvg\.waitFor[^]*?waitForCatalogStarterCameraReady\(page, `\$\{label\} \$\{family\.label\} source baseline`\)[^]*?source open camera[^]*?source close camera/u);
    expect(workspaceE2eSource).toMatch(/function expectCatalogStarterMobileSweep[^]*?originalWorkingTabName[^]*?originalWorkingSource[^]*?originalWorkingMode[^]*?originalWorkingCamera[^]*?selectTabByName\(page, originalWorkingTabName\)[^]*?waitForSource\(page, originalWorkingSource\)[^]*?catalog handoff restored camera[^]*?originalWorkingDiagram\.id/u);
    expect(workspaceE2eSource).toMatch(/function expectResponsiveNumericPanel[^]*?selectTabByName\(page, diagramName\)[^]*?intendedSource[^]*?intendedMode[^]*?numeric restored intended-tab camera[^]*?replaceSource\(page, source\)/u);
    expect(workspaceE2eSource).toMatch(/function expectCatalogStarterSweep[^]*?originalWorkingTabName[^]*?originalWorkingSource[^]*?originalWorkingMode[^]*?originalWorkingCamera[^]*?expectRemoteUpdateWithoutAnchorJump[^]*?Restore generated Flowchart catalog starter after representative MCP proof[^]*?for \(const \{ family, id, name \} of catalogDiagrams\)[^]*?selectTabByName\(page, originalWorkingTabName\)[^]*?waitForSource\(page, originalWorkingSource\)[^]*?toHaveText\(originalWorkingMode\)[^]*?catalog handoff original working camera/u);
    expect(workspaceE2eSource).toMatch(/function assertClosedOverlayToggleBesideError[^]*?hitBelongsToToggle[^]*?width >= 44[^]*?assertContainedInViewport\(page, toggle[^]*?toggleBounds\.y >= canvasBounds\.y \+ 6[^]*?toggle overlaps its error banner/u);
  });

  it('keeps unique Packet rows mounted across preceding-width shifts and withholds ambiguous repeated controls', () => {
    const before = [
      { end: 3, label: 'Header', start: 0 },
      { end: 7, label: 'Payload', start: 4 },
    ];
    const shifted = [
      { end: 5, label: 'Header', start: 0 },
      { end: 9, label: 'Payload', start: 6 },
    ];
    expect(getPacketFieldFormKey(before[1]!, before)).toBe(getPacketFieldFormKey(shifted[1]!, shifted));
    const canonical = { label: 'Payload', start: '4', width: '4' };
    const draft = { ...canonical, label: 'Dirty payload' };
    expect(reconcileCanonicalDraft({ label: 'Payload', start: '6', width: '4' }, draft, getDirtyDraftFields(draft, canonical))).toEqual({
      label: 'Dirty payload', start: '6', width: '4',
    });
    const repeated = [
      { end: 3, label: 'Reserved', start: 0 },
      { end: 7, label: 'Reserved', start: 4 },
    ];
    expect(getPacketFieldFormKey(repeated[0]!, repeated)).not.toBe(getPacketFieldFormKey(repeated[1]!, repeated));
    expect(getPacketFieldControlLabel(repeated[0]!, 0, repeated)).toBe('Packet field Reserved bits 0-3 (1 of 2)');
    expect(getPacketFieldControlLabel(repeated[1]!, 1, repeated)).toBe('Packet field Reserved bits 4-7 (2 of 2)');
    const parallel = [{ source: 'A', target: 'B', value: 1 }, { source: 'A', target: 'B', value: 2 }];
    expect(getSankeyLinkControlLabel(parallel[0]!, 0, parallel)).toBe('Sankey link A to B weight 1 (1 of 2)');
    expect(getSankeyLinkControlLabel(parallel[1]!, 1, parallel)).toBe('Sankey link A to B weight 2 (2 of 2)');
  });
});

describe('ER editor safe area', () => {
  it('keeps the semantic form above the measured canvas controls toolbar', () => {
    expect(canvasSource).toMatch(/export function getSemanticControlsSafeBottom\(visible: boolean, toolbarBottom: number, toolbarHeight: number, gap: number\): number \{[^]*?return visible \? toolbarBottom \+ toolbarHeight \+ gap : 0;/u);
    expect(canvasSource).toMatch(/const erEditorBottom = semanticControlsSafeBottom;/u);
    expect(canvasSource).toMatch(/const semanticPanelPlacement = getMeasuredSemanticPanelPlacement\(canvasSize, canvasViewport, erEditorBottom\);/u);
    expect(canvasSource).toMatch(/<ErEditorControls\s+bottom=\{semanticPanelPlacement\.bottom\}\s+maxHeight=\{semanticPanelPlacement\.maxHeight\}/u);
    const placement = getMeasuredSemanticPanelPlacement({ height: 800 }, { x: 0, y: 0, width: 1440, height: 800 }, 74);
    expect(placement.bottom).toBe(74);
    expect(placement.maxHeight).toBeGreaterThanOrEqual(44);
    expect(placement.maxHeight + placement.bottom + 56).toBeLessThanOrEqual(800);
    expect(canvasSource).toMatch(/function ErEditorControls\(\{\s+bottom,/u);
    expect(canvasSource).toMatch(/canvas-er-editor[^]*?bottom,/u);
  });

  it('uses the synchronous controls visibility reserve for camera-safe capacity', () => {
    const hiddenReserve = getSemanticControlsSafeBottom(false, 12, 54, 8);
    const visibleReserve = getSemanticControlsSafeBottom(true, 12, 54, 8);
    expect(hiddenReserve).toBe(0);
    expect(visibleReserve).toBe(74);
    expect(Math.floor((331 - 8) - 182) - 1).toBe(140);
    expect(Math.floor((331 - visibleReserve) - 182) - 1).toBe(74);
  });
});

describe('relationship and architecture semantic editors', () => {
  it('shares only the measured panel shell while keeping family-specific form controls separate', () => {
    expect(canvasSource).toMatch(/data-testid="class-editor-controls"/u);
    expect(canvasSource).toMatch(/data-testid="state-editor-controls"/u);
    expect(canvasSource).toMatch(/data-testid="requirement-editor-controls"/u);
    expect(canvasSource).toMatch(/ClassRelationshipForm[^]*?Class relationship type/u);
    expect(canvasSource).toMatch(/Class relationship type[^]*?CLASS_RELATION_OPTIONS\.map/u);
    expect(canvasSource).toMatch(/Class \$\{entity\.name\} id/u);
    expect(canvasSource).toMatch(/StateTransitionForm[^]*?State transition source[^]*?State transition target/u);
    expect(canvasSource).toMatch(/State \$\{state\.id\} id/u);
    expect(canvasSource).toMatch(/const endpoints = \[\.\.\.new Set\(states\.map\(\(state\) => state\.id\)\)\]/u);
    expect(canvasSource).toMatch(/RequirementRelationshipForm[^]*?Requirement relationship type/u);
    expect(canvasSource).toMatch(/getClassRelationshipIdentity\(item, index, diagram\.relationships\)/u);
    expect(canvasSource).toMatch(/getStateTransitionIdentity\(item, index, diagram\.transitions\)/u);
    expect(canvasSource).toMatch(/getRequirementRelationshipIdentity\(item, index, diagram\.relationships\)/u);
    expect(canvasSource).toMatch(/const nextRequirementId = Math\.max\(0, \.\.\.diagram\.entities\.map/u);
    expect(canvasSource).toMatch(/id: String\(nextRequirementId\)/u);
    expect(canvasSource).toMatch(/const \[name, setName\] = useState\('req'\)/u);
    expect(workspaceSource).toMatch(/canUseSemanticFamilyControls\(renderedMermaidText, renderedPreview, 'class'\)/u);
    expect(workspaceSource).toMatch(/canUseSemanticFamilyControls\(renderedMermaidText, renderedPreview, 'state'\)/u);
    expect(workspaceSource).toMatch(/canUseSemanticFamilyControls\(renderedMermaidText, renderedPreview, 'requirement'\)/u);
    expect(workspaceSource).toMatch(/mutateCanvasSource\(\(source\) => addClass/u);
    expect(workspaceSource).toMatch(/mutateCanvasSource\(\(source\) => addState/u);
    expect(workspaceSource).toMatch(/mutateCanvasSource\(\(source\) => addRequirement/u);
    expect(workspaceSource).toMatch(/canUseSemanticFamilyControls\(renderedMermaidText, renderedPreview, 'architecture'\)/u);
    expect(workspaceSource).toMatch(/mutateCanvasSource\(\(source\) => addArchitectureService/u);
    expect(canvasSource).toMatch(/data-testid="architecture-editor-controls"/u);
    expect(canvasSource).toMatch(/Architecture group \$\{group\.id\} editor[^]*?Architecture group \$\{group\.id\} title/u);
    expect(canvasSource).toMatch(/data-testid="c4-editor-controls"/u);
    expect(canvasSource).toMatch(/data-testid="block-editor-controls"/u);
    expect(canvasSource).toMatch(/data-testid="swimlane-editor-controls"/u);
    expect(canvasSource).toMatch(/C4 <small>experimental safe subset/u);
    expect(canvasSource).toMatch(/Block <small>beta safe subset/u);
    expect(canvasSource).toMatch(/Swimlane <small>beta safe subset/u);
    expect(workspaceSource).toMatch(/canUseSemanticFamilyControls\(renderedMermaidText, renderedPreview, 'c4'\)/u);
    expect(workspaceSource).toMatch(/canUseSemanticFamilyControls\(renderedMermaidText, renderedPreview, 'block'\)/u);
    expect(workspaceSource).toMatch(/canUseSemanticFamilyControls\(renderedMermaidText, renderedPreview, 'swimlane'\)/u);
    expect(workspaceSource).toMatch(/mutateCanvasSource\(\(source\) => addC4Element/u);
    expect(workspaceSource).toMatch(/mutateCanvasSource\(\(source\) => addBlockNode/u);
    expect(workspaceSource).toMatch(/mutateCanvasSource\(\(source\) => addSwimlaneNode/u);
    expect(canvasSource).toMatch(/onSave\?\.\(group\.id, draft\)/u);
    expect(canvasSource).toMatch(/Architecture service \$\{service\.id\} editor[^]*?Architecture service \$\{service\.id\} title/u);
    expect(canvasSource).toMatch(/onSave\?\.\(service\.id, draft\)/u);
    expect(canvasSource).toMatch(/Architecture junction \$\{junction\.id\} editor[^]*?Architecture junction \$\{junction\.id\} parent/u);
    expect(canvasSource).toMatch(/onSave\?\.\(junction\.id, draft\)/u);
    expect(canvasSource).toMatch(/Architecture edge \$\{signature\} editor[^]*?Architecture edge \$\{signature\} source port[^]*?Architecture edge \$\{signature\} target port/u);
    expect(canvasSource).toMatch(/Architecture alignment \$\{signature\} editor[^]*?Architecture alignment \$\{signature\} members/u);
    expect(canvasSource).toMatch(/data-testid="c4-containment-controls"[^]*?C4 boundary \$\{boundary\.id\} parent/u);
    expect(canvasSource).toMatch(/data-testid="block-containment-controls"[^]*?Block composite \$\{composite\.id\} parent/u);
  });
});

describe('sequence semantic editor', () => {
  it('keeps every representable statement family behind explicit semantic controls', () => {
    expect(canvasSource).toMatch(/New sequence participant kind/u);
    expect(canvasSource).toMatch(/Sequence message sender[^]*?Sequence message recipient[^]*?Sequence message arrow[^]*?Sequence message text/u);
    expect(canvasSource).toMatch(/Sequence note placement[^]*?Sequence note targets[^]*?Sequence note text/u);
    expect(canvasSource).toMatch(/Sequence activation action[^]*?Sequence activation participant/u);
    expect(canvasSource).toMatch(/Sequence fragment label/u);
    expect(canvasSource).toMatch(/onDeleteActivation[^]*?onMoveActivation[^]*?onEditActivation/u);
    expect(workspaceSource).toMatch(/onEditSequenceMessage[^]*?editSequenceMessage/u);
    expect(workspaceSource).toMatch(/onEditSequenceNote[^]*?editSequenceNote/u);
    expect(workspaceSource).toMatch(/onEditSequenceActivation[^]*?editSequenceActivation/u);
    expect(workspaceSource).toMatch(/onEditSequenceFragment[^]*?editSequenceFragment/u);
  });

  it('keeps short touch sequence controls below the measured overlay toolbar lane', () => {
    const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
    expect(css).toMatch(/@media \(max-height: 500px\)[^]*?\.diagram-canvas-shell\[data-overlay-toolbar-safe-top='true'\] > \.canvas-sequence-editor:not\(\.is-centered\)[^]*?top: var\(--overlay-toolbar-safe-top\);/u);
    expect(css).toMatch(/canvas-sequence-editor:not\(\.is-centered\)[^]*?bottom: var\(--canvas-controls-toolbar-safe-bottom\);[^]*?max-height: calc\(100% - var\(--overlay-toolbar-safe-top\) - var\(--canvas-controls-toolbar-safe-bottom\)\);/u);
    const boundedRule = css.match(/\.diagram-canvas-shell\[data-overlay-toolbar-safe-top='true'\] > \.canvas-sequence-editor:not\(\.is-centered\) \{([^}]+)\}/u)?.[1];
    expect(boundedRule).toBeDefined();
    expect(boundedRule).toContain('scroll-padding-bottom: var(--canvas-controls-toolbar-safe-bottom);');
    expect(boundedRule).not.toMatch(/(?:^|\s)padding(?:-[a-z]+)?:/u);
    expect(css).toMatch(/\[data-workspace-panel='semantic'\] \{[^}]*padding: var\(--workspace-space-4\);/u);
    expect(css).toMatch(/canvas-sequence-editor:not\(\.is-centered\)[^]*?scroll-padding-top: var\(--overlay-toolbar-safe-top\);/u);
  });
});

describe('board semantic editor fields', () => {
  it('renders optional GitGraph fields from the operation kind, not whether the source happened to declare them', () => {
    expect(canvasSource).toMatch(/const fields = operation\.kind === 'commit'/u);
    expect(canvasSource).toMatch(/operation\.kind === 'branch'[^]*?GitGraphBranch[^]*?order:/u);
    expect(canvasSource).toMatch(/operation\.kind === 'merge'[^]*?GitGraphMerge[^]*?id: event\.target\.value \|\| undefined/u);
    expect(canvasSource).toMatch(/GitGraphCherryPick[^]*?parent: event\.target\.value \|\| undefined/u);
    expect(canvasSource).not.toMatch(/'order' in draft|'parent' in draft|'type' in draft/u);
  });

  it('uses structured Kanban metadata controls so punctuation remains value data', () => {
    const form = canvasSource.slice(canvasSource.indexOf('function KanbanCardForm'), canvasSource.indexOf('function SectionForm'));
    expect(form).toMatch(/metadata \$\{key\} key/u);
    expect(form).toMatch(/new metadata key/u);
    expect(form).not.toMatch(/event\.target\.value\.split\(','\)\.map\(\(item\)/u);
  });
});

describe('canvas empty-state guidance', () => {
  it('renders no starter prompt when the workspace withholds its empty message', () => {
    expect(canvasSource).toMatch(/emptyMessage\?: string \| null;/u);
    expect(canvasSource).toMatch(/\) : \(!svg && emptyMessage \? \(/u);
  });

  it('routes both canvas starter prompts through the onboarding guidance seam', () => {
    expect(workspaceSource).toMatch(/const canvasGuidance = getWorkspaceCanvasGuidance\(\{/u);
    expect(workspaceSource).toMatch(/emptyMessage=\{canvasGuidance\.emptyMessage\}\s*emptyState=\{canvasGuidance\.emptyState\}/u);
  });
});

describe('canvas blank-click selection ownership', () => {
  it('clears app-owned selection from both the generic canvas click and the React Flow pane while keeping focus roving-only', () => {
    const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
    expect(canvasSource).toMatch(/const handleCanvasClick = useCallback\(\(\) => \{[^]*?setSelection\(\[\]\);/u);
    expect(canvasSource).toMatch(/const handleFlowPaneClick = useCallback\(\(event: ReactMouseEvent\) => \{\s*event\.stopPropagation\(\);\s*handleCanvasClick\(\);/u);
    expect(canvasSource).toMatch(/onPaneClick=\{handleFlowPaneClick\}/u);
    expect(canvasSource).toMatch(/event\.currentTarget\.matches\(':focus-visible'\)/u);
    expect(canvasSource).not.toMatch(/is-focused/u);
    expect(css).toMatch(/\.diagram-node-target:focus-visible\s*\{[^}]*outline:/u);
    expect(css).toMatch(/\.mermaid-flow-node:focus-visible \.mermaid-flow-node-surface/u);
  });
});

describe('canvas wheel ownership', () => {
  it('uses a non-passive native listener so canvas pan and pinch can suppress browser zoom', () => {
    const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
    expect(canvasSource).toMatch(/container\.addEventListener\('wheel', handleCanvasWheel, \{ passive: false \}\);/u);
    expect(canvasSource).toMatch(/container\.addEventListener\('gesturechange', handleSafariGestureChange, \{ passive: false \}\);/u);
    expect(canvasSource).toMatch(/event\.preventDefault\(\);[^]*?getCanvasWheelGesture\(event/u);
    expect(canvasSource).not.toMatch(/onWheel=\{handleWheel\}/u);
    expect(canvasSource).toMatch(/const CANVAS_WHEEL_EXCLUSION_SELECTOR = 'a, button, input, select, textarea, form, \[contenteditable="true"\], \[data-canvas-pan-exclusion/u);
    expect(canvasSource).toMatch(/function canHandleCanvasWheel[^]*?return !target\.closest\(CANVAS_WHEEL_EXCLUSION_SELECTOR\);/u);
    expect(canvasSource).toMatch(/getSafariPinchZoomScale\(gesture\.scale, previousScale\)/u);
    expect(css).toMatch(/\.diagram-canvas\s*\{[^}]*overscroll-behavior:\s*contain;/u);
  });

  it('keeps the focus ring available for keyboard navigation but hides it while a Space drag pans', () => {
    const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
    expect(canvasSource).toMatch(/data-panning=\{spacePressed \|\| overlay\?\.tool === 'hand' \|\| isPanning \|\| undefined\}/u);
    expect(css).toMatch(/\.diagram-canvas:focus-visible\s*\{[^}]*outline:/u);
    expect(css).toMatch(/\.diagram-canvas\[data-panning='true'\]:focus-visible\s*\{\s*outline:\s*none;/u);
  });
});

describe('getRendererInteractionMode', () => {
  it('leaves camera ownership separate while static previews clear connect mode', () => {
    expect(getRendererInteractionMode('connect', false)).toBe('select');
    expect(getRendererInteractionMode('connect', true)).toBe('connect');
    expect(getRendererInteractionMode('select', false)).toBe('select');
    expect(getRendererInteractionMode('laser', false)).toBe('laser');
  });
});

describe('connect mode entry', () => {
  it('seeds and clears a controlled connect session at mode transitions without reacting to selection updates', () => {
    expect(getControlledConnectSessionTransition('select', 'connect', ['source'])).toEqual({ connectSourceId: 'source', resetPending: true });
    expect(getControlledConnectSessionTransition('connect', 'connect', ['changed-selection'])).toBeNull();
    expect(getControlledConnectSessionTransition('connect', 'select', ['source'])).toEqual({ connectSourceId: null, resetPending: true });
  });

  it('keeps direct node context free of duplicate mode controls while retaining its keyboard contract', () => {
    expect(getConnectModeSourceId(['source'])).toBe('source');
    expect(getConnectModeSourceId(['source', 'target'])).toBeNull();
    expect(canvasSource).toMatch(/const toggleConnectMode = useCallback\(\(\) => \{[^]*?getConnectModeSourceId\(selectionRef\.current\)/u);
    expect(canvasSource).toMatch(/getCanvasToolShortcut\(event\.key[^]*?shortcutTool === 'connect'[^]*?setMode\('connect'\)/u);
    expect(canvasSource).not.toMatch(/label="Connect nodes"/u);
    expect(canvasSource).not.toMatch(/label=\{mode === 'laser' \? 'Exit laser pointer' : 'Laser pointer'\}/u);
  });
});

describe('React Flow handle directionality', () => {
  it('leaves sources as connection starts and targets as connection ends', () => {
    expect(canvasSource).toMatch(/mermaid-flow-handle--\$\{position\} mermaid-flow-handle--target[^]*?isConnectableStart=\{false\}/u);
    expect(canvasSource).toMatch(/mermaid-flow-handle--\$\{position\} mermaid-flow-handle--source[^]*?isConnectableEnd=\{false\}/u);
  });
});

describe('flyout viewport measurement', () => {
  it('defers mutation-triggered measurements until the flyout layout frame settles', () => {
    expect(canvasSource).toMatch(/const mutationObserver = new MutationObserver\(\(\) => \{\s*observeFlyouts\(\);\s*scheduleViewportUpdate\(\);\s*\}\);/u);
  });
});

describe('getCanonicalSelectionAttribute', () => {
  it('keeps one stable app-owned snapshot across preview entry and exit', () => {
    const selected = ['Browser', 'API'];
    const beforePreview = getCanonicalSelectionAttribute(selected);
    const duringDetachedPreview = getCanonicalSelectionAttribute(selected);
    const afterCancel = getCanonicalSelectionAttribute(selected);

    expect(beforePreview).toBe('["API","Browser"]');
    expect(duringDetachedPreview).toBe(beforePreview);
    expect(afterCancel).toBe(beforePreview);
  });
});

describe('getGraphMembershipKey', () => {
  it('does not retrigger SVG-derived state for equivalent parser array identities', () => {
    expect(getGraphMembershipKey(['B', 'A'], ['group-b', 'group-a']))
      .toBe(getGraphMembershipKey(['A', 'B'], ['group-a', 'group-b']));
    expect(getGraphMembershipKey(['A'], [])).not.toBe(getGraphMembershipKey(['A', 'B'], []));
  });
});

describe('SVG-derived state equality', () => {
  it('keeps equivalent SVG hit maps and presentation projections as no-ops', () => {
    const hitMap: SvgHitMap = {
      edges: new Map(),
      nodes: new Map([['A', { height: 24, width: 80, x: 12, y: 8 }]]),
      subgraphs: new Map(),
      viewBox: { height: 100, width: 200, x: 0, y: 0 },
    };
    const equivalentHitMap: SvgHitMap = {
      ...hitMap,
      nodes: new Map(hitMap.nodes),
    };
    const presentation: MermaidPresentation = {
      edges: [{ stroke: '#123' }],
      nodes: new Map([['A', { fill: '#fff', text: '#111' }]]),
    };
    const equivalentPresentation: MermaidPresentation = {
      edges: [{ stroke: '#123' }],
      nodes: new Map([['A', { fill: '#fff', text: '#111' }]]),
    };

    expect(areSvgHitMapsEqual(hitMap, equivalentHitMap)).toBe(true);
    expect(areMermaidPresentationsEqual(presentation, equivalentPresentation)).toBe(true);
    expect(areSvgHitMapsEqual(hitMap, { ...equivalentHitMap, nodes: new Map([['A', { height: 24, width: 80, x: 13, y: 8 }]]) })).toBe(false);
  });
});

describe('isSameNodeSelection', () => {
  it('treats React Flow selection callbacks with the same ids as a no-op', () => {
    expect(isSameNodeSelection(['B', 'A'], ['A', 'B'])).toBe(true);
    expect(isSameNodeSelection(['A'], ['A', 'B'])).toBe(false);
  });
});

describe('getFlowSelectionChange', () => {
  it('keeps intentional empty selection while ignoring callbacks from an unavailable or stale graph', () => {
    expect(getFlowSelectionChange([], ['A', 'B'])).toEqual([]);
    expect(getFlowSelectionChange([], [])).toBeNull();
    expect(getFlowSelectionChange([{ id: 'stale' }], ['A', 'B'])).toBeNull();
    expect(getFlowSelectionChange([{ id: 'A' }], ['A', 'B'])).toEqual(['A']);
  });

});

describe('getNodeClickSelection', () => {
  it('keeps ordinary and Shift selection in app-owned click handlers', () => {
    expect(getNodeClickSelection(['A'], 'B', false)).toEqual(['B']);
    expect(getNodeClickSelection(['A'], 'B', true)).toEqual(['A', 'B']);
    expect(getNodeClickSelection(['A', 'B'], 'A', true)).toEqual(['B']);
  });
});

describe('shouldHandleCanvasShortcut', () => {
  it('keeps canvas shortcuts out of source and other typing targets', () => {
    expect(shouldHandleCanvasShortcut(true, true, false)).toBe(true);
    expect(shouldHandleCanvasShortcut(false, false, false)).toBe(false);
    expect(shouldHandleCanvasShortcut(true, true, true)).toBe(false);
  });
});

describe('shouldHandleCanvasSingleKeyShortcut', () => {
  it('accepts canvas descendants while excluding typing and toolbar ownership', () => {
    expect(shouldHandleCanvasSingleKeyShortcut(true, true, false, false)).toBe(true);
    expect(shouldHandleCanvasSingleKeyShortcut(false, true, false, false)).toBe(false);
    expect(shouldHandleCanvasSingleKeyShortcut(true, false, false, false)).toBe(false);
    expect(shouldHandleCanvasSingleKeyShortcut(true, true, true, false)).toBe(false);
    expect(shouldHandleCanvasSingleKeyShortcut(true, true, false, true)).toBe(false);
  });
});

describe('shouldHandleGlobalCanvasRenameShortcut', () => {
  it('leaves F2 with a focused node or section instead of renaming a different selected node', () => {
    expect(shouldHandleGlobalCanvasRenameShortcut(false, true)).toBe(false);
    expect(shouldHandleGlobalCanvasRenameShortcut(true, false)).toBe(false);
    expect(shouldHandleGlobalCanvasRenameShortcut(false, false)).toBe(true);
  });
});

describe('getCanvasHistoryShortcut', () => {
  it('maps Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z without taking non-modifier Z', () => {
    expect(getCanvasHistoryShortcut('z', true, false)).toBe('undo');
    expect(getCanvasHistoryShortcut('Z', true, true)).toBe('redo');
    expect(getCanvasHistoryShortcut('z', false, false)).toBeNull();
    expect(getCanvasHistoryShortcut('y', true, false)).toBe('redo');
  });
});

describe('shouldRestoreCanvasFocusAfterPaste', () => {
  it('restores repeated-paste focus only while no external surface owns it', () => {
    expect(shouldRestoreCanvasFocusAfterPaste(true, false)).toBe(true);
    expect(shouldRestoreCanvasFocusAfterPaste(false, true)).toBe(true);
    expect(shouldRestoreCanvasFocusAfterPaste(false, false)).toBe(false);
  });
});

describe('shouldEnableCanvasMarquee', () => {
  it('keeps drag selection desktop-only without changing touch click selection', () => {
    expect(shouldEnableCanvasMarquee(true, 'select', false)).toBe(true);
    expect(shouldEnableCanvasMarquee(true, 'select', true)).toBe(false);
    expect(shouldEnableCanvasMarquee(true, 'connect', false)).toBe(false);
    expect(shouldEnableCanvasMarquee(false, 'select', false)).toBe(false);
  });
});

describe('keyboard completion behavior', () => {
  it('rejects IME input and keeps focus, shift-code, pending Escape, and Hand gates wired', () => {
    expect(shouldRejectCanvasShortcut({ isComposing: true, key: 'h' })).toBe(true);
    expect(shouldRejectCanvasShortcut({ isComposing: false, key: 'Process' })).toBe(true);
    expect(shouldRejectCanvasShortcut({ isComposing: false, key: 'h' })).toBe(false);
    expect(canvasSource).toContain("event.code === 'Digit1'");
    expect(canvasSource).toContain("event.code === 'Digit2'");
    expect(canvasSource).toContain('shortcutsDialogRef.current?.querySelector');
    expect(canvasSource).toContain('onFitSelection={(bounds)');
    expect(canvasSource).toContain("overlay?.tool !== 'hand'");
  });
});

describe('bounded focus and Hand seams', () => {
  it('preserves the keyboard shortcut initiating target without advancing roving node focus', () => {
    expect(canvasSource).toContain('const origin = event.target instanceof HTMLElement ? event.target : canvas;');
    expect(canvasSource).toContain('shortcutsOriginRef.current = origin;');
    expect(canvasSource).toContain('shortcutsOriginNodeIdRef.current = [...nodeButtonRefs.current.entries()]');
    expect(canvasSource).toMatch(/restoreShortcutsFocusRef\.current = true;[^]*?const originNodeId = shortcutsOriginNodeIdRef\.current;[^]*?currentNodeOrigin[^]*?const restoreTarget[^]*?restoreTarget\.focus\(\{ preventScroll: true \}\);/u);
    expect(canvasSource).toMatch(/suppressCanvasRovingFocusRef\.current = Date\.now\(\);[^]*?const suppressRovingFocus = Date\.now\(\) - suppressCanvasRovingFocusRef\.current < ROVING_SUPPRESS_WINDOW_MS;[^]*?if \(!suppressRovingFocus[^]*?orderedNodeIds\[0\]/u);
  });

  it('keeps Hand from beginning a subgraph drag that can write node positions', () => {
    expect(canvasSource).toMatch(/const handleSubgraphPointerDown[^]*?if \(!canEditStructure \|\| overlay\?\.tool === 'hand' \|\| spacePressed \|\| event\.button !== 0/u);
  });

  it('uses product blank-canvas copy and keeps shortcuts out of the toolbar chrome', () => {
    expect(canvasSource).toContain("emptyMessage = 'Start from a template, or open Source to write Mermaid.'");
    expect(workspaceSource).toContain("? 'Rendering your diagram…' : 'Start from a template, or open Source to write Mermaid.'");
    expect(canvasSource).not.toContain('canvas-toolbar-shortcut');
  });
});

describe('getFlowEdgePresentation', () => {
  it.each(['arrow_circle', 'arrow_cross'] as const)('uses authored stroke color for %s markers', (type) => {
    const link: DiagramLink = {
      length: 1,
      source: 'Browser',
      stroke: 'normal',
      target: 'API',
      type,
    };

    const presentation = getFlowEdgePresentation(link, { stroke: '#d9480f' });

    expect(presentation.markerEnd).toBe(getCanvasEdgeMarker(type, '#d9480f').id);
    expect(presentation.style?.stroke).toBe('#d9480f');
  });
});

const CONTEXT_MENU_HIT: CanvasContextMenuHit = {
  exclusionMatch: false,
  insideToolbar: false,
  mermaidNodeId: null,
  overlayDataSelected: null,
  overlayTestId: null,
};

const CONTEXT_MENU_CAPABILITIES: CanvasContextMenuCapabilities = {
  canEditOverlay: true,
  canEditStructure: true,
  canToggleOverlayLock: true,
  canUnlockOverlayTarget: false,
  hasMermaidNodes: true,
  hasNodeRecord: true,
  isFlowchart: true,
  overlayTargetCount: 1,
  overlayTargetLocked: false,
};

function contextMenuActions() {
  return {
    addAnnotation: vi.fn(), addConnectedNode: vi.fn(), addFlowchartNode: vi.fn(), addShape: vi.fn(),
    alignOverlay: vi.fn(), copyOverlay: vi.fn(), deleteNode: vi.fn(), deleteOverlay: vi.fn(),
    duplicateOverlay: vi.fn(), editNodeLabel: vi.fn(), frameOverlay: vi.fn(), pasteOverlay: vi.fn(),
    reorderOverlay: vi.fn(), selectAllNodes: vi.fn(), toggleOverlayLock: vi.fn(),
  } satisfies CanvasContextMenuActions;
}

function contextMenuEntries(
  target: CanvasContextMenuTarget | null,
  capabilities: Partial<CanvasContextMenuCapabilities> = {},
  actions: CanvasContextMenuActions = contextMenuActions(),
): CanvasContextMenuEntry[] {
  return buildCanvasContextMenuEntries(target, { ...CONTEXT_MENU_CAPABILITIES, ...capabilities }, actions);
}

function contextMenuLabels(entries: readonly CanvasContextMenuEntry[]): string[] {
  return entries.map((entry) => 'type' in entry ? '---' : entry.label);
}

function disabledContextMenuLabels(entries: readonly CanvasContextMenuEntry[]): string[] {
  return entries.flatMap((entry) => 'type' in entry || !entry.disabled ? [] : [entry.label]);
}

function selectContextMenuItem(entries: readonly CanvasContextMenuEntry[], label: string): void {
  const item = entries.find((entry): entry is Exclude<CanvasContextMenuEntry, { type: 'separator' }> => !('type' in entry) && entry.label === label);
  if (!item) throw new Error(`No context menu item labelled ${label}.`);
  item.onSelect();
}

describe('canvas context menu target resolution', () => {
  it('leaves native right-click alone inside excluded surfaces and over the floating toolbar rect', () => {
    expect(resolveCanvasContextMenuTarget({ ...CONTEXT_MENU_HIT, exclusionMatch: true })).toBeNull();
    expect(resolveCanvasContextMenuTarget({ ...CONTEXT_MENU_HIT, insideToolbar: true })).toBeNull();
    expect(resolveCanvasContextMenuTarget({ ...CONTEXT_MENU_HIT, exclusionMatch: true, overlayTestId: 'overlay-object-a' })).toBeNull();
  });

  it('prefers an overlay object over a Mermaid node and reports whether it was already selected', () => {
    expect(resolveCanvasContextMenuTarget({ ...CONTEXT_MENU_HIT, mermaidNodeId: 'A', overlayTestId: 'overlay-object-overlay_1' }))
      .toEqual({ alreadySelected: false, kind: 'overlay-object', targetId: 'overlay_1' });
    expect(resolveCanvasContextMenuTarget({ ...CONTEXT_MENU_HIT, overlayDataSelected: 'true', overlayTestId: 'overlay-object-overlay_1' }))
      .toEqual({ alreadySelected: true, kind: 'overlay-object', targetId: 'overlay_1' });
  });

  it('falls back to the Mermaid node and then to empty canvas', () => {
    expect(resolveCanvasContextMenuTarget({ ...CONTEXT_MENU_HIT, mermaidNodeId: 'A' }))
      .toEqual({ alreadySelected: false, kind: 'mermaid-node', targetId: 'A' });
    expect(resolveCanvasContextMenuTarget(CONTEXT_MENU_HIT)).toEqual({ alreadySelected: false, kind: 'canvas', targetId: '' });
    expect(resolveCanvasContextMenuTarget({ ...CONTEXT_MENU_HIT, overlayTestId: 'overlay-object-' }))
      .toEqual({ alreadySelected: false, kind: 'canvas', targetId: '' });
    expect(resolveCanvasContextMenuTarget({ ...CONTEXT_MENU_HIT, overlayTestId: 'overlay-line-a' }))
      .toEqual({ alreadySelected: false, kind: 'canvas', targetId: '' });
  });

  it('names each menu after the surface it acts on', () => {
    expect(getCanvasContextMenuLabel('canvas')).toBe('Canvas actions');
    expect(getCanvasContextMenuLabel('overlay-object')).toBe('Overlay object actions');
    expect(getCanvasContextMenuLabel('mermaid-node')).toBe('Mermaid node actions');
  });
});

describe('canvas context menu entries', () => {
  const canvasTarget: CanvasContextMenuTarget = { alreadySelected: false, kind: 'canvas', targetId: '' };
  const overlayTarget: CanvasContextMenuTarget = { alreadySelected: true, kind: 'overlay-object', targetId: 'overlay_1' };
  const nodeTarget: CanvasContextMenuTarget = { alreadySelected: false, kind: 'mermaid-node', targetId: 'A' };

  it('offers placement, clipboard, and Mermaid actions on empty canvas', () => {
    expect(contextMenuLabels(contextMenuEntries(canvasTarget))).toEqual([
      'Add text here', 'Add sticky note here', '---',
      'Add rectangle here', 'Add ellipse here', 'Add diamond here', 'Add line here', 'Add arrow here', '---',
      'Paste', '---', 'Add flowchart node', 'Select all',
    ]);
    expect(contextMenuEntries(null)).toEqual([]);
  });

  it('drops the Mermaid group and its separator on a diagram with neither structure nor nodes', () => {
    expect(contextMenuLabels(contextMenuEntries(canvasTarget, { hasMermaidNodes: false, isFlowchart: false })).at(-1)).toBe('Paste');
    expect(contextMenuLabels(contextMenuEntries(canvasTarget, { hasMermaidNodes: false }))).toContain('Add flowchart node');
    expect(contextMenuLabels(contextMenuEntries(canvasTarget, { hasMermaidNodes: false }))).not.toContain('Select all');
  });

  it('routes empty-canvas items to the world point and Mermaid handlers', () => {
    const actions = contextMenuActions();
    const entries = contextMenuEntries(canvasTarget, {}, actions);
    selectContextMenuItem(entries, 'Add sticky note here');
    selectContextMenuItem(entries, 'Add diamond here');
    selectContextMenuItem(entries, 'Add flowchart node');
    selectContextMenuItem(entries, 'Select all');
    expect(actions.addAnnotation).toHaveBeenCalledWith('annotation.sticky');
    expect(actions.addShape).toHaveBeenCalledWith('shape.diamond');
    expect(actions.addFlowchartNode).toHaveBeenCalledTimes(1);
    expect(actions.selectAllNodes).toHaveBeenCalledTimes(1);
  });

  it('disables every write when the overlay scene or Mermaid structure is not writable', () => {
    expect(disabledContextMenuLabels(contextMenuEntries(canvasTarget, { canEditOverlay: false, canEditStructure: false })))
      .toEqual(contextMenuLabels(contextMenuEntries(canvasTarget)).filter((label) => label !== '---'));
    expect(disabledContextMenuLabels(contextMenuEntries(canvasTarget, { canEditStructure: false })))
      .toEqual(['Add flowchart node', 'Select all']);
  });

  it('disables an item whose underlying handler is absent instead of making it a silent no-op', () => {
    const actions = { ...contextMenuActions(), addShape: null, alignOverlay: null };
    expect(disabledContextMenuLabels(contextMenuEntries(canvasTarget, {}, actions)))
      .toEqual(['Add rectangle here', 'Add ellipse here', 'Add diamond here', 'Add line here', 'Add arrow here']);
    expect(disabledContextMenuLabels(contextMenuEntries(overlayTarget, { overlayTargetCount: 2 }, actions)))
      .toEqual(['Bring to front', 'Send to back', 'Align left', 'Align top']);
  });

  it('keeps single-target reorder and multi-target align mutually exclusive on overlay objects', () => {
    expect(contextMenuLabels(contextMenuEntries(overlayTarget))).toEqual([
      'Duplicate', 'Copy', '---', 'Bring to front', 'Send to back', '---', 'Frame selection', '---', 'Lock', 'Delete',
    ]);
    expect(contextMenuLabels(contextMenuEntries(overlayTarget, { overlayTargetCount: 2 }))).toEqual([
      'Duplicate', 'Copy', '---', 'Bring to front', 'Send to back', '---', 'Frame selection', 'Align left', 'Align top', '---', 'Lock', 'Delete',
    ]);
    expect(disabledContextMenuLabels(contextMenuEntries(overlayTarget, { overlayTargetCount: 2 }))).toEqual(['Bring to front', 'Send to back']);
  });

  it('never offers a lock it cannot undo on a kind no surface can unlock', () => {
    expect(contextMenuLabels(contextMenuEntries(overlayTarget, { canToggleOverlayLock: false })))
      .toEqual(['Duplicate', 'Copy', '---', 'Bring to front', 'Send to back', '---', 'Frame selection', '---', 'Delete']);
    expect(contextMenuLabels(contextMenuEntries(overlayTarget, { canToggleOverlayLock: false, overlayTargetLocked: true })))
      .not.toContain('Unlock');
  });

  it('only offers Unlock where the overlay mutation guard would accept it', () => {
    const locked = contextMenuEntries(overlayTarget, { overlayTargetLocked: true });
    expect(contextMenuLabels(locked)).toContain('Unlock');
    expect(disabledContextMenuLabels(locked)).toEqual(['Duplicate', 'Copy', 'Bring to front', 'Send to back', 'Unlock', 'Delete']);
    expect(disabledContextMenuLabels(contextMenuEntries(overlayTarget, { canUnlockOverlayTarget: true, overlayTargetLocked: true })))
      .toEqual(['Duplicate', 'Copy', 'Bring to front', 'Send to back', 'Delete']);
  });

  it('marks the destructive overlay and node entries as danger and routes them to their handlers', () => {
    const actions = contextMenuActions();
    const overlayEntries = contextMenuEntries(overlayTarget, {}, actions);
    const nodeEntries = contextMenuEntries(nodeTarget, {}, actions);
    expect(overlayEntries.flatMap((entry) => 'type' in entry || !entry.danger ? [] : [entry.label])).toEqual(['Delete']);
    expect(nodeEntries.flatMap((entry) => 'type' in entry || !entry.danger ? [] : [entry.label])).toEqual(['Delete node']);
    selectContextMenuItem(overlayEntries, 'Bring to front');
    selectContextMenuItem(overlayEntries, 'Delete');
    selectContextMenuItem(nodeEntries, 'Delete node');
    expect(actions.reorderOverlay).toHaveBeenCalledWith('front');
    expect(actions.deleteOverlay).toHaveBeenCalledTimes(1);
    expect(actions.deleteNode).toHaveBeenCalledTimes(1);
  });

  it('keeps the Mermaid node menu to the three safe actions and gates them on a live node record', () => {
    expect(contextMenuLabels(contextMenuEntries(nodeTarget))).toEqual(['Edit label', 'Add connected node', '---', 'Delete node']);
    expect(disabledContextMenuLabels(contextMenuEntries(nodeTarget, { hasNodeRecord: false })))
      .toEqual(['Edit label', 'Add connected node', 'Delete node']);
    expect(disabledContextMenuLabels(contextMenuEntries(nodeTarget, { canEditStructure: false })))
      .toEqual(['Edit label', 'Add connected node', 'Delete node']);
  });
});

describe('canvas context menu wiring', () => {
  it('captures right-click on the canvas container and mounts the menu outside the overlay block', () => {
    expect(canvasSource).toMatch(/onContextMenu=\{handleCanvasContextMenu\}/u);
    expect(canvasSource).toMatch(/exclusionMatch: Boolean\(event\.target\.closest\(CONTEXT_MENU_EXCLUSION_SELECTOR\)\)/u);
    const overlayMountEnd = canvasSource.indexOf(') : null}', canvasSource.search(/<OverlayCanvasLayer[\s{]/u));
    expect(overlayMountEnd).toBeGreaterThan(0);
    expect(canvasSource.search(/<CanvasContextMenu[\s>]/u)).toBeGreaterThan(overlayMountEnd);
  });

  it('scopes the click-through toolbar bail to the toolbar of the active diagram', () => {
    expect(canvasSource).toMatch(/toolbar\.dataset\.overlayDiagramId === overlay\?\.diagramId/u);
    expect(canvasSource).not.toMatch(/querySelector\('\.overlay-icon-toolbar'\)/u);
  });

  it('closes the open menu on the interactions that invalidate its anchor', () => {
    const closeDependencies = /useEffect\(\(\) => \{ setContextMenu\(null\); \}, \[([^\]]*)\]\)/u.exec(canvasSource)?.[1] ?? '';
    for (const dependency of ['overlay?.tool', 'shortcutsOpen', 'viewport.panX', 'viewport.panY', 'viewport.zoom']) {
      expect(closeDependencies, `the close effect ignores ${dependency}`).toContain(dependency);
    }
    expect(canvasSource).toMatch(/window\.addEventListener\('scroll', close/u);
  });
});
