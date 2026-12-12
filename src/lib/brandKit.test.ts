import { describe, expect, it } from "vitest";
import { DEFAULT_BRAND_KIT, isHexColor, normalizeBrandKit } from "./brandKit";

describe("normalizeBrandKit", () => {
	it("falls back to defaults for nothing stored", () => {
		expect(normalizeBrandKit(null)).toEqual(DEFAULT_BRAND_KIT);
		expect(normalizeBrandKit("junk")).toEqual(DEFAULT_BRAND_KIT);
	});

	it("keeps valid fields and replaces bad ones one by one", () => {
		expect(
			normalizeBrandKit({
				logoDataUrl: "data:image/png;base64,AAAA",
				primaryColor: "#112233",
				secondaryColor: "red",
				websiteText: "truepeakapp.com",
				callToActionText: 42,
			}),
		).toEqual({
			logoDataUrl: "data:image/png;base64,AAAA",
			primaryColor: "#112233",
			secondaryColor: DEFAULT_BRAND_KIT.secondaryColor,
			websiteText: "truepeakapp.com",
			callToActionText: "",
		});
	});

	it("refuses a logo that is not an image data URL", () => {
		expect(normalizeBrandKit({ logoDataUrl: "/Users/me/logo.png" }).logoDataUrl).toBeNull();
	});
});

describe("isHexColor", () => {
	it("accepts #rrggbb only", () => {
		expect(isHexColor("#a1B2c3")).toBe(true);
		expect(isHexColor("#abc")).toBe(false);
		expect(isHexColor(null)).toBe(false);
	});
});
