import { generateJSON, getSchema } from "@tiptap/core";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { type ParsedStepLine, parseStepLines } from "@/lib/recordingSteps";

/** One line of the notes as the step parser reads it, and where it sits in the document. */
export interface NoteLine {
	text: string;
	/** Start of the line's text block in the document, for highlighting it. */
	pos: number;
	/** Size of that block. */
	size: number;
}

/**
 * Every text block of the notes, in order. A list item gets its list's marker back ("1. " in an
 * ordered list, "- " in a bullet list), since the editor keeps it out of the text and the parser
 * needs it to tell steps from narration.
 */
export function collectNoteLines(doc: ProseMirrorNode): NoteLine[] {
	const lines: NoteLine[] = [];
	doc.descendants((node, pos) => {
		if (!node.isTextblock) return true;
		let marker = "";
		const $pos = doc.resolve(pos);
		const depth = $pos.depth;
		if (depth >= 2) {
			const listItem = $pos.node(depth);
			const list = $pos.node(depth - 1);
			const isFirstChild = $pos.index(depth) === 0;
			if (listItem.type.name === "listItem" && isFirstChild) {
				if (list.type.name === "orderedList") {
					const start = typeof list.attrs.start === "number" ? list.attrs.start : 1;
					marker = `${start + $pos.index(depth - 1)}. `;
				} else if (list.type.name === "bulletList") {
					marker = "- ";
				}
			}
		}
		lines.push({ text: `${marker}${node.textContent}`, pos, size: node.nodeSize });
		return false;
	});
	return lines;
}

export interface NoteStep extends ParsedStepLine {
	pos: number;
	size: number;
}

export function findNoteSteps(doc: ProseMirrorNode): NoteStep[] {
	const lines = collectNoteLines(doc);
	return parseStepLines(lines.map((line) => line.text)).map((step) => ({
		...step,
		pos: lines[step.lineIndex].pos,
		size: lines[step.lineIndex].size,
	}));
}

const notesExtensions = [StarterKit];

/**
 * The step titles in the notes as the Notes window stores them (Tiptap HTML). Needs a DOM, which
 * every renderer window has. Empty when the notes cannot be read.
 */
export function stepTitlesFromNotesHtml(html: string): string[] {
	if (!html.trim()) return [];
	try {
		const schema = getSchema(notesExtensions);
		const doc = ProseMirrorNode.fromJSON(schema, generateJSON(html, notesExtensions));
		return findNoteSteps(doc).map((step) => step.title);
	} catch {
		return [];
	}
}
