// ─── OpenClawd: Playwright Tool Implementations ─────────────────────────────────
// All browser interaction functions using Playwright's high-level locator API.
// Pattern mirrored from OpenClaw's pw-tools-core.interactions.ts + pw-tools-core.snapshot.ts.
//
// Key benefit over raw CDP: Playwright auto-waits for elements to be actionable,
// handles dynamic SPAs, and provides ARIA snapshot support for AI-friendly page inspection.

import { ensurePageState, getPageForTargetId, listAllTabs, setActivePageIndex, createNewTab } from "./pw-session.js";


// ── Helpers ───────────────────────────────────────────────────────────────────

function resolveInteractionTimeoutMs(timeoutMs?: number): number {
  return Math.max(500, Math.min(60_000, Math.floor(timeoutMs ?? 8000)));
}

function normalizeTimeoutMs(timeoutMs?: number, defaultMs = 20_000): number {
  return Math.max(500, Math.min(120_000, Math.floor(timeoutMs ?? defaultMs)));
}

function toAIFriendlyError(err: unknown, label: string): Error {
  const msg = err instanceof Error ? err.message : String(err);
  const isTimeout = msg.toLowerCase().includes("timeout");
  const isNotFound =
    msg.toLowerCase().includes("not found") ||
    msg.toLowerCase().includes("no element") ||
    msg.toLowerCase().includes("resolved to hidden");

  if (isTimeout) {
    return new Error(`Timed out waiting for "${label}" to be ready.`);
  }
  if (isNotFound) {
    return new Error(
      `Element "${label}" not found or not visible on the page.`
    );
  }
  return new Error(`Action on "${label}" failed: ${msg}`);
}

// ── Navigation ────────────────────────────────────────────────────────────────

/**
 * Navigate to a URL and wait for load.
 */
export async function navigateViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
  url: string;
  timeoutMs?: number;
}): Promise<{ url: string }> {
  const url = String(opts.url ?? "").trim();
  if (!url) throw new Error("url is required");

  const timeout = Math.max(1000, Math.min(120_000, opts.timeoutMs ?? 20_000));
  const page = await getPageForTargetId(opts);
  ensurePageState(page);

  await page.goto(url, { timeout });
  return { url: page.url() };
}

// ── Snapshot ──────────────────────────────────────────────────────────────────

/**
 * Get an ARIA/role snapshot of the page.
 * Returns a human-readable text representation plus element refs for interaction.
 */
export async function snapshotRoleViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
  selector?: string;
}): Promise<{ snapshot: string }> {
  const page = await getPageForTargetId(opts);
  ensurePageState(page);

  const selector = opts.selector?.trim() || "";
  const locator = selector ? page.locator(selector) : page.locator(":root");
  const snapshot = await locator.ariaSnapshot();
  return { snapshot: String(snapshot ?? "") };
}

// ── Screenshot ────────────────────────────────────────────────────────────────

/**
 * Take a screenshot of the page or a specific element.
 * Returns a base64-encoded PNG or JPEG.
 */
export async function takeScreenshotViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
  selector?: string;
  fullPage?: boolean;
  type?: "png" | "jpeg";
}): Promise<{ base64: string; mimeType: string }> {
  const page = await getPageForTargetId(opts);
  ensurePageState(page);

  const type = opts.type ?? "png";
  const mimeType = type === "jpeg" ? "image/jpeg" : "image/png";

  let buffer: Buffer;
  if (opts.selector) {
    const locator = page.locator(opts.selector).first();
    buffer = await locator.screenshot({ type });
  } else {
    buffer = await page.screenshot({
      type,
      fullPage: Boolean(opts.fullPage),
    });
  }

  return { base64: buffer.toString("base64"), mimeType };
}

// ── Click ─────────────────────────────────────────────────────────────────────

/**
 * Click an element by ARIA role/name ref or CSS selector.
 */
export async function clickViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
  selector: string;
  doubleClick?: boolean;
  button?: "left" | "right" | "middle";
  timeoutMs?: number;
}): Promise<void> {
  const selector = String(opts.selector ?? "").trim();
  if (!selector) throw new Error("selector is required");

  const page = await getPageForTargetId(opts);
  ensurePageState(page);

  const locator = page.locator(selector);
  const timeout = resolveInteractionTimeoutMs(opts.timeoutMs);

  try {
    if (opts.doubleClick) {
      await locator.dblclick({ timeout, button: opts.button });
    } else {
      await locator.click({ timeout, button: opts.button });
    }
  } catch (err) {
    throw toAIFriendlyError(err, selector);
  }
}

// ── Type ──────────────────────────────────────────────────────────────────────

/**
 * Type text into an element. Use slowly=true for human-like typing (75ms delay).
 */
export async function typeViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
  selector: string;
  text: string;
  submit?: boolean;
  slowly?: boolean;
  timeoutMs?: number;
}): Promise<void> {
  const selector = String(opts.selector ?? "").trim();
  if (!selector) throw new Error("selector is required");

  const text = String(opts.text ?? "");
  const page = await getPageForTargetId(opts);
  ensurePageState(page);

  const locator = page.locator(selector);
  const timeout = resolveInteractionTimeoutMs(opts.timeoutMs);

  try {
    if (opts.slowly) {
      await locator.click({ timeout });
      await locator.pressSequentially(text, { delay: 75 });
    } else {
      await locator.fill(text, { timeout });
    }
    if (opts.submit) {
      await locator.press("Enter", { timeout });
    }
  } catch (err) {
    throw toAIFriendlyError(err, selector);
  }
}

// ── Hover ─────────────────────────────────────────────────────────────────────

/**
 * Hover over an element (triggers tooltips, dropdowns, hover states).
 */
export async function hoverViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
  selector: string;
  timeoutMs?: number;
}): Promise<void> {
  const selector = String(opts.selector ?? "").trim();
  if (!selector) throw new Error("selector is required");

  const page = await getPageForTargetId(opts);
  ensurePageState(page);

  try {
    await page.locator(selector).hover({
      timeout: resolveInteractionTimeoutMs(opts.timeoutMs),
    });
  } catch (err) {
    throw toAIFriendlyError(err, selector);
  }
}

// ── Fill Form ─────────────────────────────────────────────────────────────────

export type FormField = {
  selector: string;
  value: string | boolean | number;
  type?: "text" | "checkbox" | "radio" | "select";
};

/**
 * Fill multiple form fields in a single call.
 */
export async function fillFormViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
  fields: FormField[];
  timeoutMs?: number;
}): Promise<void> {
  const page = await getPageForTargetId(opts);
  ensurePageState(page);
  const timeout = resolveInteractionTimeoutMs(opts.timeoutMs);

  for (const field of opts.fields) {
    const selector = field.selector.trim();
    if (!selector) continue;
    const locator = page.locator(selector);
    const type = field.type ?? "text";
    const rawValue = field.value;

    if (type === "checkbox" || type === "radio") {
      const checked =
        rawValue === true ||
        rawValue === 1 ||
        rawValue === "1" ||
        rawValue === "true";
      try {
        await locator.setChecked(checked, { timeout });
      } catch (err) {
        throw toAIFriendlyError(err, selector);
      }
    } else if (type === "select") {
      const value =
        typeof rawValue === "string"
          ? rawValue
          : typeof rawValue === "number"
            ? String(rawValue)
            : "";
      try {
        await locator.selectOption(value, { timeout });
      } catch (err) {
        throw toAIFriendlyError(err, selector);
      }
    } else {
      const value =
        typeof rawValue === "string"
          ? rawValue
          : typeof rawValue === "number" || typeof rawValue === "boolean"
            ? String(rawValue)
            : "";
      try {
        await locator.fill(value, { timeout });
      } catch (err) {
        throw toAIFriendlyError(err, selector);
      }
    }
  }
}

// ── Press Key ─────────────────────────────────────────────────────────────────

/**
 * Press a keyboard key (Enter, Escape, Tab, ArrowDown, etc.).
 */
export async function pressKeyViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
  key: string;
  delayMs?: number;
}): Promise<void> {
  const key = String(opts.key ?? "").trim();
  if (!key) throw new Error("key is required");

  const page = await getPageForTargetId(opts);
  ensurePageState(page);

  await page.keyboard.press(key, {
    delay: Math.max(0, Math.floor(opts.delayMs ?? 0)),
  });
}

// ── Evaluate ──────────────────────────────────────────────────────────────────

/**
 * Run JavaScript in the page context and return the result.
 */
export async function evaluateViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
  fn: string;
  timeoutMs?: number;
}): Promise<unknown> {
  const fnText = String(opts.fn ?? "").trim();
  if (!fnText) throw new Error("fn is required");

  const page = await getPageForTargetId(opts);
  ensurePageState(page);

  const evaluateTimeout = Math.max(
    1000,
    Math.min(120_000, (opts.timeoutMs ?? 20_000) - 500)
  );

  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const browserEvaluator = new Function(
    "args",
    `
    "use strict";
    var fnBody = args.fnBody, timeoutMs = args.timeoutMs;
    try {
      var candidate = eval("(" + fnBody + ")");
      var result = typeof candidate === "function" ? candidate() : candidate;
      if (result && typeof result.then === "function") {
        return Promise.race([
          result,
          new Promise(function(_, reject) {
            setTimeout(function() { reject(new Error("evaluate timed out after " + timeoutMs + "ms")); }, timeoutMs);
          })
        ]);
      }
      return result;
    } catch (err) {
      throw new Error("Invalid evaluate function: " + (err && err.message ? err.message : String(err)));
    }
    `
  ) as (args: { fnBody: string; timeoutMs: number }) => unknown;

  return await page.evaluate(browserEvaluator, {
    fnBody: fnText,
    timeoutMs: evaluateTimeout,
  });
}

// ── Wait ──────────────────────────────────────────────────────────────────────

/**
 * Wait for a condition: text visible, selector present, URL match, or load state.
 */
export async function waitForViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
  text?: string;
  textGone?: string;
  selector?: string;
  url?: string;
  loadState?: "load" | "domcontentloaded" | "networkidle";
  timeMs?: number;
  timeoutMs?: number;
}): Promise<void> {
  const page = await getPageForTargetId(opts);
  ensurePageState(page);
  const timeout = normalizeTimeoutMs(opts.timeoutMs, 20_000);

  if (typeof opts.timeMs === "number" && Number.isFinite(opts.timeMs)) {
    await page.waitForTimeout(Math.min(30_000, Math.max(0, opts.timeMs)));
  }
  if (opts.text) {
    await page
      .getByText(opts.text)
      .first()
      .waitFor({ state: "visible", timeout });
  }
  if (opts.textGone) {
    await page
      .getByText(opts.textGone)
      .first()
      .waitFor({ state: "hidden", timeout });
  }
  if (opts.selector) {
    const selector = String(opts.selector).trim();
    if (selector) {
      await page.locator(selector).first().waitFor({ state: "visible", timeout });
    }
  }
  if (opts.url) {
    const url = String(opts.url).trim();
    if (url) await page.waitForURL(url, { timeout });
  }
  if (opts.loadState) {
    await page.waitForLoadState(opts.loadState, { timeout });
  }
}

// ── Resize ────────────────────────────────────────────────────────────────────

/**
 * Resize the browser viewport.
 */
export async function resizeViewportViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
  width: number;
  height: number;
}): Promise<void> {
  const page = await getPageForTargetId(opts);
  ensurePageState(page);
  await page.setViewportSize({
    width: Math.max(1, Math.floor(opts.width)),
    height: Math.max(1, Math.floor(opts.height)),
  });
}

// ── Scroll Into View ──────────────────────────────────────────────────────────

/**
 * Scroll an element into the visible viewport.
 */
export async function scrollIntoViewViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
  selector: string;
  timeoutMs?: number;
}): Promise<void> {
  const selector = String(opts.selector ?? "").trim();
  if (!selector) throw new Error("selector is required");

  const page = await getPageForTargetId(opts);
  ensurePageState(page);

  try {
    await page.locator(selector).scrollIntoViewIfNeeded({
      timeout: normalizeTimeoutMs(opts.timeoutMs, 20_000),
    });
  } catch (err) {
    throw toAIFriendlyError(err, selector);
  }
}

// ── Drag ─────────────────────────────────────────────────────────────────────

/**
 * Drag an element from one selector to another.
 */
export async function dragViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
  fromSelector: string;
  toSelector: string;
  timeoutMs?: number;
}): Promise<void> {
  const fromSelector = String(opts.fromSelector ?? "").trim();
  const toSelector = String(opts.toSelector ?? "").trim();
  if (!fromSelector) throw new Error("fromSelector is required");
  if (!toSelector) throw new Error("toSelector is required");

  const page = await getPageForTargetId(opts);
  ensurePageState(page);

  const timeout = resolveInteractionTimeoutMs(opts.timeoutMs);

  try {
    await page.locator(fromSelector).dragTo(page.locator(toSelector), {
      timeout,
    });
  } catch (err) {
    throw toAIFriendlyError(err, `${fromSelector} -> ${toSelector}`);
  }
}

// ── Close Page ────────────────────────────────────────────────────────────────

/**
 * Close the current page/tab.
 */
export async function closePageViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
}): Promise<void> {
  const page = await getPageForTargetId(opts);
  ensurePageState(page);
  await page.close();
}

// ── Get Page Info ─────────────────────────────────────────────────────────────

/**
 * Get the current URL, title, and viewport of the page.
 */
export async function getPageInfoViaPlaywright(opts: {
  cdpUrl: string;
  targetId?: string;
}): Promise<{ url: string; title: string; viewport: { width: number; height: number } | null }> {
  const page = await getPageForTargetId(opts);
  ensurePageState(page);

  const [title, viewport] = await Promise.all([
    page.title(),
    Promise.resolve(page.viewportSize()),
  ]);

  return {
    url: page.url(),
    title,
    viewport,
  };
}

// ── List Tabs ─────────────────────────────────────────────────────────────────

/**
 * List all open tabs in the connected Chrome instance.
 */
export async function listTabsViaPlaywright(opts: {
  cdpUrl: string;
}): Promise<Array<{ index: number; title: string; url: string; active: boolean }>> {
  return listAllTabs(opts.cdpUrl);
}

// ── Switch Tab ────────────────────────────────────────────────────────────────

/**
 * Switch to a tab by index, or by matching URL/title substring.
 * All subsequent browser calls will operate on the selected tab.
 */
export async function switchTabViaPlaywright(opts: {
  cdpUrl: string;
  index?: number;
  match?: string;
}): Promise<{ index: number; url: string; title: string }> {
  const tabs = await listAllTabs(opts.cdpUrl);
  if (!tabs.length) throw new Error("No tabs found.");

  let target = tabs[0]!;

  if (typeof opts.index === "number") {
    const t = tabs[opts.index];
    if (!t) throw new Error(`Tab index ${opts.index} out of range (0–${tabs.length - 1}).`);
    target = t;
  } else if (opts.match) {
    const needle = opts.match.toLowerCase();
    const found = tabs.find(
      (t) => t.url.toLowerCase().includes(needle) || t.title.toLowerCase().includes(needle)
    );
    if (!found) {
      throw new Error(
        `No tab matching "${opts.match}". Open tabs:\n` +
          tabs.map((t) => `  [${t.index}] ${t.title} — ${t.url}`).join("\n")
      );
    }
    target = found;
  }

  setActivePageIndex(opts.cdpUrl, target.index);
  return { index: target.index, url: target.url, title: target.title };
}

// ── New Tab ───────────────────────────────────────────────────────────────────

/**
 * Open a new browser tab, optionally navigate it to a URL, and make it the
 * active tab so all subsequent tool calls target it.
 * Use this BEFORE navigating so the existing chat/UI tab is preserved.
 */
export async function createNewTabViaPlaywright(opts: {
  cdpUrl: string;
  url?: string;
}): Promise<{ index: number; url: string }> {
  return createNewTab({ cdpUrl: opts.cdpUrl, url: opts.url });
}
