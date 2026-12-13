import { kranab } from "./kranab.js";
import { webflix } from "./webflix/index.js";
import type { VideoProvider } from "./types.js";

export type { ProviderContext, VideoProvider } from "./types.js";

/** Every supported provider. Add new ones here; the first match wins. */
export const providers: VideoProvider[] = [kranab, webflix];

export function findProvider(url: URL): VideoProvider | undefined {
  return providers.find((provider) => provider.matches(url));
}
