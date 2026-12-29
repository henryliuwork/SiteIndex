// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ReleaseNotesMarkdown } from "./release-notes-markdown";

afterEach(cleanup);

describe("ReleaseNotesMarkdown", () => {
  it("将 Atom HTML 转换为阅读内容，不透传危险标签、属性或非 HTTP 链接", () => {
    const { container } = render(<ReleaseNotesMarkdown content={`
      <div><h2 onclick="bad()">本版本改进</h2>
      <ol><li><p><strong>功能优化</strong>：支持 <code>keepPreviousData</code></p>
        <ul><li><p>子项 1</p></li></ul></li></ol>
      <p><a href="javascript:bad()">不安全</a><a href="https://example.org/notes" onclick="bad()">详情</a></p>
      <script>不应显示</script><style>不应显示</style><iframe>不应显示</iframe><img src="x" onerror="bad()"></div>`} />);
    expect(screen.getByRole("heading", { level: 4, name: "本版本改进" }).className).toContain("is-level-2");
    expect(container.querySelector("ol > li > p > strong")?.textContent).toBe("功能优化");
    expect(container.querySelector("ol > li > p > code")?.textContent).toBe("keepPreviousData");
    expect(container.querySelector("ol > li > ul > li")?.innerHTML).toBe("子项 1");
    expect(screen.getByText("不安全").tagName).toBe("SPAN");
    const link = screen.getByRole("link", { name: "详情" });
    expect(link.getAttribute("href")).toBe("https://example.org/notes");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noreferrer");
    expect(container.querySelector("script,style,iframe,img,[onclick],[onerror]")).toBeNull();
    expect(container.textContent).not.toMatch(/不应显示|<h2>|##|\*\*|`/);
  });

  it("保留 HTML 标题层级、引用、换行、代码与表格", () => {
    const { container } = render(<ReleaseNotesMarkdown content={`<section>
      <h1>版本</h1><h6>细节</h6><blockquote><b>重要</b><br><i>提示</i></blockquote><hr>
      <pre><code>a &lt; b</code></pre><table><tr><th>内容</th><td>已修复</td></tr></table></section>`} />);
    expect(container.querySelector("h3.is-level-1")?.textContent).toBe("版本");
    expect(container.querySelector("h5.is-level-3")?.textContent).toBe("细节");
    expect(container.querySelector("blockquote strong + br + em")?.textContent).toBe("提示");
    expect(container.querySelector("hr + pre > code")?.textContent).toBe("a < b");
    expect(screen.getByRole("cell").textContent).toBe("已修复");
  });

  it("将 GFM 标题、嵌套列表、行内格式、引用、代码块和表格渲染为语义元素", () => {
    const content = [
      "# 新版", "## 本版本改进", "### 细节", "#### 其他",
      "1. **支持 `keepPreviousData`**", "  - *子项*", "    1. __说明__", "2. 下一项",
      "> [详情](https://example.org/notes)", "> [无效](javascript:bad())", "---",
      "```ts", "const count = 2;", "```", "~~~", "第二段", "~~~",
      "| 选项 | 状态 |", "| :--- | ---: |", "| A\\|B | **完成** |",
    ].join("\r\n");
    const { container } = render(<ReleaseNotesMarkdown content={content} />);
    expect(screen.getAllByRole("heading").map((node) => node.tagName)).toEqual(["H3", "H4", "H5", "H5"]);
    expect(container.querySelector("ol > li > strong > code")?.textContent).toBe("keepPreviousData");
    expect(container.querySelector("ol ul li em")?.textContent).toBe("子项");
    expect(container.querySelector("ol ul ol strong")?.textContent).toBe("说明");
    expect(container.querySelector("ol > li + li")?.textContent).toBe("下一项");
    expect(container.querySelector("blockquote a")?.getAttribute("href")).toBe("https://example.org/notes");
    expect(screen.getByText("无效").tagName).toBe("SPAN");
    expect(screen.getByRole("separator")).toBeTruthy();
    expect(Array.from(container.querySelectorAll("pre code"), (node) => node.textContent)).toEqual(["const count = 2;", "第二段"]);
    expect(screen.getByRole("columnheader", { name: "状态" }).style.textAlign).toBe("right");
    expect(screen.getByRole("cell", { name: "A|B" })).toBeTruthy();
    expect(container.querySelector("td strong")?.textContent).toBe("完成");
    expect(container.textContent).not.toMatch(/##|\*\*|`|<h2>|~~~/);
  });

  it("代码示例内的标签按字面显示", () => {
    const { container } = render(<ReleaseNotesMarkdown content={"## 示例\n```html\n<h2>标题</h2>\n```"} />);
    expect(screen.getByRole("heading").textContent).toBe("示例");
    expect(container.querySelector("pre code")?.textContent).toBe("<h2>标题</h2>");
  });
});
