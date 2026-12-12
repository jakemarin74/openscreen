// The brand kit: a logo, two colours and two lines of text that title and end cards are made
// from. A user-level preference, like `userPreferences.ts`, so it follows the user from project
// to project. Kept under its own key rather than inside the preferences object: the logo is a
// data URL and has no business being parsed every time the export folder is read.

const BRAND_KIT_KEY = "openscreen_brand_kit";

/** A stored logo bigger than this is refused: localStorage holds a few MB in all. */
export const MAX_LOGO_DATA_URL_LENGTH = 2_000_000;

export interface BrandKit {
	/** The logo as a `data:image/...` URL (a stored copy, so a moved file never breaks it). */
	logoDataUrl: string | null;
	/** Card background. */
	primaryColor: string;
	/** Second line of text on a card (subtitle, website). */
	secondaryColor: string;
	websiteText: string;
	callToActionText: string;
}

export const DEFAULT_BRAND_KIT: BrandKit = {
	logoDataUrl: null,
	primaryColor: "#1f2a44",
	secondaryColor: "#7dd3fc",
	websiteText: "",
	callToActionText: "",
};

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export function isHexColor(value: unknown): value is string {
	return typeof value === "string" && HEX_COLOR.test(value);
}

function text(value: unknown, fallback: string): string {
	return typeof value === "string" ? value.slice(0, 200) : fallback;
}

/** Any stored value to a valid kit, field by field, so one bad field never loses the rest. */
export function normalizeBrandKit(raw: unknown): BrandKit {
	if (!raw || typeof raw !== "object") return { ...DEFAULT_BRAND_KIT };
	const r = raw as Record<string, unknown>;
	const logo = r.logoDataUrl;
	return {
		logoDataUrl:
			typeof logo === "string" &&
			logo.startsWith("data:image/") &&
			logo.length <= MAX_LOGO_DATA_URL_LENGTH
				? logo
				: null,
		primaryColor: isHexColor(r.primaryColor) ? r.primaryColor : DEFAULT_BRAND_KIT.primaryColor,
		secondaryColor: isHexColor(r.secondaryColor)
			? r.secondaryColor
			: DEFAULT_BRAND_KIT.secondaryColor,
		websiteText: text(r.websiteText, DEFAULT_BRAND_KIT.websiteText),
		callToActionText: text(r.callToActionText, DEFAULT_BRAND_KIT.callToActionText),
	};
}

export function loadBrandKit(): BrandKit {
	try {
		const stored = localStorage.getItem(BRAND_KIT_KEY);
		return normalizeBrandKit(stored ? JSON.parse(stored) : null);
	} catch {
		return { ...DEFAULT_BRAND_KIT };
	}
}

/** Returns false when the browser refused the write (storage full). */
export function saveBrandKit(kit: BrandKit): boolean {
	try {
		localStorage.setItem(BRAND_KIT_KEY, JSON.stringify(normalizeBrandKit(kit)));
		return true;
	} catch {
		return false;
	}
}
