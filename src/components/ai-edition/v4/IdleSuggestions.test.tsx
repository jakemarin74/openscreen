// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/contexts/I18nContext", () => ({
	useScopedT: () => (key: string, vars?: Record<string, unknown>) =>
		vars ? `${key}:${Object.values(vars).join(",")}` : key,
}));

import { TooltipProvider } from "@/components/ui/tooltip";
import type { IdleSuggestion } from "@/lib/ai-edition/timeline/idle-stretches";
import { IdleHighlight, IdleSuggestionsButton } from "./IdleSuggestions";

const suggestions: IdleSuggestion[] = [
	{ id: "a", clipId: "c1", startSec: 2.5, endSec: 8.5 },
	{ id: "b", clipId: "c1", startSec: 12, endSec: 16 },
];

function handlers() {
	return { onApply: vi.fn(), onDismiss: vi.fn(), onSeek: vi.fn() };
}

describe("IdleSuggestionsButton", () => {
	it("is hidden when there is nothing to suggest", () => {
		const { container } = render(
			<TooltipProvider>
				<IdleSuggestionsButton suggestions={[]} loading={false} {...handlers()} />
			</TooltipProvider>,
		);
		expect(container).toBeEmptyDOMElement();
	});

	it("shows the count and applies one, dismisses one, or applies all at 4x", () => {
		const h = handlers();
		render(
			<TooltipProvider>
				<IdleSuggestionsButton suggestions={suggestions} loading={false} {...h} />
			</TooltipProvider>,
		);
		fireEvent.click(screen.getByRole("button", { name: "idle.button:2" }));

		fireEvent.click(screen.getAllByRole("button", { name: /idle\.speedUp/ })[0]);
		expect(h.onApply).toHaveBeenLastCalledWith([suggestions[0]], "speed");

		fireEvent.click(screen.getAllByRole("button", { name: /idle\.cut/ })[1]);
		expect(h.onApply).toHaveBeenLastCalledWith([suggestions[1]], "cut");

		fireEvent.click(screen.getAllByRole("button", { name: "idle.dismiss" })[0]);
		expect(h.onDismiss).toHaveBeenCalledWith("a");

		fireEvent.click(screen.getByRole("button", { name: "idle.applyAll:4" }));
		expect(h.onApply).toHaveBeenLastCalledWith(suggestions, "speed");
	});
});

describe("IdleHighlight", () => {
	it("sits on its span, seeks there, and offers the actions", () => {
		const h = handlers();
		render(<IdleHighlight suggestion={suggestions[0]} leftPct={10} widthPct={20} {...h} />);
		const box = screen.getByRole("button", { name: "idle.highlight:6.0 s" });
		expect(box).toHaveStyle({ left: "10%", width: "20%" });
		fireEvent.click(box);
		expect(h.onSeek).toHaveBeenCalledWith(2.5);
		fireEvent.click(screen.getByRole("button", { name: /idle\.cut/ }));
		expect(h.onApply).toHaveBeenCalledWith([suggestions[0]], "cut");
	});
});
