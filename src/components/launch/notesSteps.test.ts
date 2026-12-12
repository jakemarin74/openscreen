// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { stepTitlesFromNotesHtml } from "./notesSteps";

describe("stepTitlesFromNotesHtml", () => {
	it("reads an editor ordered list as numbered steps", () => {
		const html =
			"<p>Say hi</p><ol><li><p>Log in to Green Mountain Power</p></li><li><p>Open usage</p></li></ol><p>Wrap up</p>";
		expect(stepTitlesFromNotesHtml(html)).toEqual(["Log in to Green Mountain Power", "Open usage"]);
	});

	it("reads pasted numbered paragraphs and skips narration", () => {
		const html =
			"<p>1. Log in</p><p>talk about the login</p><p>2) Open usage</p><p>Step 3: Download</p>";
		expect(stepTitlesFromNotesHtml(html)).toEqual(["Log in", "Open usage", "Download"]);
	});

	it("reads a bullet list when nothing is numbered", () => {
		const html = "<h2>Demo</h2><ul><li><p>Log in</p></li><li><p>Open usage</p></li></ul>";
		expect(stepTitlesFromNotesHtml(html)).toEqual(["Log in", "Open usage"]);
	});

	it("treats plain lines as steps", () => {
		expect(stepTitlesFromNotesHtml("<p>Log in</p><p></p><p>Open usage</p>")).toEqual([
			"Log in",
			"Open usage",
		]);
	});

	it("returns nothing for empty notes", () => {
		expect(stepTitlesFromNotesHtml("")).toEqual([]);
	});
});
