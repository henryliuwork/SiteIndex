import { createElement, type ReactNode } from "react";

function heading(level: number, children: ReactNode, key: number) {
  const rank = Math.min(level, 3);
  const Heading = rank === 1 ? "h3" : rank === 2 ? "h4" : "h5";
  return <Heading key={key} className={"si-release-notes-heading is-level-" + rank}>{children}</Heading>;
}

function link(href: string, children: ReactNode, key: number) {
  return /^https?:\/\//i.test(href)
    ? <a key={key} className="si-release-notes-link" href={href} target="_blank" rel="noreferrer">{children}</a>
    : <span key={key}>{children}</span>;
}

function codeBlock(text: string, key: number) {
  return <pre key={key} className="si-release-notes-pre"><code>{text}</code></pre>;
}

const htmlTag = /<\/?(?:h[1-6]|p|ul|ol|li|strong|b|em|i|code|pre|blockquote|hr|br|a|div|section|span|table|thead|tbody|tr|th|td|script|style|iframe|img)\b/i;

function htmlChildren(parent: Element): ReactNode[] {
  return Array.from(parent.childNodes, (node, key): ReactNode => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (/^(TABLE|THEAD|TBODY|TFOOT|TR)$/.test(parent.tagName) && !node.textContent?.trim()) return null;
      return node.textContent;
    }
    if (!(node instanceof Element)) return null;
    const tag = node.localName;
    const children = () => htmlChildren(node);
    switch (tag) {
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6":
        return heading(Number(tag[1]), children(), key);
      case "p": return <p key={key} className="si-release-notes-p">{children()}</p>;
      case "ul": case "ol": return createElement(tag, { key, className: "si-release-notes-list" }, children());
      case "li": {
        const parts = Array.from(node.childNodes).filter((part) => part.nodeType === Node.ELEMENT_NODE || part.textContent?.trim());
        const only = parts.length === 1 ? parts[0] : null;
        return <li key={key}>{only instanceof Element && only.localName === "p" ? htmlChildren(only) : children()}</li>;
      }
      case "strong": case "b": return <strong key={key}>{children()}</strong>;
      case "em": case "i": return <em key={key}>{children()}</em>;
      case "code": return <code key={key} className="si-release-notes-code">{children()}</code>;
      case "pre": return codeBlock(node.textContent ?? "", key);
      case "blockquote": return <blockquote key={key} className="si-release-notes-quote">{children()}</blockquote>;
      case "hr": return <hr key={key} className="si-release-notes-hr" />;
      case "br": return <br key={key} />;
      case "a": return link(node.getAttribute("href") ?? "", children(), key);
      case "table": case "thead": case "tbody": case "tfoot": case "tr": case "th": case "td":
        return createElement(tag, { key }, children());
      case "div": case "section": case "span": return children();
      default: return null;
    }
  });
}

function inline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /`([^`]+)`|\*\*(.+?)\*\*|__(.+?)__|\*([^*]+)\*|\[([^\]]+)\]\(([^()\s]*(?:\([^()]*\)[^()\s]*)*)\)/g;
  let start = 0;
  for (const match of text.matchAll(pattern)) {
    const [token, code, bold, alternate, italic, label, href] = match;
    const key = match.index;
    if (key > start) nodes.push(text.slice(start, key));
    if (code) nodes.push(<code key={key} className="si-release-notes-code">{code}</code>);
    else if (bold || alternate) nodes.push(<strong key={key}>{inline((bold ?? alternate)!)}</strong>);
    else if (italic) nodes.push(<em key={key}>{inline(italic)}</em>);
    else nodes.push(link(href!, inline(label!), key));
    start = key + token.length;
  }
  if (start < text.length) nodes.push(text.slice(start));
  return nodes;
}

function cells(line: string) {
  const result: string[] = [];
  let cell = "";
  let inCode = false;
  const row = line.trim().replace(/^\||\|$/g, "");
  for (let i = 0; i < row.length; i++) {
    const char = row[i]!;
    if (char === "\\" && row[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (char === "|" && !inCode) {
      result.push(cell.trim());
      cell = "";
    } else {
      if (char === "`") inCode = !inCode;
      cell += char;
    }
  }
  return [...result, cell.trim()];
}

function tableHeader(line: string, next = "") {
  if (!line.includes("|") || !next.includes("|")) return null;
  const markers = cells(next);
  if (!markers.every((marker) => /^:?-+:?$/.test(marker))) return null;
  const headers = cells(line);
  return headers.length === markers.length ? { headers, markers } : null;
}

const listMarker = /^(\s*)([-+*]|\d+[.)])\s+(.+)$/;
const fence = /^(`{3,}|~{3,})/;
const rule = /^(?:-{3,}|\*{3,}|_{3,})$/;
const title = /^(#{1,4})\s+(.+?)(?:\s+#+)?$/;

function markdown(lines: string[]): ReactNode[] {
  const blocks: ReactNode[] = [];
  let i = 0;

  function list(indent: number, ordered: boolean): ReactNode {
    const key = i;
    const List = ordered ? "ol" : "ul";
    const items: ReactNode[] = [];
    while (i < lines.length) {
      const item = listMarker.exec(lines[i]!);
      if (!item || item[1]!.length !== indent || /^\d/.test(item[2]!) !== ordered) break;
      const itemKey = i++;
      let text = item[3]!;
      const nested: ReactNode[] = [];
      while (i < lines.length) {
        const next = lines[i]!;
        if (!next.trim()) {
          if (listMarker.test(lines[i + 1] ?? "")) { i++; continue; }
          break;
        }
        const depth = next.length - next.trimStart().length;
        if (depth < indent + 2) break;
        const child = listMarker.exec(next);
        if (child) nested.push(list(depth, /^\d/.test(child[2]!)));
        else { text += " " + next.trim(); i++; }
      }
      items.push(<li key={itemKey}>{inline(text)}{nested}</li>);
    }
    return <List key={key} className="si-release-notes-list">{items}</List>;
  }

  while (i < lines.length) {
    const key = i;
    const line = lines[i]!.trim();
    if (!line) { i++; continue; }
    const marker = fence.exec(line)?.[1];
    const headingMatch = title.exec(line);
    const item = listMarker.exec(lines[i]!);
    const table = tableHeader(line, lines[i + 1]);
    if (marker) {
      const code: string[] = [];
      const close = new RegExp("^" + marker[0] + "{" + marker.length + ",}$");
      i++;
      while (i < lines.length && !close.test(lines[i]!.trim())) code.push(lines[i++]!);
      if (i < lines.length) i++;
      blocks.push(codeBlock(code.join("\n"), key));
    } else if (headingMatch) {
      blocks.push(heading(headingMatch[1]!.length, inline(headingMatch[2]!), key));
      i++;
    } else if (rule.test(line)) {
      blocks.push(<hr key={key} className="si-release-notes-hr" />);
      i++;
    } else if (line.startsWith(">")) {
      const quote: string[] = [];
      while (lines[i]?.trimStart().startsWith(">")) quote.push(lines[i++]!.replace(/^\s*>\s?/, ""));
      blocks.push(<blockquote key={key} className="si-release-notes-quote">{markdown(quote)}</blockquote>);
    } else if (item) {
      blocks.push(list(item[1]!.length, /^\d/.test(item[2]!)));
    } else if (table) {
      const rows: string[][] = [];
      i += 2;
      while (lines[i]?.includes("|")) rows.push(cells(lines[i++]!));
      const renderRow = (row: string[], Cell: "th" | "td") => table.markers.map((marker, index) => {
        const textAlign = !marker.endsWith(":") ? "left" : marker.startsWith(":") ? "center" : "right";
        return <Cell key={index} style={{ textAlign }}>{inline(row[index] ?? "")}</Cell>;
      });
      blocks.push(<table key={key}>
        <thead><tr>{renderRow(table.headers, "th")}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index}>{renderRow(row, "td")}</tr>)}</tbody>
      </table>);
    } else {
      const paragraph = [line];
      i++;
      while (i < lines.length) {
        const next = lines[i]!.trim();
        if (!next || next.startsWith(">") || title.test(next) || rule.test(next) || fence.test(next)
          || listMarker.test(next) || tableHeader(next, lines[i + 1])) break;
        paragraph.push(next);
        i++;
      }
      blocks.push(<p key={key} className="si-release-notes-p">{inline(paragraph.join(" "))}</p>);
    }
  }
  return blocks;
}

export function ReleaseNotesMarkdown({ content }: { content: string }) {
  const normalized = content.replace(/\r\n?/g, "\n");
  // Markdown 代码示例里的标签不应触发 HTML 模式。
  const outsideCode = normalized.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1\s*$|`[^`\n]+`/gm, "");
  const blocks = htmlTag.test(outsideCode)
    ? htmlChildren(new DOMParser().parseFromString(content, "text/html").body)
    : markdown(normalized.split("\n"));
  return <div className="si-release-notes-markdown">{blocks}</div>;
}
