import { Mark, mergeAttributes, type Editor } from "@tiptap/core";

export type VideoEmbed = {
  provider: "YouTube" | "Microsoft Stream";
  providerId: "youtube" | "microsoft-stream";
  href: string;
  embedUrl: string;
};

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function hasHost(url: URL, ...hosts: string[]) {
  return hosts.includes(url.hostname.toLowerCase());
}

function isSharePointHost(url: URL) {
  const hostname = url.hostname.toLowerCase();
  return hostname.endsWith(".sharepoint.com") && hostname !== "sharepoint.com";
}

function firstQueryValue(url: URL, key: string) {
  return [...url.searchParams].find(([name]) => name.toLowerCase() === key.toLowerCase())?.[1] ?? null;
}

function cleanUuid(value: string) {
  return value.replace(/^\{/, "").replace(/\}$/, "");
}

function youtubeId(url: URL) {
  if (hasHost(url, "youtu.be", "www.youtu.be")) return url.pathname.split("/").filter(Boolean)[0] ?? "";
  if (!hasHost(url, "youtube.com", "www.youtube.com", "m.youtube.com", "www.youtube-nocookie.com")) return "";
  if (url.pathname === "/watch") return url.searchParams.get("v") ?? "";
  const [kind, id] = url.pathname.split("/").filter(Boolean);
  return kind === "embed" || kind === "shorts" ? id ?? "" : "";
}

/**
 * Returns a player descriptor only for supported HTTPS video URLs.
 * The original `href` is deliberately retained for the saved document and the
 * reader's fallback link; only the iframe source is generated here.
 */
export function resolveVideoEmbed(href: string): VideoEmbed | null {
  const savedHref = href.trim();
  if (!savedHref) return null;
  let url: URL;
  try { url = new URL(savedHref); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;

  const youtube = youtubeId(url);
  if (YOUTUBE_ID.test(youtube)) return {
    provider: "YouTube",
    providerId: "youtube",
    href: savedHref,
    embedUrl: `https://www.youtube-nocookie.com/embed/${youtube}`,
  };

  if (hasHost(url, "web.microsoftstream.com")) {
    const parts = url.pathname.split("/").filter(Boolean);
    const id = (parts[0] === "video" || (parts[0] === "embed" && parts[1] === "video")) ? parts.at(-1) ?? "" : "";
    if (UUID.test(id)) return {
      provider: "Microsoft Stream",
      providerId: "microsoft-stream",
      href: savedHref,
      embedUrl: `https://web.microsoftstream.com/embed/video/${id}?autoplay=false&showinfo=true`,
    };
  }

  if (isSharePointHost(url) && /(?:^|\/)\_layouts\/15\/embed\.aspx$/i.test(url.pathname)) {
    const uniqueId = firstQueryValue(url, "UniqueId");
    if (uniqueId && UUID.test(cleanUuid(uniqueId))) return {
      provider: "Microsoft Stream",
      providerId: "microsoft-stream",
      href: savedHref,
      embedUrl: url.href,
    };
  }
  return null;
}

function videoLabel(embed: VideoEmbed) {
  return `Watch ${embed.provider} video`;
}

function insertVideoEmbedWithChain(editor: Editor, chain: Editor["chain"], href: string) {
  const embed = resolveVideoEmbed(href);
  if (!embed) return false;
  if (!editor.state.selection.empty) return chain().focus().setMark("videoEmbed", { href: embed.href }).run();
  return chain().focus().insertContent({
    type: "text",
    text: videoLabel(embed),
    marks: [{ type: "videoEmbed", attrs: { href: embed.href } }],
  }).run();
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    videoEmbed: {
      insertVideoEmbed: (href: string) => ReturnType;
    };
  }
}

/**
 * Opt-in mark and command for RichEditor. It serializes to an ordinary anchor
 * with a data marker; player markup is only made transiently by the reader.
 */
export const VideoEmbed = Mark.create({
  name: "videoEmbed",
  priority: 1_000,
  excludes: "link",
  inclusive: false,
  addAttributes() {
    return {
      href: {
        default: null,
        parseHTML: (element) => {
          const href = element.getAttribute("href") ?? "";
          return resolveVideoEmbed(href) ? href : null;
        },
      },
    };
  },
  parseHTML() {
    return [{
      tag: "a[data-video-embed][href]",
      getAttrs: (element) => resolveVideoEmbed((element as HTMLElement).getAttribute("href") ?? "") ? {} : false,
    }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["a", mergeAttributes({ "data-video-embed": "" }, HTMLAttributes), 0];
  },
  addCommands() {
    return {
      insertVideoEmbed: (href: string) => ({ editor, chain }) => insertVideoEmbedWithChain(editor, chain, href),
    };
  },
});

/** Replace only recognized, sanitized anchors with controlled player markup. */
export function renderVideoEmbeds(root: ParentNode) {
  const doc = root.ownerDocument ?? document;
  const links = Array.from(root.querySelectorAll<HTMLAnchorElement>("a[data-video-embed][href]"));
  for (const link of links) {
    if (link.closest("figure[data-video-embed]")) continue;
    const embed = resolveVideoEmbed(link.getAttribute("href") ?? "");
    if (!embed) continue;

    const figure = doc.createElement("figure");
    figure.setAttribute("data-video-embed", "");
    figure.setAttribute("data-video-provider", embed.providerId);
    const frame = doc.createElement("iframe");
    frame.src = embed.embedUrl;
    frame.title = `Embedded ${embed.provider} video`;
    frame.width = "560";
    frame.height = "315";
    frame.setAttribute("loading", "lazy");
    frame.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-presentation allow-popups");
    frame.setAttribute("allow", "encrypted-media; picture-in-picture; fullscreen");
    frame.setAttribute("allowfullscreen", "");
    const caption = doc.createElement("figcaption");
    const fallback = doc.createElement("a");
    fallback.href = embed.href;
    fallback.target = "_blank";
    fallback.rel = "noopener noreferrer";
    fallback.textContent = (link.textContent ?? "").trim() || videoLabel(embed);
    caption.append(fallback);
    figure.append(frame, caption);
    link.replaceWith(figure);
  }
}
