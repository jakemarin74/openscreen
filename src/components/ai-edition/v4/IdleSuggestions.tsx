// "Speed up dead time": the toolbar button with its list of suggestions, and the highlighted
// ranges on the speed lane. Each suggestion offers Speed up 4x, Cut or Dismiss; the list adds
// Apply all (4x). Applying goes through the timeline store (speed regions / trims, one undo
// step per click), so preview, export and undo need nothing new.

import { FastForward, Loader2, Scissors, X } from "lucide-react";
import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { useScopedT } from "@/contexts/I18nContext";
import type { IdleAction } from "@/lib/ai-edition/timeline/apply-idle-suggestions";
import { formatSec } from "@/lib/ai-edition/timeline/format";
import {
	IDLE_SPEED,
	type IdleSuggestion,
	idleTimeSavedSec,
} from "@/lib/ai-edition/timeline/idle-stretches";
import styles from "./EditorShellV4.module.css";

export interface IdleSuggestionHandlers {
	onApply: (suggestions: IdleSuggestion[], action: IdleAction) => void;
	onDismiss: (id: string) => void;
	onSeek: (sec: number) => void;
}

const secLabel = (sec: number) => `${sec.toFixed(1)} s`;

function SuggestionActions({
	suggestion,
	onApply,
	onDismiss,
	onDone,
}: Omit<IdleSuggestionHandlers, "onSeek"> & { suggestion: IdleSuggestion; onDone?: () => void }) {
	const t = useScopedT("timeline");
	return (
		<span className={styles.idleActions}>
			<button
				type="button"
				className={styles.idleActionBtn}
				onClick={() => {
					onApply([suggestion], "speed");
					onDone?.();
				}}
			>
				<FastForward size={13} />
				{t("idle.speedUp", { speed: IDLE_SPEED })}
			</button>
			<button
				type="button"
				className={styles.idleActionBtn}
				onClick={() => {
					onApply([suggestion], "cut");
					onDone?.();
				}}
			>
				<Scissors size={13} />
				{t("idle.cut")}
			</button>
			<button
				type="button"
				className={styles.idleActionBtn}
				aria-label={t("idle.dismiss")}
				title={t("idle.dismiss")}
				onClick={() => {
					onDismiss(suggestion.id);
					onDone?.();
				}}
			>
				<X size={13} />
			</button>
		</span>
	);
}

/** The toolbar button: hidden until there is something to suggest. */
export function IdleSuggestionsButton({
	suggestions,
	loading,
	onApply,
	onDismiss,
	onSeek,
}: IdleSuggestionHandlers & { suggestions: IdleSuggestion[]; loading: boolean }) {
	const t = useScopedT("timeline");
	const [open, setOpen] = useState(false);
	const count = suggestions.length;
	if (count === 0 && !loading) return null;
	const label = loading && count === 0 ? t("idle.searching") : t("idle.button", { count });
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<Tooltip content={label}>
				<PopoverTrigger asChild>
					<button
						type="button"
						className={`${styles.tlToolBtn} ${styles.idleToolBtn}`}
						aria-label={label}
						aria-disabled={count === 0 || undefined}
						onClick={(e) => {
							if (count === 0) e.preventDefault();
						}}
					>
						{loading && count === 0 ? (
							<Loader2 className="animate-spin" size={16} />
						) : (
							<FastForward size={16} />
						)}
						{count > 0 ? <span className={styles.idleBadge}>{count}</span> : null}
					</button>
				</PopoverTrigger>
			</Tooltip>
			<PopoverContent
				align="start"
				sideOffset={6}
				animated={false}
				className="w-auto border-0 bg-transparent p-0 shadow-none"
			>
				<div
					className={styles.recMenu}
					style={{ position: "relative", bottom: "auto", width: 320 }}
				>
					<div className={styles.idleHeader}>
						<span style={{ fontWeight: 600 }}>{t("idle.title")}</span>
						<span style={{ fontSize: 12, color: "var(--muted)" }}>
							{t("idle.hint", {
								count,
								speed: IDLE_SPEED,
								saved: secLabel(idleTimeSavedSec(suggestions, IDLE_SPEED)),
							})}
						</span>
					</div>
					<div className={styles.idleList}>
						{suggestions.map((s) => (
							<div key={s.id} className={styles.idleRow}>
								<button
									type="button"
									className={styles.idleRowTime}
									title={t("idle.jumpTo")}
									onClick={() => onSeek(s.startSec)}
								>
									{formatSec(s.startSec)}
									<span style={{ color: "var(--muted)" }}>{secLabel(s.endSec - s.startSec)}</span>
								</button>
								<SuggestionActions suggestion={s} onApply={onApply} onDismiss={onDismiss} />
							</div>
						))}
					</div>
					<button
						type="button"
						className={`${styles.recMenuRow} ${styles.idleApplyAll}`}
						onClick={() => {
							onApply(suggestions, "speed");
							setOpen(false);
						}}
					>
						<FastForward size={16} style={{ flexShrink: 0 }} />
						<span style={{ fontWeight: 600 }}>{t("idle.applyAll", { speed: IDLE_SPEED })}</span>
					</button>
				</div>
			</PopoverContent>
		</Popover>
	);
}

/** One highlighted range on the speed lane; a click offers the same three actions. */
export function IdleHighlight({
	suggestion,
	leftPct,
	widthPct,
	onApply,
	onDismiss,
	onSeek,
}: IdleSuggestionHandlers & { suggestion: IdleSuggestion; leftPct: number; widthPct: number }) {
	const t = useScopedT("timeline");
	const [open, setOpen] = useState(false);
	const label = t("idle.highlight", {
		duration: secLabel(suggestion.endSec - suggestion.startSec),
	});
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<button
					type="button"
					data-idle-suggestion={suggestion.id}
					className={styles.idleHighlight}
					style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
					aria-label={label}
					title={label}
					// Keep the lane's scrub handler from seeing this press.
					onPointerDown={(e) => e.stopPropagation()}
					onClick={() => onSeek(suggestion.startSec)}
				/>
			</PopoverTrigger>
			<PopoverContent
				align="start"
				sideOffset={6}
				animated={false}
				className="w-auto border-0 bg-transparent p-0 shadow-none"
			>
				<div className={styles.recMenu} style={{ position: "relative", bottom: "auto" }}>
					<div className={styles.idleHeader}>
						<span style={{ fontWeight: 600 }}>{label}</span>
					</div>
					<SuggestionActions
						suggestion={suggestion}
						onApply={onApply}
						onDismiss={onDismiss}
						onDone={() => setOpen(false)}
					/>
				</div>
			</PopoverContent>
		</Popover>
	);
}
