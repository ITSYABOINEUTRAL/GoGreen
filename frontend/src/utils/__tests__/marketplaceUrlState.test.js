import { describe, expect, it } from "vitest";
import { parseMarketplaceUrl, serializeMarketplaceUrl } from "../marketplaceUrlState";

describe("marketplace URL state", () => {
  it("round trips supported filters and keeps unrelated parameters", () => {
    const query = serializeMarketplaceUrl("campaign=spring&category=old", {
      search: "tomatoes", category: "vegetables", minPrice: 2.5, available: false,
    });
    expect(query).toContain("campaign=spring");
    expect(parseMarketplaceUrl(query)).toEqual({
      search: "tomatoes", category: "vegetables", minPrice: 2.5, available: false,
    });
  });

  it("ignores invalid numeric, boolean, and oversized values", () => {
    expect(parseMarketplaceUrl("minPrice=NaN&maxPrice=-&available=maybe&grade=" + "x".repeat(101)))
      .toEqual({});
  });
});
