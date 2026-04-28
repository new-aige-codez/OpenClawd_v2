// ─── OpenClawd: Playwright Session Manager ─────────────────────────────────────
// Manages a persistent Playwright connection to a Chrome instance via CDP.
// Pattern mirrored from OpenClaw's src/browser/pw-session.ts.
//
// Chrome must be running with --remote-debugging-port=9222 (or configured port).
// playwright-core connects over CDP — it does NOT launch Chrome itself.

import type {
  Browser,
  BrowserContext,
  ConsoleMessage,
  Page,
  Request,
  Response,
} from "playwright-core";
import { chromium } from "playwright-core";

// ── Types ─────────────────────────────────────────────────────────────────────

export type BrowserConsoleMessage = {
  type: string;
  text: string;
  timestamp: string;
  location?: { url?: string; lineNumber?: number; columnNumber?: number };
};

export type BrowserPageError = {
  message: string;
  name?: string;
  stack?: string;
  timestamp: string;
};

export type BrowserNetworkRequest = {
  id: string;
  timestamp: string;
  method: string;
  url: string;
  resourceType?: string;
  status?: number;
  ok?: boolean;
  failureText?: string;
};

type PageState = {
  console: BrowserConsoleMessage[];
  errors: BrowserPageError[];
  requests: BrowserNetworkRequest[];
  requestIds: WeakMap<Request, string>;
  nextRequestId: number;
};

type ConnectedBrowser = {
  browser: Browser;
  cdpUrl: string;
  onDisconnected?: () => void;
};

// ── State ─────────────────────────────────────────────────────────────────────

const MAX_CONSOLE_MESSAGES = 500;
const MAX_PAGE_ERRORS = 200;
const MAX_NETWORK_REQUESTS = 500;

const pageStates = new WeakMap<Page, PageState>();
const observedPages = new WeakSet<Page>();
const observedContexts = new WeakSet<BrowserContext>();

const cachedByCdpUrl = new Map<string, ConnectedBrowser>();
const connectingByCdpUrl = new Map<string, Promise<ConnectedBrowser>>();
/** Active tab index per cdpUrl (0-based). Default: 0 (first tab). */
const activePageIndexByCdpUrl = new Map<string, number>();

// ── Helpers ───────────────────────────────────────────────────────────────────

function normalizeCdpUrl(raw: string): string {
  return raw.replace(/\/$/, "");
}

function findNetworkRequestById(
  state: PageState,
  id: string
): BrowserNetworkRequest | undefined {
  for (let i = state.requests.length - 1; i >= 0; i -= 1) {
    const candidate = state.requests[i];
    if (candidate && candidate.id === id) {
      return candidate;
    }
  }
  return undefined;
}

// ── Page State ────────────────────────────────────────────────────────────────

export function ensurePageState(page: Page): PageState {
  const existing = pageStates.get(page);
  if (existing) {
    return existing;
  }

  const state: PageState = {
    console: [],
    errors: [],
    requests: [],
    requestIds: new WeakMap(),
    nextRequestId: 0,
  };
  pageStates.set(page, state);

  if (!observedPages.has(page)) {
    observedPages.add(page);

    page.on("console", (msg: ConsoleMessage) => {
      state.console.push({
        type: msg.type(),
        text: msg.text(),
        timestamp: new Date().toISOString(),
        location: msg.location(),
      });
      if (state.console.length > MAX_CONSOLE_MESSAGES) {
        state.console.shift();
      }
    });

    page.on("pageerror", (err: Error) => {
      state.errors.push({
        message: err?.message ? String(err.message) : String(err),
        name: err?.name ? String(err.name) : undefined,
        stack: err?.stack ? String(err.stack) : undefined,
        timestamp: new Date().toISOString(),
      });
      if (state.errors.length > MAX_PAGE_ERRORS) {
        state.errors.shift();
      }
    });

    page.on("request", (req: Request) => {
      state.nextRequestId += 1;
      const id = `r${state.nextRequestId}`;
      state.requestIds.set(req, id);
      state.requests.push({
        id,
        timestamp: new Date().toISOString(),
        method: req.method(),
        url: req.url(),
        resourceType: req.resourceType(),
      });
      if (state.requests.length > MAX_NETWORK_REQUESTS) {
        state.requests.shift();
      }
    });

    page.on("response", (resp: Response) => {
      const req = resp.request();
      const id = state.requestIds.get(req);
      if (!id) return;
      const rec = findNetworkRequestById(state, id);
      if (!rec) return;
      rec.status = resp.status();
      rec.ok = resp.ok();
    });

    page.on("requestfailed", (req: Request) => {
      const id = state.requestIds.get(req);
      if (!id) return;
      const rec = findNetworkRequestById(state, id);
      if (!rec) return;
      rec.failureText = req.failure()?.errorText;
      rec.ok = false;
    });

    page.on("close", () => {
      pageStates.delete(page);
      observedPages.delete(page);
    });
  }

  return state;
}

function observeContext(context: BrowserContext): void {
  if (observedContexts.has(context)) return;
  observedContexts.add(context);
  for (const page of context.pages()) {
    ensurePageState(page);
  }
  context.on("page", (page) => ensurePageState(page));
}

function observeBrowser(browser: Browser): void {
  for (const context of browser.contexts()) {
    observeContext(context);
  }
}

// ── Connection ────────────────────────────────────────────────────────────────

async function connectBrowser(cdpUrl: string): Promise<ConnectedBrowser> {
  const normalized = normalizeCdpUrl(cdpUrl);

  const cached = cachedByCdpUrl.get(normalized);
  if (cached) return cached;

  const connecting = connectingByCdpUrl.get(normalized);
  if (connecting) return await connecting;

  const connectWithRetry = async (): Promise<ConnectedBrowser> => {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const timeout = 5000 + attempt * 2000;
        const browser = await chromium.connectOverCDP(normalized, { timeout });

        const onDisconnected = () => {
          const current = cachedByCdpUrl.get(normalized);
          if (current?.browser === browser) {
            cachedByCdpUrl.delete(normalized);
          }
        };

        const connected: ConnectedBrowser = {
          browser,
          cdpUrl: normalized,
          onDisconnected,
        };
        cachedByCdpUrl.set(normalized, connected);
        browser.on("disconnected", onDisconnected);
        observeBrowser(browser);
        return connected;
      } catch (err) {
        lastErr = err;
        const errMsg = err instanceof Error ? err.message : String(err);
        if (errMsg.includes("rate limit")) break;
        await new Promise((r) => setTimeout(r, 250 + attempt * 250));
      }
    }
    const message =
      lastErr instanceof Error ? lastErr.message : "CDP connect failed";
    throw new Error(
      `Failed to connect to Chrome at ${normalized}. ` +
        `Make sure Chrome is running with --remote-debugging-port. ` +
        `Details: ${message}`
    );
  };

  const pending = connectWithRetry().finally(() => {
    connectingByCdpUrl.delete(normalized);
  });
  connectingByCdpUrl.set(normalized, pending);
  return await pending;
}

async function getAllPages(browser: Browser): Promise<Page[]> {
  return browser.contexts().flatMap((c) => c.pages());
}

// ── Tab Listing via CDP REST ──────────────────────────────────────────────────

export type TabInfo = {
  index: number;
  targetId: string;
  title: string;
  url: string;
  active: boolean;
};

/**
 * Lists all open tabs by querying the CDP /json endpoint.
 * Does not require an existing Playwright connection.
 */
export async function listAllTabs(cdpUrl: string): Promise<TabInfo[]> {
  const normalized = normalizeCdpUrl(cdpUrl);
  const activeIdx = activePageIndexByCdpUrl.get(normalized) ?? 0;
  try {
    const res = await fetch(`${normalized}/json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = (await res.json()) as Array<{
      id?: string;
      title?: string;
      url?: string;
      type?: string;
    }>;
    const pages = raw.filter((t) => t.type === "page" || !t.type);
    return pages.map((t, i) => ({
      index: i,
      targetId: t.id ?? "",
      title: t.title ?? "",
      url: t.url ?? "",
      active: i === activeIdx,
    }));
  } catch {
    // Fall back to Playwright pages if CDP REST fails
    const { browser } = await connectBrowser(normalized);
    const pages = await getAllPages(browser);
    return pages.map((p, i) => ({
      index: i,
      targetId: "",
      title: "",
      url: p.url(),
      active: i === activeIdx,
    }));
  }
}

/**
 * Set the active tab index for a given cdpUrl.
 * Subsequent calls to getPageForTargetId() (without targetId) will use this index.
 */
export function setActivePageIndex(cdpUrl: string, index: number): void {
  activePageIndexByCdpUrl.set(normalizeCdpUrl(cdpUrl), Math.max(0, index));
}

/**
 * Open a new browser tab, optionally navigate it to a URL, and make it active.
 * Returns the new tab's index so callers can switch to it.
 */
export async function createNewTab(opts: {
  cdpUrl: string;
  url?: string;
}): Promise<{ index: number; url: string }> {
  const normalized = normalizeCdpUrl(opts.cdpUrl);
  const { browser } = await connectBrowser(normalized);

  // Use the first context (Chrome CDP always has exactly one default context)
  const ctx = browser.contexts()[0];
  if (!ctx) throw new Error("No browser context available.");

  const page = await ctx.newPage();
  ensurePageState(page); // wire up diagnostics listeners

  if (opts.url) {
    await page.goto(opts.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
  }

  // Make this new tab the active one
  const pages = await getAllPages(browser);
  const newIdx = pages.indexOf(page);
  if (newIdx >= 0) {
    activePageIndexByCdpUrl.set(normalized, newIdx);
  }

  return { index: newIdx >= 0 ? newIdx : pages.length - 1, url: page.url() };
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Get a Playwright Page for the given (cdpUrl, targetId?) pair.
 * If targetId is omitted, returns the first available page.
 */
export async function getPageForTargetId(opts: {
  cdpUrl: string;
  targetId?: string;
}): Promise<Page> {
  const { browser } = await connectBrowser(opts.cdpUrl);
  const pages = await getAllPages(browser);

  if (!pages.length) {
    throw new Error("No pages available in the connected browser.");
  }

  if (!opts.targetId) {
    // Use active page index (set by browser_switch_tab), default to first page
    const activeIdx = activePageIndexByCdpUrl.get(normalizeCdpUrl(opts.cdpUrl)) ?? 0;
    return pages[Math.min(activeIdx, pages.length - 1)]!;
  }

  // Try numeric index first
  const asNum = Number.parseInt(opts.targetId, 10);
  if (!Number.isNaN(asNum) && asNum >= 0 && asNum < pages.length) {
    return pages[asNum]!;
  }

  // Try URL or title match
  const target = pages.find(
    (p) => p.url().includes(opts.targetId!) || opts.targetId === p.url()
  );
  return target ?? pages[0]!;
}

/**
 * Get a page's console messages, errors, and network requests.
 */
export function getPageDiagnostics(page: Page): {
  console: BrowserConsoleMessage[];
  errors: BrowserPageError[];
  requests: BrowserNetworkRequest[];
} {
  const state = pageStates.get(page);
  return {
    console: state?.console ?? [],
    errors: state?.errors ?? [],
    requests: state?.requests ?? [],
  };
}

/**
 * Disconnect and close the Playwright browser connection.
 * Pass cdpUrl to close a specific connection, or omit to close all.
 */
export async function closePlaywrightBrowserConnection(opts?: {
  cdpUrl?: string;
}): Promise<void> {
  const normalized = opts?.cdpUrl ? normalizeCdpUrl(opts.cdpUrl) : null;

  if (normalized) {
    const cur = cachedByCdpUrl.get(normalized);
    cachedByCdpUrl.delete(normalized);
    connectingByCdpUrl.delete(normalized);
    if (!cur) return;
    if (cur.onDisconnected && typeof cur.browser.off === "function") {
      cur.browser.off("disconnected", cur.onDisconnected);
    }
    await cur.browser.close().catch(() => {});
    return;
  }

  const connections = Array.from(cachedByCdpUrl.values());
  cachedByCdpUrl.clear();
  connectingByCdpUrl.clear();
  for (const cur of connections) {
    if (cur.onDisconnected && typeof cur.browser.off === "function") {
      cur.browser.off("disconnected", cur.onDisconnected);
    }
    await cur.browser.close().catch(() => {});
  }
}
