import { useEffect, useRef, useState } from "react";
import { Pause, Play, RefreshCw } from "lucide-react";
import { IconButton } from "./ui/IconButton";
import {
  clipFailureText,
  clipPartWindow,
  clipTotalSeconds,
  combinedClipTime,
  initialClipParts,
  seekOnClipTimeline,
  type ClipPartPlan,
} from "./clipPlayer";
import type { ClipPart } from "./clipStore";
import { cleanupRealClips, loadRealClip, type RealClipSource } from "./realDeviceClip";

interface PlayablePart extends ClipPartPlan, RealClipSource {
  mediaDuration?: number;
  startOffset?: number;
}

interface RealClipPlayerProps {
  host: string;
  port: number;
  eventId: number;
  prevSeconds: number;
  mainStartSeconds?: number;
  defaultMainSeconds?: number;
  onMainDuration?: (seconds: number) => void;
}

function partLabel(part: ClipPart): string {
  return part === "prev" ? "前片" : "主片段";
}

function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const minutes = Math.floor(safe / 60);
  const rest = safe - minutes * 60;
  return `${minutes}:${rest.toFixed(1).padStart(4, "0")}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 真机片段播放器：先下载 main/prev 到临时缓存，再通过 Tauri asset 协议交给 <video>。
 * asset 协议支持 Range，因此拖动只读取需要的字节；配对令牌不进入 WebView。
 */
export function RealClipPlayer({
  host,
  port,
  eventId,
  prevSeconds,
  mainStartSeconds = 0,
  defaultMainSeconds = 12,
  onMainDuration,
}: RealClipPlayerProps) {
  const [parts, setParts] = useState<PlayablePart[]>([]);
  const [active, setActive] = useState(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [warning, setWarning] = useState("");
  const [playing, setPlaying] = useState(false);
  const [localTime, setLocalTime] = useState(0);
  const [reload, setReload] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const pathsRef = useRef<string[]>([]);
  const activeRef = useRef(0);
  const partsRef = useRef<PlayablePart[]>([]);
  const pendingSeekRef = useRef<number | null>(null);
  const pendingPlayRef = useRef(false);

  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  useEffect(() => {
    partsRef.current = parts;
  }, [parts]);

  useEffect(() => {
    let cancelled = false;
    const paths: string[] = [];
    pathsRef.current = [];
    setStatus("loading");
    setError("");
    setWarning("");
    setParts([]);
    setActive(0);
    activeRef.current = 0;
    setLocalTime(0);
    setPlaying(false);
    pendingSeekRef.current = null;
    pendingPlayRef.current = false;

    const plan = initialClipParts(prevSeconds, defaultMainSeconds);
    const loadOne = async (part: ClipPartPlan): Promise<PlayablePart | null> => {
      try {
        const source = await loadRealClip(host, port, eventId, part.part);
        if (cancelled) {
          void cleanupRealClips([source.filePath]);
          return null;
        }
        paths.push(source.filePath);
        pathsRef.current = [...paths];
        return { ...part, ...source };
      } catch (reason) {
        if (!cancelled) {
          const message = clipFailureText(reason);
          if (part.part === "prev") setWarning(`前片不可用，仅播放主片段：${message}`);
          else setError(`主片段加载失败：${message}`);
        }
        return null;
      }
    };

    void (async () => {
      const results = await Promise.all(plan.map((part) => loadOne(part)));
      if (cancelled) return;
      const loaded = results.filter((part): part is PlayablePart => Boolean(part));
      const main = loaded.find((part) => part.part === "main");
      if (!main) {
        setStatus("error");
        setError((current) => current || "设备未返回可播放的主片段。");
        return;
      }
      setParts(loaded);
      partsRef.current = loaded;
      setActive(0);
      activeRef.current = 0;
      setLocalTime(0);
      setStatus("ready");
    })();

    return () => {
      cancelled = true;
      const cached = pathsRef.current;
      pathsRef.current = [];
      if (cached.length > 0) void cleanupRealClips(cached);
    };
  }, [host, port, eventId, prevSeconds, mainStartSeconds, defaultMainSeconds, reload]);

  const totalSeconds = clipTotalSeconds(parts);
  const currentSeconds = combinedClipTime(parts, active, localTime);
  const activePart = parts[active];

  const goTo = (seconds: number, autoplay = false) => {
    const currentParts = partsRef.current;
    if (currentParts.length === 0) return;
    const target = seekOnClipTimeline(currentParts, seconds);
    setLocalTime(target.localSeconds);
    if (target.index !== activeRef.current) {
      pendingSeekRef.current = target.localSeconds;
      pendingPlayRef.current = autoplay;
      setActive(target.index);
      return;
    }
    const video = videoRef.current;
    if (video) {
      video.currentTime = (activePart?.startOffset ?? 0) + target.localSeconds;
      if (autoplay) void video.play().catch((reason) => setError(clipFailureText(reason)));
    }
  };

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video || status !== "ready") return;
    if (playing) {
      video.pause();
      return;
    }
    if (video.ended && activeRef.current === partsRef.current.length - 1) {
      goTo(0, true);
      return;
    }
    void video.play().catch((reason) => setError(clipFailureText(reason)));
  };

  const onLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video) return;
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const partWindow = duration > 0
      ? clipPartWindow(
          activePart?.part ?? "main",
          duration,
          activePart?.durationSeconds ?? duration,
          mainStartSeconds,
        )
      : {
          durationSeconds: activePart?.durationSeconds ?? 0,
          startOffset: activePart?.part === "main" ? mainStartSeconds : 0,
        };
    const playable = partWindow.durationSeconds;
    const startOffset = partWindow.startOffset;
    if (duration > 0) {
      if (activePart?.part === "main") onMainDuration?.(playable);
      setParts((current) =>
        current.map((part, index) =>
          index === activeRef.current
            ? { ...part, durationSeconds: playable, mediaDuration: duration, startOffset }
            : part,
        ),
      );
    }
    if (pendingSeekRef.current !== null) {
      const seek = Math.min(pendingSeekRef.current, playable);
      pendingSeekRef.current = null;
      video.currentTime = startOffset + Math.max(0, seek);
    } else if (startOffset > 0) {
      // 设备返回的 prev 是整个 30 秒分片；事件清单只要尾部 N 秒，不能把整段都播出去。
      video.currentTime = startOffset;
    }
    if (pendingPlayRef.current) {
      pendingPlayRef.current = false;
      void video.play().catch((reason) => setError(clipFailureText(reason)));
    }
  };

  const onEnded = () => {
    const next = activeRef.current + 1;
    if (next < partsRef.current.length) {
      pendingSeekRef.current = 0;
      pendingPlayRef.current = true;
      setLocalTime(0);
      setActive(next);
      return;
    }
    setPlaying(false);
    const last = partsRef.current[partsRef.current.length - 1];
    if (last) setLocalTime(last.durationSeconds);
  };

  if (status === "loading") {
    return (
      <div className="clip-player">
        <div className="clip-player-state">
          <span className="clip-spinner" aria-hidden="true" />
          正在通过安全通道加载真实片段…
        </div>
      </div>
    );
  }

  if (status === "error") {
    return (
      <div className="clip-player">
        <div className="notice danger">{error}</div>
        <IconButton
          icon={RefreshCw}
          label="重新读取片段"
          description="重新通过安全通道下载 main 与 prev 片段"
          onClick={() => setReload((value) => value + 1)}
        />
      </div>
    );
  }

  return (
    <div className="clip-player">
      <div className="clip-player-head">
        <strong>真实片段</strong>
        <span>{parts.map((part) => partLabel(part.part)).join(" → ")}</span>
      </div>
      {warning && <div className="notice warn">{warning}</div>}
      {error && <div className="notice danger">{error}</div>}
      {activePart && (
        <>
          <video
            key={`${activePart.part}-${activePart.url}`}
            ref={videoRef}
            className="clip-video"
            src={activePart.url}
            preload="metadata"
            onLoadedMetadata={onLoadedMetadata}
            onTimeUpdate={(event) =>
              setLocalTime(
                Math.max(
                  0,
                  Math.min(
                    event.currentTarget.currentTime - (activePart?.startOffset ?? 0),
                    activePart?.durationSeconds ?? 0,
                  ),
                ),
              )
            }
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={onEnded}
            onError={() => setError("片段解码失败：浏览器无法播放该 MP4；文件可能损坏或编码不受支持。")}
          />
          <div className="clip-player-controls">
            <IconButton
              icon={playing ? Pause : Play}
              label={playing ? "暂停" : "播放"}
              description={playing ? "暂停真实片段播放" : "播放已缓存的真实片段"}
              tone="primary"
              onClick={togglePlay}
            />
            <input
              className="clip-seek"
              type="range"
              min="0"
              max={Math.max(totalSeconds, 0.1)}
              step="0.1"
              value={Math.min(currentSeconds, totalSeconds)}
              aria-label="片段播放进度"
              onChange={(event) => goTo(Number(event.target.value))}
            />
            <span className="clip-time">
              {formatTime(currentSeconds)} / {formatTime(totalSeconds)}
            </span>
          </div>
          <div className="clip-player-meta">
            <span>
              {parts
                .map((part) => `${partLabel(part.part)} ${formatTime(part.durationSeconds)}`)
                .join(" · ")}
            </span>
            <span>{formatBytes(parts.reduce((sum, part) => sum + part.byteLength, 0))} · 本地缓存播放</span>
          </div>
        </>
      )}
    </div>
  );
}
