/**
 * The given file names, each numbered where it would collide with a file already in the folder
 * or with an earlier name of the batch: "Intro.mp4", "Intro (2).mp4". Compared without case,
 * as macOS and Windows do.
 */
export function uniqueExportNames(names: readonly string[], existing: readonly string[]): string[] {
	const key = (name: string) => name.normalize("NFC").toLowerCase();
	const taken = new Set(existing.map(key));
	return names.map((name) => {
		const dot = name.lastIndexOf(".");
		const stem = dot > 0 ? name.slice(0, dot) : name;
		const extension = dot > 0 ? name.slice(dot) : "";
		let candidate = name;
		for (let n = 2; taken.has(key(candidate)); n++) candidate = `${stem} (${n})${extension}`;
		taken.add(key(candidate));
		return candidate;
	});
}
