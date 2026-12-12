#!/usr/bin/env node
// 四路 MJPEG 端到端延迟与断流采样。仅做测量，不修改被测端。
// 用法: node scripts/measure-four-streams.mjs --config C:\pyfix_tmp\stream-targets.json --minutes 30 --out verify-output/T06736-four-stream.json
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const configPath = getArg("config", "stream-targets.json");
const minutes = Number(getArg("minutes", "30"));
const outPath = getArg("out", "verify-output/T06736-four-stream.json");
const quality = getArg("quality", "sub");
const targets = JSON.parse(await readFile(configPath, "utf8"));
const streams = [];

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

function summarize(name, samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    name,
    count: samples.length,
    p50: Math.round(percentile(sorted, 50)),
    p95: Math.round(percentile(sorted, 95)),
    max: Math.round(sorted[sorted.length - 1] ?? 0),
    over1500: samples.filter((x) => x > 1500).length,
    over3000: samples.filter((x) => x > 3000).length,
  };
}

async function openStream(target) {
  const state = {
    name: target.name,
    port: target.port,
    samples: [],
    frames: 0,
    disconnects: 0,
    lastAt: 0,
    maxGap: 0,
    error: null,
    buffer: Buffer.alloc(0),
  };
  streams.push(state);

  const run = async () => {
    while (true) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15_000);
        const response = await fetch(
          `http://127.0.0.1:${target.port}/api/live?quality=${encodeURIComponent(quality)}`,
          { headers: { "x-auth-token": target.token }, signal: controller.signal },
        );
        clearTimeout(timer);
        if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
        if (!response.body) throw new Error("empty body");

        const reader = response.body.getReader();
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          state.buffer = Buffer.concat([state.buffer, Buffer.from(value)]);
          while (true) {
            const marker = state.buffer.indexOf("X-Timestamp:");
            if (marker < 0) break;
            const headerEnd = state.buffer.indexOf("\r\n\r\n", marker);
            if (headerEnd < 0) break;
            const header = state.buffer.subarray(marker, headerEnd).toString("latin1");
            const match = header.match(/X-Timestamp:\s*(\d+)/i);
            state.buffer = state.buffer.subarray(headerEnd + 4);
            if (!match) continue;
            const now = Date.now();
            const latency = now - Number(match[1]);
            if (latency >= 0 && latency < 60_000) state.samples.push(latency);
            state.frames += 1;
            if (state.lastAt) state.maxGap = Math.max(state.maxGap, now - state.lastAt);
            state.lastAt = now;
          }
        }
      } catch (error) {
        state.disconnects += 1;
        state.error = String(error?.message ?? error);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
  };
  run();
}

for (const target of targets) await openStream(target);
const startedAt = Date.now();
const durationMs = minutes * 60_000;
console.log(`[four-stream] started ${targets.length} streams for ${minutes} min, quality=${quality}`);

while (Date.now() - startedAt < durationMs) {
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  const summary = streams.map((s) => ({
    name: s.name,
    frames: s.frames,
    p95: summarize(s.name, s.samples).p95,
    max: summarize(s.name, s.samples).max,
    disconnects: s.disconnects,
    error: s.error,
  }));
  console.log(`[four-stream] ${Math.round((Date.now() - startedAt) / 1000)}s`, JSON.stringify(summary));
}

const all = streams.flatMap((s) => s.samples);
const report = {
  generatedAt: new Date().toISOString(),
  durationMinutes: minutes,
  quality,
  endpoints: streams.map((s) => ({ name: s.name, port: s.port })),
  aggregate: summarize("all", all),
  streams: streams.map((s) => ({
    ...summarize(s.name, s.samples),
    frames: s.frames,
    disconnects: s.disconnects,
    maxGapMs: s.maxGap,
    lastError: s.error,
  })),
  pass: {
    p95: summarize("all", all).p95 <= 1500,
    max: summarize("all", all).max <= 3000,
 dur: streams.every((s) => s.frames > 0) && all.length > 0,
  },
};
await mkdir(dirname(outPath), { recursive: true });
await writeFile(outPath, JSON.stringify(report, null, 2));
console.log("[four-stream] report", outPath, JSON.stringify(report.pass), "count", all.length);
process.exit(0);
