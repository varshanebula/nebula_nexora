import type { Transition, Variants } from "framer-motion";

/** Motion tokens. Mirror the CSS durations in globals.css. */
export const EASE = [0.22, 1, 0.36, 1] as const;
export const DURATION = { hover: 0.15, ui: 0.2, overlay: 0.24, page: 0.26 } as const;

export const transition = (duration: number = DURATION.ui): Transition => ({ duration, ease: EASE });

/** Section-level entrance: sections stagger, their contents do not animate individually. */
export const staggerContainer: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.05 } },
};

export const fadeUp: Variants = {
  hidden: { opacity: 0, y: 8 },
  show: { opacity: 1, y: 0, transition: transition(DURATION.page) },
};
