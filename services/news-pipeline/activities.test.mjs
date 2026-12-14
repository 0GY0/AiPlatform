import { describe, expect, it } from "vitest";
import { parseDateRange } from "./build.mjs";

describe("activity date range", () => {
  it("parses full ranges with year on both sides", () => {
    expect(
      parseDateRange(
        "北京时间 2026 年 11 月 20 日 12:00 至 2026 年 12 月 21 日 23:59",
        "2026-12-14",
      ),
    ).toEqual({ start: "2026-11-20", end: "2026-12-21" });
  });

  it("inherits the start year when the end omits it", () => {
    expect(
      parseDateRange("活动投稿时间：2026 年 12 月 14 日 - 12 月 27 日", "2026-12-14"),
    ).toEqual({ start: "2026-12-14", end: "2026-12-27" });
  });

  it("rolls the end year across new year", () => {
    expect(
      parseDateRange("2026 年 12 月 20 日 至 1 月 5 日", "2026-12-14"),
    ).toEqual({ start: "2026-12-20", end: "2027-01-05" });
  });

  it("uses the latest end across multiple sub-periods", () => {
    expect(
      parseDateRange(
        "活动投稿时间：2026 年 12 月 14 日 - 12 月 27 日 上新福利：2026 年 12 月 14 日 00:00 至 12 月 20 日 23:59",
        "2026-12-14",
      ),
    ).toEqual({ start: "2026-12-14", end: "2026-12-27" });
  });

  it("parses ranges starting from 即日起", () => {
    expect(parseDateRange("投稿时间：即日起-12月20日", "2026-12-14")).toEqual({
      start: "2026-12-14",
      end: "2026-12-20",
    });
    expect(
      parseDateRange("投稿时间 ｜即日起至 12 月 20 日", "2026-12-14"),
    ).toEqual({ start: "2026-12-14", end: "2026-12-20" });
  });

  it("parses month-day ranges without year", () => {
    expect(parseDateRange("12 月 14 日 ~ 12 月 22 日", "2026-12-14")).toEqual({
      start: "2026-12-14",
      end: "2026-12-22",
    });
  });

  it("ignores single-sided dates and clock times", () => {
    expect(
      parseDateRange("天猫超市卡有效期至 2030 年 5 月，请于当日 23:59 前使用", "2026-12-14"),
    ).toBeNull();
    expect(parseDateRange("开奖时间：2026年12月31日前", "2026-12-14")).toBeNull();
  });
});
