// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CopyInstructionsMenu, PageHeader, PageHeaderActions, type HeaderInstructionAction } from "./index";

afterEach(cleanup);

const items: HeaderInstructionAction[] = [
  { label: "项目接入", description: "复制项目接入说明。", onSelect: vi.fn() },
  { label: "生成简报", description: "复制简报指令。", onSelect: vi.fn(), disabled: true },
  { label: "结果复核", description: "复制结果复核说明。", onSelect: vi.fn() },
];

it("空列表不显示入口，只有指令时无需更多按钮", () => {
  const { container, rerender } = render(<CopyInstructionsMenu items={[]} />);
  expect(container.childElementCount).toBe(0);
  rerender(<PageHeader title="工具" instructions={items} overflow={[]} />);
  expect(screen.getByRole("button", { name: "复制指令" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "更多操作" })).toBeNull();
});

it("复制指令参与页头固定宽度测量，位于次按钮与更多之间", () => {
  const { container } = render(<PageHeaderActions actions={<button>主操作</button>}
    promoted={[{ label: "次操作", onSelect: vi.fn() }]} instructions={items}
    overflow={[{ label: "其他", onSelect: vi.fn() }]} trailing={<button>文件夹</button>} />);
  const row = container.querySelector(".si-page-header-actions")!;
  expect(Array.from(row.children, (node) => node.textContent)).toEqual(["主操作", "次操作", "复制指令", "更多", "文件夹"]);
  expect(row.children[2]?.hasAttribute("data-promoted-action")).toBe(false);
});

it("仅展示短标题，聚焦显示说明，键盘跳过禁用项，点击执行后关闭", async () => {
  render(<CopyInstructionsMenu items={items} />);
  const trigger = screen.getByRole("button", { name: "复制指令" });
  expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(trigger);
  const menu = await screen.findByRole("menu", { name: "复制指令" });
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const options = screen.getAllByRole("menuitem");
  expect(options.map((item) => item.textContent)).toEqual(items.map((item) => item.label));
  expect(options.map((item) => item.getAttribute("aria-description"))).toEqual(items.map((item) => item.description));
  for (const [key, target] of [["Home", 0], ["ArrowDown", 2], ["ArrowDown", 0], ["ArrowUp", 2], ["Home", 0], ["End", 2]] as const) {
    fireEvent.keyDown(menu, { key });
    expect(document.activeElement).toBe(options[target]);
  }
  await waitFor(() => expect(screen.getByRole("tooltip").textContent).toBe(items[2]!.description));
  fireEvent.click(options[2]!);
  expect(items[2]!.onSelect).toHaveBeenCalledOnce();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("menu")).toBeNull();
});
