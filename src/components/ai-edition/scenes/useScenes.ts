// Name, divide and join the project's scenes (`lib/ai-edition/document/scenes.ts`). Every change
// is one `history: true` write, so Ctrl+Z takes it back.

import { useCallback, useMemo } from "react";
import {
	joinSceneToPrevious,
	listScenes,
	renameScene,
	startSceneAt,
} from "@/lib/ai-edition/document/scenes";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";

// A save is asynchronous and the store changes when it lands. Leaving one name field for the next
// can start a second edit before that, which would be built on a document without the first.
let chain: Promise<unknown> = Promise.resolve();

function editScenes(edit: (document: AxcutDocument) => AxcutDocument | null): Promise<boolean> {
	const projectId = useProjectStore.getState().document?.project.id;
	const run = chain.then(async () => {
		const { document, saveDocument } = useProjectStore.getState();
		if (!document || document.project.id !== projectId) return false;
		const next = edit(document);
		if (!next || next === document) return false;
		return Boolean(await saveDocument(next, { history: true }));
	});
	chain = run.catch(() => undefined);
	return run;
}

export function useScenes() {
	const document = useProjectStore((s) => s.document);
	const scenes = useMemo(() => (document ? listScenes(document) : []), [document]);
	const rename = useCallback(
		(sceneId: string, name: string) => editScenes((doc) => renameScene(doc, sceneId, name)),
		[],
	);
	/** False when there is nothing to divide at that moment. */
	const startAt = useCallback((atSec: number) => editScenes((doc) => startSceneAt(doc, atSec)), []);
	const joinToPrevious = useCallback(
		(sceneId: string) => editScenes((doc) => joinSceneToPrevious(doc, sceneId)),
		[],
	);
	return { scenes, rename, startAt, joinToPrevious };
}
