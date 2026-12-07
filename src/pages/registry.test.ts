import { describe, expect, it } from "vitest";
import { getNavItem, NAV_ITEMS } from "./registry";

describe("navigation registry", () => {
  it("has unique absolute routes", () => {
    const paths = NAV_ITEMS.map((item) => item.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.every((path) => path.startsWith("/"))).toBe(true);
  });

  it("lists boards in sidebar order", () => {
    expect(NAV_ITEMS.map((item) => item.key)).toEqual([
      "home",
      "favorites",
      "models",
      "quota",
      "calendar",
      "launcher",
      "settings",
    ]);
  });

  it("looks up items by key", () => {
    expect(getNavItem("home").path).toBe("/");
    expect(getNavItem("calendar").path).toBe("/calendar");
    expect(getNavItem("quota").label).toBe("额度管家");
  });
});
