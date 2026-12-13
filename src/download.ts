import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { getSettings } from "./settings.js";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

/** Called with the tool's last few output lines each time it prints something. */
export type OutputListener = (lastLines: string[]) => void;

/** Characters allowed in a file name: ASCII letters, digits, spaces and - _ ' . , & ! ( ). */
const FILE_NAME_CHARS = /^[A-Za-z0-9 _\-'.,&!()]+$/;

/**
 * Checks a file name (without extension). Returns an error message, or null
 * if the name is fine.
 */
export function validateFileName(name: string): string | null {
  if (name.length === 0) return "The file name can't be empty.";
  if (!FILE_NAME_CHARS.test(name)) {
    return "Use only letters A-Z, digits, spaces and - _ ' . , & ! ( ) (no accents).";
  }
  if (/^[ .]|[ .]$/.test(name))
    return "The name can't start or end with a space or a dot.";
  if (existsSync(outputPath(name)))
    return `${outputPath(name)} already exists.`;
  return null;
}

/**
 * Builds a Jellyfin-style movie file name: "Title (Year)", or "Title" when the
 * year is unknown. Accents are removed and characters Windows or the rules
 * above don't allow are dropped ("Mission: Impossible" -> "Mission - Impossible").
 * Returns undefined if nothing usable is left.
 * See https://jellyfin.org/docs/general/server/media/movies
 */
export function jellyfinName(title: string, year?: number): string | undefined {
  const clean = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // é -> e, ç -> c...
    .replace(/[’‘`]/g, "'")
    .replace(/\s*:\s*/g, " - ")
    .replace(/[^A-Za-z0-9 _\-'.,&!()]+/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, 120)
    .replace(/^[\s.\-]+|[\s.\-]+$/g, "");
  if (clean === "") return undefined;
  return year ? `${clean} (${year})` : clean;
}

/** Separators between a page title's parts: " - ", " | ", " – ", " — ". */
const TITLE_SEPARATOR = /\s+[|–—-]\s+/;

/**
 * Builds a regex that matches `pattern` as whole words. Unlike \b, this
 * also works next to accented letters ("Épisode"), hence the "u" flag.
 */
function words(pattern: string, caseSensitive = false): RegExp {
  return new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`,
    caseSensitive ? "gu" : "giu",
  );
}

/** Any kind of space, including non-breaking ones. */
const SP = "[\\s\\u00a0\\u202f]";

/** Words sites add to titles that aren't part of the name. */
const NOISE = [
  words(`(?:en${SP}+)?streaming`),
  words("VF|VFF|VFQ|VF2|VFI|VOSTFR|VOST|VO|TRUEFRENCH|FRENCH|MULTI", true),
  words("HD|4K|1080p|720p|480p"),
  words("gratuit|gratuitement|free"),
];

/** Season/episode markers: "Saison 1", "Season 2", "Épisode 3", "S01E02"... */
const SERIES_NOISE = [
  words(`(?:saisons?|seasons?)${SP}*\\d+(?:${SP}*(?:-|à|to)${SP}*\\d+)?`),
  words(`(?:[ée]pisodes?|[ée]p\\.?)${SP}*\\d+`),
  words(`S${SP}*\\d{1,2}${SP}*[EÉ]${SP}*\\d{1,3}`),
  words("saisons?|seasons?|[ée]pisodes?|s[ée]ries?|int[ée]grale"),
];

/**
 * Removes noise words, then tidies what's left: no double spaces, empty
 * parentheses or dangling separators.
 */
function cleanTitle(text: string, series: boolean): string {
  // "Regarder ...", "Voir ..." at the start. NFC so "É" is one character.
  let clean = text
    .normalize("NFC")
    .replace(/^\s*(?:regarder|voir|watch)\s+/i, "");
  for (const pattern of series ? [...SERIES_NOISE, ...NOISE] : NOISE) {
    clean = clean.replace(pattern, " ");
  }
  return clean
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s|–—:,-]+|[\s|–—:,-]+$/g, "")
    .trim();
}

/** The site's name as it appears in titles: "webflix" for www.webflix.life. */
export function siteName(url: URL): string {
  return url.hostname.replace(/^www\./i, "").split(".")[0] ?? "";
}

/**
 * Turns a page title into the movie or series name and year. For example
 * "Le Jeu (2018) - Kranab - Streaming" -> { title: "Le Jeu", year: 2018 } and
 * "Lost - les disparus Saison 1 Episode 1 Streaming VF | Webflix" (series)
 * -> { title: "Lost - les disparus" }.
 * - Parts that are the site's name (`site`, e.g. "webflix") are dropped, so
 *   dashes that belong to the title are kept. Without `site`, everything
 *   after the first " - " or " | " is dropped.
 * - "Streaming", VF/VOSTFR..., HD... are removed; for a series, "Saison 1",
 *   "Episode 2", "S01E02"... too.
 * - The year comes from "(YYYY)", or a year at the end ("Le Jeu 2018").
 */
export function parseTitleAndYear(
  pageTitle: string,
  options: { site?: string; series?: boolean } = {},
): { title: string; year?: number } {
  const { site, series = false } = options;
  const parts = pageTitle.trim().split(TITLE_SEPARATOR);
  const kept = site
    ? parts.filter((part) => !part.toLowerCase().includes(site.toLowerCase()))
    : parts.slice(0, 1);
  let text = kept.join(" - ");

  // Year: "(2018)" anywhere, everything after it is noise; or "... 2018" at the end.
  let year: number | undefined;
  const withParens = /^(.*?)\s*\(((?:19|20)\d{2})\)/.exec(text);
  if (withParens && withParens[1]!.trim() !== "") {
    text = withParens[1]!;
    year = Number(withParens[2]);
  }
  text = cleanTitle(text, series);
  if (year === undefined) {
    const trailing = /^(.*\S)\s+((?:19|20)\d{2})$/.exec(text);
    if (trailing) {
      text = trailing[1]!;
      year = Number(trailing[2]);
    }
  }
  return { title: cleanTitle(text, series), year };
}

export function outputPath(name: string): string {
  return path.join(getSettings().downloadDir, `${name}.mp4`);
}

export interface DownloadResult {
  code: number;
  /** True when the download was stopped with Ctrl+C (the partial file is deleted). */
  cancelled: boolean;
  /** The last lines the tool printed, useful when it fails. */
  lastLines: string[];
}

/**
 * Downloads an HLS stream to <download folder>/<name>.mp4 with ffmpeg, sending the
 * playlist's own origin as Referer and Origin.
 */
export function downloadHls(
  m3u8Url: string,
  name: string,
  onOutput: OutputListener,
  signal?: AbortSignal,
) {
  const origin = new URL(m3u8Url).origin; // e.g. https://a.b.com
  return runDownload(
    {
      command: "ffmpeg",
      // An .mp4 being written by ffmpeg can't be continued: restart from zero.
      buildArgs: (file) => [
        "-nostdin",
        "-hide_banner",
        "-y", // Overwrite the partial file left by a stalled attempt.
        "-user_agent",
        USER_AGENT,
        "-headers",
        `Referer: ${origin}/\r\nOrigin: ${origin}\r\n`,
        "-i",
        m3u8Url,
        "-c",
        "copy",
        "-bsf:a",
        "aac_adtstoasc",
        file,
      ],
    },
    name,
    onOutput,
    signal,
  );
}

/** curl exit codes worth retrying: timeouts/stalls and dropped connections. */
const CURL_RETRY_CODES = new Set([7, 18, 28, 35, 52, 55, 56, 92]);
/** curl exit code when the server refuses to resume (no byte ranges). */
const CURL_NO_RESUME = 33;

/**
 * Downloads a plain file (e.g. an .mp4) to <download folder>/<name>.mp4 with curl.
 * -L follows redirects; --fail turns HTTP errors (404, 403...) into a failure
 * instead of saving the error page. --speed-limit/--speed-time make curl give
 * up when it receives less than 1 KB/s for STALL_SECONDS; the next attempt
 * then resumes where it stopped (-C -).
 */
export function downloadFile(
  fileUrl: string,
  name: string,
  onOutput: OutputListener,
  signal?: AbortSignal,
) {
  const curl = process.platform === "win32" ? "curl.exe" : "curl";
  let resume = true;
  return runDownload(
    {
      command: curl,
      buildArgs: (file, attempt) => [
        "--url",
        fileUrl,
        "-o",
        file,
        "-L",
        "--fail",
        "--speed-limit",
        "1024",
        "--speed-time",
        String(STALL_SECONDS),
        ...(attempt > 1 && resume ? ["-C", "-"] : []),
      ],
      keepPartialFile: () => resume,
      shouldRetry: (code) => {
        if (code === CURL_NO_RESUME) {
          resume = false; // Server can't resume: start over next time.
          return true;
        }
        return CURL_RETRY_CODES.has(code);
      },
    },
    name,
    onOutput,
    signal,
  );
}

/** A download is "stalled" when the file doesn't grow for this long. Set STALL_SECONDS to override. */
export const STALL_SECONDS = Number(process.env.STALL_SECONDS ?? 30);
/** How many times a stalled or dropped download is started again. */
const MAX_ATTEMPTS = 5;

interface DownloadTool {
  command: string;
  /** Arguments for one attempt (1, 2, ...). */
  buildArgs: (file: string, attempt: number) => string[];
  /** Keep the partial file between attempts (so the tool can resume it). */
  keepPartialFile?: () => boolean;
  /** Whether a failed attempt with this exit code should be retried. */
  shouldRetry?: (code: number) => boolean;
}

interface AttemptResult {
  code: number;
  cancelled: boolean;
  stalled: boolean;
}

/**
 * Runs a download tool that writes <download folder>/<name>.mp4, passing its last
 * `keepLines` output lines to `onOutput`. Arguments are passed as an array
 * (no shell), so URLs can't break the command.
 *
 * If the file stops growing for STALL_SECONDS (or the tool reports a dropped
 * connection), the attempt is stopped and the download starts again, up to
 * MAX_ATTEMPTS times.
 */
async function runDownload(
  tool: DownloadTool,
  name: string,
  onOutput: OutputListener,
  signal?: AbortSignal,
  keepLines = 5,
): Promise<DownloadResult> {
  const file = outputPath(name);
  // `name` may include folders, e.g. "Show (2008)/Season 01/Show S01E01".
  mkdirSync(path.dirname(file), { recursive: true });

  const lastLines: string[] = [];
  const addLines = (lines: string[]) => {
    lastLines.push(...lines);
    lastLines.splice(0, Math.max(0, lastLines.length - keepLines));
    onOutput([...lastLines]);
  };

  // Cancelled by `signal` (Esc / Ctrl+C keys) or by a real SIGINT, which
  // also reaches the tool and makes it stop. Catch it so the program keeps running.
  let cancelled = false;
  let stopCurrent = () => {};
  const onSigint = () => {
    cancelled = true;
    setTimeout(() => stopCurrent(), 3_000).unref(); // Force-stop if it hangs.
  };
  const onAbort = () => {
    cancelled = true;
    stopCurrent();
  };
  process.on("SIGINT", onSigint);
  signal?.addEventListener("abort", onAbort);
  if (signal?.aborted) cancelled = true;

  try {
    for (let attempt = 1; ; attempt++) {
      if (cancelled) {
        rmSync(file, { force: true });
        return { code: 1, cancelled, lastLines: [] };
      }
      const result = await runAttempt(tool, file, attempt, addLines, (stop) => {
        stopCurrent = stop;
      });
      cancelled ||= result.cancelled;

      const retry =
        !cancelled &&
        attempt < MAX_ATTEMPTS &&
        (result.stalled ||
          (result.code !== 0 && (tool.shouldRetry?.(result.code) ?? false)));

      if (!retry) {
        // Don't leave a partial or broken file behind.
        if (cancelled || result.code !== 0) rmSync(file, { force: true });
        return {
          code: result.stalled ? 1 : result.code,
          cancelled,
          lastLines: lastLines.slice(-keepLines),
        };
      }

      const why = result.stalled
        ? `No progress for ${STALL_SECONDS}s`
        : `Connection problem (exit code ${result.code})`;
      const keep = tool.keepPartialFile?.() ?? false;
      if (!keep) rmSync(file, { force: true });
      addLines([
        `⟳ ${why}: restarting${keep ? " and resuming" : ""} (attempt ${attempt + 1}/${MAX_ATTEMPTS})...`,
      ]);
      await new Promise((r) => setTimeout(r, 3_000));
      if (cancelled) {
        rmSync(file, { force: true });
        return { code: 1, cancelled, lastLines: lastLines.slice(-keepLines) };
      }
    }
  } finally {
    process.off("SIGINT", onSigint);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Runs the tool once, watching the file size to detect a stall. */
function runAttempt(
  tool: DownloadTool,
  file: string,
  attempt: number,
  addLines: (lines: string[]) => void,
  setStop: (stop: () => void) => void,
): Promise<AttemptResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(tool.command, tool.buildArgs(file, attempt), {
      stdio: ["ignore", "ignore", "pipe"],
    });
    setStop(() => child.kill());

    // Watchdog: if the file hasn't grown for STALL_SECONDS, stop this attempt.
    let stalled = false;
    let lastSize = -1;
    let lastGrowth = Date.now();
    const watchdog = setInterval(() => {
      const size = existsSync(file) ? statSync(file).size : 0;
      if (size !== lastSize) {
        lastSize = size;
        lastGrowth = Date.now();
      } else if (Date.now() - lastGrowth > STALL_SECONDS * 1000) {
        stalled = true;
        child.kill();
      }
    }, 1_000);

    // Progress goes to stderr; progress lines end with \r instead of \n.
    let partial = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      const pieces = (partial + chunk).split(/\r\n|\r|\n/);
      partial = pieces.pop() ?? "";
      const lines = pieces
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      if (lines.length > 0) addLines(lines);
    });

    child.on("error", (error: NodeJS.ErrnoException) => {
      clearInterval(watchdog);
      reject(
        error.code === "ENOENT"
          ? new Error(
              `${tool.command} was not found. Install it and make sure it's on your PATH.`,
            )
          : error,
      );
    });
    child.on("close", (code) => {
      clearInterval(watchdog);
      if (partial.trim()) addLines([partial.trim()]);
      resolve({ code: code ?? 1, cancelled: false, stalled });
    });
  });
}
