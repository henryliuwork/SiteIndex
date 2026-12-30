// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CopyableCell } from "../copyable-cell";
import { ToastProvider } from "../overlays";

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const originalExecCommand = Object.getOwnPropertyDescriptor(document, "execCommand");

beforeEach(() => vi.stubGlobal("ResizeObserver", class {
  observe() {}
  unobserve() {}
  disconnect() {}
}));

function clipboard(writeText?: (value: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: writeText ? { writeText } : undefined });
}

function fallback(result: boolean) {
  const copy = vi.fn(() => result);
  Object.defineProperty(document, "execCommand", { configurable: true, value: copy });
  return copy;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
  if (originalExecCommand) Object.defineProperty(document, "execCommand", originalExecCommand);
  else Reflect.deleteProperty(document, "execCommand");
});

describe("CopyableCell", () => {
  it("copies the complete value, prevents row click/default and only reports success after writing", async () => {
    let finish!: () => void;
    const writeText = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    clipboard(writeText);
    const onRowClick = vi.fn();
    const { container } = render(<ToastProvider><div onClick={onRowClick}>
      <CopyableCell value="https://example.test/products/full?variant=123" label="复制 URL" className="test-cell">/products/…</CopyableCell>
    </div></ToastProvider>);
    const button = screen.getByRole("button", { name: "复制 URL" });
    expect(button.title).toBe("复制 URL");

    expect(fireEvent.click(button)).toBe(false);
    expect(writeText).toHaveBeenCalledWith("https://example.test/products/full?variant=123");
    expect(onRowClick).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
    expect(button.dataset.copied).toBe("false");
    await act(async () => finish());
    expect(screen.getByRole("status").textContent).toContain("已复制。");
    expect(button.dataset.copied).toBe("true");
    expect(button.querySelector(".lucide-check")).not.toBeNull();
    expect(container.querySelector(".si-copyable-cell.test-cell")).not.toBeNull();
  });

  it("resets the success icon after 1.5 seconds and accepts a custom success message", async () => {
    vi.useFakeTimers();
    clipboard(vi.fn().mockResolvedValue(undefined));
    render(<ToastProvider><CopyableCell value="SKU-123" toastMessage="SKU 已复制。">SKU-123</CopyableCell></ToastProvider>);
    const button = screen.getByRole("button", { name: "复制文本" });
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByRole("status").textContent).toContain("SKU 已复制。");
    act(() => vi.advanceTimersByTime(1499));
    expect(button.dataset.copied).toBe("true");
    act(() => vi.advanceTimersByTime(1));
    expect(button.dataset.copied).toBe("false");
    expect(button.querySelector(".lucide-copy")).not.toBeNull();
  });

  it.each(["Enter", " "])("keeps %s keyboard activation away from row handlers without preventing the button default", (key) => {
    const onRowKeyDown = vi.fn();
    render(<ToastProvider><div onKeyDown={onRowKeyDown}><CopyableCell value="SKU">SKU</CopyableCell></div></ToastProvider>);
    const button = screen.getByRole("button", { name: "复制文本" });
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    expect(fireEvent.keyDown(button, { key })).toBe(true);
    expect(onRowKeyDown).not.toHaveBeenCalled();
  });

  it.each([false, true])("falls back when clipboard is unavailable/rejected (%s), restores focus and removes the temporary field", async (reject) => {
    clipboard(reject ? vi.fn().mockRejectedValue(new Error("denied")) : undefined);
    const execCommand = fallback(true);
    let copiedValue: string | undefined;
    execCommand.mockImplementation(() => {
      copiedValue = document.querySelector("textarea")?.value;
      return true;
    });
    render(<ToastProvider><CopyableCell value="FULL-SKU-123">FULL-SKU-…</CopyableCell></ToastProvider>);
    const button = screen.getByRole("button", { name: "复制文本" });
    act(() => button.focus());
    await act(async () => { fireEvent.click(button); });
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(copiedValue).toBe("FULL-SKU-123");
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(button.dataset.copied).toBe("true");
  });

  it.each([false, "throws"])("reports failure when the fallback fails (%s), without a success icon or toast", async (result) => {
    clipboard(vi.fn().mockRejectedValue(new Error("denied")));
    const execCommand = fallback(false);
    if (result === "throws") execCommand.mockImplementation(() => { throw new Error("unavailable"); });
    render(<ToastProvider><CopyableCell value="SKU">SKU</CopyableCell></ToastProvider>);
    const button = screen.getByRole("button", { name: "复制文本" });
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByRole("alert").textContent).toContain("复制失败，请重试。");
    expect(screen.queryByRole("status")).toBeNull();
    expect(button.dataset.copied).toBe("false");
    expect(document.querySelector("textarea")).toBeNull();
  });
});
