import type { VideoProvider } from "../types.js";
import { HOST } from "./host.js";
import { downloadMovie } from "./movie.js";
import { downloadSeries } from "./series.js";

/**
 * webflix.*: pages under /series/ are series (every episode of the chosen
 * seasons is downloaded), anything else is a movie.
 */
export const webflix: VideoProvider = {
  name: "Webflix",
  hostPattern: "webflix.*",
  matches: (url) => HOST.test(url.hostname),
  handle: (url, context) =>
    url.pathname.startsWith("/series/")
      ? downloadSeries(url, context)
      : downloadMovie(url, context),
};
