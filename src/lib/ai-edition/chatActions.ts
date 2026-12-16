// What the chat's agent asks the editor to do once its edits are in: things only the editor can,
// because they need its canvas, its brand kit or the user's own choice of a folder.

export type ChatEditorAction =
	| {
			type: "addTitleCard";
			kind: "title" | "end";
			primary: string;
			secondary: string;
			durationSec: number;
	  }
	| {
			/** Open the Export window with these choices made; the user presses Export. */
			type: "openExport";
			format: "mp4" | "gif";
			/** Empty: the whole project. */
			sceneIds: string[];
			combine: boolean;
	  };

/** What the user is looking at when they send a message, so "here" means something. */
export interface ChatView {
	playheadSec?: number;
}
