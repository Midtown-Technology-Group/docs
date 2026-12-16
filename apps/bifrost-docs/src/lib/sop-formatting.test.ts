import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { expect, it } from "vitest";
import { sopFormatting } from "./sop-formatting";

it("keeps Word emphasis and checklist state through editing and reopening", () => {
  const editor = new Editor({
    extensions: [StarterKit, ...sopFormatting],
    content: '<aside data-callout="note"><h4>Before starting</h4><p><span style="background-color: yellow; color: red">Replace me</span></p></aside><p>Verify permissions</p>',
  });
  try {
    editor.commands.focus("end");
    editor.commands.toggleTaskList();
    editor.commands.updateAttributes("taskItem", { checked: true });
    const html = editor.getHTML();
    editor.commands.setContent(html);
    const saved = editor.getHTML();
    expect(saved).toContain('<aside data-callout="note"><h4>Before starting</h4>');
    expect(saved).toContain('data-text-color="red"');
    expect(saved).toContain('<mark');
    expect(saved).toContain('data-checked="true"');
    expect(saved).toContain("Verify permissions");
  } finally { editor.destroy(); }
});

it("imports checked and unchecked HTML tasks without converting ordinary bullets", () => {
  const editor = new Editor({
    extensions: [StarterKit, ...sopFormatting],
    content: '<ul><li><input type="checkbox" checked>Done</li><li><input type="checkbox">Next</li></ul><ul><li>Plain</li></ul>',
  });
  try {
    expect(editor.getJSON().content?.map(node => node.type)).toEqual(["taskList", "bulletList"]);
    expect(editor.getJSON().content?.[0].content?.map(node => "attrs" in node && node.attrs?.checked)).toEqual([true, false]);
  } finally { editor.destroy(); }
});
