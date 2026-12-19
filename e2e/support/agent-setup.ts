import { expect, type Locator, type Page } from '@playwright/test';
import { assert } from './assert.ts';
import { DESKTOP_VIEWPORT, MOBILE_LANDSCAPE_VIEWPORT, MOBILE_VIEWPORT, NARROW_MOBILE_VIEWPORT, TABLET_VIEWPORT, saveScreenshot, type BrowserHarness } from './browser.ts';
import { assertContainedInViewport, assertContrastAtLeast, assertTouchTarget, verifiedClick } from './interactions.ts';
import { assertActiveTabVisible, canonicalSource, closeFlyout, createBlankDiagram, ensureSourceFlyoutOpen, replaceSource, waitForSource } from './workspace.ts';

export const AGENT_TRIGGER = 'workspace-agent-trigger';
export const agentDialog = (page: Page) => page.getByRole('dialog', { name: 'Work with an agent', exact: true });

export async function expectAgentHeader(page: Page, label: string): Promise<void> {
  const trigger = page.getByTestId(AGENT_TRIGGER);
  await expect(trigger).toHaveAccessibleName('Work with an agent', { timeout: 15_000 });
  await assertTouchTarget(page, trigger, `${label} agent trigger`);
  const geometry = await trigger.evaluate((button) => {
    const style = getComputedStyle(button);
    const header = button.closest('header')!;
    const logo = header.querySelector('.workspace-logo')!;
    const items = [logo, ...header.querySelectorAll('button,summary')]
      .filter((item) => item.getClientRects().length && !item.closest('.presenter-mobile-menu-items, [role="dialog"], [role="menu"]'));
    const boxes = items.map((item) => item.getBoundingClientRect());
    const bounds = header.getBoundingClientRect();
    return {
      label: button instanceof HTMLElement ? button.innerText.trim() : '', foreground: style.color, background: style.backgroundColor,
      adjacent: button.previousElementSibling?.getAttribute('data-testid') === 'share-session-button' && !button.nextElementSibling,
      logoFits: logo.getBoundingClientRect().width <= logo.parentElement!.getBoundingClientRect().width + 0.5,
      contained: boxes.every((box, index) => (items[index] === logo || (box.width >= 44 && box.height >= 44)) && box.left >= bounds.left && box.right <= bounds.right
        && box.top >= bounds.top && box.bottom <= bounds.bottom && (!index || box.left >= boxes[index - 1]!.right - 0.5)),
      unclipped: button.scrollWidth <= button.clientWidth && button.scrollHeight <= button.clientHeight,
    };
  });
  assert(geometry.adjacent && geometry.logoFits && geometry.contained && geometry.unclipped && /^(Work with an agent|Agent)$/u.test(geometry.label),
    `${label} agent header failed: ${JSON.stringify(geometry)}`);
  assertContrastAtLeast(geometry.foreground, geometry.background, 4.5, `${label} agent label`);
}

// Keep the credential in the browser. Return only checks, never clipboard bytes.
export async function expectPrivatePrompt(page: Page, modal: Locator, mcpUrl: string): Promise<void> {
  const copy = modal.getByRole('button', { name: 'Copy prompt', exact: true });
  await expect(modal).toContainText('your own MCP-compatible agent');
  await expect(modal).toContainText('Anyone with it can edit');
  assert(!await page.evaluate(() => document.body.innerHTML.includes('Authorization: Bearer')), 'Agent credential appeared in markup.');
  const receipt = await page.evaluateHandle((endpoint) => {
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const checks = { calls: 0, valid: false, private: false };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      async writeText(text: string) {
        checks.calls++;
        if (checks.calls === 1) throw new DOMException('Permission denied', 'NotAllowedError');
        const session = location.pathname.split('/').at(-1);
        const key = text.split('Authorization: Bearer ' + session + '.')[1]?.split('"')[0];
        checks.valid = Boolean(key && text.includes(endpoint) && text.includes('First call getSession') && text.includes('never blindly retry'));
        checks.private = Boolean(key && ![document.documentElement.outerHTML, JSON.stringify(localStorage), JSON.stringify(sessionStorage)]
          .some((surface) => surface.includes(key)));
      },
    } });
    return { checks, restore() {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    } };
  }, mcpUrl);
  try {
    await verifiedClick(page, copy, 'agent clipboard refusal');
    await expect(modal.getByRole('status')).toContainText('Copy failed. Allow clipboard access');
    await copy.press('Enter');
    await expect(modal.getByRole('status')).toHaveText('Prompt copied.');
    expect(await receipt.evaluate(({ checks }) => checks)).toEqual({ calls: 2, valid: true, private: true });
  } finally {
    await receipt.evaluate(({ restore }) => restore());
    await receipt.dispose();
  }
}

export async function expectAgentRetry(browser: BrowserHarness, baseUrl: string, serverUrl: string): Promise<void> {
  const { context, page } = await browser.newPage({ width: 667, height: 375 }, { hasTouch: true });
  const draft = 'flowchart LR\n A --> B';
  const revised = `${draft}\n B --> C[Retried]`;
  const create = agentDialog(page).getByRole('button', { name: 'Create private room' });
  try {
    await page.goto(baseUrl);
    await replaceSource(page, draft);
    await page.route(`${serverUrl}/api/rooms`, (route) => route.abort(), { times: 1 });
    await page.getByTestId(AGENT_TRIGGER).tap();
    await create.tap();
    await expect(page.getByTestId('workspace-promotion-error')).toBeVisible();
    const scroller = page.getByTestId('editor-root').locator('.cm-scroller');
    for (const viewport of [{ width: 667, height: 375 }, { width: 568, height: 320 }, { width: 480, height: 320 }, { width: 421, height: 320 }]) {
      await page.setViewportSize(viewport);
      await expect(scroller).toHaveCount(1);
      const bounds = await scroller.boundingBox();
      assert(bounds && bounds.height >= 44, `Failed promotion left ${bounds?.height ?? 0}px for Source at ${viewport.width}.`);
      await page.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await expect(page.locator('.cm-content')).toBeFocused();
      await expect.poll(() => scroller.evaluate((root) => {
        const gutter = root.querySelector('.cm-gutters')!.getBoundingClientRect();
        const firstLine = document.createRange();
        firstLine.selectNodeContents(root.querySelector('.cm-line')!);
        return firstLine.getBoundingClientRect().left >= gutter.right && root.scrollWidth <= root.clientWidth;
      }), { message: `${viewport.width}: short source should not scroll behind line numbers` }).toBe(true);
      await assertActiveTabVisible(page, `retry ${viewport.width}`);
      await saveScreenshot(page, `agent-retry-${viewport.width}`);
    }
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('B --> C[Retried]');
    await waitForSource(page, revised);
    await closeFlyout(page, 'source');
    await ensureSourceFlyoutOpen(page);
    await waitForSource(page, revised);
    await page.getByTestId(AGENT_TRIGGER).tap();
    await create.tap();
    await expect(agentDialog(page).getByRole('button', { name: 'Copy prompt' })).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await ensureSourceFlyoutOpen(page);
    await waitForSource(page, revised);
  } finally { await context.close(); }
}

export async function expectAgentPromotion(browser: BrowserHarness, baseUrl: string, serverUrl: string): Promise<void> {
  const { context, page } = await browser.newPage(NARROW_MOBILE_VIEWPORT, { hasTouch: true });
  const requests: string[] = [];
  let sockets = 0;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin === serverUrl && request.method() !== 'OPTIONS') requests.push(`${request.method()} ${url.pathname}`);
  });
  page.on('websocket', () => { sockets++; });
  const trigger = page.getByTestId(AGENT_TRIGGER);
  const modal = agentDialog(page);
  const create = modal.getByRole('button', { name: 'Create private room', exact: true });
  const cancel = modal.getByRole('button', { name: 'Cancel', exact: true });
  const share = page.getByTestId('share-session-button');
  const rooms = `${serverUrl}/api/rooms`;
  try {
    await page.goto(baseUrl);
    await expect(trigger).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('presenter-controls')).toHaveCount(0);
    await expectAgentHeader(page, 'local phone');
    await saveScreenshot(page, 'agent-local-phone');
    await trigger.press('Enter');
    await expect(cancel).toBeFocused();
    await expect(modal).toContainText('entire workspace online, including all diagrams, notes and drawings');
    await assertTouchTarget(page, create, 'confirm private room');
    await saveScreenshot(page, 'agent-local-confirm');
    await cancel.press('Tab');
    await expect(create).toBeFocused();
    await create.press('Tab');
    await expect(modal.getByRole('button', { name: 'Close' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await trigger.tap();
    await cancel.tap();
    await expect(trigger).toBeFocused();
    expect(requests).toEqual([]);
    expect(sockets).toBe(0);

    // Hold a real creation while the author continues editing. Its stale
    // result cannot change the purpose of a later ordinary Share.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route(rooms, async (route) => { await held; await route.continue(); }, { times: 1 });
    await trigger.tap();
    try {
      await Promise.all([page.waitForRequest(rooms), create.tap()]);
      await expect(modal).toHaveCount(0);
      await expect(trigger).toBeDisabled();
      await expect(share).toBeDisabled();
      await replaceSource(page, 'flowchart LR\n A[Still local] --> B[Edited]');
      expect(await canonicalSource(page)).toContain('Still local');
    } finally { release(); }
    await expect(page.getByTestId('workspace-promotion-error')).toContainText('changed while publishing', { timeout: 15_000 });
    expect(await page.evaluate(() => location.pathname === '/' && !location.hash && !localStorage.getItem('arielcharts.workspace.v1.handoff'))).toBe(true);
    await closeFlyout(page, 'source');
    await share.tap();
    await expect(page.getByRole('button', { name: 'Copy private room link' })).toBeVisible({ timeout: 15_000 });
    await expect(modal).toHaveCount(0);
    expect(requests.filter((request) => request === 'POST /api/rooms')).toHaveLength(2);
  } finally { await context.close(); }

  const { context: fresh, page: author } = await browser.newPage(DESKTOP_VIEWPORT);
  let exchanges = 0;
  let creations = 0;
  let rotations = 0;
  let connections = 0;
  let authorize!: () => void;
  const accessHeld = new Promise<void>((resolve) => { authorize = resolve; });
  try {
    author.on('websocket', () => { connections++; });
    author.on('request', (request) => {
      if (request.method() !== 'POST') return;
      if (request.url() === rooms) creations++;
      if (request.url().endsWith('/rotate')) rotations++;
    });
    await author.route(`${rooms}/*/access`, async (route) => {
      if (route.request().method() === 'POST') { exchanges++; await accessHeld; }
      await route.continue();
    });
    await author.goto(baseUrl);
    await expectAgentHeader(author, 'local desktop');
    await saveScreenshot(author, 'agent-local-desktop');
    const published = 'flowchart LR\n A --> B[Published]';
    await replaceSource(author, published);
    await waitForSource(author, published);
    let resume!: () => void;
    const navigationHeld = new Promise<void>((resolve) => { resume = resolve; });
    const isDestination = (url: URL) => url.pathname.startsWith('/s/');
    await author.route(isDestination, async (route) => { await navigationHeld; await route.continue(); });
    await author.getByTestId(AGENT_TRIGGER).click();
    try {
      await Promise.all([
        author.waitForRequest((request) => isDestination(new URL(request.url()))),
        agentDialog(author).getByRole('button', { name: 'Create private room' }).click(),
      ]);
      await expect(author.locator('.cm-content')).toHaveCount(0);
      await expect(author.getByTestId('canvas-first-workspace')).toHaveCount(0);
      await expect(author.getByTestId('local-workspace-handoff-loader')).toBeVisible();
      await author.keyboard.insertText('Late edit');
    } finally { resume(); }
    await expect.poll(() => exchanges).toBe(1);
    await expect(author.getByRole('heading', { name: 'Checking room access…' })).toBeVisible();
    await expect(agentDialog(author)).toHaveCount(0);
    await expect(author.getByTestId('canvas-first-workspace')).toHaveCount(0);
    expect(connections).toBe(0);
    expect(await author.evaluate(() => {
      const params = new URLSearchParams(location.hash.slice(1));
      return !location.search && Boolean(params.get('roomKey')) && params.get('setup') === 'agent';
    })).toBe(true);
    authorize();
    await expect(agentDialog(author)).toBeVisible({ timeout: 15_000 });
    expect(await author.evaluate(() => location.hash === '')).toBe(true);
    expect({ creations, exchanges }).toEqual({ creations: 1, exchanges: 1 });
    await expectPrivatePrompt(author, agentDialog(author), `${serverUrl}/mcp`);
    await saveScreenshot(author, 'agent-promoted');
    await author.keyboard.press('Escape');
    await expect(author.getByTestId(AGENT_TRIGGER)).toBeFocused();
    await ensureSourceFlyoutOpen(author);
    await waitForSource(author, published);
    await closeFlyout(author, 'source');
    await createBlankDiagram(author);
    for (const viewport of [DESKTOP_VIEWPORT, TABLET_VIEWPORT, MOBILE_VIEWPORT, NARROW_MOBILE_VIEWPORT, MOBILE_LANDSCAPE_VIEWPORT, { width: 568, height: 320 }, { width: 480, height: 320 }, { width: 421, height: 320 }]) {
      await author.setViewportSize(viewport);
      await author.emulateMedia({ colorScheme: viewport.width === 320 || viewport.width === 1440 ? 'dark' : 'light' });
      await expectAgentHeader(author, `online ${viewport.width}`);
      await assertActiveTabVisible(author, `online ${viewport.width}`);
      await saveScreenshot(author, `agent-online-${viewport.width}`);
      const exportButton = author.getByRole('button', { name: 'Export', exact: true });
      await verifiedClick(author, exportButton, 'open export beside agent');
      await assertContainedInViewport(author, author.getByRole('menu', { name: 'Export and import workspace' }), 'export menu');
      await author.keyboard.press('Escape');
    }
    await author.reload();
    await expect(author.getByTestId(AGENT_TRIGGER)).toBeVisible({ timeout: 15_000 });
    await expect(agentDialog(author)).toHaveCount(0);
    await author.evaluate(() => history.replaceState(history.state, '', location.pathname + '#setup=agent'));
    await author.reload();
    await expect(author.getByTestId(AGENT_TRIGGER)).toBeVisible({ timeout: 15_000 });
    expect(await author.evaluate(() => location.hash === '')).toBe(true);
    await expect(agentDialog(author)).toHaveCount(0);
    for (const width of [320, 376, 390, 481, 721, 961]) {
      await author.setViewportSize({ width, height: 800 });
      await expectAgentHeader(author, `cookie-only ${width}`);
    }
    await author.setViewportSize(MOBILE_LANDSCAPE_VIEWPORT);
    await author.getByTestId(AGENT_TRIGGER).click();
    await expect(agentDialog(author).getByRole('button', { name: 'Copy prompt' })).toHaveCount(0);
    await expect(agentDialog(author)).toContainText('Reopen the original private link');
    await saveScreenshot(author, 'agent-cookie-only');
    await agentDialog(author).getByRole('button', { name: 'Open Settings' }).click();
    const settings = author.getByTestId('workspace-settings-dialog');
    await expect(settings.getByRole('textbox', { name: 'Display name' })).toBeFocused();
    const reset = settings.getByRole('button', { name: 'Reset room key' });
    await expect(reset).toBeVisible();
    await expect(settings.getByRole('button', { name: 'Reset and revoke' })).toHaveCount(0);
    await reset.click();
    const confirmation = settings.getByRole('alert');
    await expect(confirmation).toContainText('revokes every other browser and MCP agent');
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    await expect(reset).toBeVisible();
    expect({ exchanges, rotations }).toEqual({ exchanges: 1, rotations: 0 });
    await reset.click();
    await confirmation.getByRole('button', { name: 'Reset and revoke' }).click();
    await expect(settings.getByRole('button', { name: 'Copy key' })).toBeVisible();
    expect(rotations).toBe(1);
    await author.keyboard.press('Escape');
    await author.getByTestId(AGENT_TRIGGER).click();
    await expectPrivatePrompt(author, agentDialog(author), `${serverUrl}/mcp`);
  } finally { authorize(); await fresh.close(); }
}
