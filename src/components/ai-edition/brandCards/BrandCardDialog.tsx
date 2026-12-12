// Add or edit the title card or the end card. Opened from the timeline's Cards menu; with a
// card of that kind already on the timeline it edits it (text, length) or removes it.

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { useScopedT } from "@/contexts/I18nContext";
import {
	type BrandCardKind,
	clampCardDuration,
	DEFAULT_CARD_SEC,
	MAX_CARD_SEC,
	MIN_CARD_SEC,
} from "@/lib/ai-edition/document/brandCards";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { loadBrandKit } from "@/lib/brandKit";
import { useBrandCards } from "./useBrandCards";

const FIELD =
	"w-full rounded-[8px] border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--fg)] outline-none focus:border-[var(--brand)]";
const LABEL = "text-[13px] font-semibold text-[var(--fg-2)]";

export function BrandCardDialog({
	kind,
	onClose,
	onOpenBrandKit,
}: {
	/** The card being added or edited; `null` keeps the dialog closed. */
	kind: BrandCardKind | null;
	onClose: () => void;
	onOpenBrandKit: () => void;
}) {
	const t = useScopedT("timeline");
	const tc = useScopedT("common");
	const { cards, addCard, updateCard, removeCard } = useBrandCards();
	const existing = kind ? (cards.find((c) => c.kind === kind) ?? null) : null;
	const [primary, setPrimary] = useState("");
	const [secondary, setSecondary] = useState("");
	const [duration, setDuration] = useState("3");
	const [busy, setBusy] = useState(false);

	// Filled once per opening: from the card being edited, or from the brand kit for a new one.
	// biome-ignore lint/correctness/useExhaustiveDependencies: reseeding on every document change would wipe what the user is typing.
	useEffect(() => {
		if (!kind) return;
		if (existing) {
			setPrimary(existing.primary);
			setSecondary(existing.secondary);
			setDuration(String(Math.round(existing.durationSec * 10) / 10));
			return;
		}
		const kit = loadBrandKit();
		const title = useProjectStore.getState().document?.project.title ?? "";
		setPrimary(kind === "title" ? title : kit.callToActionText);
		setSecondary(kind === "title" ? "" : kit.websiteText);
		setDuration(String(DEFAULT_CARD_SEC[kind]));
	}, [kind]);

	if (!kind) return null;

	const maxSec = existing?.maxDurationSec ?? MAX_CARD_SEC;
	const durationSec = clampCardDuration(Number.parseFloat(duration), maxSec);
	const label = kind === "title" ? t("brandCards.titleCard") : t("brandCards.endCard");

	const run = async (work: () => Promise<boolean>, success: string) => {
		setBusy(true);
		try {
			if (await work()) {
				toast.success(success);
				onClose();
			}
		} catch (err) {
			toast.error(t("brandCards.failed"), {
				description: err instanceof Error ? err.message : String(err),
			});
		} finally {
			setBusy(false);
		}
	};

	const save = () =>
		existing
			? run(
					() => updateCard(existing.clipId, { primary, secondary, durationSec }),
					t("brandCards.updated", { card: label }),
				)
			: run(
					() => addCard(kind, { primary, secondary }, durationSec, label),
					t("brandCards.added", { card: label }),
				);

	return (
		<Dialog open onOpenChange={(next) => (next || busy ? undefined : onClose())}>
			<DialogContent className="max-w-[440px]">
				<DialogHeader>
					<DialogTitle className="text-sm">
						{existing
							? t("brandCards.editCard", { card: label })
							: t("brandCards.addCard", { card: label })}
					</DialogTitle>
					<DialogDescription className="text-[13px] text-[var(--muted)]">
						{t("brandCards.cardDescription")}{" "}
						<button
							type="button"
							className="text-[var(--accent)] underline-offset-4 hover:underline"
							onClick={onOpenBrandKit}
						>
							{t("brandCards.kitTitle")}
						</button>
					</DialogDescription>
				</DialogHeader>

				<div className="flex flex-col gap-3">
					<label className="flex flex-col gap-1">
						<span className={LABEL}>
							{kind === "title" ? t("brandCards.title") : t("brandCards.callToAction")}
						</span>
						<input
							className={FIELD}
							value={primary}
							onChange={(e) => setPrimary(e.target.value)}
							placeholder={kind === "title" ? undefined : t("brandCards.callToActionPlaceholder")}
						/>
					</label>
					<label className="flex flex-col gap-1">
						<span className={LABEL}>
							{kind === "title" ? t("brandCards.subtitle") : t("brandCards.website")}
						</span>
						<input
							className={FIELD}
							value={secondary}
							onChange={(e) => setSecondary(e.target.value)}
							placeholder={
								kind === "title"
									? t("brandCards.subtitlePlaceholder")
									: t("brandCards.websitePlaceholder")
							}
						/>
					</label>
					<label className="flex items-center justify-between gap-3">
						<span className={LABEL}>{t("brandCards.duration")}</span>
						<input
							type="number"
							className={`${FIELD} w-24`}
							min={MIN_CARD_SEC}
							max={maxSec}
							step={0.5}
							value={duration}
							onChange={(e) => setDuration(e.target.value)}
						/>
					</label>
				</div>

				<DialogFooter className="gap-2">
					{existing ? (
						<Button
							variant="outline"
							disabled={busy}
							className="sm:mr-auto"
							onClick={() =>
								void run(
									() => removeCard(existing.clipId),
									t("brandCards.removed", { card: label }),
								)
							}
						>
							{t("brandCards.remove")}
						</Button>
					) : null}
					<Button variant="outline" disabled={busy} onClick={onClose}>
						{tc("actions.cancel")}
					</Button>
					<Button disabled={busy || primary.trim() === ""} onClick={() => void save()}>
						{existing ? tc("actions.save") : t("brandCards.add")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
