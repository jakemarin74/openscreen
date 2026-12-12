// The timeline toolbar's Cards button: add or edit the title card and the end card, and reach
// the brand kit they are made from.

import { Clapperboard, Flag, Palette, Presentation } from "lucide-react";
import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { useScopedT } from "@/contexts/I18nContext";
import type { BrandCardKind } from "@/lib/ai-edition/document/brandCards";
import styles from "../v4/EditorShellV4.module.css";
import { useBrandCards } from "./useBrandCards";

export function BrandCardsMenu({
	onOpenCard,
	onOpenBrandKit,
}: {
	onOpenCard: (kind: BrandCardKind) => void;
	onOpenBrandKit: () => void;
}) {
	const t = useScopedT("timeline");
	const [open, setOpen] = useState(false);
	const { cards } = useBrandCards();
	const has = (kind: BrandCardKind) => cards.some((c) => c.kind === kind);

	const row = (icon: React.ReactNode, title: string, hint: string, onClick: () => void) => (
		<button
			type="button"
			className={styles.recMenuRow}
			onClick={() => {
				setOpen(false);
				onClick();
			}}
		>
			{icon}
			<span style={{ display: "flex", flexDirection: "column", gap: 1 }}>
				<span style={{ fontWeight: 600 }}>{title}</span>
				<span style={{ fontSize: 12, color: "var(--muted)" }}>{hint}</span>
			</span>
		</button>
	);
	const titleCard = t("brandCards.titleCard");
	const endCard = t("brandCards.endCard");

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<Tooltip content={t("brandCards.menu")}>
				<PopoverTrigger asChild>
					<button type="button" className={styles.tlToolBtn} aria-label={t("brandCards.menu")}>
						<Presentation size={16} />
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
					style={{ position: "relative", bottom: "auto", width: 260 }}
				>
					{row(
						<Clapperboard size={16} style={{ flexShrink: 0 }} />,
						has("title")
							? t("brandCards.editCard", { card: titleCard })
							: t("brandCards.addCard", { card: titleCard }),
						t("brandCards.titleCardHint"),
						() => onOpenCard("title"),
					)}
					{row(
						<Flag size={16} style={{ flexShrink: 0 }} />,
						has("end")
							? t("brandCards.editCard", { card: endCard })
							: t("brandCards.addCard", { card: endCard }),
						t("brandCards.endCardHint"),
						() => onOpenCard("end"),
					)}
					{row(
						<Palette size={16} style={{ flexShrink: 0 }} />,
						t("brandCards.kitTitle"),
						t("brandCards.kitHint"),
						onOpenBrandKit,
					)}
				</div>
			</PopoverContent>
		</Popover>
	);
}
