import { checkbox, confirm } from "@inquirer/prompts";
import { existsSync } from "node:fs";
import { styleText } from "node:util";
import { findJsonResponse } from "../../browser.js";
import {
  downloadFile,
  jellyfinName,
  outputPath,
  parseTitleAndYear,
  siteName,
} from "../../download.js";
import {
  downloadWithSpinner,
  KEYS_HINT,
  spinner,
  step,
  debug,
} from "../../ui.js";
import { busy, Cancelled, isBack, promptOptions } from "../../navigation.js";
import type { ProviderContext } from "../types.js";
import { HOST } from "./host.js";
import { errorLine, resolveDownloadUrl } from "./resolve.js";

/** The /api/series-season-discovery response. */
interface DiscoveryResponse {
  success?: boolean;
  /** Keyed by "<season>-<episode>", e.g. "1-1". */
  fastflux?: Record<
    string,
    { season?: number; episode?: number; url?: string }
  >;
  total?: number;
}

interface Episode {
  season: number;
  episode: number;
  /** Not the episode page: a link that still has to be resolved. */
  url: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "S01E03" */
const code = (e: Episode) => `S${pad(e.season)}E${pad(e.episode)}`;

/** Reads the episodes from the API answer, sorted by season then episode. */
function readEpisodes(body: DiscoveryResponse): Episode[] {
  return Object.entries(body.fastflux ?? {})
    .map(([key, value]) => {
      // Fall back to the "1-2" key if season/episode are missing.
      const [keySeason, keyEpisode] = key.split("-").map(Number);
      return {
        season: value.season ?? keySeason ?? NaN,
        episode: value.episode ?? keyEpisode ?? NaN,
        url: value.url ?? "",
      };
    })
    .filter(
      (e) =>
        Number.isInteger(e.season) &&
        Number.isInteger(e.episode) &&
        e.url !== "",
    )
    .sort((a, b) => a.season - b.season || a.episode - b.episode);
}

/** Lists gaps inside each season, e.g. ["S02E04", "S02E05"]. */
function findGaps(episodes: Episode[]): string[] {
  const gaps: string[] = [];
  for (const season of new Set(episodes.map((e) => e.season))) {
    const numbers = new Set(
      episodes.filter((e) => e.season === season).map((e) => e.episode),
    );
    const last = Math.max(...numbers);
    for (let n = 1; n < last; n++) {
      if (!numbers.has(n)) gaps.push(code({ season, episode: n, url: "" }));
    }
  }
  return gaps;
}

/**
 * Series name for the folders, from the page title ("Breaking Bad (2008) -
 * Webflix"), or else from the URL (/series/breaking-bad-2008).
 */
function seriesName(pageTitle: string, url: URL): string | undefined {
  const fromTitle = parseTitleAndYear(pageTitle, {
    site: siteName(url),
    series: true,
  });
  const name = jellyfinName(fromTitle.title, fromTitle.year);
  if (name) return name;
  const slug = decodeURIComponent(
    url.pathname.replace(/^\/series\//, "").split("/")[0] ?? "",
  );
  const words = slug
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
  const fromSlug = parseTitleAndYear(words, { series: true });
  return jellyfinName(fromSlug.title, fromSlug.year);
}

/**
 * Downloads a webflix series. The page calls /api/series-season-discovery,
 * which lists every episode. The user picks seasons, then each episode is
 * resolved (proxy or blinkflux) and downloaded with curl, in Jellyfin's
 * layout: "Show (2008)/Season 01/Show (2008) S01E01.mp4".
 */
export async function downloadSeries(
  url: URL,
  context: ProviderContext,
): Promise<void> {
  const found = await step(
    `Looking for the episodes on ${styleText("cyan", url.href)}...`,
    async (signal) =>
      findJsonResponse(
        await context.getBrowser(),
        url.href,
        (response) =>
          HOST.test(response.hostname) &&
          response.pathname.startsWith("/api/series-season-discovery"),
        signal,
      ),
    (error) =>
      `Failed to load the page: ${(error as Error).message.split("\n")[0]}`,
  );
  if (found === null) return;
  const { value: match, spinner: progress } = found;
  if (match === null) {
    progress.warn("The page didn't call /api/series-season-discovery.");
    return;
  }

  const body = match.value as DiscoveryResponse;
  const episodes = readEpisodes(body);
  if (!body.success || episodes.length === 0) {
    progress.warn(
      `No episodes found.\n${styleText("gray", `  │ ${JSON.stringify(body).slice(0, 200)}`)}`,
    );
    return;
  }

  debug("page title", match.title);
  const show = seriesName(match.title, url);
  if (!show) {
    progress.fail("Couldn't find the series name in the page title or URL.");
    return;
  }
  const seasons = [...new Set(episodes.map((e) => e.season))];
  progress.succeed(
    `Found ${styleText("bold", show)}: ${episodes.length} episodes in ${seasons.length} season(s)`,
  );

  // Missing episodes: fewer entries than "total", or holes in a season.
  const gaps = findGaps(episodes);
  const total = typeof body.total === "number" ? body.total : episodes.length;
  if (total > episodes.length || gaps.length > 0) {
    const lines = [];
    if (total > episodes.length) {
      lines.push(
        `The site says ${total} episodes, but only ${episodes.length} were found (${total - episodes.length} missing).`,
      );
    }
    if (gaps.length > 0) lines.push(`Missing: ${gaps.join(", ")}`);
    console.log(styleText("yellow", `‼ ${lines.join("\n  ")}`));
    const proceed = await confirm(
      { message: "Continue anyway?", default: true },
      promptOptions(),
    );
    if (!proceed) return;
  }

  const chosen = await checkbox(
    {
      message: "Seasons to download:",
      choices: seasons.map((season) => ({
        name: `Season ${season} (${episodes.filter((e) => e.season === season).length} episodes)`,
        value: season,
        checked: true,
      })),
      required: true,
    },
    promptOptions(),
  );
  const queue = episodes.filter((e) => chosen.includes(e.season));

  let saved = 0;
  let skipped = 0;
  const failed: string[] = [];
  try {
    for (const [index, episode] of queue.entries()) {
      const prefix = styleText("gray", `[${index + 1}/${queue.length}] `);
      const name = `${show}/Season ${pad(episode.season)}/${show} ${code(episode)}`;

      // Already downloaded (e.g. a previous run): skip it.
      if (existsSync(outputPath(name))) {
        console.log(
          `${prefix}${styleText("gray", `${code(episode)} already exists, skipped.`)}`,
        );
        skipped++;
        continue;
      }

      const resolving = spinner(
        `${prefix}Resolving ${code(episode)}... ${KEYS_HINT}`,
      );
      let downloadUrl: string;
      try {
        downloadUrl = await busy((signal) =>
          resolveDownloadUrl(episode.url, url, signal),
        );
        resolving.stop();
      } catch (error) {
        if (error instanceof Cancelled) {
          resolving.warn(`${prefix}Series download stopped.`);
          return;
        }
        if (isBack(error)) {
          resolving.warn(`${prefix}Back to the menu.`);
          throw error;
        }
        resolving.fail(
          `${prefix}${code(episode)}: resolving the link failed: ${errorLine(error)}`,
        );
        failed.push(code(episode));
        continue;
      }

      const outcome = await downloadWithSpinner(
        "curl",
        name,
        (n, onOutput, signal) => downloadFile(downloadUrl, n, onOutput, signal),
        prefix,
      );
      if (outcome === "saved") saved++;
      else if (outcome === "failed") failed.push(code(episode));
      else {
        // Ctrl+C: stop the whole series, not just this episode.
        console.log(styleText("yellow", "‼ Series download stopped."));
        return;
      }
    }
  } finally {
    const summary = `${saved} downloaded, ${skipped} already there, ${failed.length} failed`;
    if (failed.length > 0) {
      console.log(styleText("red", `× ${summary}: ${failed.join(", ")}`));
    } else {
      console.log(styleText("green", `√ ${summary}.`));
    }
  }
}
