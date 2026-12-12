// The brand kit: the logo, colours and text title and end cards are made from. Saved for the
// user, not the project (`lib/brandKit.ts`), so it is set once.

import { Palette } from "lucide-react";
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
	type BrandKit,
	isHexColor,
	loadBrandKit,
	MAX_LOGO_DATA_URL_LENGTH,
	saveBrandKit,
} from "@/lib/brandKit";
import { readLogoFile } from "./cardImages";

const FIELD =
	"w-full rounded-[8px] border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 text-sm text-[var(--fg)] outline-none focus:border-[var(--brand)]";
const LABEL = "text-[13px] font-semibold text-[var(--fg-2)]";

export function BrandKitDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
	const t = useScopedT("timeline");
	const tc = useScopedT("common");
	const [kit, setKit] = useState<BrandKit>(loadBrandKit);

	useEffect(() => {
		if (open) setKit(loadBrandKit());
	}, [open]);

	const set = (patch: Partial<BrandKit>) => setKit((k) => ({ ...k, ...patch }));

	const pickLogo = async (file: File | undefined) => {
		if (!file) return;
		try {
			const dataUrl = await readLogoFile(file);
			if (dataUrl.length > MAX_LOGO_DATA_URL_LENGTH) {
				toast.error(t("brandCards.logoTooLarge"));
				return;
			}
			set({ logoDataUrl: dataUrl });
		} catch {
			toast.error(t("brandCards.logoUnreadable"));
		}
	};

	const save = () => {
		if (!saveBrandKit(kit)) {
			toast.error(t("brandCards.kitNotSaved"));
			return;
		}
		toast.success(t("brandCards.kitSaved"));
		onClose();
	};

	const colorField = (key: "primaryColor" | "secondaryColor", label: string) => (
		<label className="flex items-center justify-between gap-3">
			<span className={LABEL}>{label}</span>
			<span className="flex items-center gap-2">
				<input
					type="color"
					value={kit[key]}
					onChange={(e) => set({ [key]: e.target.value })}
					className="h-8 w-10 cursor-pointer rounded border border-[var(--border)] bg-transparent"
					aria-label={label}
				/>
				<input
					type="text"
					value={kit[key]}
					maxLength={7}
					onChange={(e) => {
						const value = e.target.value.trim();
						if (isHexColor(value)) set({ [key]: value });
					}}
					className={`${FIELD} w-24 font-mono`}
					aria-label={label}
				/>
			</span>
		</label>
	);

	return (
		<Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
			<DialogContent className="max-w-[440px]">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2 text-sm">
						<Palette className="h-4 w-4 text-[var(--brand)]" />
						{t("brandCards.kitTitle")}
					</DialogTitle>
					<DialogDescription className="text-[13px] text-[var(--muted)]">
						{t("brandCards.kitDescription")}
					</DialogDescription>
				</DialogHeader>

				<div className="flex flex-col gap-3">
					<div className="flex items-center justify-between gap-3">
						<span className={LABEL}>{t("brandCards.logo")}</span>
						<span className="flex items-center gap-2">
							{kit.logoDataUrl ? (
								<img
									src={kit.logoDataUrl}
									alt={t("brandCards.logo")}
									className="h-10 max-w-[120px] rounded border border-[var(--border)] object-contain"
								/>
							) : null}
							<label className="cursor-pointer rounded-[8px] border border-[var(--border)] px-2 py-1.5 text-[13px] hover:bg-[var(--surface-2)]">
								{kit.logoDataUrl ? t("brandCards.changeLogo") : t("brandCards.chooseLogo")}
								<input
									type="file"
									accept="image/png,image/jpeg,image/webp"
									className="hidden"
									onChange={(e) => {
										void pickLogo(e.target.files?.[0]);
										e.target.value = "";
									}}
								/>
							</label>
							{kit.logoDataUrl ? (
								<Button variant="ghost" size="sm" onClick={() => set({ logoDataUrl: null })}>
									{t("brandCards.removeLogo")}
								</Button>
							) : null}
						</span>
					</div>
					{colorField("primaryColor", t("brandCards.primaryColor"))}
					{colorField("secondaryColor", t("brandCards.secondaryColor"))}
					<label className="flex flex-col gap-1">
						<span className={LABEL}>{t("brandCards.website")}</span>
						<input
							className={FIELD}
							value={kit.websiteText}
							placeholder={t("brandCards.websitePlaceholder")}
							onChange={(e) => set({ websiteText: e.target.value })}
						/>
					</label>
					<label className="flex flex-col gap-1">
						<span className={LABEL}>{t("brandCards.callToAction")}</span>
						<input
							className={FIELD}
							value={kit.callToActionText}
							placeholder={t("brandCards.callToActionPlaceholder")}
							onChange={(e) => set({ callToActionText: e.target.value })}
						/>
					</label>
				</div>

				<DialogFooter className="gap-2">
					<Button variant="outline" onClick={onClose}>
						{tc("actions.cancel")}
					</Button>
					<Button onClick={save}>{tc("actions.save")}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
