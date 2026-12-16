import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatEditorAction } from "../../../src/lib/ai-edition/chatActions";
import { BRAND_CARD_ID_PREFIX } from "../../../src/lib/ai-edition/document/brandCardIds";
import { listScenes } from "../../../src/lib/ai-edition/document/scenes";
import {
	type AxcutDocument,
	axcutSchemaVersion,
	documentSchema,
} from "../../../src/lib/ai-edition/schema";
import { OPENSCREEN_TOOL_NAMES } from "../agent-tools";
import { invokeOpenScreenAgent } from "./service";
import {
	type ChatStudio,
	closeTurnCuts,
	createStudioTools,
	MAX_PICTURES_PER_TURN,
} from "./studio-tools";

function project(): AxcutDocument {
	return documentSchema.parse({
		schemaVersion: axcutSchemaVersion,
		project: {
			id: "p",
			title: "Demo",
			createdAt: "2026-12-16T10:00:00Z",
			updatedAt: "2026-12-16T10:00:00Z",
			primaryAssetId: "a",
		},
		assets: ["a", "b", "c"].map((id) => ({
			id,
			kind: "video",
			label: id,
			originalPath: `/tmp/${id}.mp4`,
			durationSec: 10,
			cameraTrack: null,
			video: { codec: "h264", width: 1920, height: 1080, fps: 60 },
		})),
		transcript: null,
		transcripts: [],
		timeline: {
			clips: ["a", "b", "c"].map((id, i) => ({
				id: `clip-${id}`,
				assetId: id,
				sourceStartSec: 0,
				sourceEndSec: 10,
				timelineStartSec: i * 10,
				timelineEndSec: (i + 1) * 10,
				origin: "user",
			})),
			sceneNames: { b: "Log in" },
		},
		annotations: [],
		zoomRanges: [],
		audioTracks: [],
		legacyEditor: { aspectRatio: "16:9" },
	});
}

const JPEG = Buffer.from("jpeg-bytes");
function studio() {
	return {
		renderFrames: vi.fn(
			async (_clips: unknown, _scene: string, _fps: number, frames: number[], maxWidth: number) =>
				frames.map((index) => ({ index, width: maxWidth, height: 720, jpeg: JPEG })),
		),
		images: {
			decode: (_jpeg: Buffer, width: number) => ({
				width,
				height: 4,
				pixels: Buffer.alloc(width * 4 * 4),
			}),
			encode: () => Buffer.from("sheet"),
			crop: vi.fn(() => Buffer.from("crop")),
		},
		media: {},
	} satisfies ChatStudio;
}

function toolbox(start = project(), canSee = true) {
	const actions: ChatEditorAction[] = [];
	const lent = studio();
	const tools = createStudioTools(lent, {
		canSee,
		startDocument: start,
		action: (action) => actions.push(action),
	});
	const run = (name: string, args: unknown, document = start) => {
		const found = tools.find((tool) => tool.name === name);
		if (!found) throw new Error(`no ${name}`);
		return found.run(document, args);
	};
	return { tools, actions, lent, run };
}
const order = (doc?: AxcutDocument) => doc && listScenes(doc).map((scene) => scene.id);

describe("studio tools", () => {
	it("never reuse a document tool's name, and have no eyes on a text-only provider", () => {
		const names = toolbox().tools.map((tool) => tool.name);
		expect(new Set(names).size).toBe(names.length);
		expect(
			names.filter((name) => (OPENSCREEN_TOOL_NAMES as readonly string[]).includes(name)),
		).toEqual([]);
		const blind = toolbox(project(), false).tools.map((tool) => tool.name);
		expect(blind).not.toContain("getFrames");
		expect(blind).toContain("cutSections");
	});

	it("shows frames at the moments asked, and only the region when there is one", async () => {
		const { run, lent } = toolbox();
		const whole = await run("getFrames", { atSec: [2, 15] });
		expect(lent.renderFrames.mock.calls[0][3]).toEqual([120, 900]);
		expect(whole.content?.map((block) => block.type)).toEqual(["text", "image", "text", "image"]);
		await run("getFrames", { atSec: [2], region: { x: 0, y: 0, width: 0.5, height: 0.5 } });
		expect(lent.images.crop).toHaveBeenCalledTimes(1);
		const sheet = await run("getContactSheet", { count: 12 });
		expect(sheet.content?.filter((block) => block.type === "image")).toHaveLength(1);
	});

	it("stops showing pictures at the turn's limit", async () => {
		const { run } = toolbox();
		for (let shown = 0; shown + 8 <= MAX_PICTURES_PER_TURN; shown += 8) {
			expect((await run("getFrames", { count: 8 })).ok).toBe(true);
		}
		expect((await run("getFrames", { count: 8 })).ok).toBe(false);
	});

	it("cuts several stretches at once, all in the times before the call", async () => {
		const result = await toolbox().run("cutSections", {
			sections: [
				{ startSec: 2, endSec: 4 },
				{ startSec: 12, endSec: 15 },
			],
		});
		expect(JSON.parse(result.resultJson)).toMatchObject({ removedSec: 5, now: { totalSec: 25 } });
		expect(
			result.document?.timeline.clips.map((c) => [c.assetId, c.sourceStartSec, c.sourceEndSec]),
		).toEqual([
			["a", 0, 2],
			["a", 4, 10],
			["b", 0, 2],
			["b", 5, 10],
			["c", 0, 10],
		]);
	});

	it("works on whole scenes", async () => {
		const { run } = toolbox();
		expect(order((await run("moveScene", { sceneId: "c", position: 1 })).document)).toEqual([
			"c",
			"a",
			"b",
		]);
		expect(order((await run("moveScene", { sceneId: "a", position: 3 })).document)).toEqual([
			"b",
			"c",
			"a",
		]);
		expect(order((await run("removeScene", { sceneId: "b" })).document)).toEqual(["a", "c"]);
		const split = await run("splitScene", { atSec: 14, name: "Password" });
		expect(split.document && listScenes(split.document).map((s) => s.name)).toEqual([
			null,
			"Log in",
			"Password",
			null,
		]);
		expect((await run("joinScene", { sceneId: "a" })).ok).toBe(false);
		expect((await run("removeScene", { sceneId: "nope" })).resultJson).toContain("Log in");
	});

	it("hands a new card and the export to the editor", async () => {
		const { run, actions } = toolbox();
		expect((await run("setTitleCard", { kind: "title" })).ok).toBe(false);
		await run("setTitleCard", { kind: "title", primary: "TruePeak" });
		await run("openExport", { sceneIds: ["b"] });
		expect(actions).toEqual([
			{ type: "addTitleCard", kind: "title", primary: "TruePeak", secondary: "", durationSec: 3 },
			{ type: "openExport", format: "mp4", sceneIds: ["b"], combine: false },
		]);
		expect((await run("openExport", { sceneIds: ["zz"] })).ok).toBe(false);
	});
});

describe("closeTurnCuts", () => {
	const trim = (id: string, assetId: string, startSec: number, endSec: number) => ({
		id,
		assetId,
		clipId: `clip-${assetId}`,
		startSec,
		endSec,
		reason: "",
		origin: "agent" as const,
	});
	const withTrims = (doc: AxcutDocument, trims: ReturnType<typeof trim>[]): AxcutDocument => ({
		...doc,
		timeline: { ...doc.timeline, trimRanges: trims },
	});

	it("closes up the cuts the turn added and leaves the user's earlier ones", () => {
		const start = withTrims(project(), [trim("old", "a", 1, 2)]);
		const end = withTrims(start, [trim("old", "a", 1, 2), trim("new", "b", 3, 6)]);
		const closed = closeTurnCuts(start, end);
		expect(closed.timeline.trimRanges.map((t) => t.id)).toEqual(["old"]);
		expect(closed.timeline.clips.at(-1)?.timelineEndSec).toBe(27);
		expect(closeTurnCuts(start, start)).toBe(start);
	});

	it("leaves a cut on a title card as it is", () => {
		const card = { id: `${BRAND_CARD_ID_PREFIX}title:primary`, clipId: "clip-a" };
		const start = { ...project(), annotations: [card] } as unknown as AxcutDocument;
		const end = withTrims(start, [trim("new", "a", 3, 6)]);
		expect(closeTurnCuts(start, end)).toBe(end);
	});
});

describe("a whole turn against the Claude API's wire", () => {
	let server: Server | undefined;
	afterEach(() => server?.close());

	/** Answers each request with the next message, streamed as the API streams it. */
	async function api(messages: Array<Array<Record<string, unknown>>>) {
		const requests: Array<{
			messages: Array<{ role: string; content: unknown }>;
			tools: Array<{ name: string }>;
		}> = [];
		server = createServer((request, response) => {
			let body = "";
			request.on("data", (chunk) => {
				body += chunk;
			});
			request.on("end", () => {
				const blocks = messages[requests.length] ?? [{ type: "text", text: "Done." }];
				requests.push(JSON.parse(body));
				response.writeHead(200, { "content-type": "text/event-stream" });
				const send = (type: string, data: object) =>
					response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
				const usage = { input_tokens: 1, output_tokens: 1 };
				send("message_start", {
					message: {
						id: `msg_${requests.length}`,
						type: "message",
						role: "assistant",
						model: "x",
						content: [],
						stop_reason: null,
						usage,
					},
				});
				blocks.forEach((block, index) => {
					const tool = block.type === "tool_use";
					send("content_block_start", {
						index,
						content_block: tool ? { ...block, input: {} } : { type: "text", text: "" },
					});
					send("content_block_delta", {
						index,
						delta: tool
							? { type: "input_json_delta", partial_json: JSON.stringify(block.input) }
							: { type: "text_delta", text: block.text },
					});
					send("content_block_stop", { index });
				});
				send("message_delta", {
					delta: {
						stop_reason: blocks.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn",
					},
					usage,
				});
				send("message_stop", {});
				response.end();
			});
		});
		await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
		return { requests, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
	}
	const call = (id: string, name: string, input: unknown) => ({
		type: "tool_use",
		id,
		name,
		input,
	});

	const turn = (baseUrl: string, editsAllowed = true) =>
		invokeOpenScreenAgent({
			document: project(),
			model: {
				provider: "anthropic",
				model: "claude-haiku-4-5",
				apiKey: "k",
				baseUrl,
				maxRetries: 0,
			},
			history: [],
			userMessage: "cut the boring part and name it",
			editsAllowed,
			studio: studio(),
			sink: {
				text: vi.fn(),
				thinking: vi.fn(),
				toolStart: vi.fn(),
				toolEnd: vi.fn(),
				error: vi.fn(),
			},
		});

	it("sends the pictures to the model, then comes back with every edit and the editor's part", async () => {
		const { requests, baseUrl } = await api([
			[call("t1", "getFrames", { atSec: [2] })],
			[
				call("t2", "cutSections", { sections: [{ startSec: 12, endSec: 15 }] }),
				call("t3", "renameScene", { sceneId: "a", name: "Intro" }),
				call("t4", "addTrim", { assetId: "c", startSec: 0, endSec: 4 }),
			],
			[call("t5", "openExport", {})],
		]);
		const result = await turn(baseUrl);
		expect(result.reason).toBeUndefined();
		const toolResult = JSON.stringify(requests[1].messages.at(-1));
		expect(toolResult).toContain('"type":"tool_result"');
		expect(toolResult).toContain(JPEG.toString("base64"));
		expect(toolResult).toContain('"media_type":"image/jpeg"');
		expect(result.mutated).toBe(true);
		expect(result.document.timeline.trimRanges).toEqual([]);
		expect(result.document.timeline.clips.at(-1)?.timelineEndSec).toBe(23);
		expect(listScenes(result.document).map((s) => s.name)).toEqual(["Intro", "Log in", null]);
		expect(result.actions).toEqual([
			{ type: "openExport", format: "mp4", sceneIds: [], combine: false },
		]);
		expect(documentSchema.safeParse(result.document).success).toBe(true);
	});

	it("changes nothing when the user has turned the agent's edits off", async () => {
		const { baseUrl } = await api([[call("t1", "removeScene", { sceneId: "a" })]]);
		expect((await turn(baseUrl, false)).mutated).toBe(false);
	});
});
