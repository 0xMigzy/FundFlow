import { describe, expect, it } from "vitest";

import { navIndex, navTransition } from "./nav";

describe("navTransition", () => {
  it("slides forward along the journey and back against it", () => {
    expect(navTransition("/", "/scan")).toEqual(["nav-forward"]);
    expect(navTransition("/scan", "/earn?coin=SOL")).toEqual(["nav-forward"]);
    expect(navTransition("/earn", "/portfolio")).toEqual(["nav-forward"]);
    expect(navTransition("/portfolio", "/")).toEqual(["nav-back"]);
    expect(navTransition("/earn", "/scan?tab=perp")).toEqual(["nav-back"]);
  });

  it("doesn't slide within a page or to pages outside the journey", () => {
    expect(navTransition("/scan", "/scan?tab=perp")).toBeUndefined();
    expect(navTransition("/scan", "/methodology")).toBeUndefined();
    expect(navTransition("/methodology", "/earn")).toBeUndefined();
  });

  it("places nested paths under their page and leaves unknown ones out", () => {
    expect(navIndex("/earn/anything")).toBe(2);
    expect(navIndex("/scanner")).toBe(-1);
  });
});
