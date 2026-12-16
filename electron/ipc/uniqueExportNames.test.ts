import { expect, it } from "vitest";
import { uniqueExportNames } from "./uniqueExportNames";

it("numbers a name already in the folder or earlier in the batch, whatever its case", () => {
	expect(
		uniqueExportNames(["Intro.mp4", "intro.mp4", "v1.2 demo.mp4", "End.mp4"], ["INTRO.mp4"]),
	).toEqual(["Intro (2).mp4", "intro (3).mp4", "v1.2 demo.mp4", "End.mp4"]);
});
