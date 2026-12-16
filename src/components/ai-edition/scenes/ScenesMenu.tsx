// The timeline toolbar's Scenes button: name the project's scenes, start a new one at the
// playhead, or join one to the scene before it.

import { Film, Merge, SeparatorVertical } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip } from "@/components/ui/tooltip";
import { useScopedT } from "@/contexts/I18nContext";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { formatSec } from "@/lib/ai-edition/timeline/format";
import styles from "../v4/EditorShellV4.module.css";
import { SceneNameInput } from "./SceneNameInput";
import { useScenes } from "./useScenes";

export function ScenesMenu() {
	const t = useScopedT("timeline");
	const [open, setOpen] = useState(false);
	const { scenes, rename, startAt, joinToPrevious } = useScenes();

	const startHere = async () => {
		if (!(await startAt(useProjectStore.getState().currentTimeSec))) {
			toast.info(t("scenes.cannotStartHere"));
		}
	};

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<Tooltip content={t("scenes.menu")}>
				<PopoverTrigger asChild>
					<button type="button" className={styles.tlToolBtn} aria-label={t("scenes.menu")}>
						<Film size={16} />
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
					<div style={{ maxHeight: 260, overflowY: "auto" }}>
						{scenes.map((scene) => {
							const fallback = t("scenes.numbered", { number: scene.number });
							const label = scene.name ?? fallback;
							return (
								<div key={scene.id} className={styles.sceneRow} data-testid="scene-row">
									<SceneNameInput
										className={styles.sceneNameInput}
										name={scene.name}
										placeholder={fallback}
										ariaLabel={t("scenes.nameOf", { scene: fallback })}
										onCommit={(name) => void rename(scene.id, name)}
									/>
									<span className={styles.sceneDuration}>{formatSec(scene.durationSec)}</span>
									<button
										type="button"
										className={styles.tlToolBtn}
										// Kept in place on the first scene, so the rows line up.
										style={scene.number === 1 ? { visibility: "hidden" } : undefined}
										title={t("scenes.joinToPrevious")}
										aria-label={`${t("scenes.joinToPrevious")}: ${label}`}
										onClick={() => void joinToPrevious(scene.id)}
									>
										<Merge size={15} />
									</button>
								</div>
							);
						})}
					</div>
					<button type="button" className={styles.recMenuRow} onClick={() => void startHere()}>
						<SeparatorVertical size={16} style={{ flexShrink: 0 }} />
						<span style={{ display: "flex", flexDirection: "column", gap: 1 }}>
							<span style={{ fontWeight: 600 }}>{t("scenes.startHere")}</span>
							<span style={{ fontSize: 12, color: "var(--muted)" }}>
								{t("scenes.startHereHint")}
							</span>
						</span>
					</button>
				</div>
			</PopoverContent>
		</Popover>
	);
}
