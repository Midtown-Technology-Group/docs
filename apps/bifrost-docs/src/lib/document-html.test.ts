import { describe, expect, it } from "vitest";
import { normalizeDocumentHtml } from "./document-html";

function run(html: string, title = "") {
  const template = document.createElement("template");
  template.innerHTML = html;
  const headings = normalizeDocumentHtml(template.content, title);
  return { html: template.innerHTML, headings };
}

describe("imported document cleanup", () => {
  it("removes legacy font tags and inline typography but keeps structure and alignment", () => {
    const { html } = run('<p style="margin-bottom: 0in; text-align: center; color: #000000"><font size="6" style="font-size: 28pt"><b>Title</b></font></p>');
    expect(html).toBe('<p style="text-align: center"><b>Title</b></p>');
  });

  it("keeps leading images; a bare image is content, not a blank block", () => {
    const { html } = run('\n<img data-bifrost-attachment="a1" alt="Network_Rack.jpg">\n<img data-bifrost-attachment="b2" alt="Switch.jpg">\n', "Network photos");
    expect(html.match(/<img/g)).toHaveLength(2);
  });

  it("drops a leading block that repeats the document title", () => {
    const { html } = run("<p><br></p><p><font size=6>Configuring a SonicWall for 8×8</font></p><p>Body</p>", "Configuring a SonicWall for 8x8");
    expect(html).toBe("<p>Body</p>");
  });

  it("keeps a different opening heading", () => {
    expect(run("<h1>Overview</h1><p>Body</p>", "Runbook").html).toContain("Overview");
  });

  it("links bare URLs outside existing links and code", () => {
    const { html } = run('<p>See https://support.example.com/a-b. Or <a href="https://x.test">x</a> and <code>https://no.link</code></p>');
    expect(html).toContain('<a href="https://support.example.com/a-b" target="_blank" rel="noopener noreferrer">https://support.example.com/a-b</a>.');
    expect(html).toContain("<code>https://no.link</code>");
    expect((html.match(/<a /g) ?? []).length).toBe(2);
  });

  it("collapses runs of empty paragraphs", () => {
    expect(run("<p>One</p><p>&nbsp;</p><p><br></p><p></p><p>Two</p>").html).toBe("<p>One</p><p>&nbsp;</p><p>Two</p>");
  });

  it("assigns unique heading ids for the outline", () => {
    const { headings, html } = run("<h2>Setup</h2><h3>Setup</h3><h2>Verify</h2>");
    expect(headings.map(h => h.id)).toEqual(["section-setup", "section-setup-2", "section-verify"]);
    expect(headings.map(h => h.level)).toEqual([2, 3, 2]);
    expect(html).toContain('id="section-setup-2"');
  });

  it("includes h4 sections in the reader outline", () => {
    const { headings, html } = run("<h4>Advanced setup</h4>");
    expect(headings).toEqual([{ id: "section-advanced-setup", level: 4, text: "Advanced setup" }]);
    expect(html).toContain('id="section-advanced-setup"');
  });

  it("keeps meaningful table cell highlights but drops white backgrounds", () => {
    const { html } = run('<table><tr><td style="background-color: #ffff00">a</td><td style="background: #ffffff">b</td></tr></table>');
    expect(html).toContain('style="background-color: #ffff00"');
    expect(html).not.toContain("#ffffff");
  });

  it("keeps intentional editor colors, highlights, callouts, and task completion state", () => {
    const { html } = run('<p><span data-text-color="#2563eb" style="color: #2563eb">Blue text</span> <mark style="background-color: #fef08a">highlight</mark></p><aside data-callout="note">Read this</aside><ul data-type="taskList"><li data-type="taskItem" data-checked="true">Done</li></ul>');
    expect(html).toContain('<span data-text-color="#2563eb" style="color: #2563eb">Blue text</span>');
    expect(html).toContain('<mark style="background-color: #fef08a">highlight</mark>');
    expect(html).toContain('<aside data-callout="note">Read this</aside>');
    expect(html).toContain('data-checked="true"');
  });

  it("keeps authored heading anchors and linked title blocks", () => {
    const { headings } = run('<h2 id="install">Install</h2>');
    expect(headings[0].id).toBe("install");
    expect(run('<p><a href="https://x.test">Runbook</a></p><p>Body</p>', "Runbook").html).toContain("https://x.test");
  });
});
