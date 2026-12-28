"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ComponentPropsWithoutRef } from "react";

const MAX_SCALE = 5;
const CLICK_ZOOM_SCALE = 2.5;

/** Content image that opens in a fullscreen lightbox (click/wheel/pinch zoom, drag to pan). Ported from landing-v5's MdxImage. */
export function ZoomImage({
    src,
    alt,
    className,
    ...props
}: ComponentPropsWithoutRef<"img">) {
    const [open, setOpen] = useState(false);
    const [scale, setScale] = useState(1);
    const [offset, setOffset] = useState({ x: 0, y: 0 });
    const [dragging, setDragging] = useState(false);

    const containerRef = useRef<HTMLDivElement>(null);
    // Refs mirror state so non-React event handlers always see current values
    const scaleRef = useRef(1);
    const offsetRef = useRef({ x: 0, y: 0 });
    const hasDragged = useRef(false);
    // A touch gesture is followed by a synthetic click. Swallow that click so
    // pinch-zoom does not hit the backdrop and close the lightbox.
    const ignoreClickRef = useRef(false);

    const applyZoom = useCallback(
        (newScale: number, newOffset: { x: number; y: number }) => {
            scaleRef.current = newScale;
            offsetRef.current = newOffset;
            setScale(newScale);
            setOffset(newOffset);
        },
        []
    );

    const resetZoom = useCallback(() => {
        applyZoom(1, { x: 0, y: 0 });
    }, [applyZoom]);

    const close = useCallback(() => {
        setOpen(false);
        resetZoom();
    }, [resetZoom]);

    // Zoom toward a viewport point (vx, vy) — formula derived from transform-origin: center
    const zoomToPoint = useCallback(
        (vx: number, vy: number, newScale: number) => {
            const rect = containerRef.current!.getBoundingClientRect();
            const cx = vx - rect.left - rect.width / 2;
            const cy = vy - rect.top - rect.height / 2;
            const clamped = Math.min(MAX_SCALE, Math.max(1, newScale));
            const ratio = clamped / scaleRef.current;
            applyZoom(clamped, {
                x: cx - (cx - offsetRef.current.x) * ratio,
                y: cy - (cy - offsetRef.current.y) * ratio
            });
        },
        [applyZoom]
    );

    // Body scroll lock + Escape
    useEffect(() => {
        if (!open) return;
        document.body.style.overflow = "hidden";
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") close();
        };
        window.addEventListener("keydown", onKey);
        return () => {
            document.body.style.overflow = "";
            window.removeEventListener("keydown", onKey);
        };
    }, [open, close]);

    // Wheel zoom — must be non-passive to call preventDefault
    useEffect(() => {
        const el = containerRef.current;
        if (!el || !open) return;
        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            zoomToPoint(
                e.clientX,
                e.clientY,
                scaleRef.current * (e.deltaY < 0 ? 1.15 : 1 / 1.15)
            );
        };
        el.addEventListener("wheel", onWheel, { passive: false });
        return () => el.removeEventListener("wheel", onWheel);
    }, [open, zoomToPoint]);

    // Touch — non-passive touchmove to allow preventDefault during pinch
    useEffect(() => {
        const el = containerRef.current;
        if (!el || !open) return;

        let lastX = 0;
        let lastY = 0;
        let pinchDist = 0;
        let touchMoved = false;

        const onTouchStart = (e: TouchEvent) => {
            if (e.touches.length === 1) {
                touchMoved = false;
                lastX = e.touches[0].clientX;
                lastY = e.touches[0].clientY;
                pinchDist = 0;
            } else if (e.touches.length === 2) {
                touchMoved = true;
                const dx = e.touches[1].clientX - e.touches[0].clientX;
                const dy = e.touches[1].clientY - e.touches[0].clientY;
                pinchDist = Math.hypot(dx, dy);
            }
        };

        const onTouchMove = (e: TouchEvent) => {
            e.preventDefault();
            touchMoved = true;
            if (e.touches.length === 1 && scaleRef.current > 1) {
                const dx = e.touches[0].clientX - lastX;
                const dy = e.touches[0].clientY - lastY;
                lastX = e.touches[0].clientX;
                lastY = e.touches[0].clientY;
                applyZoom(scaleRef.current, {
                    x: offsetRef.current.x + dx,
                    y: offsetRef.current.y + dy
                });
            } else if (e.touches.length === 2) {
                const dx = e.touches[1].clientX - e.touches[0].clientX;
                const dy = e.touches[1].clientY - e.touches[0].clientY;
                const dist = Math.hypot(dx, dy);
                const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
                const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
                if (pinchDist > 0)
                    zoomToPoint(cx, cy, scaleRef.current * (dist / pinchDist));
                pinchDist = dist;
            }
        };

        const onTouchEnd = (e: TouchEvent) => {
            if (e.touches.length === 0 && !touchMoved) {
                const t = e.changedTouches[0];
                const img = el.querySelector("img");
                const onImage =
                    img != null &&
                    (e.target === img || img.contains(e.target as Node));
                if (onImage) {
                    ignoreClickRef.current = true;
                    if (scaleRef.current > 1) {
                        resetZoom();
                    } else {
                        zoomToPoint(t.clientX, t.clientY, CLICK_ZOOM_SCALE);
                    }
                }
            } else if (touchMoved && e.touches.length === 0) {
                ignoreClickRef.current = true;
            }
            if (e.touches.length < 2) pinchDist = 0;
            if (e.touches.length === 1) {
                lastX = e.touches[0].clientX;
                lastY = e.touches[0].clientY;
            }
        };

        el.addEventListener("touchstart", onTouchStart, { passive: true });
        el.addEventListener("touchmove", onTouchMove, { passive: false });
        el.addEventListener("touchend", onTouchEnd, { passive: true });
        return () => {
            el.removeEventListener("touchstart", onTouchStart);
            el.removeEventListener("touchmove", onTouchMove);
            el.removeEventListener("touchend", onTouchEnd);
        };
    }, [open, applyZoom, zoomToPoint, resetZoom]);

    // Mouse drag — only when zoomed in
    const handleImageMouseDown = useCallback(
        (e: React.MouseEvent) => {
            if (scaleRef.current <= 1) return;
            e.preventDefault();
            hasDragged.current = false;
            setDragging(true);
            let lastX = e.clientX;
            let lastY = e.clientY;

            const onMove = (me: MouseEvent) => {
                const dx = me.clientX - lastX;
                const dy = me.clientY - lastY;
                lastX = me.clientX;
                lastY = me.clientY;
                if (Math.abs(dx) > 2 || Math.abs(dy) > 2)
                    hasDragged.current = true;
                applyZoom(scaleRef.current, {
                    x: offsetRef.current.x + dx,
                    y: offsetRef.current.y + dy
                });
            };

            const onUp = () => {
                setDragging(false);
                window.removeEventListener("mousemove", onMove);
                window.removeEventListener("mouseup", onUp);
            };

            window.addEventListener("mousemove", onMove);
            window.addEventListener("mouseup", onUp);
        },
        [applyZoom]
    );

    // Click to zoom in/out
    const handleImageClick = useCallback(
        (e: React.MouseEvent) => {
            e.stopPropagation();
            if (ignoreClickRef.current) {
                ignoreClickRef.current = false;
                return;
            }
            if (hasDragged.current) return;
            if (scaleRef.current > 1) {
                resetZoom();
            } else {
                zoomToPoint(e.clientX, e.clientY, CLICK_ZOOM_SCALE);
            }
        },
        [zoomToPoint, resetZoom]
    );

    const cursor = dragging ? "grabbing" : scale > 1 ? "grab" : "zoom-in";

    return (
        <>
            <button
                type="button"
                onClick={() => setOpen(true)}
                className="pg-zoom-trigger"
                aria-label={
                    alt ? `View '${alt}' fullscreen` : "View image fullscreen"
                }
            >
                <img src={src} alt={alt} className={className} {...props} />
            </button>
            {open &&
                createPortal(
                    <div
                        ref={containerRef}
                        role="dialog"
                        aria-modal="true"
                        aria-label={alt || "Image lightbox"}
                        className="fixed inset-0 z-[9999] flex items-center justify-center overflow-hidden bg-black/80"
                        onTouchStart={(e) => e.stopPropagation()}
                        onTouchMove={(e) => e.stopPropagation()}
                        onTouchEnd={(e) => e.stopPropagation()}
                        onClickCapture={(e) => {
                            if (!ignoreClickRef.current) return;
                            ignoreClickRef.current = false;
                            e.preventDefault();
                            e.stopPropagation();
                        }}
                        onClick={close}
                    >
                        <img
                            src={src}
                            alt={alt}
                            className="max-h-full max-w-full select-none object-contain"
                            style={{
                                transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
                                cursor,
                                touchAction: "none"
                            }}
                            onClick={handleImageClick}
                            onMouseDown={handleImageMouseDown}
                            onDragStart={(e) => e.preventDefault()}
                        />
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                close();
                            }}
                            aria-label="Close fullscreen view"
                            className="absolute right-4 top-4 flex size-10 items-center justify-center rounded-full bg-white/10 text-white backdrop-blur-sm hover:bg-white/20"
                        >
                            <svg
                                width="16"
                                height="16"
                                viewBox="0 0 16 16"
                                fill="none"
                                aria-hidden="true"
                            >
                                <path
                                    d="M2 2l12 12M14 2L2 14"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                />
                            </svg>
                        </button>
                    </div>,
                    document.body
                )}
        </>
    );
}
