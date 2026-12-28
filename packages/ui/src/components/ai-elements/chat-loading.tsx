"use client";

import { useEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { cn } from "@/components/lib/utils.js";
import { formatRunningWorkDuration } from "@/lib/workDuration.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

export interface ChatLoadingProps extends ComponentPropsWithoutRef<"div"> {
  loading: boolean;
  initialElapsedMs?: number;
  size?: "default" | "sm";
}

// 球面密度独立于 Z 点阵，避免调整字形间距时意外改变球体；动画几何只生成一次。
const ORB_Z_POINTS = [
  [3, 4],
  [5, 4],
  [7, 4],
  [9, 4],
  [13, 4],
  [15, 4],
  [17, 4],
  [11, 6],
  [13, 6],
  [15, 6],
  [9, 8],
  [11, 8],
  [13, 8],
  [9, 10],
  [11, 10],
  [7, 12],
  [9, 12],
  [11, 12],
  [5, 14],
  [7, 14],
  [9, 14],
  [3, 16],
  [5, 16],
  [7, 16],
  [11, 16],
  [13, 16],
  [15, 16],
  [17, 16],
] as const;
const ORB_POINT_COUNT = 105;
const ORB_Z_TARGETS = new Map(
  ORB_Z_POINTS.map((point, index) => [
    Math.floor((index * ORB_POINT_COUNT) / ORB_Z_POINTS.length),
    point,
  ]),
);
const ORB_SPHERE = Array.from({ length: ORB_POINT_COUNT }, (_, index) => {
  const y = 1 - (index / (ORB_POINT_COUNT - 1)) * 2;
  const radius = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = Math.PI * (3 - Math.sqrt(5)) * index;
  return [Math.cos(theta) * radius, y, Math.sin(theta) * radius] as const;
});
const easeOrbMorph = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function drawOrbs(context: CanvasRenderingContext2D, now: number, elapsedMs: number) {
  context.clearRect(0, 0, 20, 20);
  const elapsed = elapsedMs % 8240;
  // 只延长纯球体阶段，保留原有变形速度与 Z 停留时间。
  const morph =
    elapsed < 5000
      ? 0
      : elapsed < 6296
        ? easeOrbMorph((elapsed - 5000) / 1296)
        : elapsed < 7160
          ? 1
          : elapsed < 7952
            ? 1 - easeOrbMorph((elapsed - 7160) / 792)
            : 0;
  const angle = (now / 2500) * Math.PI * 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  ORB_SPHERE.forEach((sphere, index) => {
    const target = ORB_Z_TARGETS.get(index);
    const [sx, sy, sz] = sphere;
    const orbX = 10 + 8.5 * (sx * cos + sz * sin);
    const orbY = 10 - 8.5 * sy;
    const depth = (-sx * sin + sz * cos + 1) / 2;
    const orbOpacity = index % 3 === 0 ? 0.35 + 0.6 * depth : 0;
    const stagger =
      morph === 0 || morph === 1
        ? morph
        : Math.max(0, Math.min(1, morph + (index / ORB_POINT_COUNT - 0.5) * 0.06));
    const [zx, zy] = target ?? [orbX, orbY];
    const dx = zx - orbX;
    const dy = zy - orbY;
    const length = Math.hypot(dx, dy) || 1;
    const arc = Math.sin(Math.PI * stagger) * 0.45 * (index % 2 ? 1 : -1);
    const opacity = orbOpacity + ((target ? 1 : 0) - orbOpacity) * stagger;
    if (opacity <= 0) return;
    context.globalAlpha = opacity;
    context.beginPath();
    context.arc(
      orbX + dx * stagger - (dy / length) * arc,
      orbY + dy * stagger + (dx / length) * arc,
      0.5,
      0,
      2 * Math.PI,
    );
    context.fill();
  });
}

export function ChatLoadingOrbs() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    let visible = false;
    let timer: number | undefined;
    const startedAt = performance.now();
    const draw = () => {
      const size = Math.max(1, Math.round(20 * window.devicePixelRatio));
      if (canvas.width !== size || canvas.height !== size) {
        canvas.width = size;
        canvas.height = size;
      }
      context.setTransform(size / 20, 0, 0, size / 20, 0, 0);
      context.fillStyle = getComputedStyle(canvas).color;
      const now = performance.now();
      drawOrbs(context, now, now - startedAt);
    };
    const sync = () => {
      window.clearInterval(timer);
      if (!visible || document.hidden) return;
      // 高刷屏逐帧写 105 个 SVG 圆点会持续触发布局；仅在可见时重绘这块 20px 画布。
      draw();
      timer = window.setInterval(draw, Math.ceil(1000 / 24));
    };
    const observer = new IntersectionObserver((entries) => {
      visible = entries.at(-1)?.isIntersecting ?? false;
      sync();
    });
    observer.observe(canvas);
    document.addEventListener("visibilitychange", sync);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", sync);
      window.clearInterval(timer);
    };
  }, []);
  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="size-5 shrink-0 text-brand motion-reduce:hidden"
      />
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        className="hidden size-5 shrink-0 fill-current text-brand motion-reduce:block"
      >
        {ORB_Z_POINTS.map(([x, y]) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r={0.5} />
        ))}
      </svg>
    </>
  );
}

export function ChatLoading({
  loading,
  initialElapsedMs = 0,
  className,
  size: _size,
  ...props
}: ChatLoadingProps) {
  const { intl, locale } = useZCodeIntl();
  const [elapsedMs, setElapsedMs] = useState(initialElapsedMs);
  const baselineRef = useRef<{ elapsedMs: number; startedAt: number } | null>(null);
  useEffect(() => {
    if (!loading) {
      baselineRef.current = null;
      return;
    }
    const now = performance.now();
    const previous = baselineRef.current;
    baselineRef.current = {
      elapsedMs: Math.max(
        initialElapsedMs,
        previous ? previous.elapsedMs + now - previous.startedAt : 0,
      ),
      startedAt: now,
    };
  }, [loading, initialElapsedMs]);
  useEffect(() => {
    if (!loading) return;
    // 上游耗时频繁变化曾反复取消计时器，导致回调饿死；校准基准与刷新生命周期分离。
    const tick = () => {
      const baseline = baselineRef.current;
      if (baseline) setElapsedMs(baseline.elapsedMs + performance.now() - baseline.startedAt);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [loading]);
  if (!loading) return null;
  return (
    <div
      role="status"
      aria-label={intl.formatMessage({ id: "common.loading" })}
      data-zcode-chat-loading-animate="true"
      {...props}
      className={cn("inline-flex w-fit min-w-0 items-center gap-2 whitespace-nowrap", className)}
    >
      {/* 与摘要保持相同的 16px 图标槽，替换动效时不改变文字对齐。 */}
      <span data-chat-loading-icon className="flex size-4 shrink-0 items-center justify-center">
        <ChatLoadingOrbs />
      </span>
      <span className="animated-gradient-text animated-gradient-text-foreground text-ui-base font-normal motion-reduce:animate-none!">
        {intl.formatMessage({ id: "chat.loading.working" })}
      </span>
      <span
        aria-hidden="true"
        className="truncate font-mono text-ui-caption tabular-nums text-foreground-subtle"
      >
        {formatRunningWorkDuration(
          elapsedMs,
          (descriptor) => intl.formatMessage(descriptor),
          locale,
        )}
      </span>
    </div>
  );
}
