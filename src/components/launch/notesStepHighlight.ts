import { Extension } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { findNoteSteps } from "./notesSteps";

export const ACTIVE_STEP_CLASS = "notes-active-step";

const activeStepKey = new PluginKey<number | null>("notesActiveStep");

/** The 0-based step the take is on, or null outside a take. */
export function getActiveNoteStep(state: EditorState): number | null {
	return activeStepKey.getState(state) ?? null;
}

export function setActiveNoteStep(state: EditorState, index: number | null) {
	return state.tr.setMeta(activeStepKey, index).setMeta("addToHistory", false);
}

/** Highlights the current step of the take with a decoration, so the note's content is untouched. */
export const NotesStepHighlight = Extension.create({
	name: "notesStepHighlight",
	addProseMirrorPlugins() {
		return [
			new Plugin<number | null>({
				key: activeStepKey,
				state: {
					init: () => null,
					apply: (tr, value) => {
						const meta = tr.getMeta(activeStepKey) as number | null | undefined;
						return meta === undefined ? value : meta;
					},
				},
				props: {
					decorations(state) {
						const index = getActiveNoteStep(state);
						if (index === null) return null;
						const step = findNoteSteps(state.doc)[index];
						if (!step) return null;
						return DecorationSet.create(state.doc, [
							Decoration.node(step.pos, step.pos + step.size, { class: ACTIVE_STEP_CLASS }),
						]);
					},
				},
			}),
		];
	},
});
