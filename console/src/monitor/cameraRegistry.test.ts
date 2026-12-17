import { describe, expect, it } from "vitest";
import { CAMERA_RECOVERY_DETECT_MS, createCameraRegistry } from "./cameraRegistry";

describe("摄像头设备枚举管理（NFR-PCM-12）", () => {
  it("首次枚举建立列表并自动选中第一个可用设备", () => {
    const registry = createCameraRegistry();
    const changes = registry.sync(
      [
        { id: "cam-1", label: "集成摄像头", kind: "builtin" },
        { id: "cam-2", label: "USB 摄像头", kind: "usb", error: "permission_denied" },
      ],
      1000,
    );
    expect(changes.added).toEqual(["cam-1", "cam-2"]);
    expect(changes.activeId).toBe("cam-1");
    const snapshot = registry.snapshot();
    expect(snapshot.connectedCount).toBe(2);
    expect(snapshot.availableCount).toBe(1);
    expect(registry.get("cam-2")?.health).toBe("permission_denied");
    expect(registry.get("cam-2")?.kind).toBe("usb");
  });

  it("USB 拔出标记 disconnected，5s 内重插视为热恢复并保留记录", () => {
    const registry = createCameraRegistry();
    registry.sync([{ id: "cam-1", label: "内置" }], 0);
    const detached = registry.sync([], 2000);
    expect(detached.changed).toContain("cam-1");
    expect(registry.get("cam-1")).toMatchObject({ health: "disconnected", detachedAt: 2000 });
    expect(detached.activeId).toBeNull();
    const replugged = registry.sync([{ id: "cam-1", label: "内置" }], 2000 + CAMERA_RECOVERY_DETECT_MS);
    expect(replugged.recovered).toEqual(["cam-1"]);
    expect(registry.get("cam-1")).toMatchObject({ health: "available", detachedAt: null });
    expect(replugged.activeId).toBe("cam-1");
  });

  it("当前设备权限被拒时自动切换备用设备；无可用设备时 activeId 为 null", () => {
    const registry = createCameraRegistry();
    registry.sync(
      [
        { id: "a", label: "A" },
        { id: "b", label: "B" },
      ],
      0,
    );
    registry.select("a");
    const changes = registry.sync(
      [
        { id: "a", label: "A", error: "permission_denied" },
        { id: "b", label: "B" },
      ],
      1000,
    );
    expect(changes.activeId).toBe("b");
    expect(registry.get("a")?.health).toBe("permission_denied");
    expect(registry.select("a")).toBe(false);
    const none = registry.sync([{ id: "a", label: "A", error: "in_use" }], 2000);
    expect(none.activeId).toBeNull();
    expect(registry.select("b")).toBe(false);
  });

  it("requestRecovery 返回待重试设备，异常枚举错误映射为权限/占用", () => {
    const registry = createCameraRegistry();
    registry.sync([{ id: "a", label: "A" }], 0);
    registry.sync([], 1000);
    registry.sync([{ id: "b", label: "B", error: "in_use" }], 1000);
    expect(registry.requestRecovery().sort()).toEqual(["a", "b"]);
    expect(registry.get("a")?.detachedAt).toBeNull();
  });

  it("空 id 或空 label 被兜底过滤/命名", () => {
    const registry = createCameraRegistry();
    const changes = registry.sync([{ id: " ", label: "x" }, { id: "c", label: "  " }], 0);
    expect(changes.added).toEqual(["c"]);
    expect(registry.get("c")?.label).toBe("摄像头 c");
  });
});