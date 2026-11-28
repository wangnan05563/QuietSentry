// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { clearLegalStatus, readLegalStatus, saveLegalStatus } from "./firstRun";

describe("首次启动合法用途状态", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("没有记录时必须回到待确认", () => {
    expect(readLegalStatus()).toBe("pending");
  });

  it("确认后持久化 accepted", () => {
    saveLegalStatus("accepted");
    expect(readLegalStatus()).toBe("accepted");
  });

  it("拒绝后持久化 declined", () => {
    saveLegalStatus("declined");
    expect(readLegalStatus()).toBe("declined");
  });

  it("非法值不会被当成已确认", () => {
    window.localStorage.setItem("quietsentry.console.legal-use.v1", "yes");
    expect(readLegalStatus()).toBe("pending");
  });

  it("清除记录后重新显示说明页", () => {
    saveLegalStatus("accepted");
    clearLegalStatus();
    expect(readLegalStatus()).toBe("pending");
  });
});
