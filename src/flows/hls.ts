import { styleText } from "node:util";
import { findFirstM3u8 } from "../browser.js";
import {
  downloadHls,
  jellyfinName,
  parseTitleAndYear,
  siteName,
} from "../download.js";
import type { ProviderContext } from "../providers/types.js";
import { promptAndDownload, step, debug } from "../ui.js";

/**
 * Generic HLS flow, reusable by any provider whose page loads one .m3u8:
 * open the page, catch the first .m3u8 request, ask for a file name,
 * then download it with ffmpeg.
 */
export async function downloadFirstM3u8(
  url: URL,
  context: ProviderContext,
): Promise<void> {
  const result = await step(
    `Looking for a .m3u8 on ${styleText("cyan", url.href)}...`,
    async (signal) =>
      findFirstM3u8(await context.getBrowser(), url.href, signal),
    (error) =>
      `Failed to load the page: ${(error as Error).message.split("\n")[0]}`,
  );
  if (result === null) return;
  const { value: match, spinner } = result;
  if (match === null) {
    spinner.warn("No .m3u8 request found on this page.");
    return;
  }
  debug("page title", match.title);
  const m3u8 = match.value;
  spinner.succeed(`Found a stream: ${styleText("green", m3u8)}`);

  // File name from the page title, without the site name:
  // "Le Jeu (2018) - Kranab" -> "Le Jeu (2018)".
  const { title, year } = parseTitleAndYear(match.title, {
    site: siteName(url),
  });
  await promptAndDownload(
    "ffmpeg",
    (name, onOutput, signal) => downloadHls(m3u8, name, onOutput, signal),
    jellyfinName(title, year),
  );
}
