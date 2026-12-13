import { downloadFirstM3u8 } from "../flows/hls.js";
import type { VideoProvider } from "./types.js";

/** kranab.<anything>, with or without "www.", e.g. kranab.com or www.kranab.tv. */
const HOST = /^(?:www\.)?kranab\./i;

export const kranab: VideoProvider = {
  name: "Kranab",
  hostPattern: "kranab.*",
  matches: (url) => HOST.test(url.hostname),
  // The page loads a single .m3u8: grab it, ask for a file name, download.
  handle: (url, context) => downloadFirstM3u8(url, context),
};
