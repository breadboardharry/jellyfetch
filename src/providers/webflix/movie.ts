import { styleText } from "node:util";
import { findJsonResponse } from "../../browser.js";
import {
  downloadFile,
  jellyfinName,
  parseTitleAndYear,
  siteName,
} from "../../download.js";
import type { ProviderContext } from "../types.js";
import { promptAndDownload, step, debug } from "../../ui.js";
import { HOST } from "./host.js";
import { errorLine, resolveDownloadUrl } from "./resolve.js";

/** The part of the /api/fastflux response we use. */
interface FastfluxResponse {
  success?: boolean;
  available?: boolean;
  data?: {
    title?: string;
    year?: number;
    url?: string;
    quality?: string;
    language?: string;
    size?: string;
  };
}

/** Describes the video in one line, e.g. "video name (2018) · VF · 3.71 GB". */
function describe(data: NonNullable<FastfluxResponse["data"]>): string {
  const title = data.year
    ? `${data.title ?? "?"} (${data.year})`
    : (data.title ?? "?");
  return [title, data.language, data.quality, data.size]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The page calls https://webflix.<tld>/api/fastflux, whose JSON response
 * holds the .mp4 URL in data.url. Catch it, resolve it through the video
 * proxy, then download the result with curl.
 */
export async function downloadMovie(
  url: URL,
  context: ProviderContext,
): Promise<void> {
  const found = await step(
    `Looking for the video on ${styleText("cyan", url.href)}...`,
    async (signal) =>
      findJsonResponse(
        await context.getBrowser(),
        url.href,
        (response) =>
          HOST.test(response.hostname) &&
          response.pathname.startsWith("/api/fastflux"),
        signal,
      ),
    (error) =>
      `Failed to load the page: ${(error as Error).message.split("\n")[0]}`,
  );
  if (found === null) return;
  const { value: match, spinner } = found;
  if (match === null) {
    spinner.warn("The page didn't call /api/fastflux.");
    return;
  }
  debug("page title", match.title);
  const body = match.value as FastfluxResponse;
  const videoUrl = body.data?.url;
  if (
    !body.success ||
    body.available === false ||
    typeof videoUrl !== "string" ||
    videoUrl === ""
  ) {
    spinner.warn(
      `The API says this video isn't available.\n${styleText("gray", `  │ ${JSON.stringify(body).slice(0, 200)}`)}`,
    );
    return;
  }

  spinner.succeed(
    `Found ${styleText("bold", describe(body.data!))}: ${styleText("green", videoUrl)}`,
  );

  const resolved = await step(
    "Resolving the download link...",
    (signal) => resolveDownloadUrl(videoUrl, url, signal),
    (error) => `Resolving the download link failed: ${errorLine(error)}`,
  );
  if (resolved === null) return;
  const downloadUrl = resolved.value;
  resolved.spinner.succeed(`Download link: ${styleText("green", downloadUrl)}`);

  // Jellyfin-style file name from the API's title and year ("Le Jeu (2018)"),
  // or from the page title if the API has no title.
  const { title, year } = body.data!;
  const suggested = title
    ? jellyfinName(title, year)
    : (() => {
        const page = parseTitleAndYear(match.title, { site: siteName(url) });
        return jellyfinName(page.title, page.year);
      })();
  await promptAndDownload(
    "curl",
    (name, onOutput, signal) =>
      downloadFile(downloadUrl, name, onOutput, signal),
    suggested,
  );
}
