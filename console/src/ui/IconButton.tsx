import {
  forwardRef,
  useEffect,
  useId,
  useLayoutEffect,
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
  /** 按钮功能，用于悬浮提示第二行与读屏描述（aria-describedby）。 */
  description: string;
  tone?: IconButtonTone;
  size?: IconButtonSize;
  /** 仅视觉选中态（is-active），不产生任何 aria 语义。 */
  active?: boolean;
  /** 开关语义，转发为 aria-pressed（用于视图模式、布局这类切换按钮）。 */
  pressed?: boolean;
  /** 当前位置语义，转发为 aria-current（用于侧栏导航）。 */
  current?: "page" | "step" | "location" | "date" | "time" | "true" | "false";
  /** 右上角计数或状态点；0 / 空串 / null 视为不显示。 */
  badge?: number | string | null;
  /** 长任务进行中：显示旋转图标，保留焦点与读屏状态，但阻止再次触发。 */
  busy?: boolean;
  iconSize?: number;
  strokeWidth?: number;
  /** 悬浮提示延迟，毫秒。默认 320。 */
  tooltipDelay?: number;
}

interface TooltipState {
  left: number;
  top: number;
  below: boolean;
  arrow: number;
  measured: boolean;
}

interface RippleState {
  key: number;
  x: number;
  y: number;
  size: number;
}

const ICON_SIZES: Record<IconButtonSize, number> = { xs: 15, sm: 17, md: 19, lg: 21 };

const TOOLTIP_DELAY_MS = 320;
const TOOLTIP_HIDE_MS = 120;
const TOOLTIP_GAP = 10;
const TOOLTIP_VIEWPORT_PAD = 12;
const TOOLTIP_ARROW_INSET = 14;
const RIPPLE_SCALE = 1.5;
const RIPPLE_FALLBACK_MS = 700;

function prefersReducedMotion() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * 统一图标按钮：无可见文字、开源图标、悬浮显示“名称 + 功能”、按下水波与回弹动画。
 *
 * 可访问性约定：
 * - `aria-label` 只放名称，功能说明走 `aria-describedby`，避免 Tab 时朗读整句。
 * - `active` 只是视觉态；开关按钮用 `pressed`，导航用 `current="page"`，两者不混用。
 * - `busy` 不设置原生 disabled，按钮仍可聚焦、可朗读“进行中”，但点击会被拦截。
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    icon: IconComponent,
    label,
    description,
    tone = "default",
    size = "md",
    active,
    pressed,
    current,
    badge,
    busy = false,
    iconSize,
    strokeWidth = 1.9,
    tooltipDelay = TOOLTIP_DELAY_MS,
    className = "",
    onClick,
    onFocus,
    onBlur,
    disabled,
    ...rest
  },
  ref,
) {
  const wrapRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const rippleTimerRef = useRef<number | null>(null);
  const showTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const rippleKeyRef = useRef(0);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const [ripple, setRipple] = useState<RippleState | null>(null);
  const [pressTick, setPressTick] = useState(0);
  const descriptionId = useId();
  const tooltipId = useId();

  const clearShowTimer = () => {
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const clearRippleTimer = () => {
    if (rippleTimerRef.current !== null) {
      window.clearTimeout(rippleTimerRef.current);
      rippleTimerRef.current = null;
    }
  };

  useEffect(
    () => () => {
      clearShowTimer();
      clearRippleTimer();
    },
    [],
  );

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

  // 首帧先按按钮中心粗略定位并隐藏，拿到真实宽高后再钳制到视口内。
  useLayoutEffect(() => {
    if (!tooltip || tooltip.measured) return;
    const tip = tipRef.current;
    const wrap = wrapRef.current;
    if (!tip || !wrap) return;
    const rect = wrap.getBoundingClientRect();
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    if (!width || !height) return;

    const centerX = rect.left + rect.width / 2;
    const halfWidth = width / 2;
    const left = Math.min(
      Math.max(centerX, halfWidth + TOOLTIP_VIEWPORT_PAD),
      window.innerWidth - halfWidth - TOOLTIP_VIEWPORT_PAD,
    );
    const aboveTop = rect.top - TOOLTIP_GAP - height;
    const below = aboveTop < TOOLTIP_VIEWPORT_PAD;
    const rawTop = below ? rect.bottom + TOOLTIP_GAP : aboveTop;
    const maxTop = window.innerHeight - height - TOOLTIP_VIEWPORT_PAD;
    const top = Math.min(Math.max(rawTop, TOOLTIP_VIEWPORT_PAD), Math.max(TOOLTIP_VIEWPORT_PAD, maxTop));
    const arrowLimit = Math.max(0, halfWidth - TOOLTIP_ARROW_INSET);
    const arrow = Math.min(Math.max(centerX - left, -arrowLimit), arrowLimit);

    setTooltip({ left, top, below, arrow, measured: true });
  }, [tooltip]);

  const showTooltip = (delay = tooltipDelay) => {
    clearShowTimer();
    showTimerRef.current = window.setTimeout(() => {
      const node = wrapRef.current;
      if (!node) return;
      const rect = node.getBoundingClientRect();
      setTooltip({
        left: rect.left + rect.width / 2,
        top: rect.top - TOOLTIP_GAP,
        below: false,
        arrow: 0,
        measured: false,
      });
    }, delay);
  };

  const hideTooltip = () => {
    clearShowTimer();
    setTooltip(null);
  };

  const scheduleHide = (delay = TOOLTIP_HIDE_MS) => {
    clearShowTimer();
    hideTimerRef.current = window.setTimeout(() => setTooltip(null), delay);
  };

  const spawnRipple = (x: number, y: number, target: HTMLButtonElement) => {
    if (prefersReducedMotion()) {
      clearRippleTimer();
      setRipple(null);
      return;
    }
    const rect = target.getBoundingClientRect();
    rippleKeyRef.current += 1;
    setRipple({
      key: rippleKeyRef.current,
      x,
      y,
      size: Math.max(rect.width, rect.height) * RIPPLE_SCALE,
    });
    clearRippleTimer();
    // 兜底清理：即使动画事件被系统关闭（例如省电模式），也不会留下残影。
    rippleTimerRef.current = window.setTimeout(() => setRipple(null), RIPPLE_FALLBACK_MS);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (disabled || busy) return;
    if (event.button !== 0) return; // 仅主键/触摸起涟漪，右键与中键不响应
    const rect = event.currentTarget.getBoundingClientRect();
    spawnRipple(event.clientX - rect.left, event.clientY - rect.top, event.currentTarget);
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

  const isDisabled = Boolean(disabled);
  const showBadge = badge !== null && badge !== undefined && badge !== "" && badge !== 0;

  return (
    <span
      ref={wrapRef}
      className="ui-icon-button-wrap"
      onPointerEnter={() => showTooltip()}
      onPointerLeave={() => scheduleHide()}
    >
      <button
        {...rest}
        ref={ref}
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
        aria-disabled={busy || undefined}
        aria-label={label}
        aria-pressed={typeof pressed === "boolean" ? pressed : undefined}
        aria-current={current}
        aria-describedby={descriptionId}
        onPointerDown={(event) => {
          handlePointerDown(event);
          rest.onPointerDown?.(event);
        }}
        onClick={(event) => {
          if (busy) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
          if (event.detail === 0) {
            // 键盘 Enter/Space 触发的 click 没有指针坐标，用水波标记按钮中心。
            const rect = event.currentTarget.getBoundingClientRect();
            spawnRipple(rect.width / 2, rect.height / 2, event.currentTarget);
          }
          setPressTick((value) => value + 1);
          hideTooltip();
          onClick?.(event);
        }}
        onFocus={handleFocus}
        onBlur={handleBlur}
      >
        <span className="ui-icon-button__surface" aria-hidden="true">
          <span key={`${pressTick}-${busy ? "busy" : "idle"}`} className={`ui-icon-button__glyph ${pressTick > 0 ? "is-pulsing" : ""}`}>
            {busy ? (
              <LoaderCircle
                className="ui-icon-button__spinner"
                size={iconSize ?? ICON_SIZES[size]}
                strokeWidth={2.2}
              />
            ) : (
              <IconComponent size={iconSize ?? ICON_SIZES[size]} strokeWidth={strokeWidth} />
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
              onAnimationEnd={() => {
                clearRippleTimer();
                setRipple(null);
              }}
            />
          )}
        </span>
        <span className="sr-only">{label}</span>
        {showBadge && <span className="ui-icon-button__badge">{badge}</span>}
      </button>
      <span id={descriptionId} className="sr-only">
        {description}
        {busy ? "（进行中）" : ""}
      </span>
      {busy && (
        <span className="sr-only" role="status">
          {label}进行中，请稍候
        </span>
      )}
      {tooltip &&
        createPortal(
          <div
            ref={tipRef}
            id={tooltipId}
            role="tooltip"
            aria-hidden="true"
            className={`ui-icon-button-tooltip ${tooltip.below ? "is-below" : "is-above"}`}
            style={
              {
                left: tooltip.left,
                top: tooltip.top,
                visibility: tooltip.measured ? "visible" : "hidden",
                "--arrow-offset": `${tooltip.arrow}px`,
              } as CSSProperties
            }
          >
            <strong>{label}</strong>
            <span>{busy ? `${description} · 进行中…` : description}</span>
          </div>,
          document.body,
        )}
    </span>
  );
});
