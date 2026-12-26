/** YouTube: which page this is comes from the address; everything else from selectors.json. */
import { decoded, type PageIdentity, type PlatformExtractor } from "./platform.js";

const HOSTS = ["youtube.com", "www.youtube.com", "m.youtube.com"];
const ID = /^[A-Za-z0-9_-]{11}$/;
/** By the rule of the app (packages/core/src/capture/platforms.ts): /live/ is a video as /shorts/ is. */
const SHORT_OR_LIVE = /^\/(?:shorts|live)\/([A-Za-z0-9_-]{11})(?:\/|$)/;

function videoId(u: URL): string | undefined {
  if (u.pathname === "/watch") {
    const v = u.searchParams.get("v");
    return v && ID.test(v) ? v : undefined;
  }
  return SHORT_OR_LIVE.exec(u.pathname)?.[1];
}

/** A channel by the rule of the app (packages/core/src/capture/platforms.ts): a name of any alphabet and length, or /channel/, /c/ and /user/. */
function channel(u: URL): PageIdentity | undefined {
  const [first = "", second] = u.pathname.split("/").filter(Boolean);
  const handle = first.startsWith("@") && first.length > 1 ? decoded(first.slice(1)) : undefined;
  if (handle !== undefined) return { kind: "channel", handle, canonical: `https://www.youtube.com/${first}` };
  if ((first === "channel" || first === "c" || first === "user") && second) return { kind: "channel", canonical: `https://www.youtube.com/${first}/${second}` };
  return undefined;
}

export const youtube: PlatformExtractor = {
  name: "youtube",
  hosts: HOSTS,
  identify(u) {
    const id = videoId(u);
    if (id) return { kind: "video", postId: id, canonical: `https://www.youtube.com/watch?v=${id}` };
    return channel(u);
  },
  postLink(u) {
    if (!HOSTS.includes(u.hostname)) return undefined;
    const id = videoId(u);
    return id ? `https://www.youtube.com/watch?v=${id}` : undefined;
  },
};
