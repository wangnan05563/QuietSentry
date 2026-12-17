import { describe, expect, it, vi } from "vitest";
import { createCameraNodeService, NODE_STOP_DEADLINE_MS } from "./cameraNodeService";

function adapter() {
  return {
    listen: vi.fn(),
    stopListening: vi.fn(),
    registerMdns: vi.fn(),
    unregisterMdns: vi.fn(),
  };
}

describe("PC 摄像头节点服务默认关闭（NFR-PCM-S7）", () => {
  it("默认关闭：不监听端口、不注册 mDNS、无 UPnP/NAT 穿透", () => {
    const a = adapter();
    const service = createCameraNodeService(a);
    const state = service.getState();
    expect(state).toMatchObject({ enabled: false, port: null, mdnsRegistered: false, enabledBy: null, upnpEnabled: false, natTraversal: "disabled" });
    expect(a.listen).not.toHaveBeenCalled();
    expect(a.registerMdns).not.toHaveBeenCalled();
  });

  it("仅本机用户显式开启可启动（端口在 8080-8099 范围并注册 mDNS）", () => {
    const a = adapter();
    const service = createCameraNodeService(a, { port: 8081 });
    expect(service.enable({ byUser: false, at: 1000 }).enabled).toBe(false);
    expect(a.listen).not.toHaveBeenCalled();
    const on = service.enable({ byUser: true, at: 2000 });
    expect(on).toMatchObject({ enabled: true, port: 8081, mdnsRegistered: true, enabledBy: "local-user", startedAt: 2000 });
    expect(a.listen).toHaveBeenCalledWith(8081);
    expect(a.registerMdns).toHaveBeenCalledTimes(1);
    // 重复开启幂等
    service.enable({ byUser: true, at: 3000 });
    expect(a.listen).toHaveBeenCalledTimes(1);
  });

  it("停止节点 1s 内关闭监听端口并注销 mDNS", () => {
    const a = adapter();
    const service = createCameraNodeService(a);
    service.enable({ byUser: true, at: 1000 });
    const off = service.disable(5000);
    expect(a.stopListening).toHaveBeenCalledTimes(1);
    expect(a.unregisterMdns).toHaveBeenCalledTimes(1);
    expect(off).toMatchObject({
      enabled: false,
      port: null,
      mdnsRegistered: false,
      stoppedAt: 5000,
      portClosedAt: 5000,
      mdnsUnregisteredAt: 5000,
      stopWithinDeadline: true,
    });
    expect(NODE_STOP_DEADLINE_MS).toBe(1000);
    // 重复关闭无副作用
    service.disable(6000);
    expect(a.stopListening).toHaveBeenCalledTimes(1);
  });

  it("端口越界拒绝开启；永不启用 UPnP/NAT 穿透", () => {
    const a = adapter();
    const service = createCameraNodeService(a, { port: 9000 });
    expect(() => service.enable({ byUser: true, at: 1 })).toThrow(/允许范围/);
    expect(service.getState().enabled).toBe(false);
    expect(service.requestUpnpMapping()).toBe(false);
    expect(service.hasTouchedUpnp()).toBe(false);
    expect(service.getState()).toMatchObject({ upnpEnabled: false, natTraversal: "disabled" });
  });

  it("停止时即使底层注销异常也保持关闭态并记账", () => {
    const a = adapter();
    a.stopListening.mockImplementation(() => {
      throw new Error("socket busy");
    });
    const service = createCameraNodeService(a);
    service.enable({ byUser: true, at: 100 });
    expect(() => service.disable(200)).toThrow("socket busy");
    expect(service.getState().enabled).toBe(false);
    expect(service.getState().portClosedAt).toBe(200);
  });
});