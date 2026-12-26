/**
 * Reading a profile enumeration (spec 5.5): yt-dlp's flat playlist info JSON (TikTok, YouTube) or
 * gallery-dl's per-post metadata (Instagram) → the profile's details and its list of posts, and the
 * dated profile snapshot (display name, bio, links, avatar, counts, verification) that is stored.
 *
 * Everything returned here comes from the platform JSON. Stored values go through `stripSnapshot`
 * (no secrets, no local paths; links lose their query and fragment).
 */
import type { ClassifiedUrl, Platform } from "./platforms.js";
import { classifyUrl } from "./platforms.js";
import { placeInPost, stripSnapshot, type CaptureTool } from "./snapshot.js";

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export interface ProfileMeta {
  /** The profile's canonical link as the listing gives it (platform JSON `webpage_url`). */
  url?: string;
  /** As the platform shows it: `@name` on YouTube and TikTok, `name` on Instagram. */
  handle?: string;
  displayName?: string;
  bio?: string;
  links: string[];
  avatar?: string;
  followers?: number;
  following?: number;
  posts?: number;
  verified?: boolean;
  /** A playlist's maker: the list has a title of its own (`displayName`) and no handle. */
  owner?: { name?: string; handle?: string };
}

export interface ProfileEntry {
  /** The platform's post id (YouTube video id, TikTok id, Instagram shortcode, the number of a highlight). */
  id: string;
  /** The post's canonical link (no query, except YouTube's `v`). */
  url: string;
  /** The caption as listed (undefined when the listing has none). */
  caption?: string;
  /** The title as listed (YouTube, a highlight on Instagram). */
  title?: string;
  /** Unix seconds, when listed. */
  timestamp?: number;
  /** YouTube's lists say only "3 weeks ago": `timestamp` is then the latest day that can mean, not the post's date. */
  roughDate?: true;
  /** Instagram: the person pinned it, so it is listed first whatever its age. */
  pinned?: true;
  /** The recording's length in seconds, when the listing gives one (a finite number above 0). */
  durationSec?: number;
  /** Only the place of a video that a playlist lists as deleted or private: it is no longer available. */
  gone?: true;
  /** The listing's own JSON for this post. */
  raw: Record<string, unknown>;
}

/** gallery-dl dates are UTC `YYYY-MM-DD HH:MM:SS`. */
function gdlTime(v: unknown): number | undefined {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(v) : null;
  if (!m) return undefined;
  const t = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) / 1000;
  return Number.isFinite(t) ? t : undefined;
}

/** The caption of a post's platform JSON (description, TikTok's desc, or caption). */
export function captionOf(raw: Record<string, unknown>): string | undefined {
  for (const k of ["description", "desc", "caption"]) if (typeof raw[k] === "string") return raw[k] as string;
  return undefined;
}

/**
 * FR-1036: a reel with its own sound is listed by gallery-dl as a post, under /p/, because it counts the sound as a second
 * file. One place (no `sidecar_media_id`) with a video is a reel, whatever its address says, and is asked for as one.
 */
function reelLink(d: Record<string, unknown>, url: string): string {
  return d.type === "post" && str(d.video_url) && !str(d.sidecar_media_id) ? url.replace("instagram.com/p/", "instagram.com/reel/") : url;
}

/** A post's canonical link from its id when the listing's own link is not usable. */
export function postUrl(platform: Platform, id: string, handle: string | undefined): string | undefined {
  if (platform === "youtube") return `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
  // A highlight is known by its number and opens at an address of its own; a post is known by its letters (FR-1036).
  if (platform === "instagram") return /^\d{14,}$/.test(id) ? `https://www.instagram.com/stories/highlights/${id}/` : `https://www.instagram.com/p/${encodeURIComponent(id)}/`;
  if (platform === "tiktok" && handle) return `https://www.tiktok.com/@${handle.replace(/^@+/, "")}/video/${encodeURIComponent(id)}`;
  return undefined;
}

function entryLink(platform: Platform, id: string, given: unknown, handle: string | undefined): string | undefined {
  const g = str(given);
  if (g) {
    const c = classifyUrl(g);
    if (c.platform === platform && c.postId === id) return c.canonicalUrl;
  }
  return postUrl(platform, id, handle);
}

/** How YouTube names the place of such a video (in English: yt-dlp asks in English). */
const GONE_TITLE = /^\[(Deleted|Private) video\]$/;

const linksOf = (v: unknown): string[] =>
  (Array.isArray(v) ? v : [v]).flatMap((x) => (typeof x === "string" ? [x] : isRecord(x) && typeof x.url === "string" ? [x.url] : [])).filter((x) => /^https?:\/\//i.test(x));

/**
 * The profile and its posts from the enumeration's metadata files (already parsed). Posts keep the
 * listing's order (of Instagram's list: pinned first, then newest first); a post listed twice (gallery-dl writes one file per image of a carousel) once.
 */
export interface Enumeration {
  profile: ProfileMeta;
  entries: ProfileEntry[];
  /** The listing contained other listings (a channel's tabs) instead of posts: not a list of posts. */
  nested: boolean;
  /** The platform's own count of this listing's posts, when it gives one. */
  reportedCount?: number;
  /** How many places the list gave, to compare with that count: a playlist may hold a video twice, and YouTube counts both. */
  places: number;
}

export function readEnumeration(docs: unknown[], c: ClassifiedUrl, tool: CaptureTool): Enumeration {
  let nested = false;
  let reportedCount: number | undefined;
  let places = 0;
  const platform = c.platform;
  const entries: ProfileEntry[] = [];
  const seen = new Set<string>();
  const add = (e: ProfileEntry | undefined) => {
    if (!e || seen.has(e.id)) return;
    seen.add(e.id);
    entries.push(e);
  };
  const profile: ProfileMeta = { links: [] };
  if (tool === "yt-dlp") {
    // One playlist JSON per listed tab (videos, shorts …): the profile from the first, posts from all.
    const lists = docs.filter(isRecord).filter((d) => Array.isArray(d.entries));
    const list = lists[0] ?? docs.find(isRecord);
    if (list) {
      // A playlist's channel fields are its maker's, not the list's own.
      const isPlaylist = c.kind === "playlist";
      const account =
        platform === "youtube" ? (str(list.uploader_id)?.startsWith("@") ? str(list.uploader_id) : c.handle) : platform === "tiktok" ? (str(list.uploader) ? `@${str(list.uploader)!.replace(/^@+/, "")}` : c.handle) : c.handle;
      // TikTok's list names nobody; its posts do.
      const firstPost = platform === "tiktok" && Array.isArray(list.entries) ? (list.entries as unknown[]).find(isRecord) : undefined;
      const accountName = str(list.channel) ?? str(list.uploader) ?? str(firstPost?.channel);
      const handle = isPlaylist ? undefined : account;
      const displayName = isPlaylist ? str(list.title) : accountName;
      const owner = isPlaylist && (accountName || account) ? { ...(accountName ? { name: accountName } : {}), ...(account ? { handle: account } : {}) } : undefined;
      const thumbs = Array.isArray(list.thumbnails) ? list.thumbnails.filter(isRecord) : [];
      const page = str(list.webpage_url) ? classifyUrl(str(list.webpage_url)!) : undefined;
      if (page && page.platform === platform && page.kind === c.kind && page.canonicalUrl === c.canonicalUrl) profile.url = page.canonicalUrl;
      reportedCount = num(list.playlist_count);
      Object.assign(profile, {
        ...(handle ? { handle } : {}),
        ...(displayName ? { displayName } : {}),
        ...(owner ? { owner } : {}),
        ...(typeof list.description === "string" ? { bio: list.description } : {}),
        links: linksOf(list.links),
        ...(str(thumbs.find((t) => /avatar/i.test(String(t.id ?? "")))?.url) ? { avatar: str(thumbs.find((t) => /avatar/i.test(String(t.id ?? "")))!.url) } : {}),
        ...(num(list.channel_follower_count) !== undefined ? { followers: num(list.channel_follower_count) } : {}),
        ...(num(list.playlist_count) !== undefined ? { posts: num(list.playlist_count) } : {}),
        ...(typeof list.channel_is_verified === "boolean" ? { verified: list.channel_is_verified } : {}),
      });
      for (const e of (lists.length ? lists : [list]).flatMap((l) => (Array.isArray(l.entries) ? (l.entries as unknown[]) : []))) {
        if (!isRecord(e)) continue;
        // A nested listing (a channel's tabs): not a post.
        const target = str(e.url) ? classifyUrl(str(e.url)!) : undefined;
        if (e._type === "playlist" || /tab$/i.test(String(e.ie_key ?? "")) || target?.kind === "profile" || target?.kind === "playlist") {
          nested = true;
          continue;
        }
        const id = str(e.id);
        const url = id ? entryLink(platform, id, e.url ?? e.webpage_url, handle) : undefined;
        if (!id || !url) continue;
        places++;
        const ts = num(e.timestamp);
        const dur = num(e.duration);
        add({
          id,
          url,
          ...(typeof captionOf(e) === "string" ? { caption: captionOf(e) } : {}),
          ...(str(e.title) ? { title: str(e.title) } : {}),
          ...(ts !== undefined ? { timestamp: ts, ...(platform === "youtube" ? { roughDate: true as const } : {}) } : {}),
          ...(dur !== undefined && dur > 0 ? { durationSec: dur } : {}),
          ...(isPlaylist && dur === undefined && GONE_TITLE.test(str(e.title) ?? "") ? { gone: true as const } : {}),
          raw: e,
        });
      }
    }
  } else {
    for (const d of [...docs].sort((a, b) => placeInPost(a) - placeInPost(b))) {
      if (!isRecord(d)) continue;
      const user = isRecord(d.user) ? d.user : {};
      const count = (k: string, edge: string) => num(user[k]) ?? (isRecord(user[edge]) ? num((user[edge] as Record<string, unknown>).count) : undefined);
      if (profile.handle === undefined) {
        const handle = str(user.username) ?? str(d.username) ?? c.handle;
        Object.assign(profile, {
          ...(handle ? { handle } : {}),
          ...(str(user.full_name) ?? str(d.fullname) ? { displayName: str(user.full_name) ?? str(d.fullname) } : {}),
          ...(typeof user.biography === "string" ? { bio: user.biography } : {}),
          // One link, and all of them, which may hold it as well; either may be empty.
          links: linksOf([user.external_url, ...(Array.isArray(user.bio_links) ? (user.bio_links as unknown[]) : [])]),
          ...(str(user.profile_pic_url_hd) ?? str(user.profile_pic_url) ? { avatar: str(user.profile_pic_url_hd) ?? str(user.profile_pic_url) } : {}),
          ...(count("follower_count", "edge_followed_by") !== undefined ? { followers: count("follower_count", "edge_followed_by") } : {}),
          ...(count("following_count", "edge_follow") !== undefined ? { following: count("following_count", "edge_follow") } : {}),
          ...(count("media_count", "edge_owner_to_timeline_media") !== undefined ? { posts: count("media_count", "edge_owner_to_timeline_media") } : {}),
          ...(typeof user.is_verified === "boolean" ? { verified: user.is_verified } : {}),
        });
      }
      const highlight = d.type === "highlight";
      const id = (highlight ? str(d.post_id) : undefined) ?? str(d.post_shortcode) ?? str(d.shortcode);
      const url = id ? entryLink(platform, id, d.post_url, profile.handle) : undefined;
      if (!id || !url || seen.has(id)) continue;
      // A highlight's post_date is the time the signed-in person last watched it; its own is that of its newest picture.
      const newest = highlight ? Math.max(...docs.flatMap((x) => (isRecord(x) && str(x.post_id) === id ? [gdlTime(x.date) ?? -Infinity] : []))) : undefined;
      const ts = highlight ? (Number.isFinite(newest) ? newest : undefined) : (gdlTime(d.post_date) ?? gdlTime(d.date));
      add({
        id,
        url: reelLink(d, url),
        ...(typeof captionOf(d) === "string" ? { caption: captionOf(d) } : {}),
        ...(highlight && str(d.highlight_title) ? { title: str(d.highlight_title) } : {}),
        ...(ts !== undefined ? { timestamp: ts } : {}),
        ...(Array.isArray(d.pinned) && d.pinned.length ? { pinned: true as const } : {}),
        raw: d,
      });
    }
  }
  if (tool === "gallery-dl") {
    reportedCount = profile.posts;
    places = entries.length; // one file per image: a repeat is no second place
    // The tool writes one file for each picture, whose names say nothing of the list: pinned posts first, then the newest (FR-1036).
    entries.sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || (b.timestamp ?? 0) - (a.timestamp ?? 0));
  }
  return { profile, entries, nested, places, ...(reportedCount !== undefined ? { reportedCount } : {}) };
}

/** The stored, dated profile snapshot (stripped). */
export function profileSnapshot(platform: Platform, p: ProfileMeta, capturedAt: string, localPrefixes: string[]): Record<string, unknown> {
  const stored = stripSnapshot<Record<string, unknown> & { links: string[] }>(
    {
      platform,
      capturedAt,
      ...(p.handle ? { handle: p.handle } : {}),
      ...(p.displayName ? { displayName: p.displayName } : {}),
      ...(p.owner ? { owner: p.owner } : {}),
      ...(p.bio !== undefined ? { bio: p.bio } : {}),
      links: p.links,
      ...(p.avatar ? { avatar: p.avatar } : {}),
      ...(p.followers !== undefined ? { followers: p.followers } : {}),
      ...(p.following !== undefined ? { following: p.following } : {}),
      ...(p.posts !== undefined ? { posts: p.posts } : {}),
      ...(p.verified !== undefined ? { verified: p.verified } : {}),
    },
    { localPrefixes },
  );
  return { ...stored, links: [...new Set(stored.links)] }; // each once, as they are stored
}
