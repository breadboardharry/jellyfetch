import { input, select } from "@inquirer/prompts";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { styleText } from "node:util";
import type { Browser } from "playwright";
import { launchBrowser } from "./browser.js";
import { isBack, promptOptions, resetNavigation } from "./navigation.js";
import {
  findProvider,
  providers,
  type ProviderContext,
} from "./providers/index.js";
import { getSettings, SETTINGS_FILE, updateSettings } from "./settings.js";
import { spinner } from "./ui.js";

/** Accepts "example.com/page" as well as full URLs. Returns null if invalid. */
function parseUrl(text: string): URL | null {
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  try {
    return new URL(withScheme);
  } catch {
    return null;
  }
}

/** True when the user pressed Ctrl+C in an inquirer prompt. */
function isExitPrompt(error: unknown): boolean {
  return error instanceof Error && error.name === "ExitPromptError";
}

const hint = (text: string) => styleText("gray", text);

/**
 * Clears the terminal (scrollback included) and prints the screen title,
 * e.g. "jellyfetch › Download".
 */
function showScreen(title?: string): void {
  process.stdout.write("\x1b[2J\x1b[3J\x1b[H");
  const name = styleText(["bold", "magenta"], "jellyfetch");
  console.log(
    title ? `${name} ${hint("›")} ${styleText("bold", title)}\n` : `${name}\n`,
  );
}

/** Download screen: asks for links and downloads them, until Esc. */
async function downloadScreen(context: ProviderContext): Promise<void> {
  showScreen("Download");
  const supported = providers.map((p) => p.hostPattern).join(", ");
  console.log(
    hint(`Supported sites: ${supported}. Esc goes back to the main menu.`),
  );
  while (true) {
    const answer = await input(
      {
        message: "Movie or series link:",
        validate: (value) =>
          parseUrl(value.trim()) !== null ||
          "That doesn't look like a valid URL.",
      },
      promptOptions(),
    );
    const url = parseUrl(answer.trim())!;

    const provider = findProvider(url);
    if (!provider) {
      console.log(
        `${styleText("yellow", "‼")} ${styleText("bold", url.hostname)} isn't supported. Supported sites: ${supported}`,
      );
      continue;
    }
    console.log(hint(`Provider: ${provider.name}`));
    await provider.handle(url, context);
  }
}

/** Settings screen: shows each setting and lets the user change it. */
async function settingsScreen(): Promise<void> {
  showScreen("Settings");
  console.log(hint(`Saved in ${SETTINGS_FILE}`));
  while (true) {
    const choice = await select(
      {
        message: "Settings",
        choices: [
          {
            name: `Download folder: ${styleText("cyan", getSettings().downloadDir)}`,
            value: "downloadDir",
          },
          { name: "← Back", value: "back" },
        ],
      },
      promptOptions(),
    );
    if (choice === "back") return;

    const folder = (
      await input(
        {
          message: "Download folder:",
          default: getSettings().downloadDir,
          validate: (value) =>
            path.isAbsolute(value.trim()) ||
            "Enter a full path, e.g. D:\\downloads",
        },
        promptOptions(),
      )
    ).trim();
    try {
      mkdirSync(folder, { recursive: true });
    } catch (error) {
      console.log(
        styleText("red", `× Can't use ${folder}: ${(error as Error).message}`),
      );
      continue;
    }
    updateSettings({ downloadDir: folder });
    console.log(styleText("green", `√ Download folder set to ${folder}`));
  }
}

async function main(): Promise<void> {
  showScreen();
  const startSpinner = spinner("Starting the headless browser...");
  let browser: Browser = await launchBrowser();
  startSpinner.succeed("Browser ready.");

  const context: ProviderContext = {
    // The browser can be gone, e.g. if Ctrl+C also reached it. Start a new one.
    async getBrowser() {
      if (!browser.isConnected()) browser = await launchBrowser();
      return browser;
    },
  };

  try {
    while (true) {
      showScreen();
      const choice = await select({
        message: "Main menu",
        choices: [
          {
            name: "Download",
            value: "download",
            description: "Paste a movie or series link to download it",
          },
          {
            name: "Settings",
            value: "settings",
            description: "Change the download folder",
          },
          { name: "Quit", value: "quit" },
        ],
      });
      if (choice === "quit") break;

      resetNavigation(); // An Esc pressed before now doesn't count.
      try {
        if (choice === "download") await downloadScreen(context);
        else await settingsScreen();
      } catch (error) {
        if (!isBack(error)) throw error;
      }
    }
  } catch (error) {
    if (!isExitPrompt(error)) throw error;
  } finally {
    await browser.close();
  }
  console.log(styleText("magenta", "Bye!"));
}

await main();
