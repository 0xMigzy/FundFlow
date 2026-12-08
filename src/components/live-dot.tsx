"use client";

import { useEffect, useRef } from "react";

/** Data-status dot; pings only while data is live, and pauses the ping off-screen. */
export function LiveDot({ live }: { live: boolean }) {
  const pingRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const ping = pingRef.current;
    if (!ping) return;
    const observer = new IntersectionObserver(([entry]) => {
      ping.style.animationPlayState = entry.isIntersecting ? "running" : "paused";
    });
    observer.observe(ping);
    return () => observer.disconnect();
  }, [live]);

  return (
    <span aria-hidden="true" className="relative size-2 rounded-full bg-brand-data">
      {live && (
        <span
          ref={pingRef}
          className="absolute inset-0 animate-live-ping rounded-full bg-brand-data"
        />
      )}
    </span>
  );
}
