import { describe, expect, it } from "vitest";
import { resolveVideoEmbed, renderVideoEmbeds } from "./video-embed";

describe("resolveVideoEmbed", () => {
  it("normalizes supported YouTube URLs to a privacy-enhanced player", () => {
    expect(resolveVideoEmbed("https://youtu.be/dQw4w9WgXcQ?t=43")).toMatchObject({
      provider: "YouTube",
      embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    });
    expect(resolveVideoEmbed("https://www.youtube.com/shorts/dQw4w9WgXcQ")).toMatchObject({
      provider: "YouTube",
      embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ",
    });
  });

  it("only accepts canonical Microsoft Stream and SharePoint embed URLs", () => {
    expect(resolveVideoEmbed("https://web.microsoftstream.com/video/31be28ea-78c2-4b62-9290-187aefcf032d")).toMatchObject({
      provider: "Microsoft Stream",
      embedUrl: "https://web.microsoftstream.com/embed/video/31be28ea-78c2-4b62-9290-187aefcf032d?autoplay=false&showinfo=true",
    });
    expect(resolveVideoEmbed("https://contoso.sharepoint.com/sites/operations/_layouts/15/embed.aspx?UniqueId=ea16ed44-447b-4f78-96a4-c7b2ee3d1a72&embed=%7B%7D")).toMatchObject({
      provider: "Microsoft Stream",
    });
    expect(resolveVideoEmbed("https://contoso.sharepoint.com/sites/operations/_layouts/15/stream.aspx?id=%2Fsites%2Foperations%2Fvideo.mp4")).toBeNull();
  });

  it("rejects lookalike hosts, insecure URLs, and malformed identifiers", () => {
    expect(resolveVideoEmbed("https://www.youtube.com.evil.test/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(resolveVideoEmbed("http://youtu.be/dQw4w9WgXcQ")).toBeNull();
    expect(resolveVideoEmbed("https://www.youtube.com/watch?v=not-a-video-id")).toBeNull();
    expect(resolveVideoEmbed("https://evil.test/_layouts/15/embed.aspx?UniqueId=ea16ed44-447b-4f78-96a4-c7b2ee3d1a72")).toBeNull();
  });
});

describe("renderVideoEmbeds", () => {
  it("replaces supported links with a constrained player and preserves a fallback link", () => {
    const template = document.createElement("template");
    template.innerHTML = '<p><a data-video-embed="" href="https://youtu.be/dQw4w9WgXcQ">Watch onboarding</a></p>';

    renderVideoEmbeds(template.content);

    const figure = template.content.querySelector("figure[data-video-embed]");
    const frame = figure?.querySelector("iframe");
    expect(figure?.getAttribute("data-video-provider")).toBe("youtube");
    expect(frame?.getAttribute("src")).toBe("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
    expect(frame?.getAttribute("loading")).toBe("lazy");
    expect(frame?.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin allow-forms allow-presentation allow-popups");
    expect(frame?.getAttribute("referrerpolicy")).toBe("strict-origin-when-cross-origin");
    expect(frame?.hasAttribute("allowfullscreen")).toBe(true);
    expect(figure?.textContent).toContain("Watch onboarding");
    expect(figure?.querySelector("a")?.getAttribute("href")).toBe("https://youtu.be/dQw4w9WgXcQ");
  });

  it("leaves unmarked and unsupported links alone", () => {
    const template = document.createElement("template");
    template.innerHTML = '<p><a href="https://youtu.be/dQw4w9WgXcQ">Ordinary video link</a><a data-video-embed="" href="https://evil.test/video">Watch</a></p>';

    renderVideoEmbeds(template.content);

    expect(template.content.querySelector("figure")).toBeNull();
    expect(template.content.querySelectorAll("a")).toHaveLength(2);
    expect(template.content.querySelector("a")?.getAttribute("href")).toBe("https://youtu.be/dQw4w9WgXcQ");
  });
});
