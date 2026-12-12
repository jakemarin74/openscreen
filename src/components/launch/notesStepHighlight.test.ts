// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, describe, expect, it } from "vitest";
import { ACTIVE_STEP_CLASS, NotesStepHighlight, setActiveNoteStep } from "./notesStepHighlight";

let editor: Editor | null = null;

afterEach(() => {
	editor?.destroy();
	editor = null;
});

function highlighted(): string[] {
	return Array.from(
		editor?.view.dom.querySelectorAll(`.${ACTIVE_STEP_CLASS}`) ?? [],
		(node) => node.textContent ?? "",
	);
}

describe("NotesStepHighlight", () => {
	it("highlights the current step and nothing outside a take", () => {
		editor = new Editor({
			extensions: [StarterKit, NotesStepHighlight],
			content: "<p>Say hi</p><p>1. Log in</p><p>narration</p><p>2. Open usage</p>",
		});
		expect(highlighted()).toEqual([]);

		editor.view.dispatch(setActiveNoteStep(editor.state, 1));
		expect(highlighted()).toEqual(["2. Open usage"]);

		editor.view.dispatch(setActiveNoteStep(editor.state, null));
		expect(highlighted()).toEqual([]);
	});

	it("does not touch the note's content or undo history", () => {
		editor = new Editor({
			extensions: [StarterKit, NotesStepHighlight],
			content: "<ol><li><p>Log in</p></li></ol><p>Wrap up</p>",
		});
		const before = editor.getHTML();
		editor.view.dispatch(setActiveNoteStep(editor.state, 0));
		expect(highlighted()).toEqual(["Log in"]);
		expect(editor.getHTML()).toBe(before);
		expect(editor.can().undo()).toBe(false);
	});
});
