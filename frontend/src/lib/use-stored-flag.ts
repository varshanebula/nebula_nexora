"use client";

import { useCallback, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
};

function read(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false; // storage unavailable (private mode): fall back to the default
  }
}

/** A boolean UI preference remembered on this device. False on the server and until hydrated. */
export function useStoredFlag(key: string): [boolean, () => void] {
  const value = useSyncExternalStore(subscribe, () => read(key), () => false);
  const toggle = useCallback(() => {
    try {
      localStorage.setItem(key, read(key) ? "0" : "1");
    } catch {}
    listeners.forEach((l) => l());
  }, [key]);
  return [value, toggle];
}
