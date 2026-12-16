// The in-app chat's own tools, beside the document tools it shares with the MCP server
// (`TOOL_ARG_SCHEMAS`): looking at the video, working in scenes, cuts that close up, title cards,
// media import, and what it hands to the editor (the Export window). Only the running app has what
// they need, so they are built when it passes a `ChatStudio` and absent in tests and the workbench.
//
// Times are ruler seconds everywhere, as in the editor.

import { z } from "zod";
import type { ChatEditorAction } from "../../../src/lib/ai-edition/chatActions";
import {
	findBrandCards,
	MAX_CARD_SEC,
	updateBrandCard,
} from "../../../src/lib/ai-edition/document/brandCards";
import { closeTrims, rippleDeleteRawSpans } from "../../../src/lib/ai-edition/document/rippleCut";
import {
	joinSceneToPrevious,
	listScenes,
	moveClipRun,
	renameScene,
	startSceneAt,
} from "../../../src/lib/ai-edition/document/scenes";
import { removeClip } from "../../../src/lib/ai-edition/document/timeline";
import type { AxcutDocument } from "../../../src/lib/ai-edition/schema";
import { composeContactSheet, type FrameImages, tileWidthFor } from "../../mcp/contact-sheet";
import { type RenderFrames, renderProjectShots } from "../../mcp/project-frames";
import {
	IMPORT_MEDIA_TOOL,
	type ImportMediaDeps,
	PROJECT_TOOLS,
	prepareImportMedia,
	REMOVE_MEDIA_TOOL,
	removeMedia,
	SET_PROJECT_INFO_TOOL,
	setProjectInfo,
} from "../../mcp/project-tools";
import type { AgentToolExecution } from "../agent-tools";

/** What the running app lends the chat. */
export interface ChatStudio {
	renderFrames: RenderFrames;
	images: FrameImages;
	media: ImportMediaDeps;
}

type ContentBlock =
	| { type: "text"; text: string }
	| { type: "image"; source: { type: "base64"; media_type: "image/jpeg"; data: string } };

export interface StudioExecution extends AgentToolExecution {
	/** What the model reads instead of `resultJson`, when the answer has pictures. */
	content?: ContentBlock[];
}

export interface StudioTool {
	name: string;
	description: string;
	schema: z.ZodObject;
	mutating: boolean;
	run(document: AxcutDocument, args: unknown): Promise<StudioExecution>;
}

const FRAME_WIDTH = 1280;
const FULL_WIDTH = 16_384;
const MAX_FRAMES = 8;
const MAX_SHEET_FRAMES = 36;
/** Every picture is sent again with each later step of the turn: a bound on what one can cost. */
export const MAX_PICTURES_PER_TURN = 60;

const round = (value: number) => Number(value.toFixed(2));
const failure = (error: string): StudioExecution => ({
	ok: false,
	resultJson: JSON.stringify({ error }),
});
const seconds = z.number().nonnegative();

function outline(document: AxcutDocument) {
	const clipById = new Map(document.timeline.clips.map((clip) => [clip.id, clip]));
	return {
		projectTitle: document.project.title,
		totalSec: round(document.timeline.clips.at(-1)?.timelineEndSec ?? 0),
		scenes: listScenes(document).map((scene) => ({
			sceneId: scene.id,
			position: scene.number,
			name: scene.name ?? `Scene ${scene.number}`,
			durationSec: round(scene.durationSec),
			parts: scene.clipIds.flatMap((id) => {
				const clip = clipById.get(id);
				return clip
					? [
							{
								clipId: id,
								startSec: round(clip.timelineStartSec),
								endSec: round(clip.timelineEndSec),
							},
						]
					: [];
			}),
		})),
		titleCards: findBrandCards(document).map(({ kind, primary, secondary, durationSec }) => ({
			kind,
			primary,
			secondary,
			durationSec,
		})),
	};
}

/** An edit's answer: the scenes as they are now, so the next call does not work from old times. */
function edited(next: AxcutDocument, summary: string, extra: object = {}): StudioExecution {
	return {
		ok: true,
		document: next,
		summary,
		resultJson: JSON.stringify({ ok: true, ...extra, now: outline(next) }),
	};
}

const regionSchema = z
	.object({
		x: z.number().min(0).max(1),
		y: z.number().min(0).max(1),
		width: z.number().gt(0).max(1),
		height: z.number().gt(0).max(1),
	})
	.describe(
		"Only this part of the picture, in fractions from its top-left corner, at the video's own resolution: the way to read small text or place something exactly.",
	);

const momentArgs = (max: number, fallback: number) => ({
	atSec: z.array(seconds).min(1).max(max).optional().describe("The moments to look at."),
	count: z
		.number()
		.int()
		.min(1)
		.max(max)
		.optional()
		.describe(`Instead of atSec: how many frames, spread evenly. Default ${fallback}.`),
	startSec: seconds.optional().describe("With count: where the spread starts."),
	endSec: seconds.optional().describe("With count: where it ends."),
	region: regionSchema.optional(),
});

const getFramesArgs = z.object({
	...momentArgs(MAX_FRAMES, 4),
	beforeMyEdits: z
		.boolean()
		.optional()
		.describe("Show the project as it was when this turn started, to compare."),
});
const getContactSheetArgs = z.object(momentArgs(MAX_SHEET_FRAMES, 12));
const cutSectionsArgs = z.object({
	sections: z
		.array(z.object({ startSec: seconds, endSec: seconds }))
		.min(1)
		.max(500)
		.describe("Every stretch to remove, all in seconds of the ruler as it is BEFORE this call."),
});
const sceneIdArg = { sceneId: z.string().describe("From getScenes.") };
const renameSceneArgs = z.object({ ...sceneIdArg, name: z.string().max(80) });
const splitSceneArgs = z.object({
	atSec: seconds,
	name: z.string().max(80).optional().describe("A name for the new scene."),
});
const sceneArgs = z.object(sceneIdArg);
const moveSceneArgs = z.object({
	...sceneIdArg,
	position: z.number().int().min(1).describe("Where it should end up: 1 is first."),
});
const titleCardArgs = z.object({
	kind: z.enum(["title", "end"]),
	primary: z.string().max(200).optional().describe("The main line."),
	secondary: z.string().max(300).optional().describe("The smaller line under it."),
	durationSec: z.number().min(1).max(MAX_CARD_SEC).optional(),
	remove: z.boolean().optional().describe("Take the card away instead."),
});
const openExportArgs = z.object({
	sceneIds: z
		.array(z.string())
		.optional()
		.describe("The scenes to export. Omit for the whole project."),
	combine: z
		.boolean()
		.optional()
		.describe("With several scenes: one video of them all. Default: a file for each."),
	format: z.enum(["mp4", "gif"]).optional().describe("Default mp4."),
});

/** Added to the system prompt when these tools are there. */
export function studioPrompt(canSee: boolean): string {
	return [
		"",
		"",
		"Working in this app's editor:",
		canSee
			? "- You can SEE the video. getFrames shows chosen moments as the viewer will see them, with every edit you made so far; getContactSheet shows many small ones at once. Look whenever the request is about something on screen (a button, a page, an empty stretch, a private detail, where to point an arrow), and do not guess from the transcript what a look would settle. To find something: a contact sheet over the stretch first, then getFrames on the moments that matter, with region to read small text. After placing a zoom, an arrow, a text or a blur, look at it once and correct it if it is off. Positions on the frame are fractions you can read from the picture. Pictures cost the user money: look where it matters, not everywhere."
			: "- You cannot see the video with this AI provider, only its transcript, pointer track and timeline. Say so when a request depends on what is on screen.",
		"- The user works in SCENES, shown by name on the timeline. getScenes lists them with their times. When they name a scene, read it first and work inside its parts. splitScene, joinScene, renameScene, moveScene and removeScene act on whole scenes; a scene can be made of several clips.",
		"- To remove a stretch, use cutSections: the video after it closes up, as with the editor's scissors. Put every stretch of one request in ONE call, since each call shifts the times after it. The transcript's times are the asset's own: convert them to ruler seconds through the clips. removeWords is still the best way to cut exact spoken words, and addTrims for long lists of silences in source seconds; whatever they cut is closed up when your turn ends, so do not call cutSections for the same stretch again.",
		"- A message may start with where the user's playhead is. That is what 'here', 'now' or 'this' means.",
		"- A title or end card is setTitleCard, in the user's brand colors. A new one is added when your turn ends, so you will not see it in frames.",
		"- importMedia adds a file the user gives the path of. Never guess a path.",
		"- Exporting: openExport opens the Export window with the choices made, and the user presses the button. It is not exported until they do.",
		"- For a request with a reasonable reading, do it and say what you did in a sentence or two, naming times. Everything in a turn is undone by one Cmd+Z. Ask first only when a wrong guess would throw away work.",
	].join("\n");
}

export function createStudioTools(
	studio: ChatStudio,
	options: {
		canSee: boolean;
		/** The project as the turn found it. */
		startDocument: AxcutDocument;
		action(action: ChatEditorAction): void;
	},
): StudioTool[] {
	let pictures = 0;

	const look = async (
		document: AxcutDocument,
		query: { atSec?: number[]; count?: number; startSec?: number; endSec?: number },
		fallback: number,
		width: number,
	) => {
		if (query.atSec && (query.startSec !== undefined || query.endSec !== undefined)) {
			return "Pass atSec, or startSec and endSec with count, not both.";
		}
		if (
			query.startSec !== undefined &&
			query.endSec !== undefined &&
			query.endSec <= query.startSec
		) {
			return "endSec must be after startSec.";
		}
		const shots = await renderProjectShots(
			studio.renderFrames,
			document,
			query,
			query.count ?? fallback,
			width,
		);
		return shots ?? "This computer cannot render the project's frames.";
	};

	const image = (jpeg: Buffer): ContentBlock => {
		pictures++;
		return {
			type: "image",
			source: { type: "base64", media_type: "image/jpeg", data: jpeg.toString("base64") },
		};
	};
	const overBudget = (wanted: number) =>
		pictures + wanted > MAX_PICTURES_PER_TURN
			? `No more pictures this turn: ${pictures} were shown and the limit is ${MAX_PICTURES_PER_TURN}. Finish with what you saw, or ask the user to go on.`
			: null;

	const eyes: StudioTool[] = [
		{
			name: "getFrames",
			description: `Look at the video: up to ${MAX_FRAMES} moments as pictures, exactly as an export would show them now, with the background, zooms, cursor, annotations and your edits so far.`,
			schema: getFramesArgs,
			mutating: false,
			async run(document, raw) {
				const args = getFramesArgs.parse(raw);
				const problem = overBudget(args.atSec?.length ?? args.count ?? 4);
				if (problem) return failure(problem);
				const shots = await look(
					args.beforeMyEdits ? options.startDocument : document,
					args,
					4,
					args.region ? FULL_WIDTH : FRAME_WIDTH,
				);
				if (typeof shots === "string") return failure(shots);
				const { region } = args;
				const content = shots.flatMap((shot): ContentBlock[] => [
					{
						type: "text",
						text: shot.jpeg ? shot.caption : `${shot.caption}: no frame, the video ends before it.`,
					},
					...(shot.jpeg
						? [image(region ? studio.images.crop(shot.jpeg, region, FRAME_WIDTH) : shot.jpeg)]
						: []),
				]);
				return { ok: true, content, resultJson: "", summary: `looked at ${shots.length} frames` };
			},
		},
		{
			name: "getContactSheet",
			description: `Look at up to ${MAX_SHEET_FRAMES} moments as ONE picture, a grid of small frames with the time on each, read left to right then down. The cheap way to find where something happens or check the rhythm. Too small to read text: use getFrames for that.`,
			schema: getContactSheetArgs,
			mutating: false,
			async run(document, raw) {
				const args = getContactSheetArgs.parse(raw);
				const problem = overBudget(1);
				if (problem) return failure(problem);
				const wanted = args.atSec?.length ?? args.count ?? 12;
				const columns = wanted > 24 ? 6 : wanted > 12 ? 5 : 4;
				const tileWidth = tileWidthFor(columns);
				const { region } = args;
				const shots = await look(document, args, 12, region ? FULL_WIDTH : tileWidth);
				if (typeof shots === "string") return failure(shots);
				const tiles = shots.map((shot) => ({
					label: `${shot.sec.toFixed(2)}s`,
					bitmap: shot.jpeg
						? studio.images.decode(
								region ? studio.images.crop(shot.jpeg, region, tileWidth) : shot.jpeg,
								tileWidth,
							)
						: null,
				}));
				const height = Math.max(0, ...tiles.map((tile) => tile.bitmap?.height ?? 0));
				if (height === 0) return failure("No frame to show: the video ends before these times.");
				const sheet = composeContactSheet(tiles, columns, tileWidth, height);
				return {
					ok: true,
					resultJson: "",
					summary: `looked over ${tiles.length} moments`,
					content: [
						{
							type: "text",
							text: `In reading order, ${columns} across: ${tiles.map((tile) => tile.label).join(", ")}.`,
						},
						image(studio.images.encode(sheet)),
					],
				};
			},
		},
	];

	const sceneOf = (document: AxcutDocument, sceneId: string) =>
		listScenes(document).find((scene) => scene.id === sceneId);
	const unknownScene = (document: AxcutDocument, sceneId: string) =>
		failure(
			`No scene has the id "${sceneId}". The scenes are: ${listScenes(document)
				.map((scene) => `${scene.id} (${scene.name ?? `Scene ${scene.number}`})`)
				.join(", ")}.`,
		);
	const label = (document: AxcutDocument, sceneId: string) => {
		const scene = sceneOf(document, sceneId);
		return scene ? (scene.name ?? `Scene ${scene.number}`) : sceneId;
	};
	const projectTool = (name: string) => {
		const found = PROJECT_TOOLS.find((tool) => tool.name === name);
		if (!found) throw new Error(`No project tool ${name}`);
		return { name, description: found.description, schema: found.inputSchema as z.ZodObject };
	};

	const tools: StudioTool[] = [
		{
			name: "getScenes",
			description:
				"List the project's scenes in order: id, name, length and the stretches of the ruler each one covers, plus its title and end cards.",
			schema: z.object({}),
			mutating: false,
			run: async (document) => ({ ok: true, resultJson: JSON.stringify(outline(document)) }),
		},
		{
			name: "cutSections",
			description:
				"Remove one or more stretches of the video, whatever is in them. Everything after closes up and the timeline gets shorter, with zooms, text and sound staying on the footage they belong to. Times in the result are the new ones.",
			schema: cutSectionsArgs,
			mutating: true,
			async run(document, raw) {
				const { sections } = cutSectionsArgs.parse(raw);
				const bad = sections.find((s) => s.endSec <= s.startSec);
				if (bad) return failure(`endSec must be after startSec (${bad.startSec}-${bad.endSec}).`);
				const next = rippleDeleteRawSpans(document, sections);
				if (next === document) {
					return failure(
						"Nothing was cut: there is no footage there, or it is everything the video has.",
					);
				}
				const removedSec = round(outline(document).totalSec - outline(next).totalSec);
				return edited(next, `cut ${removedSec}s in ${sections.length} place(s)`, { removedSec });
			},
		},
		{
			name: "closeCuts",
			description:
				"Close up every cut still shown as a mark on the trim row, so the timeline is as long as what plays. For cuts made earlier; yours are closed when the turn ends.",
			schema: z.object({}),
			mutating: true,
			async run(document) {
				const next = closeTrims(document);
				return next === document
					? failure("There is no cut to close.")
					: edited(next, "closed up the cuts");
			},
		},
		{
			name: "renameScene",
			description: "Name a scene. An empty name goes back to 'Scene N'.",
			schema: renameSceneArgs,
			mutating: true,
			async run(document, raw) {
				const { sceneId, name } = renameSceneArgs.parse(raw);
				if (!sceneOf(document, sceneId)) return unknownScene(document, sceneId);
				return edited(
					renameScene(document, sceneId, name),
					`renamed ${label(document, sceneId)} to ${name.trim() || "its number"}`,
				);
			},
		},
		{
			name: "splitScene",
			description:
				"Start a new scene at a moment: the rest of the scene playing there becomes its own. Nothing is removed.",
			schema: splitSceneArgs,
			mutating: true,
			async run(document, raw) {
				const { atSec, name } = splitSceneArgs.parse(raw);
				const known = new Set(listScenes(document).map((scene) => scene.id));
				const split = startSceneAt(document, atSec);
				const added = split && listScenes(split).find((scene) => !known.has(scene.id));
				if (!split || !added) {
					return failure("No scene can start there: it is already a scene's start, or a card.");
				}
				return edited(
					name ? renameScene(split, added.id, name) : split,
					`started a scene at ${round(atSec)}s`,
					{ newSceneId: added.id },
				);
			},
		},
		{
			name: "joinScene",
			description: "Make a scene part of the one before it, which keeps its name.",
			schema: sceneArgs,
			mutating: true,
			async run(document, raw) {
				const { sceneId } = sceneArgs.parse(raw);
				if (!sceneOf(document, sceneId)) return unknownScene(document, sceneId);
				const next = joinSceneToPrevious(document, sceneId);
				if (next === document) return failure("The first scene has none before it to join.");
				return edited(next, `joined ${label(document, sceneId)} to the scene before it`);
			},
		},
		{
			name: "moveScene",
			description: "Move a whole scene to another place in the order.",
			schema: moveSceneArgs,
			mutating: true,
			async run(document, raw) {
				const { sceneId, position } = moveSceneArgs.parse(raw);
				const scene = sceneOf(document, sceneId);
				if (!scene) return unknownScene(document, sceneId);
				const moving = new Set(scene.clipIds);
				const others = document.timeline.clips.filter((clip) => !moving.has(clip.id));
				const otherScenes = listScenes(document).filter((other) => other.id !== sceneId);
				const before = otherScenes[position - 1];
				const last = otherScenes.at(-1)?.clipIds.at(-1);
				// Past the last scene, but never past an end card.
				const index = before
					? others.findIndex((clip) => clip.id === before.clipIds[0])
					: others.findIndex((clip) => clip.id === last) + 1;
				const next = moveClipRun(document, scene.clipIds, index);
				if (next === document) return failure("The scene is already there.");
				return edited(next, `moved ${label(document, sceneId)} to position ${position}`);
			},
		},
		{
			name: "removeScene",
			description:
				"Take a whole scene out of the video. Its recording stays in the project's media.",
			schema: sceneArgs,
			mutating: true,
			async run(document, raw) {
				const { sceneId } = sceneArgs.parse(raw);
				const scene = sceneOf(document, sceneId);
				if (!scene) return unknownScene(document, sceneId);
				if (listScenes(document).length === 1) return failure("It is the only scene left.");
				const next = scene.clipIds.reduce((doc, id) => removeClip(doc, id), document);
				return edited(next, `removed ${label(document, sceneId)}`);
			},
		},
		{
			name: "setTitleCard",
			description:
				"Add, change or remove the title card that opens the video or the end card that closes it.",
			schema: titleCardArgs,
			mutating: true,
			async run(document, raw) {
				const args = titleCardArgs.parse(raw);
				const name = args.kind === "title" ? "title card" : "end card";
				const card = findBrandCards(document).find((c) => c.kind === args.kind);
				if (args.remove) {
					if (!card) return failure(`There is no ${name}.`);
					return edited(removeClip(document, card.clipId), `removed the ${name}`);
				}
				if (card) {
					const next = updateBrandCard(document, card.clipId, {
						...(args.primary === undefined ? {} : { primary: args.primary }),
						...(args.secondary === undefined ? {} : { secondary: args.secondary }),
						...(args.durationSec === undefined ? {} : { durationSec: args.durationSec }),
					});
					return edited(next, `changed the ${name}`);
				}
				if (!args.primary?.trim()) return failure(`A new ${name} needs its main line.`);
				options.action({
					type: "addTitleCard",
					kind: args.kind,
					primary: args.primary.trim(),
					secondary: args.secondary?.trim() ?? "",
					durationSec: args.durationSec ?? 3,
				});
				return {
					ok: true,
					summary: `adding the ${name}`,
					resultJson: JSON.stringify({
						ok: true,
						note: `The ${name} is added when your turn ends. Do not call this again for it.`,
					}),
				};
			},
		},
		{
			...projectTool(SET_PROJECT_INFO_TOOL),
			mutating: true,
			run: async (document, raw) => {
				const result = setProjectInfo(document, raw);
				return { ...result, ...(result.ok ? { summary: "renamed the project" } : {}) };
			},
		},
		{
			...projectTool(IMPORT_MEDIA_TOOL),
			mutating: true,
			async run(document, raw) {
				const prepared = await prepareImportMedia(raw, studio.media);
				if (typeof prepared === "string") return { ok: false, resultJson: prepared };
				const result = await prepared(document);
				return { ...result, ...(result.ok ? { summary: "imported a file" } : {}) };
			},
		},
		{
			...projectTool(REMOVE_MEDIA_TOOL),
			mutating: true,
			run: async (document, raw) => {
				const result = removeMedia(document, raw);
				return { ...result, ...(result.ok ? { summary: "removed a file from the project" } : {}) };
			},
		},
		{
			name: "openExport",
			description:
				"Open the editor's Export window, for the whole project or for chosen scenes. The user picks where to save and presses Export.",
			schema: openExportArgs,
			mutating: false,
			async run(document, raw) {
				const args = openExportArgs.parse(raw);
				const unknown = args.sceneIds?.find((id) => !sceneOf(document, id));
				if (unknown !== undefined) return unknownScene(document, unknown);
				options.action({
					type: "openExport",
					format: args.format ?? "mp4",
					sceneIds: args.sceneIds ?? [],
					combine: args.combine ?? false,
				});
				return {
					ok: true,
					summary: "opening the Export window",
					resultJson: JSON.stringify({
						ok: true,
						note: "The Export window opens when your turn ends. Nothing is exported until the user presses Export.",
					}),
				};
			},
		},
	];
	return options.canSee ? [...eyes, ...tools] : tools;
}

/** The turn's result with the cuts it added closed up, as the editor's own scissors leave them. */
export function closeTurnCuts(start: AxcutDocument, end: AxcutDocument): AxcutDocument {
	const before = new Set(start.timeline.trimRanges.map((trim) => trim.id));
	const added = end.timeline.trimRanges.filter((trim) => !before.has(trim.id));
	return added.length === 0 ? end : closeTrims(end, new Set(added.map((trim) => trim.id)));
}
