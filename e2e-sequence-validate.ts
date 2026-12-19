import { existsSync } from 'node:fs';
import { screenshotPath } from './e2e/support/browser';
import { chromium, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import {
  assertNoPageErrors,
  assertNoReactFlowError015,
  collectReactFlowDiagnostics,
  getReactFlowNodePosition,
  type ReactFlowError015Diagnostic,
  waitForReactFlowNodePositionMovement,
  waitForReactFlowNodePositions,
} from './e2e/support/react-flow';
import { assertAnchorsStable, assertHitTarget, snapshotAnchors } from './e2e/support/interactions';
import { createRoom, roomShareUrl } from './e2e/support/room-access';
import { canonicalSource, createBlankDiagram, waitForInvalidPreview } from './e2e/support/workspace';

const FLOWCHART_FIXTURE = `flowchart LR
  A[Main] --> B[Done]`;

const API_SEQUENCE_FIXTURE = `sequenceDiagram
  autonumber
  participant Browser
  participant Gateway
  participant Auth
  participant Service
  participant DB
  Browser->>Gateway: POST /orders
  activate Gateway
  Gateway->>Auth: validate token
  Auth-->>Gateway: approved
  Gateway->>Service: create order
  activate Service
  Service->>DB: INSERT order
  DB-->>Service: order id
  Service-->>Gateway: 201 Created
  deactivate Service
  Gateway-->>Browser: 201 Created
  deactivate Gateway
  Browser->>Gateway: POST /orders (expired token)
  Gateway->>Auth: validate token
  Auth-->>Gateway: 401 Unauthorized
  Gateway-->>Browser: 401 Unauthorized`;
const NEGATIVE_DOM_OBSERVATION_WINDOW_MS = 300;
const WORKSPACE_ANCHORS = {
  canvas: '[data-testid="canvas-first-workspace"]',
  footer: '[data-testid="workspace-footer"]',
  tabBar: '[data-testid="diagram-tab-bar"]',
  topbar: '.workspace-topbar',
};

async function ensureSourceFlyoutOpen(page: Page): Promise<Locator> {
  const toggle = page.getByTestId('source-flyout-toggle');
  if (await toggle.getAttribute('aria-expanded') !== 'true') {
    await toggle.click();
  }

  const editor = page.locator('.cm-content');
  await editor.waitFor({ state: 'visible', timeout: 15000 });
  return editor;
}

async function closeSourceFlyout(page: Page): Promise<void> {
  const toggle = page.getByTestId('source-flyout-toggle');
  if (await toggle.getAttribute('aria-expanded') === 'true') {
    await toggle.click();
    await page.getByTestId('source-flyout').waitFor({ state: 'detached', timeout: 15000 });
  }
}

async function readCanonicalSource(page: Page): Promise<string> {
  await ensureSourceFlyoutOpen(page);
  const source = await canonicalSource(page);
  await closeSourceFlyout(page);
  return source;
}

async function replaceSource(page: Page, source: string): Promise<void> {
  const editor = await ensureSourceFlyoutOpen(page);
  await editor.click();
  await page.keyboard.press('ControlOrMeta+A');
  const pasteHandled = await editor.evaluate((element, text) => {
    const clipboard = new DataTransfer();
    clipboard.setData('text/plain', text);
    return !element.dispatchEvent(new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: clipboard,
    }));
  }, source);
  if (!pasteHandled) throw new Error('CodeMirror did not handle the source replacement paste event.');
}

async function waitForCanvas(page: Page, mode: 'flowchart' | 'sequence' | 'generic'): Promise<void> {
  await page.waitForFunction((expectedMode) => {
    const modeLabel = document.querySelector('[data-testid="diagram-mode"]')?.textContent ?? '';
    const svg = document.querySelector('.diagram-canvas-svg svg');
    const structuralTools = document.querySelector('button[aria-label="Add flowchart node"]');
    const sequenceTools = document.querySelector('[data-testid="sequence-editor-controls"]');
    return !!svg?.getAttribute('viewBox')
      && (expectedMode === 'flowchart'
        ? !!structuralTools && !sequenceTools && modeLabel.includes('Flowchart · editable')
        : expectedMode === 'sequence'
          ? !structuralTools && !!sequenceTools && modeLabel.includes('Sequence · editable')
          : !structuralTools && !sequenceTools && modeLabel.includes('source only'));
  }, mode, { timeout: 15000 });
}

async function waitForStableSvgInnerHtml(page: Page, label: string): Promise<string> {
  const svg = page.locator('.diagram-canvas-svg svg');
  const settleIntervalMs = 300;
  const deadline = Date.now() + 15_000;
  let stableSince = Date.now();
  let value = await svg.innerHTML();
  while (Date.now() < deadline) {
    await page.waitForTimeout(50);
    const nextValue = await svg.innerHTML();
    if (nextValue !== value) {
      value = nextValue;
      stableSince = Date.now();
      continue;
    }
    if (Date.now() - stableSince >= settleIntervalMs) return value;
  }
  throw new Error(`${label} did not keep the same SVG markup for ${settleIntervalMs}ms.`);
}

async function waitForTransformChange(page: Page, layer: Locator, previous: string | null): Promise<string | null> {
  await page.waitForFunction((lastTransform) => {
    const layerElement = document.querySelector('.diagram-canvas-svg')?.parentElement;
    return layerElement?.getAttribute('style') !== lastTransform;
  }, previous, { timeout: 5000 });
  return layer.getAttribute('style');
}

async function observeButtonAbsentFor(page: Page, ariaLabel: string, durationMs: number): Promise<boolean> {
  const selector = `button[aria-label=${JSON.stringify(ariaLabel)}]`;
  return page.evaluate<boolean>(`(() => {
    const selector = ${JSON.stringify(selector)};
    if (document.querySelector(selector)) return false;

    return new Promise((resolve) => {
      let settled = false;
      let timer = 0;
      const finish = (absent) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        observer.disconnect();
        resolve(absent);
      };
      const containsButton = (node) => node instanceof Element
        && (node.matches(selector) || node.querySelector(selector) !== null);
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          if ((record.type === 'attributes' && containsButton(record.target))
            || [...record.addedNodes].some(containsButton)) {
            finish(false);
            return;
          }
        }
      });
      observer.observe(document.documentElement, {
        attributeFilter: ['aria-label'],
        attributes: true,
        childList: true,
        subtree: true,
      });
      timer = window.setTimeout(() => { finish(true); }, ${JSON.stringify(durationMs)});
    });
  })()`);
}

async function assertNarrowSequenceControls(page: Page): Promise<void> {
  await closeSourceFlyout(page);
  await page.setViewportSize({ height: 720, width: 320 });
  await page.getByTestId('sequence-editor-controls').waitFor({ state: 'visible', timeout: 15_000 });
  const layout = await page.evaluate(() => {
    const forms = [...document.querySelectorAll<HTMLElement>('[data-testid="sequence-editor-controls"] form')];
    return {
      documentFits: document.documentElement.scrollWidth <= window.innerWidth,
      formCount: forms.length,
      formsFit: forms.every((form) => {
        const rect = form.getBoundingClientRect();
        return rect.left >= -0.5 && rect.right <= window.innerWidth + 0.5;
      }),
    };
  });
  if (!layout.documentFits || !layout.formsFit || layout.formCount < 6) {
    throw new Error(`Sequence controls overflowed a 320px viewport: ${JSON.stringify(layout)}`);
  }
  await page.setViewportSize({ height: 900, width: 1400 });
}

async function assertZenUmlPluginAndControls(page: Page): Promise<void> {
  const source = `zenuml
  @Actor Client
  API as Checkout API
  Client->API: request
  Client->API.checkout() {
  }`;
  await replaceSource(page, source);
  await page.waitForFunction(() => {
    const mode = document.querySelector('[data-testid="diagram-mode"]')?.textContent ?? '';
    return mode.includes('ZenUML · editable · form')
      && document.querySelector('.diagram-canvas-svg svg')?.getAttribute('viewBox')
      && document.querySelector('[data-testid="zenuml-editor-controls"]');
  }, undefined, { timeout: 30_000 });
  await closeSourceFlyout(page);
  const panel = page.getByTestId('zenuml-editor-controls');
  await panel.getByRole('button', { name: 'Add participant', exact: true }).click();
  await panel.getByLabel('New ZenUML message sender').selectOption('Client');
  await panel.getByLabel('New ZenUML message recipient').selectOption('API');
  await panel.getByLabel('New ZenUML message text').fill('confirmed');
  await panel.getByRole('button', { name: 'Add message', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.diagram-canvas-svg')?.textContent?.includes('confirmed'), undefined, { timeout: 15_000 });
  await panel.getByLabel('New ZenUML control parent').selectOption({ index: 1 });
  await panel.getByRole('button', { name: 'Add control', exact: true }).click();
  const mutated = await readCanonicalSource(page);
  if (!mutated.includes('  Service') || !mutated.includes('  Client->API: confirmed') || !mutated.includes('    if(condition) {')) {
    throw new Error(`ZenUML form did not write canonical source: ${mutated}`);
  }
  await closeSourceFlyout(page);
  const canvas = page.locator('[aria-label="Interactive diagram canvas"]');
  await canvas.press('ControlOrMeta+z');
  await canvas.press('ControlOrMeta+z');
  await page.waitForFunction(() => !document.querySelector('.diagram-canvas-svg')?.textContent?.includes('confirmed'), undefined, { timeout: 15_000 });
  const undone = await readCanonicalSource(page);
  if (undone.includes('Client->API: confirmed')) throw new Error(`ZenUML mutation did not participate in canvas undo: ${undone}`);
  await closeSourceFlyout(page);

  await page.setViewportSize({ height: 720, width: 320 });
  const narrowLayout = await panel.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const canvasRect = element.closest<HTMLElement>('[aria-label="Interactive diagram canvas"]')?.getBoundingClientRect();
    return {
      contained: !!canvasRect && rect.left >= canvasRect.left - 0.5 && rect.right <= canvasRect.right + 0.5,
      documentFits: document.documentElement.scrollWidth <= window.innerWidth,
      internallyScrollable: element.scrollHeight > element.clientHeight && getComputedStyle(element).overflowY !== 'visible',
    };
  });
  if (!narrowLayout.contained || !narrowLayout.documentFits || !narrowLayout.internallyScrollable) {
    throw new Error(`ZenUML controls failed the 320px measured-panel contract: ${JSON.stringify(narrowLayout)}`);
  }
  await page.setViewportSize({ height: 900, width: 1400 });

  const advancedSource = `zenuml
  title Advanced source remains renderable
  A->B: hello`;
  await replaceSource(page, advancedSource);
  await page.waitForFunction(() => {
    const mode = document.querySelector('[data-testid="diagram-mode"]')?.textContent ?? '';
    return mode.includes('ZenUML · source only')
      && document.querySelector('.diagram-canvas-svg svg')?.getAttribute('viewBox')
      && !document.querySelector('[data-testid="zenuml-editor-controls"]');
  }, undefined, { timeout: 15_000 });
  await page.screenshot({ path: screenshotPath('arielcharts-zenuml.png') });
}

async function assertSequenceInlineTextEditing(page: Page): Promise<void> {
  const source = `sequenceDiagram
  participant A as Alpha
  participant B as Alpha
  A->>B: repeated message
  B-->>A: repeated message
  Note over A,B: repeated note
  Note over A,B: repeated note
  alt repeated fragment
    A->>B: first branch
  end
  opt repeated fragment
    B-->>A: second branch
  end`;
  await replaceSource(page, source);
  await waitForCanvas(page, 'sequence');
  await closeSourceFlyout(page);
  await waitForStableSvgInnerHtml(page, 'sequence semantic text targets');
  const transformedLayer = page.locator('.diagram-canvas-svg').locator('..');
  const readCamera = async (): Promise<string | null> => transformedLayer.getAttribute('style');
  const getBlankCanvasPanPoint = async (): Promise<{ x: number; y: number }> => page.evaluate(() => {
    const canvas = document.querySelector<HTMLElement>('[aria-label="Interactive diagram canvas"]');
    if (!canvas) throw new Error('Sequence inline editing fixture has no interactive canvas.');
    const bounds = canvas.getBoundingClientRect();
    for (const y of [bounds.bottom - 160, bounds.bottom - 224, bounds.bottom - 288]) {
      for (const x of [bounds.left + (bounds.width / 2), bounds.left + 32, bounds.right - 32]) {
        const target = document.elementFromPoint(x, y);
        if (target && canvas.contains(target) && !target.closest('[data-canvas-pan-exclusion="true"], button, input, select, textarea, form, [role="button"], svg')) {
          return { x, y };
        }
      }
    }
    throw new Error('Sequence inline editing fixture has no blank non-excluded canvas pan point.');
  });
  const positionSequenceTextTargets = async (): Promise<void> => {
    await page.getByRole('button', { name: 'Fit diagram', exact: true }).click();
    await page.waitForTimeout(240);
    const fittedCamera = await readCamera();
    const panPoint = await getBlankCanvasPanPoint();
    await page.mouse.move(panPoint.x, panPoint.y);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(panPoint.x, panPoint.y + 128, { steps: 8 });
    await page.mouse.up({ button: 'middle' });
    await page.waitForTimeout(120);
    const pannedCamera = await readCamera();
    if (pannedCamera === fittedCamera) {
      throw new Error('Sequence inline editing fixture middle-pan did not change the fitted camera.');
    }
  };
  await positionSequenceTextTargets();

  const anchorsBefore = await snapshotAnchors(page, WORKSPACE_ANCHORS);
  const transformBefore = await readCamera();
  const target = (selector: string, index: number) => page.locator(selector).nth(index);

  const cancel = async (locator: Locator, label: string): Promise<void> => {
    await positionSequenceTextTargets();
    await locator.waitFor({ state: 'visible', timeout: 15_000 });
    await assertHitTarget(page, locator, `${label} SVG target`);
    const cameraBeforeEdit = await readCamera();
    await locator.dblclick();
    const editor = page.getByLabel(label, { exact: true });
    await editor.waitFor({ state: 'visible', timeout: 5_000 });
    await editor.fill(`cancel ${label}`);
    await editor.press('Escape');
    await editor.waitFor({ state: 'detached', timeout: 5_000 });
    await expect.poll(async () => page.getByLabel('Interactive diagram canvas', { exact: true }).evaluate((canvas) => canvas === document.activeElement), {
      timeout: 5_000,
      message: `${label} did not return focus to the interactive canvas after Escape.`,
    }).toBe(true);
    if (await readCamera() !== cameraBeforeEdit) {
      throw new Error(`${label} cancel changed the sequence camera.`);
    }
  };

  const commit = async (locator: Locator, label: string, nextText: string): Promise<void> => {
    await positionSequenceTextTargets();
    await locator.waitFor({ state: 'visible', timeout: 15_000 });
    await assertHitTarget(page, locator, `${label} SVG target`);
    const cameraBeforeEdit = await readCamera();
    await locator.dblclick();
    const editor = page.getByLabel(label, { exact: true });
    await editor.waitFor({ state: 'visible', timeout: 5_000 });
    await editor.fill(nextText);
    await editor.press('Enter');
    await editor.waitFor({ state: 'detached', timeout: 5_000 });
    await waitForCanvas(page, 'sequence');
    await waitForStableSvgInnerHtml(page, `${label} committed sequence target`);
    if (await readCamera() !== cameraBeforeEdit) {
      throw new Error(`${label} commit changed the sequence camera.`);
    }
  };

  await cancel(target('.diagram-canvas-svg svg g[data-et="participant"] text', 1), 'Edit sequence participant');
  await cancel(target('.diagram-canvas-svg svg .messageText', 1), 'Edit sequence message');
  await cancel(target('.diagram-canvas-svg svg g[data-et="note"] text', 1), 'Edit sequence note');
  await cancel(target('.diagram-canvas-svg svg g[data-et="control-structure"] > text:last-of-type', 1), 'Edit sequence fragment');
  if (await readCanonicalSource(page) !== source) {
    throw new Error('Escaping an inline sequence edit changed canonical Mermaid source.');
  }

  await commit(target('.diagram-canvas-svg svg g[data-et="participant"] text', 1), 'Edit sequence participant', 'Bravo');
  let nextSource = await readCanonicalSource(page);
  if (!nextSource.includes('participant A as Alpha') || !nextSource.includes('participant B as Bravo')) {
    throw new Error(`Participant inline edit did not map B to its source statement: ${nextSource}`);
  }

  await commit(target('.diagram-canvas-svg svg .messageText', 1), 'Edit sequence message', 'second message');
  nextSource = await readCanonicalSource(page);
  if (!nextSource.includes('A->>B: repeated message') || !nextSource.includes('B-->>A: second message')) {
    throw new Error(`Message inline edit did not map the second repeated label to its source statement: ${nextSource}`);
  }

  await commit(target('.diagram-canvas-svg svg g[data-et="note"] text', 1), 'Edit sequence note', 'second note');
  nextSource = await readCanonicalSource(page);
  if (!nextSource.includes('Note over A,B: repeated note') || !nextSource.includes('Note over A,B: second note')) {
    throw new Error(`Note inline edit did not map the second repeated label to its source statement: ${nextSource}`);
  }

  await commit(target('.diagram-canvas-svg svg g[data-et="control-structure"] > text:last-of-type', 1), 'Edit sequence fragment', 'second fragment');
  nextSource = await readCanonicalSource(page);
  if (!nextSource.includes('alt repeated fragment') || !nextSource.includes('opt second fragment')) {
    throw new Error(`Fragment inline edit did not map the second repeated label to its source statement: ${nextSource}`);
  }

  assertAnchorsStable(anchorsBefore, await snapshotAnchors(page, WORKSPACE_ANCHORS));
  if (await transformedLayer.getAttribute('style') !== transformBefore) {
    throw new Error('Inline sequence edits changed the generic Mermaid camera transform.');
  }
}

interface GenericFitBounds {
  fits: boolean;
  svgStyle: string | null;
  viewBox: string | null;
  svg: { bottom: number; height: number; left: number; right: number; top: number; width: number };
  canvas: { bottom: number; height: number; left: number; right: number; top: number; width: number };
}

async function getGenericFitBounds(page: Page): Promise<GenericFitBounds> {
  return page.evaluate(() => {
    const canvas = document.querySelector('[aria-label="Interactive diagram canvas"]');
    const svg = document.querySelector('.diagram-canvas-svg svg');
    if (!(canvas instanceof HTMLElement) || !(svg instanceof SVGSVGElement)) {
      return { canvas: { bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0 }, fits: false, svg: { bottom: 0, height: 0, left: 0, right: 0, top: 0, width: 0 }, svgStyle: null, viewBox: null };
    }

    const canvasBounds = canvas.getBoundingClientRect();
    const svgBounds = svg.getBoundingClientRect();
    const fits = svgBounds.width <= canvasBounds.width - 96
      && svgBounds.height <= canvasBounds.height - 96
      && svgBounds.left >= canvasBounds.left
      && svgBounds.top >= canvasBounds.top
      && svgBounds.right <= canvasBounds.right
      && svgBounds.bottom <= canvasBounds.bottom;
    return {
      canvas: { bottom: canvasBounds.bottom, height: canvasBounds.height, left: canvasBounds.left, right: canvasBounds.right, top: canvasBounds.top, width: canvasBounds.width },
      fits,
      svg: { bottom: svgBounds.bottom, height: svgBounds.height, left: svgBounds.left, right: svgBounds.right, top: svgBounds.top, width: svgBounds.width },
      svgStyle: svg.getAttribute('style'),
      viewBox: svg.getAttribute('viewBox'),
    };
  });
}

function nodeById(page: Page, id: string): Locator {
  return page.locator(`.react-flow__node[data-id=${JSON.stringify(id)}]`);
}

async function assertMultiSelectedNodeDrag(
  page: Page,
  peer: Page,
  reactFlowError015: ReactFlowError015Diagnostic[],
): Promise<boolean> {
  const first = page.locator('.react-flow__node').nth(0);
  const second = page.locator('.react-flow__node').nth(1);
  const firstId = await first.getAttribute('data-id');
  const secondId = await second.getAttribute('data-id');
  if (!firstId || !secondId || firstId === secondId) throw new Error('Group-drag fixture requires two stable node IDs.');
  await Promise.all([
    nodeById(peer, firstId).waitFor({ state: 'visible', timeout: 15_000 }),
    nodeById(peer, secondId).waitFor({ state: 'visible', timeout: 15_000 }),
  ]);
  await first.click();
  await page.waitForFunction((selectedId) => {
    const selected = [...document.querySelectorAll<HTMLElement>('.react-flow__node.selected')];
    return selected.length === 1 && selected[0]?.dataset.id === selectedId;
  }, firstId, { timeout: 5_000 });
  await second.click({ modifiers: ['Shift'] });
  await page.waitForFunction((selectedIds) => {
    const selected = [...document.querySelectorAll<HTMLElement>('.react-flow__node.selected')]
      .map((node) => node.dataset.id)
      .sort();
    return selected.length === 2 && selected.every((id, index) => id === selectedIds[index]);
  }, [firstId, secondId].sort(), { timeout: 5_000 });

  const beforeFirst = await getReactFlowNodePosition(first, 'Could not parse first selected node position.');
  const beforeSecond = await getReactFlowNodePosition(second, 'Could not parse second selected node position.');
  const bounds = await first.boundingBox();
  if (!bounds) throw new Error('Selected node has no drag bounds.');
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2 + 96, bounds.y + bounds.height / 2 + 28, { steps: 8 });
  await page.mouse.up();
  assertNoReactFlowError015(reactFlowError015, 'during a multi-selected node drag');
  await waitForReactFlowNodePositionMovement(page, firstId, beforeFirst);

  const afterFirst = await getReactFlowNodePosition(first, 'Could not parse first dragged node position.');
  const afterSecond = await getReactFlowNodePosition(second, 'Could not parse second dragged node position.');
  const firstDelta = { x: afterFirst.x - beforeFirst.x, y: afterFirst.y - beforeFirst.y };
  const secondDelta = { x: afterSecond.x - beforeSecond.x, y: afterSecond.y - beforeSecond.y };
  const primaryMoved = Math.hypot(firstDelta.x, firstDelta.y) >= 8;
  const groupMovedTogether = Math.abs(firstDelta.x - secondDelta.x) <= 2
    && Math.abs(firstDelta.y - secondDelta.y) <= 2;
  if (!primaryMoved || !groupMovedTogether) {
    throw new Error(`Multi-selected nodes did not drag together: first=${JSON.stringify(firstDelta)} second=${JSON.stringify(secondDelta)}`);
  }
  await waitForReactFlowNodePositions(peer, { [firstId]: afterFirst, [secondId]: afterSecond });
  return true;
}

type SameTabKindTransition = {
  flowchartRestoresStructure: boolean;
  genericClearsPersistedLayout: boolean;
  genericWithholdsStructure: boolean;
  passed: boolean;
};

async function assertSameTabKindTransition(page: Page): Promise<SameTabKindTransition> {
  const node = page.locator('.react-flow__node').first();
  const nodeId = await node.getAttribute('data-id');
  if (!nodeId) throw new Error('Single-node drag fixture requires a stable node ID.');
  await closeSourceFlyout(page);
  await page.locator('.react-flow__pane').click({ position: { x: 8, y: 8 } });
  await page.waitForFunction(() => document.querySelectorAll('.react-flow__node.selected').length === 0, undefined, { timeout: 5_000 });
  await node.click();
  await page.waitForFunction((selectedId) => {
    const selected = [...document.querySelectorAll<HTMLElement>('.react-flow__node.selected')];
    return selected.length === 1 && selected[0]?.dataset.id === selectedId;
  }, nodeId, { timeout: 5_000 });
  const nodeBounds = await node.boundingBox();
  if (!nodeBounds) {
    return {
      flowchartRestoresStructure: false,
      genericClearsPersistedLayout: false,
      genericWithholdsStructure: false,
      passed: false,
    };
  }

  await page.mouse.move(nodeBounds.x + (nodeBounds.width / 2), nodeBounds.y + (nodeBounds.height / 2));
  await page.mouse.down();
  await page.mouse.move(nodeBounds.x + (nodeBounds.width / 2) + 120, nodeBounds.y + (nodeBounds.height / 2) + 32, { steps: 8 });
  await page.mouse.up();
  const simplifyLayout = page.locator('button[aria-label="Simplify layout"]');
  const moreTools = page.getByTestId('overlay-toolbar-more-toggle');
  if (await moreTools.getAttribute('aria-expanded') === 'false') await moreTools.click();
  await simplifyLayout.waitFor({ state: 'visible', timeout: 10000 });
  await moreTools.click();

  await replaceSource(page, API_SEQUENCE_FIXTURE);
  await waitForCanvas(page, 'sequence');
  const genericWithholdsStructure = await page.locator('form[aria-label="Add Mermaid node"]').count() === 0
    && await page.locator('button[aria-label="Simplify layout"]').count() === 0
    && await page.locator('button[aria-label="Connect Mermaid nodes"], button[aria-label="Add flowchart node"]').count() === 0
    && await page.getByTestId('sequence-editor-controls').count() > 0;

  await replaceSource(page, FLOWCHART_FIXTURE);
  await waitForCanvas(page, 'flowchart');
  const flowchartRestoresStructure = await page.locator('form[aria-label="Add Mermaid node"]').count() > 0
    && await page.getByRole('button', { name: 'Add flowchart node', exact: true }).count() > 0;
  const genericClearsPersistedLayout = await observeButtonAbsentFor(
    page,
    'Simplify layout',
    NEGATIVE_DOM_OBSERVATION_WINDOW_MS,
  );
  return {
    flowchartRestoresStructure,
    genericClearsPersistedLayout,
    genericWithholdsStructure,
    passed: genericWithholdsStructure && flowchartRestoresStructure && genericClearsPersistedLayout,
  };
}

async function validateSequenceCanvas() {
  const chromiumPath = process.env.PLAYWRIGHT_CHROMIUM_PATH ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
  const browser = await chromium.launch({ executablePath: chromiumPath, headless: true });
  let context: BrowserContext | null = null;
  try {
    context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await context.newPage();
    const diagnostics = collectReactFlowDiagnostics(page);
    const baseUrl = process.env.E2E_BASE_URL ?? 'http://localhost:3003';
    const mcpUrl = process.env.E2E_MCP_URL ?? 'http://localhost:4000/mcp';
    const declarationPage = await context.newPage();
    try {
      const declarationRoom = await createRoom(new URL(mcpUrl).origin, baseUrl);
      await declarationPage.goto(roomShareUrl(baseUrl, declarationRoom), { waitUntil: 'domcontentloaded', timeout: 30_000 });
      const declarationOnlyFlowchart = `flowchart TD
  classDef hot fill:red
  subgraph Empty
  end`;
      await replaceSource(declarationPage, declarationOnlyFlowchart);
      await waitForCanvas(declarationPage, 'flowchart');
      const declarationSource = await canonicalSource(declarationPage);
      const declarationChooserCount = await declarationPage.getByTestId('diagram-type-chooser').count();
      if (declarationSource !== declarationOnlyFlowchart || declarationChooserCount !== 0) {
        throw new Error(`Declaration-only flowchart source was mistaken for the header-only chooser state: source=${JSON.stringify(declarationSource)} chooser=${declarationChooserCount}`);
      }
    } finally {
      await declarationPage.close();
    }
    const room = await createRoom(new URL(mcpUrl).origin, baseUrl);
    await page.goto(roomShareUrl(baseUrl, room), { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await replaceSource(page, FLOWCHART_FIXTURE);
    await waitForCanvas(page, 'flowchart');
    const peer = await page.context().newPage();
    const peerDiagnostics = collectReactFlowDiagnostics(peer);
    let multiSelectedDrag: boolean;
    try {
      await peer.goto(roomShareUrl(baseUrl, room), { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await waitForCanvas(peer, 'flowchart');
      multiSelectedDrag = await assertMultiSelectedNodeDrag(page, peer, diagnostics.reactFlowError015);
      assertNoPageErrors(peerDiagnostics.pageErrors, 'in the fresh persistence peer');
    } finally {
      await peer.close();
    }
    assertNoReactFlowError015(diagnostics.reactFlowError015, 'during a multi-selected node drag');
    const sameTabTransition = await assertSameTabKindTransition(page);
    assertNoReactFlowError015(diagnostics.reactFlowError015, 'during a single-node drag');

    await createBlankDiagram(page);
    const chooser = page.getByTestId('diagram-type-chooser');
    await chooser.waitFor({ state: 'visible', timeout: 15_000 });
    await chooser.getByRole('button', { name: /Flowchart/ }).click();
    await waitForCanvas(page, 'flowchart');
    const onlyFlowchartNode = page.locator('.react-flow__node').first();
    await onlyFlowchartNode.click();
    await page.getByRole('button', { name: 'Delete selected nodes', exact: true }).click();
    await chooser.waitFor({ state: 'visible', timeout: 15_000 });
    const zeroNodeSource = await readCanonicalSource(page);
    if (!/^flowchart\s+/i.test(zeroNodeSource) || await page.locator('.react-flow__node').count() !== 0) {
      throw new Error(`Deleting the final flowchart node did not return to the source-derived chooser: ${zeroNodeSource}`);
    }
    await chooser.getByRole('button', { name: /Sequence/ }).click();
    await closeSourceFlyout(page);
    await page.getByTestId('sequence-editor-controls').waitFor({ state: 'visible', timeout: 15_000 });
    await page.getByLabel('New sequence participant', { exact: true }).fill('Browser');
    await page.getByRole('button', { name: 'Add sequence participant', exact: true }).click();
    await page.getByLabel('New sequence participant', { exact: true }).fill('API');
    await page.getByRole('button', { name: 'Add sequence participant', exact: true }).click();
    await page.getByLabel('Message sender', { exact: true }).selectOption('Browser');
    await page.getByLabel('Message recipient', { exact: true }).selectOption('API');
    await page.getByRole('textbox', { name: 'Sequence message', exact: true }).fill('Request');
    await page.getByRole('button', { name: 'Add sequence message', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.diagram-canvas-svg')?.textContent?.includes('Request'), undefined, { timeout: 15_000 });
    const editableSequenceSource = await readCanonicalSource(page);
    if (!editableSequenceSource.includes('participant Browser as Browser')
      || !editableSequenceSource.includes('Browser->>API: Request')) {
      throw new Error(`Sequence controls did not write ordinary Mermaid source: ${editableSequenceSource}`);
    }

    const frontmatterSequence = `---
title: Handshake
---
sequenceDiagram; A<<->>B: ping`;
    await replaceSource(page, frontmatterSequence);
    await waitForCanvas(page, 'sequence');
    await closeSourceFlyout(page);
    const senderOptions = await page.getByLabel('Message sender', { exact: true }).locator('option').allTextContents();
    if (senderOptions.join(',') !== 'A,B') {
      throw new Error(`Bidirectional semicolon participants were not exposed: ${senderOptions.join(',')}`);
    }
    await page.getByLabel('New sequence participant', { exact: true }).fill('Ops; #"<team>" & lead');
    await page.getByRole('button', { name: 'Add sequence participant', exact: true }).click();
    await page.getByLabel('Message sender', { exact: true }).selectOption('A');
    await page.getByLabel('Message recipient', { exact: true }).selectOption('B');
    await page.getByRole('textbox', { name: 'Sequence message', exact: true }).fill('pong; #"<ok>" & done');
    await page.getByRole('button', { name: 'Add sequence message', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.diagram-canvas-svg')?.textContent?.includes('pong'), undefined, { timeout: 15_000 });
    const hardenedSequenceSource = await readCanonicalSource(page);
    const expectedHardenedSequence = `${frontmatterSequence}
  participant OpsTeamLead as Ops； ＃”‹team›” ＆ lead
  A->>B: pong； ＃”‹ok›” ＆ done`;
    if (hardenedSequenceSource !== expectedHardenedSequence) {
      throw new Error(`Sequence append altered prior bytes or emitted unsafe statements: ${hardenedSequenceSource}`);
    }
    await assertNarrowSequenceControls(page);
    await assertSequenceInlineTextEditing(page);
    await assertZenUmlPluginAndControls(page);

    const quotedParticipantSequence = `sequenceDiagram
  participant "Web browser" as Browser
  "Web browser"->>API: request`;
    await replaceSource(page, quotedParticipantSequence);
    await waitForCanvas(page, 'generic');
    if (await page.getByTestId('sequence-editor-controls').count() !== 0
      || await page.getByTestId('diagram-type-chooser').count() !== 0
      || await page.locator('[aria-label="Interactive diagram canvas"] .empty-state').count() !== 0) {
      throw new Error('Nonrepresentable quoted sequence IDs exposed structural or empty-state controls.');
    }

    for (const delimiter of ['#', '%', '%{']) {
      const quotedImplicitSequence = `sequenceDiagram
  "Web${delimiter}browser"->>API: request`;
      await replaceSource(page, quotedImplicitSequence);
      await waitForCanvas(page, 'generic');
      if (await page.getByTestId('sequence-editor-controls').count() !== 0
        || await page.getByTestId('diagram-type-chooser').count() !== 0
        || await page.locator('[aria-label="Interactive diagram canvas"] .empty-state').count() !== 0) {
        throw new Error(`Quoted implicit sequence ID containing ${JSON.stringify(delimiter)} did not remain source-only.`);
      }
    }

    const hashParticipantSequence = `sequenceDiagram
  participant A#comment
  A#comment->>B: hi`;
    await replaceSource(page, hashParticipantSequence);
    await waitForCanvas(page, 'generic');
    if (await page.getByTestId('sequence-editor-controls').count() !== 0) {
      throw new Error('A hash-bearing participant id did not remain source-only.');
    }

    const noteOnlySequence = `sequenceDiagram
  Note over A,B: hello`;
    await replaceSource(page, noteOnlySequence);
    await waitForCanvas(page, 'sequence');
    await closeSourceFlyout(page);
    const noteControl = page.getByLabel('Sequence note', { exact: true });
    const addNote = page.getByRole('button', { name: 'Add sequence note', exact: true });
    await assertHitTarget(page, noteControl, 'Note-only sequence semantic note input');
    await assertHitTarget(page, addNote, 'Note-only sequence add-note control');
    await noteControl.fill('from semantic control');
    await addNote.click();
    await waitForCanvas(page, 'sequence');
    await waitForStableSvgInnerHtml(page, 'note-only sequence inline target');
    const noteTarget = page.locator('.diagram-canvas-svg svg g[data-et="note"] text').first();
    await assertHitTarget(page, noteTarget, 'Note-only sequence inline note target');
    await noteTarget.dblclick();
    const noteEditor = page.getByLabel('Edit sequence note', { exact: true });
    await noteEditor.fill('edited note-only statement');
    await noteEditor.press('Enter');
    await noteEditor.waitFor({ state: 'detached', timeout: 5_000 });
    const noteOnlySource = await readCanonicalSource(page);
    if (!noteOnlySource.includes('Note over A,B: edited note-only statement')
      || !noteOnlySource.includes('Note over A: from semantic control')) {
      throw new Error(`Note-only sequence controls or inline editing did not write canonical Mermaid source: ${noteOnlySource}`);
    }

    await replaceSource(page, API_SEQUENCE_FIXTURE);
    await waitForCanvas(page, 'sequence');
    await closeSourceFlyout(page);
    await page.waitForTimeout(300);

    const canvas = page.locator('[aria-label="Interactive diagram canvas"]');
    const transformedLayer = page.locator('.diagram-canvas-svg').locator('..');
    const baselineTransform = await transformedLayer.getAttribute('style');
    await page.locator('button[aria-label="Fit diagram"]').click();
    await waitForTransformChange(page, transformedLayer, baselineTransform);
    await page.waitForTimeout(240);
    const fittedTransform = await transformedLayer.getAttribute('style');
    await page.waitForTimeout(240);
    const genericFitBounds = await getGenericFitBounds(page);
    await page.locator('button[aria-label="Zoom in"]').click();
    const afterZoomTransform = await waitForTransformChange(page, transformedLayer, fittedTransform);
    await page.locator('button[aria-label="Fit diagram"]').click();
    await waitForTransformChange(page, transformedLayer, afterZoomTransform);
    await page.waitForTimeout(240);
    const settledRestoredFitTransform = await transformedLayer.getAttribute('style');
    const canvasBox = await canvas.boundingBox();
    if (!canvasBox) throw new Error('Generic canvas has no bounds.');
    await canvas.focus();
    await page.keyboard.down('Space');
    await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + canvasBox.width / 2 + 96, canvasBox.y + canvasBox.height / 2 + 48, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up('Space');
    await page.waitForTimeout(100);
    const afterPanTransform = await transformedLayer.getAttribute('style');
    await page.screenshot({ path: screenshotPath('arielcharts-sequence.png') });

    const tabs = page.getByRole('tab');
    await tabs.nth(0).click();
    await waitForCanvas(page, 'flowchart');
    const flowchartRestored = (await page.locator('.diagram-canvas-svg svg').textContent())?.includes('Main') ?? false;

    await tabs.nth(1).click();
    await waitForCanvas(page, 'sequence');
    const invalidSource = 'not valid Mermaid';
    const lastValidSvg = await waitForStableSvgInnerHtml(page, 'Generic last-valid preview');
    await replaceSource(page, invalidSource);
    await waitForInvalidPreview(page);
    const invalidPreviewRetained = await page.locator('.diagram-canvas-svg svg').innerHTML() === lastValidSvg;
    const invalidSourceRetained = await canonicalSource(page) === invalidSource;
    await closeSourceFlyout(page);
    await waitForInvalidPreview(page);

    await tabs.nth(0).click();
    await waitForCanvas(page, 'flowchart');
    await page.getByTestId('parse-error-banner').waitFor({ state: 'detached', timeout: 15000 });
    await page.getByTestId('source-parse-status').waitFor({ state: 'detached', timeout: 15000 });
    const invalidDoesNotLeak = await page.getByTestId('parse-error-banner').count() === 0
      && await page.getByTestId('source-parse-status').count() === 0;

    await page.screenshot({ path: screenshotPath('arielcharts-sequence-isolation.png') });
    assertNoPageErrors(diagnostics.pageErrors, 'during the sequence canvas gate');

    const zoomChangedTransform = fittedTransform !== afterZoomTransform;
    const fitChangedTransform = baselineTransform !== fittedTransform;
    const fitRestoredTransform = settledRestoredFitTransform === fittedTransform;
    const panChangedTransform = settledRestoredFitTransform !== afterPanTransform;
    const passed = zoomChangedTransform
      && fitChangedTransform
      && panChangedTransform
      && genericFitBounds.fits
      && fitRestoredTransform
      && multiSelectedDrag
      && sameTabTransition.passed
      && flowchartRestored
      && invalidPreviewRetained
      && invalidSourceRetained
      && invalidDoesNotLeak;
    console.log(`generic zoom transform changed=${zoomChangedTransform}`);
    console.log(`generic Fit transform changed=${fitChangedTransform} restored=${fitRestoredTransform}`);
    console.log(`generic Fit bounds=${genericFitBounds.fits} transform=${fittedTransform} viewBox=${genericFitBounds.viewBox} style=${genericFitBounds.svgStyle} svg=${JSON.stringify(genericFitBounds.svg)} canvas=${JSON.stringify(genericFitBounds.canvas)}`);
    console.log(`generic Space-drag transform changed=${panChangedTransform}`);
    console.log(`multi-selected nodes drag together and persist to fresh peer=${multiSelectedDrag}`);
    console.log(`same-tab flowchart/sequence transition=${sameTabTransition.passed} generic withholds structure=${sameTabTransition.genericWithholdsStructure} flowchart restores structure=${sameTabTransition.flowchartRestoresStructure} generic clears persisted layout=${sameTabTransition.genericClearsPersistedLayout}`);
    console.log(`flowchart controls restore=${flowchartRestored}`);
    console.log(`invalid generic last-valid preview retained=${invalidPreviewRetained} source retained=${invalidSourceRetained}`);
    console.log(`invalid state isolated=${invalidDoesNotLeak}`);
    console.log(passed ? 'SEQUENCE E2E PASSED' : 'SEQUENCE E2E FAILED');
    if (!passed) process.exitCode = 1;
  } finally {
    try {
      await context?.close();
    } finally {
      await browser.close();
    }
  }
}

validateSequenceCanvas().catch((error) => {
  console.error(error);
  process.exit(1);
});
