"use client";

import { useEffect } from "react";

/** Leave server HTML visible unless the browser can reveal each row as it enters. */
export function Reveal() {
  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: no-preference)");
    if (!motion.matches || typeof IntersectionObserver === "undefined") return;

    const rows = document.querySelectorAll<HTMLElement>(".homepage [data-reveal]");
    const observer = new IntersectionObserver((entries) => {
      const groups = new Map<Element | null, number>();
      for (const entry of entries.sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)) {
        if (!entry.isIntersecting) continue;
        const row = entry.target as HTMLElement;
        const index = groups.get(row.parentElement) ?? 0;
        groups.set(row.parentElement, index + 1);
        row.style.transitionDelay = `${Math.min(index, 2) * 45}ms`;
        row.dataset.reveal = "in";
        observer.unobserve(row);
      }
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.12 });

    for (const row of rows) {
      if (row.getBoundingClientRect().top < innerHeight * 0.9) continue;
      row.dataset.reveal = "pending";
      observer.observe(row);
    }
    const finish = () => {
      observer.disconnect();
      for (const row of rows) {
        row.dataset.reveal = "";
        row.style.removeProperty("transition-delay");
      }
    };
    motion.addEventListener("change", finish);
    return () => {
      motion.removeEventListener("change", finish);
      finish();
    };
  }, []);
  return null;
}
