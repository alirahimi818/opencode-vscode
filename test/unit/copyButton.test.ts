// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { COPY_FEEDBACK_MS, copyButton } from "../../src/webview/render";

describe("copyButton", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("copies, shows a check mark, then restores the icon", () => {
    vi.useFakeTimers();
    const onCopy = vi.fn();
    const btn = copyButton("copy", "Copy", onCopy);
    const originalIcon = btn.innerHTML;

    btn.click();
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(btn.classList.contains("copied")).toBe(true);
    expect(btn.innerHTML).not.toBe(originalIcon);

    vi.advanceTimersByTime(COPY_FEEDBACK_MS);
    expect(btn.classList.contains("copied")).toBe(false);
    expect(btn.innerHTML).toBe(originalIcon);
  });

  it("restarts the feedback on a second click", () => {
    vi.useFakeTimers();
    const btn = copyButton("copy", "Copy", () => undefined);
    btn.click();
    vi.advanceTimersByTime(COPY_FEEDBACK_MS - 100);
    btn.click();
    vi.advanceTimersByTime(200);
    expect(btn.classList.contains("copied")).toBe(true);
    vi.advanceTimersByTime(COPY_FEEDBACK_MS);
    expect(btn.classList.contains("copied")).toBe(false);
  });
});
