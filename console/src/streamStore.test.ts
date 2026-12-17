import { describe, expect, it } from "vitest";
import { buildMjpegEndpoint, fallbackStream, streamProfile } from "./streamStore";

describe("主/子/自动码流", () => {
  it("主码流为 640x480，子码流为 320x240（MJPEG 分析帧口径）", () => {
    expect(streamProfile("main").resolution).toBe("640×480");
    expect(streamProfile("sub").resolution).toBe("320×240");
    expect(streamProfile("auto").label).toBe("自动码流");
  });

  it("主码流首帧失败回退子码流", () => {
    expect(fallbackStream("main", true)).toBe("sub");
    expect(fallbackStream("main", false)).toBe("main");
    expect(fallbackStream("sub", true)).toBe("sub");
    expect(fallbackStream("auto", true)).toBe("auto");
  });

  it("MJPEG 端点走设备实际存在的 /api/live", () => {
    expect(buildMjpegEndpoint("192.168.1.10", 8443, "auto").url).toBe(
      "https://192.168.1.10:8443/api/live?quality=auto",
    );
  });

  it("边界与设备端一致为 quietsentry-frame（不是 qs-frame，也不带多余横线）", () => {
    const endpoint = buildMjpegEndpoint("192.168.1.10", 8443, "main");
    expect(endpoint.contentType).toBe("multipart/x-mixed-replace; boundary=quietsentry-frame");
    expect(endpoint.url).toBe("https://192.168.1.10:8443/api/live?quality=main");
  });
});
