import { abortable } from "./navigation.js";
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright";

/** How long to keep listening after the page has loaded, if no .m3u8 shows up. */
const LISTEN_MS = 15_000;

/**
 * Launches a headless browser. Prefers the Chrome or Edge already installed on
 * the machine, then falls back to Playwright's own Chromium
 * (install it with `pnpm exec playwright install chromium`).
 */
export async function launchBrowser(): Promise<Browser> {
  // handleSIGINT: false so Ctrl+C (used to cancel downloads) doesn't close the browser.
  for (const channel of ["chrome", "msedge"] as const) {
    try {
      return await chromium.launch({
        headless: true,
        channel,
        handleSIGINT: false,
      });
    } catch {
      // Not installed; try the next option.
    }
  }
  return chromium.launch({ headless: true, handleSIGINT: false });
}

function isM3u8(url: string): boolean {
  try {
    return new URL(url).pathname.toLowerCase().endsWith(".m3u8");
  } catch {
    return false;
  }
}

/** What watchPage found, plus the page's title (for a default file name). */
export interface PageMatch<T> {
  value: T;
  /** og:title if the page has one, otherwise <title>. May be empty. */
  title: string;
}

/**
 * Opens `pageUrl` and waits until `subscribe` reports a value from one of the
 * network requests or responses the page makes (iframes included). Returns it
 * as soon as it's found, or null if nothing matches while the page loads and
 * for LISTEN_MS afterwards.
 */
async function watchPage<T>(
  browser: Browser,
  pageUrl: string,
  subscribe: (context: BrowserContext, found: (value: T) => void) => void,
  signal?: AbortSignal,
): Promise<PageMatch<T> | null> {
  const context = await browser.newContext();
  // Esc / Ctrl+C: closing the context stops the page right away.
  const onAbort = () => void context.close().catch(() => undefined);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const found = new Promise<T>((resolve) => subscribe(context, resolve));

    const page = await context.newPage();
    const timedOut = (async () => {
      await page.goto(pageUrl, { waitUntil: "load", timeout: 30_000 });
      await page.waitForTimeout(LISTEN_MS);
      return null;
    })();

    // Whichever comes first: a match, or the end of the wait.
    // A page error after the match was found doesn't matter.
    timedOut.catch(() => undefined);
    const value = await Promise.race([
      found,
      timedOut,
      ...(signal ? [abortable(new Promise<never>(() => {}), signal)] : []),
    ]);
    if (value === null) return null;
    return { value, title: await readTitle(page) };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await context.close().catch(() => undefined);
  }
}

/** Reads the page's og:title or <title>, waiting briefly for the HTML if needed. */
async function readTitle(page: Page): Promise<string> {
  try {
    await page.waitForLoadState("domcontentloaded", { timeout: 5_000 });
    const og = await page
      .locator('meta[property="og:title"]')
      .first()
      .getAttribute("content", { timeout: 1_000 })
      .catch(() => null);
    return (og ?? (await page.title())).trim();
  } catch {
    return "";
  }
}

/** Returns the URL of the first .m3u8 request the page makes, or null. */
export function findFirstM3u8(
  browser: Browser,
  pageUrl: string,
  signal?: AbortSignal,
): Promise<PageMatch<string> | null> {
  return watchPage<string>(
    browser,
    pageUrl,
    (context, found) => {
      context.on("request", (request) => {
        if (isM3u8(request.url())) found(request.url());
      });
    },
    signal,
  );
}

/**
 * Returns the parsed JSON body of the first response whose URL passes
 * `matchUrl`, or null. Responses that aren't valid JSON are skipped.
 */
export function findJsonResponse(
  browser: Browser,
  pageUrl: string,
  matchUrl: (url: URL) => boolean,
  signal?: AbortSignal,
): Promise<PageMatch<unknown> | null> {
  return watchPage<unknown>(
    browser,
    pageUrl,
    (context, found) => {
      context.on("response", async (response) => {
        if (!matchUrl(new URL(response.url()))) return;
        try {
          found(await response.json());
        } catch {
          // Not JSON (or the body is gone); keep waiting for another one.
        }
      });
    },
    signal,
  );
}
