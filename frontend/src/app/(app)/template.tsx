"use client";

import { motion } from "framer-motion";
import { DURATION, EASE } from "@/lib/motion";

/** Page transition: a template re-mounts on navigation, so each page fades up once. */
export default function Template({ children }: { children: React.ReactNode }) {
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: DURATION.page, ease: EASE }}>
      {children}
    </motion.div>
  );
}
