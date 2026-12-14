import { describe, expect, it } from "vitest";
import { categorize } from "./build.mjs";

describe("news category rules", () => {
  it("classifies agent campaign posts as event", () => {
    expect(
      categorize("MiniMax 编程挑战赛开启，瓜分百万 Token 额度", ""),
    ).toBe("event");
    expect(categorize("Qoder 邀请有礼：邀请好友赠送 1000 积分", "")).toBe(
      "event",
    );
    expect(
      categorize("OpenAI Developer Hackathon 2027 registration opens", ""),
    ).toBe("event");
    expect(categorize("即梦 AI 创作大赛启动，奖品池 50 万元", "")).toBe(
      "event",
    );
  });

  it("keeps regular release news out of event", () => {
    expect(categorize("OpenAI 发布 GPT-5.2，推理成本下降 40%", "")).toBe(
      "model",
    );
    expect(categorize("AI 模型首次实现大脑活动实时解码", "")).toBe("model");
    expect(categorize("欧盟通过人工智能法案修订版", "")).toBe("policy");
  });
});
