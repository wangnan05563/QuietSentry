import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { IPC_ALLOWLIST, assertAllowedIpcCommand, isAllowedIpcCommand } from "../src/monitor/ipcAllowlist";

const SRC_ROOT = join(process.cwd(), "src");
const INVOKE_PATTERN = /invoke(?:<[^>]*>)?\(\s*["']([a-z0-9_]+)["']/g;

function collectSourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      collectSourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

describe("Tauri IPC 白名单（NFR-PCM-S6）", () => {
  it("前端所有 invoke 调用都在白名单内", () => {
    const called = new Set<string>();
    for (const file of collectSourceFiles(SRC_ROOT)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(INVOKE_PATTERN)) {
        called.add(match[1]);
      }
    }
    expect(called.size).toBeGreaterThan(20);
    const outside = [...called].filter((name) => !isAllowedIpcCommand(name));
    expect(outside, `白名单外调用: ${outside.join(", ")}`).toEqual([]);
  });

  it("白名单不含 shell / fs / 网络类命令", () => {
    for (const name of IPC_ALLOWLIST) {
      expect(name).not.toMatch(/shell|exec|spawn|read_file|write_file|http_request|open_url/);
    }
    expect(IPC_ALLOWLIST.length).toBeGreaterThan(30);
  });

  it("未列入白名单的命令被拒绝", () => {
    expect(() => assertAllowedIpcCommand("run_shell")).toThrow(/E_IPC_NOT_ALLOWED/);
    expect(() => assertAllowedIpcCommand("read_text_file")).toThrow(/E_IPC_NOT_ALLOWED/);
    expect(assertAllowedIpcCommand("real_device_status")).toBe("real_device_status");
  });
});
