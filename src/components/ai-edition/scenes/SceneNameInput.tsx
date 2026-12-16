import { type CSSProperties, useEffect, useRef, useState } from "react";
import { MAX_SCENE_NAME_LENGTH } from "@/lib/ai-edition/document/scenes";

/** A scene's name, typed in place. Enter or leaving the field keeps it, Escape puts the old one
 *  back, and an empty name goes back to the placeholder ("Scene 2"). */
export function SceneNameInput({
	name,
	placeholder,
	ariaLabel,
	onCommit,
	onDone,
	autoFocus,
	disabled,
	className,
	style,
}: {
	name: string | null;
	placeholder: string;
	ariaLabel: string;
	onCommit: (name: string) => void;
	/** The field was left, whether or not the name changed. */
	onDone?: () => void;
	autoFocus?: boolean;
	disabled?: boolean;
	className?: string;
	style?: CSSProperties;
}) {
	const [draft, setDraft] = useState(name ?? "");
	const reverting = useRef(false);
	useEffect(() => setDraft(name ?? ""), [name]);
	return (
		<input
			type="text"
			className={className}
			style={style}
			value={draft}
			placeholder={placeholder}
			aria-label={ariaLabel}
			maxLength={MAX_SCENE_NAME_LENGTH}
			autoFocus={autoFocus}
			disabled={disabled}
			onFocus={(e) => e.currentTarget.select()}
			onChange={(e) => setDraft(e.target.value)}
			onBlur={() => {
				if (reverting.current) {
					reverting.current = false;
					setDraft(name ?? "");
				} else {
					setDraft(draft.trim());
					if (draft.trim() !== (name ?? "")) onCommit(draft.trim());
				}
				onDone?.();
			}}
			onKeyDown={(e) => {
				// Natively too: the editor's shortcuts and a dialog's Escape listen above React.
				e.nativeEvent.stopPropagation();
				e.stopPropagation();
				if (e.key === "Enter" && !e.nativeEvent.isComposing) {
					e.currentTarget.blur();
				} else if (e.key === "Escape") {
					reverting.current = true;
					e.currentTarget.blur();
				}
			}}
		/>
	);
}
