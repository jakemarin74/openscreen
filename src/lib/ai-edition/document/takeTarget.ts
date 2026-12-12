// Where the next take goes (see ./takes.ts). Its own file with no imports, because the main
// process validates and holds it and must not pull the document model in with it.

export type TakeTarget =
	| { projectId: string; mode: "append" }
	| { projectId: string; mode: "replace"; clipId: string };

export type TakePlacement = "appended" | "replaced";

/** A target as received over IPC, or null when it is not one. */
export function normalizeTakeTarget(value: unknown): TakeTarget | null {
	if (!value || typeof value !== "object") return null;
	const raw = value as { projectId?: unknown; mode?: unknown; clipId?: unknown };
	if (typeof raw.projectId !== "string" || raw.projectId.length === 0) return null;
	if (raw.mode === "append") return { projectId: raw.projectId, mode: "append" };
	if (raw.mode === "replace" && typeof raw.clipId === "string" && raw.clipId.length > 0) {
		return { projectId: raw.projectId, mode: "replace", clipId: raw.clipId };
	}
	return null;
}
