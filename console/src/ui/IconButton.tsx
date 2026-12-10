import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type FocusEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { LoaderCircle, type LucideIcon } from "lucide-react";
import "./iconButton.css";

export type IconButtonTone = "default" | "primary" | "danger" | "ghost" | "overlay";
export type IconButtonSize = "xs" | "sm" | "md" | "lg";

export interface IconButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "title"> {
  /** 开源图标库（lucide-react）中的图标组件。 */
  icon: LucideIcon;
  /** 按钮名称，用于悬浮提示第一行与读屏。 */
  label: string;
  /** 按钮功能，用于悬浮提示第二行。 */
  description: string;
  tone?: IconButtonTone;
  size?: IconButtonSize;
  /** 当前选中/激活态，会同步 aria-pressed。 */
  active?: boolean;
  /** 右上角计数或状态点。 */
  badge?: number | string | null;
  /** 长任务进行中：显示旋转图标并保持禁用，避免丢失“正在处理”的反馈。 */
  busy?: boolean;
  iconSize?: number;
  strokeWidth?: number;
}

interface TooltipState {
  left: number;
  top: number;
  below: boolean;
}

interface RippleState {
  key: number;
  x: number;
  y: number;
  size: number;
}

const iconSizes: Record<IconButtonSize, number> = { xs: 15, sm: 17, md: 19, lg: 21 };

/**
 * 统一图标按钮：无可见文字、开源图标、悬浮显示“名称 + 功能”、按下水波与回弹动画。
 * 读屏名称由 aria-label 提供；sr-only 文本保留可检索的名称，便于自动化测试与键盘定位。
 */
export function IconButton({
  icon: IconComponent,
  label,
  description,
  tone = "default",
  size = "md",
  active,
  badge,
  busy = false,
  iconSize,
  strokeWidth = 1.9,
  className = "",
  onClick,
  onFocus,
  onBlur,
  disabled,
  ...rest
}: IconButtonProps) {
  const isDisabled = Boolean(disabled || busy);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const [ripple, setRipple] = useState<RippleState | null>(null);
  const [pulse, setPulse] = useState(0);
  const tooltipId = useId();

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  useEffect(() => () => clearTimer(), []);

  useEffect(() => {
    if (!tooltip) return;
    const hide = () => setTooltip(null);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [tooltip]);

  const placeTooltip = () => {
    const node = wrapRef.current;
    if (!node || typeof window === "undefined") return;
    const rect = node.getBoundingClientRect();
    const half = 150;
    const left = Math.min(Math.max(rect.left + rect.width / 2, half + 10), window.innerWidth - half - 10);
    const below = rect.top < 110;
    setTooltip({ left, top: below ? rect.bottom + 10 : rect.top - 10, below });
  };

  const showTooltip = (delay = 320) => {
    clearTimer();
    timerRef.current = window.setTimeout(placeTooltip, delay);
  };

  const hideTooltip = () => {
    clearTimer();
    setTooltip(null);
  };

  const scheduleHide = (delay = 120) => {
    clearTimer();
    hideTimerRef.current = window.setTimeout(() => setTooltip(null), delay);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (isDisabled) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const sizePx = Math.max(rect.width, rect.height) * 1.5;
    setRipple({
      key: Date.now(),
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
      size: sizePx,
    });
    hideTooltip();
  };

  const handleFocus = (event: FocusEvent<HTMLButtonElement>) => {
    // 仅键盘聚焦展示提示；鼠标按下产生的 focus 不应把刚隐藏的提示又弹回来。
    if (event.currentTarget.matches(":focus-visible")) showTooltip(0);
    onFocus?.(event);
  };

  const handleBlur = (event: FocusEvent<HTMLButtonElement>) => {
    hideTooltip();
    onBlur?.(event);
  };

  return (
    <span
      ref={wrapRef}
      className="ui-icon-button-wrap"
      onPointerEnter={() => showTooltip()}
      onPointerLeave={() => scheduleHide()}
    >
      <button
        {...rest}
        type={rest.type ?? "button"}
        className={[
          "ui-icon-button",
          `ui-icon-button--${tone}`,
          `ui-icon-button--${size}`,
          active ? "is-active" : "",
          busy ? "is-busy" : "",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
        disabled={isDisabled}
        aria-busy={busy || undefined}
        aria-label={`${label}：${description}${busy ? "（进行中）" : ""}`}
        aria-pressed={typeof active === "boolean" ? active : undefined}
        aria-describedby={tooltip ? tooltipId : undefined}
        onPointerDown={(event) => {
          handlePointerDown(event);
          rest.onPointerDown?.(event);
        }}
        onClick={(event) => {
          setPulse((current) => current + 1);
          hideTooltip();
          onClick?.(event);
        }}
        onFocus={handleFocus}
        onBlur={handleBlur}
      >
        <span className="ui-icon-button__surface" aria-hidden="true">
          <span key={`${pulse}-${busy ? "busy" : "idle"}`} className={`ui-icon-button__glyph ${pulse > 0 ? "is-pulsing" : ""}`}>
            {busy ? (
              <LoaderCircle
                className="ui-icon-button__spinner"
                size={iconSize ?? iconSizes[size]}
                strokeWidth={2.2}
              />
            ) : (
              <IconComponent size={iconSize ?? iconSizes[size]} strokeWidth={strokeWidth} />
            )}
          </span>
          {ripple && (
            <span
              key={ripple.key}
              className="ui-icon-button__ripple"
              style={
                {
                  left: `${ripple.x}px`,
                  top: `${ripple.y}px`,
                  "--ripple-size": `${ripple.size}px`,
                } as CSSProperties
              }
              onAnimationEnd={() => setRipple(null)}
            />
          )}
        </span>
        <span className="sr-only">{label}</span>
        {badge !== null && badge !== undefined && badge !== "" && badge !== 0 && (
          <span className="ui-icon-button__badge">{badge}</span>
        )}
      </button>
      {tooltip &&
        createPortal(
          <div
            id={tooltipId}
            role="tooltip"
            className={`ui-icon-button-tooltip ${tooltip.below ? "is-below" : "is-above"}`}
            style={{ left: tooltip.left, top: tooltip.top }}
          >
            <strong>{label}</strong>
            <span>{description}{busy ? " · 进行中…" : ""}</span>
          </div>,
          document.body,
        )}
    </span>
  );
}
