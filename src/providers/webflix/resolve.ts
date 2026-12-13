import axios from "axios";
import type { Readable } from "node:stream";

/** Resolves a webflix video URL into a downloadable one. Set VIDEO_PROXY_API to override. */
export const VIDEO_PROXY_API =
  process.env.VIDEO_PROXY_API ?? "https://falzey.lol/api/video_proxy.php";

/** Video hosts whose URL is itself the resolver: no need for the proxy. */
const DIRECT_RESOLVER_HOST = /^(?:www\.)?blinkflux\./i;

/**
 * Builds the URL that leads to the video file:
 * - blinkflux.* URLs are used as they are;
 * - anything else goes through the proxy:
 *   VIDEO_PROXY_API?file=<video path>&cdn=<video host>.
 */
function resolverUrl(video: URL): string {
  if (DIRECT_RESOLVER_HOST.test(video.hostname)) return video.href;
  // Same shape as the working browser call: the path is sent as-is (not %2F-encoded).
  return `${VIDEO_PROXY_API}?file=${video.pathname}&cdn=${encodeURIComponent(video.host)}`;
}

/**
 * Finds the real download URL by calling the resolver URL (see resolverUrl)
 * with the webflix site as Referer.
 *
 * The resolver answers with a redirect to the video file. We follow redirects
 * by hand (without downloading anything) and return the final URL, which is
 * what fetch() reports as `response.url`. A JSON answer with a "url"
 * property is accepted too.
 */
export async function resolveDownloadUrl(
  videoUrl: string,
  pageUrl: URL,
  signal?: AbortSignal,
): Promise<string> {
  let current = resolverUrl(new URL(videoUrl));
  const headers = { Referer: `${pageUrl.origin}/` };

  for (let hop = 0; hop < 10; hop++) {
    const response = await axios.get<Readable>(current, {
      headers,
      maxRedirects: 0, // Don't follow: a redirect is the answer we want.
      responseType: "stream", // Don't read the body; it may be the whole video.
      validateStatus: (status) => status < 400,
      timeout: 30_000,
      signal,
    });

    const location = response.headers["location"];
    if (response.status >= 300 && typeof location === "string") {
      response.data.destroy();
      current = new URL(location, current).href; // Location can be relative.
      continue;
    }

    // Not a redirect. If it's JSON, take its "url"; otherwise this is the file.
    const type = String(response.headers["content-type"] ?? "");
    if (!type.includes("json")) {
      response.data.destroy();
      // The falzey proxy itself should never be the file; a blinkflux URL may be.
      if (hop === 0 && current.startsWith(VIDEO_PROXY_API))
        throw new Error(
          `unexpected answer (${response.status}, ${type || "no content type"})`,
        );
      return current;
    }
    const body = JSON.parse(await readAll(response.data)) as { url?: unknown };
    if (typeof body.url !== "string" || body.url === "") {
      throw new Error(
        `no "url" in the answer: ${JSON.stringify(body).slice(0, 200)}`,
      );
    }
    return body.url;
  }
  throw new Error("too many redirects");
}

/** Reads a small response body into a string. */
async function readAll(stream: Readable): Promise<string> {
  let text = "";
  for await (const chunk of stream) text += String(chunk);
  return text;
}

/** Turns an axios or other error into one short line. */
export function errorLine(error: unknown): string {
  if (axios.isAxiosError(error) && error.response) {
    return `HTTP ${error.response.status} ${error.response.statusText}`.trim();
  }
  return (error as Error).message.split("\n")[0] ?? String(error);
}
