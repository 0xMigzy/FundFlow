import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { VenueIcon, venueInitial } from "./venue-icon";

describe("VenueIcon", () => {
  it("shows the CoinGecko logo, lazily, with the venue's name as alt text", () => {
    const html = renderToStaticMarkup(createElement(VenueIcon, { name: "Binance", logo: "https://coin-images.coingecko.com/markets/images/466/small/binance.png" }));
    expect(html).toContain('alt="Binance"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain("size-5");
    expect(html).toContain("sm:size-4");
  });

  it("falls back to the first letter in a neutral circle without a logo", () => {
    const html = renderToStaticMarkup(createElement(VenueIcon, { name: "edgeX", logo: null, besideName: false }));
    expect(html).not.toContain("<img");
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="edgeX"');
    expect(html).toContain(">E</span>");
    expect(html).toContain("bg-muted");
  });

  it("stays out of screen readers' way next to the printed name", () => {
    const html = renderToStaticMarkup(createElement(VenueIcon, { name: "Binance", logo: "https://img/binance.png" }));
    expect(html).toContain('alt="Binance"');
    expect(html).toContain('aria-hidden="true"');
    expect(renderToStaticMarkup(createElement(VenueIcon, { name: "edgeX", logo: null }))).not.toContain('role="img"');
  });

  it("takes the first letter or digit, upper case", () => {
    expect(venueInitial("edgeX")).toBe("E");
    expect(venueInitial("Lighter (Robinhood Chain)")).toBe("L");
    expect(venueInitial("(1) venue")).toBe("1");
    expect(venueInitial("")).toBe("?");
  });
});
