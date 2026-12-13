import { emitKeypressEvents } from "node:readline";

/**
 * Keyboard shortcuts that work everywhere:
 * - Esc: go back to the main menu (from a prompt, a page search or a download);
 * - Ctrl+C during a search or download: cancel just that operation.
 *
 * Prompts get `promptOptions()` so Esc aborts them. Long operations run
 * inside `busy()`, which listens for the keys and hands out an AbortSignal.
 */

/** Thrown to unwind back to the main menu. */
export class BackToMenu extends Error {
  constructor() {
    super("Back to the main menu");
    this.name = "BackToMenu";
  }
}

/** Thrown by busy() when the operation was cancelled with Ctrl+C. */
export class Cancelled extends Error {
  constructor() {
    super("Cancelled");
    this.name = "Cancelled";
  }
}

let menuController = new AbortController();
let operationController: AbortController | null = null;

const stdin = process.stdin;
emitKeypressEvents(stdin);
stdin.on(
  "keypress",
  (_text, key: { name?: string; ctrl?: boolean } | undefined) => {
    if (key?.name === "escape") {
      menuController.abort();
      operationController?.abort();
    } else if (key?.ctrl && key.name === "c") {
      operationController?.abort(); // Prompts handle their own Ctrl+C.
    }
  },
);

/** Call when (re)entering the main menu, so a past Esc doesn't count anymore. */
export function resetNavigation(): void {
  menuController = new AbortController();
}

/** Throws BackToMenu if Esc was pressed. */
export function checkBack(): void {
  if (menuController.signal.aborted) throw new BackToMenu();
}

/** Second argument for inquirer prompts: Esc aborts the prompt. */
export function promptOptions(): { signal: AbortSignal } {
  return { signal: menuController.signal };
}

/** True for errors that mean "go back to the main menu". */
export function isBack(error: unknown): boolean {
  return (
    error instanceof BackToMenu ||
    (error instanceof Error && error.name === "AbortPromptError")
  );
}

/**
 * Runs a long operation (page search, download...) while listening for Esc
 * and Ctrl+C, which abort the signal given to `operation`. If the operation
 * fails because of that, throws BackToMenu (Esc) or Cancelled (Ctrl+C).
 */
export async function busy<T>(
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  checkBack();
  operationController = new AbortController();
  // Raw mode so Esc/Ctrl+C arrive as keys right away (and Ctrl+C doesn't
  // kill the download tools or the browser).
  if (stdin.isTTY) stdin.setRawMode(true);
  stdin.resume();
  const { signal } = operationController;
  try {
    return await operation(signal);
  } catch (error) {
    if (signal.aborted) {
      checkBack();
      throw new Cancelled();
    }
    throw error;
  } finally {
    operationController = null;
    if (stdin.isTTY) stdin.setRawMode(false);
    stdin.pause();
  }
}

/** Rejects with an AbortError as soon as `signal` aborts. */
export function abortable<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
