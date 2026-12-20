import { useEffect, useRef, useState } from "react";

export type ExamViolationType =
  | "COPY_ATTEMPT"
  | "PASTE_ATTEMPT"
  | "RIGHT_CLICK"
  | "DEVTOOLS_SHORTCUT"
  | "DEVTOOLS_OPEN"
  | "PRINT_SCREEN"
  | "WINDOW_BLUR";

export type ExamShieldState = {
  /** True while tab/window is not focused — content should be covered. */
  veiled: boolean;
  /** Fullscreen currently active. */
  fullscreen: boolean;
  /** Ask browser for fullscreen (user gesture recommended). */
  enterFullscreen: () => Promise<void>;
};

/**
 * Best-effort exam capture shield for the web.
 * OS-level screenshots / hardware buttons cannot be fully blocked in browsers;
 * this deters casual capture, copy, print, DevTools, and drag/select.
 */
export function useExamShield(
  enabled: boolean,
  onViolation?: (type: ExamViolationType, detail?: string) => void
): ExamShieldState {
  const [veiled, setVeiled] = useState(false);
  const [fullscreen, setFullscreen] = useState(
    () => typeof document !== "undefined" && !!document.fullscreenElement
  );
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const onViolationRef = useRef(onViolation);
  onViolationRef.current = onViolation;
  const devToolsReportedRef = useRef(false);

  useEffect(() => {
    if (!enabled) {
      setVeiled(false);
      document.documentElement.classList.remove("exam-secure");
      document.body?.classList.remove("exam-secure");
      return;
    }

    const root = document.documentElement;
    const body = document.body;
    root.classList.add("exam-secure");
    body.classList.add("exam-secure");

    const veil = (on: boolean) => setVeiled(on);

    const clearClipboard = () => {
      try {
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText("").catch(() => {});
        }
      } catch {
        /* ignore */
      }
    };

    const flashVeil = (ms = 2000) => {
      veil(true);
      clearClipboard();
      window.setTimeout(() => {
        if (document.visibilityState === "visible" && document.hasFocus()) {
          veil(false);
        }
      }, ms);
    };

    const onVisibility = () => {
      veil(document.visibilityState !== "visible");
    };
    const onBlur = () => {
      veil(true);
      if (document.visibilityState === "visible") {
        onViolationRef.current?.("WINDOW_BLUR", "Window lost focus");
      }
    };
    const onFocus = () => {
      if (document.visibilityState === "visible") veil(false);
    };
    const onFullscreen = () => {
      setFullscreen(!!document.fullscreenElement);
      if (!document.fullscreenElement) veil(false);
    };

    const block = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      return false;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const code = e.code;
      const mod = e.ctrlKey || e.metaKey;
      const shift = e.shiftKey;
      const alt = e.altKey;

      // PrintScreen / screenshot chords (best-effort; OS may still capture)
      if (e.key === "PrintScreen" || code === "PrintScreen") {
        block(e);
        flashVeil();
        onViolationRef.current?.("PRINT_SCREEN", "PrintScreen pressed");
        return;
      }

      // macOS screenshot chords (Cmd+Shift+3 / 4 / 5) & Win+Shift+S
      if (e.metaKey && shift && (key === "3" || key === "4" || key === "5" || key === "s" || code === "KeyS")) {
        block(e);
        flashVeil();
        onViolationRef.current?.("PRINT_SCREEN", `Screenshot chord Meta+Shift+${key.toUpperCase()}`);
        return;
      }

      // F12 and function-key DevTools openers
      if (key === "f12" || code === "F12") {
        block(e);
        onViolationRef.current?.("DEVTOOLS_SHORTCUT", "F12");
        return;
      }

      // Ctrl/Cmd + C / X / A / V / P / S / U / O (copy, cut, select-all, paste, print, save, view-source, open)
      if (mod && !alt) {
        if (
          key === "c" ||
          key === "x" ||
          key === "a" ||
          key === "v" ||
          key === "p" ||
          key === "s" ||
          key === "u" ||
          key === "o" ||
          code === "KeyC" ||
          code === "KeyX" ||
          code === "KeyA" ||
          code === "KeyV" ||
          code === "KeyP" ||
          code === "KeyS" ||
          code === "KeyU" ||
          code === "KeyO"
        ) {
          block(e);
          onViolationRef.current?.(key === "v" || code === "KeyV" ? "PASTE_ATTEMPT" : "COPY_ATTEMPT", `${mod ? "Ctrl+" : ""}${key.toUpperCase()}`);
          return;
        }
      }

      // Ctrl/Cmd + Shift + I / J / C / K / M / P / S — DevTools / inspect / snipping
      if (mod && shift) {
        if (
          key === "i" ||
          key === "j" ||
          key === "c" ||
          key === "k" ||
          key === "m" ||
          key === "p" ||
          key === "s" ||
          code === "KeyI" ||
          code === "KeyJ" ||
          code === "KeyC" ||
          code === "KeyK" ||
          code === "KeyM" ||
          code === "KeyP" ||
          code === "KeyS"
        ) {
          block(e);
          if (key === "s" || code === "KeyS") {
            flashVeil();
            onViolationRef.current?.("PRINT_SCREEN", "Snip shortcut");
          } else {
            onViolationRef.current?.("DEVTOOLS_SHORTCUT", `Ctrl+Shift+${key.toUpperCase()}`);
          }
          return;
        }
      }

      // Ctrl+Shift+Del (clear data) / Ctrl+Shift+N (incognito) — soft block
      if (mod && shift && (key === "delete" || key === "n" || code === "KeyN")) {
        block(e);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "PrintScreen" || e.code === "PrintScreen") {
        block(e);
        flashVeil();
        onViolationRef.current?.("PRINT_SCREEN", "PrintScreen released");
      }
    };

    const onContext = (e: MouseEvent) => {
      block(e);
      onViolationRef.current?.("RIGHT_CLICK", "Context menu blocked");
    };
    const onCopy = (e: ClipboardEvent) => {
      block(e);
      onViolationRef.current?.("COPY_ATTEMPT", "Clipboard copy");
    };
    const onCut = (e: ClipboardEvent) => {
      block(e);
      onViolationRef.current?.("COPY_ATTEMPT", "Clipboard cut");
    };
    const onPaste = (e: ClipboardEvent) => {
      block(e);
      onViolationRef.current?.("PASTE_ATTEMPT", "Clipboard paste");
    };
    const onSelectStart = (e: Event) => block(e);
    const onDragStart = (e: DragEvent) => block(e);
    const onDrop = (e: DragEvent) => block(e);
    const onDragOver = (e: DragEvent) => block(e);
    const onBeforePrint = (e: Event) => block(e);
    const onResize = () => {
      if (devToolsReportedRef.current) return;
      const wDiff = window.outerWidth - window.innerWidth;
      const hDiff = window.outerHeight - window.innerHeight;
      if (wDiff > 180 || hDiff > 180) {
        devToolsReportedRef.current = true;
        onViolationRef.current?.("DEVTOOLS_OPEN", `Window delta ${wDiff}x${hDiff}`);
      }
    };

    // Some browsers fire beforeprint; also try to clear selection continuously
    const clearSelection = () => {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) sel.removeAllRanges();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("fullscreenchange", onFullscreen);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    document.addEventListener("contextmenu", onContext, true);
    document.addEventListener("copy", onCopy, true);
    document.addEventListener("cut", onCut, true);
    document.addEventListener("paste", onPaste, true);
    document.addEventListener("selectstart", onSelectStart, true);
    document.addEventListener("dragstart", onDragStart, true);
    document.addEventListener("drop", onDrop, true);
    document.addEventListener("dragover", onDragOver, true);
    window.addEventListener("beforeprint", onBeforePrint);
    window.addEventListener("resize", onResize);
    document.addEventListener("selectionchange", clearSelection);

    onVisibility();

    return () => {
      root.classList.remove("exam-secure");
      body.classList.remove("exam-secure");
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("fullscreenchange", onFullscreen);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      document.removeEventListener("contextmenu", onContext, true);
      document.removeEventListener("copy", onCopy, true);
      document.removeEventListener("cut", onCut, true);
      document.removeEventListener("paste", onPaste, true);
      document.removeEventListener("selectstart", onSelectStart, true);
      document.removeEventListener("dragstart", onDragStart, true);
      document.removeEventListener("drop", onDrop, true);
      document.removeEventListener("dragover", onDragOver, true);
      window.removeEventListener("beforeprint", onBeforePrint);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("selectionchange", clearSelection);
    };
  }, [enabled]);

  const enterFullscreen = async () => {
    if (!enabledRef.current) return;
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) {
      try {
        await el.requestFullscreen();
      } catch {
        /* user gesture / policy may deny */
      }
    }
  };

  return { veiled, fullscreen, enterFullscreen };
}
