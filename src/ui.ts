import { input } from "@inquirer/prompts";
import { existsSync } from "node:fs";
import ora from "ora";
import { styleText } from "node:util";
import {
  outputPath,
  validateFileName,
  type DownloadResult,
  type OutputListener,
} from "./download.js";
import { busy, Cancelled, checkBack, promptOptions } from "./navigation.js";

/** Downloads <name>.mp4; `signal` aborts it (Esc / Ctrl+C). */
export type DownloadFn = (
  name: string,
  onOutput: OutputListener,
  signal: AbortSignal,
) => Promise<DownloadResult>;

/**
 * Starts a spinner. Keys are handled by navigation.ts, so ora must not
 * grab the keyboard (discardStdin: false).
 */
export function spinner(text: string) {
  return ora({ text, discardStdin: false }).start();
}

/**
 * Runs a cancellable step (page search, link resolving...) under a spinner.
 * Returns the spinner and the result, or null if the user cancelled it with
 * Ctrl+C or it failed (the spinner then says so). Esc throws BackToMenu.
 */
export async function step<T>(
  text: string,
  run: (signal: AbortSignal) => Promise<T>,
  describeError: (error: unknown) => string = (error) =>
    (error as Error).message.split("\n")[0] ?? String(error),
): Promise<{ value: T; spinner: ReturnType<typeof spinner> } | null> {
  const progress = spinner(`${text} ${KEYS_HINT}`);
  try {
    const value = await busy(run);
    progress.text = text;
    return { value, spinner: progress };
  } catch (error) {
    if (error instanceof Cancelled) {
      progress.warn(`${text} Cancelled.`);
      return null;
    }
    if (error instanceof Error && error.name === "BackToMenu") {
      progress.warn(`${text} Back to the menu.`);
      throw error;
    }
    progress.fail(describeError(error));
    return null;
  }
}

/** Prints a gray debug line when JELLYFETCH_DEBUG (or the old KK_DEBUG) is set. */
export function debug(label: string, value: unknown): void {
  if (process.env.JELLYFETCH_DEBUG ?? process.env.KK_DEBUG) {
    console.log(
      styleText("gray", `[debug] ${label}: ${JSON.stringify(value)}`),
    );
  }
}

/** Gray hint shown next to long operations. */
export const KEYS_HINT = styleText("gray", "(Ctrl+C: cancel, Esc: menu)");

/** Shortens a line so it fits the terminal and doesn't wrap. */
function fit(line: string): string {
  const width = (process.stdout.columns ?? 100) - 4;
  return line.length > width ? `${line.slice(0, width - 1)}…` : line;
}

/** Formats a tool's last lines as a dimmed block under a spinner. */
export function outputBlock(lines: string[]): string {
  return lines.map((line) => styleText("gray", `  │ ${fit(line)}`)).join("\n");
}

/** Asks for a file name (without extension) until it's valid. */
export async function askFileName(message: string): Promise<string> {
  const name = await input(
    {
      message,
      validate: (value) => validateFileName(value.trim()) ?? true,
    },
    promptOptions(),
  );
  return name.trim();
}

/**
 * Picks the file name, then runs `download` under a spinner that shows the
 * tool's last output lines, and reports how it went.
 *
 * The generated name (e.g. "Le Jeu (2018)") is used directly. The user is
 * only asked for a name if there's no generated name or that file exists.
 */
export async function promptAndDownload(
  toolName: string,
  download: DownloadFn,
  generatedName?: string,
): Promise<void> {
  let name: string;
  if (generatedName === undefined) {
    name = await askFileName("No title found. File name (without extension):");
  } else if (existsSync(outputPath(generatedName))) {
    console.log(
      styleText("yellow", `‼ ${outputPath(generatedName)} already exists.`),
    );
    name = await askFileName("Another file name (without extension):");
  } else {
    name = generatedName;
  }
  await downloadWithSpinner(toolName, name, download);
}

/** How a download ended. */
export type DownloadOutcome = "saved" | "cancelled" | "failed";

/**
 * Runs `download` for <download folder>/<name>.mp4 under a spinner that shows the
 * tool's last output lines, and reports how it went. `prefix` is shown
 * before the spinner text, e.g. "[3/24]".
 */
export async function downloadWithSpinner(
  toolName: string,
  name: string,
  download: DownloadFn,
  prefix = "",
): Promise<DownloadOutcome> {
  const destination = outputPath(name);
  const label = `${prefix}Downloading to ${styleText("cyan", destination)} ${KEYS_HINT}`;

  const progress = spinner(label);
  try {
    const { code, cancelled, lastLines } = await busy((signal) =>
      download(
        name,
        (lines) => {
          progress.text = `${label}\n${outputBlock(lines)}`;
        },
        signal,
      ),
    );
    if (cancelled) {
      progress.warn(
        `${prefix}Download cancelled. The partial file was deleted.`,
      );
      checkBack(); // Esc: go on to the main menu.
      return "cancelled";
    }
    if (code === 0) {
      progress.succeed(`${prefix}Saved ${styleText("green", destination)}`);
      return "saved";
    }
    progress.fail(
      `${prefix}${toolName} failed (exit code ${code}):\n${outputBlock(lastLines)}`,
    );
  } catch (error) {
    if (error instanceof Error && error.name === "BackToMenu") throw error;
    progress.fail(`${prefix}${(error as Error).message}`);
  }
  return "failed";
}
