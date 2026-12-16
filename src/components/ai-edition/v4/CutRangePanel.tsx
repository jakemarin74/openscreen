// The scissors button and its panel: cut an exact stretch out of the timeline. The stretch is
// typed, taken from the playhead, or dragged across the ruler with Shift held.

import { Scissors } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { useScopedT } from "@/contexts/I18nContext";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { formatSec, parseTimecode } from "@/lib/ai-edition/timeline/format";
import { type CutRange, useCutRange } from "./cutRange";
import styles from "./EditorShellV4.module.css";

function TimeField({
	label,
	value,
	onChange,
	onEnter,
}: {
	label: string;
	value: number;
	onChange: (sec: number) => void;
	onEnter: () => void;
}) {
	const t = useScopedT("timeline");
	const shown = formatSec(value);
	const [draft, setDraft] = useState(shown);
	const reverting = useRef(false);
	useEffect(() => setDraft(shown), [shown]);
	const commit = () => {
		const sec = parseTimecode(draft);
		// Untouched text stands for the exact moment, not for its rounded tenth.
		if (reverting.current || sec === null || draft === shown) setDraft(shown);
		else onChange(sec);
		reverting.current = false;
	};
	return (
		<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
			<span style={{ width: 42, fontSize: 13, color: "var(--muted)" }}>{label}</span>
			<input
				type="text"
				inputMode="decimal"
				className={styles.sceneNameInput}
				style={{ flex: "0 0 92px", width: 92, fontVariantNumeric: "tabular-nums" }}
				aria-label={label}
				value={draft}
				onFocus={(e) => e.currentTarget.select()}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={commit}
				onKeyDown={(e) => {
					// Natively too: the editor's shortcuts and the panel's Escape listen above React.
					e.nativeEvent.stopPropagation();
					e.stopPropagation();
					if (e.key === "Enter") {
						e.currentTarget.blur();
						onEnter();
					} else if (e.key === "Escape") {
						reverting.current = true;
						e.currentTarget.blur();
					}
				}}
			/>
			<button
				type="button"
				className={styles.cutPlayheadBtn}
				aria-label={`${label}: ${t("cut.usePlayhead")}`}
				onClick={() => onChange(useProjectStore.getState().currentTimeSec)}
			>
				{t("cut.usePlayhead")}
			</button>
		</div>
	);
}

export function CutRangePanel({
	label,
	shortcut,
	totalSec,
	onScissors,
}: {
	label: string;
	shortcut: string;
	totalSec: number;
	/** Marks a stretch when none is, cuts it when one is (`markOrCut`). */
	onScissors: () => void;
}) {
	const t = useScopedT("timeline");
	const range = useCutRange((s) => s.range);
	const setRange = useCutRange((s) => s.setRange);
	const patch = (change: Partial<CutRange>) => {
		const current = useCutRange.getState().range;
		if (!current) return;
		const next = { ...current, ...change };
		setRange({
			startSec: Math.max(0, Math.min(next.startSec, totalSec)),
			endSec: Math.max(0, Math.min(next.endSec, totalSec)),
		});
	};
	const length = range ? range.endSec - range.startSec : 0;

	return (
		<Popover
			open={range !== null}
			onOpenChange={(open) => {
				if (open) onScissors();
				else setRange(null);
			}}
		>
			<Tooltip content={label} shortcut={shortcut}>
				<PopoverTrigger asChild>
					<button type="button" className={styles.tlToolBtn} aria-label={label}>
						<Scissors size={16} />
					</button>
				</PopoverTrigger>
			</Tooltip>
			<PopoverContent
				align="start"
				side="top"
				sideOffset={8}
				animated={false}
				style={{ width: 300 }}
				aria-label={label}
				// Moving the playhead, playing and dragging the ruler are all part of choosing the
				// stretch, so the panel stays until it is cut, cancelled or Escape is pressed, and it
				// leaves the keyboard to the editor.
				onInteractOutside={(e) => e.preventDefault()}
				onOpenAutoFocus={(e) => e.preventDefault()}
				onCloseAutoFocus={(e) => e.preventDefault()}
			>
				{range ? (
					<div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
						<strong style={{ fontSize: 13 }}>{t("cut.title")}</strong>
						<TimeField
							label={t("cut.from")}
							value={range.startSec}
							onChange={(startSec) => patch({ startSec })}
							onEnter={onScissors}
						/>
						<TimeField
							label={t("cut.to")}
							value={range.endSec}
							onChange={(endSec) => patch({ endSec })}
							onEnter={onScissors}
						/>
						<span style={{ fontSize: 12, lineHeight: 1.4, color: "var(--muted)" }}>
							{t("cut.hint")}
						</span>
						<div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
							<button
								type="button"
								className={styles.cutPlayheadBtn}
								onClick={() => setRange(null)}
							>
								{t("cut.cancel")}
							</button>
							<button
								type="button"
								className={styles.cutConfirmBtn}
								disabled={length <= 0}
								onClick={onScissors}
							>
								{length > 0
									? t("cut.confirm", { duration: formatSec(length) })
									: t("cut.endBeforeStart")}
							</button>
						</div>
					</div>
				) : null}
			</PopoverContent>
		</Popover>
	);
}
