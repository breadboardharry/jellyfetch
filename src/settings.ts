import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Everything the user can change in the Settings menu. */
export interface Settings {
  /** Where videos are saved. */
  downloadDir: string;
}

/**
 * The OS "Downloads" folder:
 * - Windows: the folder set in Explorer (it can be moved to another drive),
 *   read from the registry, else %USERPROFILE%\Downloads;
 * - Linux: XDG_DOWNLOAD_DIR from ~/.config/user-dirs.dirs, else ~/Downloads;
 * - macOS and others: ~/Downloads.
 */
export function osDownloadsFolder(): string {
  const fallback = path.join(os.homedir(), "Downloads");
  try {
    if (process.platform === "win32") {
      // {374DE290-...} is Windows' id for the Downloads folder.
      const output = execFileSync(
        "reg",
        [
          "query",
          "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders",
          "/v",
          "{374DE290-123F-4565-9164-39C4925E467B}",
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      );
      const value = /REG_(?:EXPAND_)?SZ\s+(.+)/.exec(output)?.[1]?.trim();
      // Expand %USERPROFILE% and friends.
      return value
        ? value.replace(
            /%([^%]+)%/g,
            (all, name: string) => process.env[name] ?? all,
          )
        : fallback;
    }
    if (process.platform === "linux") {
      const dirs = readFileSync(
        path.join(os.homedir(), ".config", "user-dirs.dirs"),
        "utf8",
      );
      const value = /^XDG_DOWNLOAD_DIR="(.+)"$/m.exec(dirs)?.[1];
      return value ? value.replace("$HOME", os.homedir()) : fallback;
    }
  } catch {
    // Registry or user-dirs file not readable: use the usual location.
  }
  return fallback;
}

const DEFAULTS: Settings = {
  downloadDir: process.env.DOWNLOAD_DIR ?? osDownloadsFolder(),
};

/** The user's app data folder: %APPDATA% on Windows, ~/.config elsewhere. */
const APP_DATA = process.env.APPDATA ?? path.join(os.homedir(), ".config");

/**
 * settings.json lives in the user's app data folder:
 * %APPDATA%\jellyfetch on Windows, ~/.config/jellyfetch elsewhere.
 * Set JELLYFETCH_SETTINGS_FILE to use another file.
 */
export const SETTINGS_FILE =
  process.env.JELLYFETCH_SETTINGS_FILE ??
  process.env.KK_SETTINGS_FILE ?? // Old name, still accepted.
  path.join(APP_DATA, "jellyfetch", "settings.json");

/** Where settings were saved before the project was renamed to jellyfetch. */
const OLD_SETTINGS_FILE = path.join(APP_DATA, "kranab-killer", "settings.json");

let current: Settings = load();

function load(): Settings {
  const saved = readSettingsFile(SETTINGS_FILE);
  if (saved) return { ...DEFAULTS, ...saved };

  // First run after the rename: move the old settings over.
  const old = readSettingsFile(OLD_SETTINGS_FILE);
  if (old) {
    try {
      mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
      writeFileSync(SETTINGS_FILE, `${JSON.stringify(old, null, 2)}\n`);
    } catch {
      // Couldn't copy; the old values are still used for this run.
    }
    return { ...DEFAULTS, ...old };
  }
  return { ...DEFAULTS };
}

/** Reads a settings file, or returns undefined if it's missing or unreadable. */
function readSettingsFile(file: string): Partial<Settings> | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Partial<Settings>;
  } catch {
    return undefined;
  }
}

export function getSettings(): Readonly<Settings> {
  return current;
}

/** Changes some settings and saves them to SETTINGS_FILE. */
export function updateSettings(changes: Partial<Settings>): void {
  current = { ...current, ...changes };
  mkdirSync(path.dirname(SETTINGS_FILE), { recursive: true });
  writeFileSync(SETTINGS_FILE, `${JSON.stringify(current, null, 2)}\n`);
}
