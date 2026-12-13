import type { Browser } from "playwright";

/** Shared resources a provider can use while handling a URL. */
export interface ProviderContext {
  /** Returns the shared headless browser, starting a new one if it was closed. */
  getBrowser(): Promise<Browser>;
}

/**
 * A video provider knows how to download videos from one website.
 * To support a new site, create a file in src/providers/ that exports a
 * VideoProvider, and add it to the list in src/providers/index.ts.
 */
export interface VideoProvider {
  /** Display name, e.g. "Kranab". */
  name: string;
  /** Hostname pattern shown to the user, e.g. "kranab.*". */
  hostPattern: string;
  /** Returns true if this provider handles the given page URL. */
  matches(url: URL): boolean;
  /** Does the whole job for the URL: find the video, ask what's needed, download. */
  handle(url: URL, context: ProviderContext): Promise<void>;
}
