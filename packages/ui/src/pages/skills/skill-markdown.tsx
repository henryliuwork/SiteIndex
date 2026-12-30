import type { ReactNode } from "react";

type TableAlign = "left" | "center" | "right";

function stripFrontmatter(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, "\n");
  const match = /^---\n(?:[\w-]+:\s*.*|\s+-\s+.*)+\n---\n+/.exec(normalized);
  return match ? normalized.slice(match[0].length) : normalized;
}

function splitTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let current = "";
  let inCode = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === "\\" && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableDelimiter(line: string, expectedCols: number): TableAlign[] | null {
  if (!line.includes("|") && !line.includes("-")) return null;
  const trimmed = line.trim();
  if (!/^\|?\s*:?-{2,}:?(?:\s*\|\s*:?-{2,}:?)+\s*\|?$/.test(trimmed)) return null;
  const rawCells = splitTableCells(trimmed);
  if (rawCells.length !== expectedCols) return null;
  return rawCells.map((cell) => {
    const startsColon = cell.startsWith(":");
    const endsColon = cell.endsWith(":");
    if (startsColon && endsColon) return "center";
    if (endsColon) return "right";
    return "left";
  });
}

function isTableCandidateLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.includes("|") && !trimmed.startsWith("```") && !trimmed.startsWith("~~~");
}

function alignClassName(align: TableAlign | undefined): string | undefined {
  if (align === "center") return "is-align-center";
  if (align === "right") return "is-align-end";
  return undefined;
}

export function renderSkillInline(text: string, keyPrefix = "inl"): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*([^*]+)\*\*|__([^_]+)__|\[([^\]]+)\]\(([^)\s]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let index = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code key={`${keyPrefix}-c-${index++}`} className="si-skill-md-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (match[2] !== undefined || match[3] !== undefined) {
      const boldContent = match[2] ?? match[3] ?? "";
      nodes.push(
        <strong key={`${keyPrefix}-b-${index++}`}>
          {renderSkillInline(boldContent, `${keyPrefix}-b${index}`)}
        </strong>,
      );
    } else if (match[4] !== undefined && match[5] !== undefined) {
      const label = match[4];
      const href = match[5];
      if (/^https?:\/\//i.test(href)) {
        nodes.push(
          <a
            key={`${keyPrefix}-a-${index++}`}
            className="si-skill-md-link"
            href={href}
            target="_blank"
            rel="noreferrer"
          >
            {renderSkillInline(label, `${keyPrefix}-a${index}`)}
          </a>,
        );
      } else {
        nodes.push(
          <span key={`${keyPrefix}-l-${index++}`} className="si-skill-md-link" title={href}>
            {renderSkillInline(label, `${keyPrefix}-l${index}`)}
          </span>,
        );
      }
    } else {
      nodes.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

interface ParsedListItem {
  text: string;
  children: { kind: "ul" | "ol"; items: string[] } | null;
}

export function SkillMarkdown({ content }: { content: string }) {
  const normalized = stripFrontmatter(content);
  const lines = normalized.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const startIndex = i;
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const fenceMatch = /^(`{3,}|~{3,})\s*([\w.-]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const fenceMarker = fenceMatch[1]!;
      const fenceChar = fenceMarker[0]!;
      const lang = fenceMatch[2] ?? "";
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const candidate = (lines[i] ?? "").trim();
        if (candidate.startsWith(fenceChar.repeat(fenceMarker.length)) && candidate.replaceAll(fenceChar, "").trim() === "") {
          i += 1;
          break;
        }
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      blocks.push(
        <pre key={`code-${blockKey++}`} className="si-skill-md-pre" data-lang={lang || undefined}>
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const headingText = headingMatch[2]!;
      const key = `h-${blockKey++}`;
      const inline = renderSkillInline(headingText, key);
      if (level === 1) blocks.push(<h2 key={key} className="si-skill-md-heading is-h1">{inline}</h2>);
      else if (level === 2) blocks.push(<h3 key={key} className="si-skill-md-heading is-h2">{inline}</h3>);
      else if (level === 3) blocks.push(<h4 key={key} className="si-skill-md-heading is-h3">{inline}</h4>);
      else blocks.push(<h5 key={key} className="si-skill-md-heading is-h4">{inline}</h5>);
      i += 1;
      continue;
    }

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${blockKey++}`} className="si-skill-md-hr" />);
      i += 1;
      continue;
    }

    if (isTableCandidateLine(rawLine) && i + 1 < lines.length) {
      const headers = splitTableCells(rawLine);
      const alignments = headers.length >= 2 ? parseTableDelimiter(lines[i + 1] ?? "", headers.length) : null;
      if (alignments) {
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length) {
          const rowLine = lines[i] ?? "";
          if (!rowLine.trim() || !isTableCandidateLine(rowLine)) break;
          rows.push(splitTableCells(rowLine));
          i += 1;
        }
        const tableKey = `tbl-${blockKey++}`;
        blocks.push(
          <div key={tableKey} className="si-skill-md-table-wrap">
            <table className="si-skill-md-table">
              <thead>
                <tr>
                  {headers.map((header, colIndex) => (
                    <th key={`${tableKey}-th-${colIndex}`} className={alignClassName(alignments[colIndex])}>
                      {renderSkillInline(header, `${tableKey}-th-${colIndex}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, rowIndex) => (
                  <tr key={`${tableKey}-tr-${rowIndex}`}>
                    {headers.map((_, colIndex) => (
                      <td key={`${tableKey}-td-${rowIndex}-${colIndex}`} className={alignClassName(alignments[colIndex])}>
                        {renderSkillInline(row[colIndex] ?? "", `${tableKey}-td-${rowIndex}-${colIndex}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        continue;
      }
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const candidate = (lines[i] ?? "").trim();
        if (!/^>\s?/.test(candidate)) break;
        quoteLines.push(candidate.replace(/^>\s?/, ""));
        i += 1;
      }
      const quoteKey = `q-${blockKey++}`;
      const paragraphs = quoteLines
        .join("\n")
        .split(/\n{2,}/)
        .map((chunk) => chunk.trim())
        .filter(Boolean);
      blocks.push(
        <blockquote key={quoteKey} className="si-skill-md-quote">
          {paragraphs.map((paragraph, pIndex) => (
            <p key={`${quoteKey}-p-${pIndex}`} className="si-skill-md-p">
              {renderSkillInline(paragraph.replace(/\n/g, " "), `${quoteKey}-p-${pIndex}`)}
            </p>
          ))}
        </blockquote>,
      );
      continue;
    }

    const bulletStart = /^[-*+]\s+(.+)$/.exec(trimmed);
    const orderedStart = /^\d+[.)]\s+(.+)$/.exec(trimmed);
    if (bulletStart || orderedStart) {
      const listKind: "ul" | "ol" = bulletStart ? "ul" : "ol";
      const baseIndent = rawLine.match(/^\s*/)?.[0].length ?? 0;
      const items: ParsedListItem[] = [];

      while (i < lines.length) {
        const line = lines[i] ?? "";
        const lineTrimmed = line.trim();
        if (!lineTrimmed) break;

        const indent = line.match(/^\s*/)?.[0].length ?? 0;
        const subBullet = indent >= baseIndent + 2 ? /^[-*+]\s+(.+)$/.exec(lineTrimmed) : null;
        const subOrdered = indent >= baseIndent + 2 ? /^\d+[.)]\s+(.+)$/.exec(lineTrimmed) : null;

        if ((subBullet || subOrdered) && items.length > 0) {
          const lastItem = items[items.length - 1]!;
          const subKind: "ul" | "ol" = subBullet ? "ul" : "ol";
          const subText = (subBullet?.[1] ?? subOrdered?.[1] ?? "").trim();
          if (!lastItem.children || lastItem.children.kind !== subKind) {
            lastItem.children = { kind: subKind, items: [subText] };
          } else {
            lastItem.children.items.push(subText);
          }
          i += 1;
          continue;
        }

        const matchItem = listKind === "ul"
          ? /^[-*+]\s+(.+)$/.exec(lineTrimmed)
          : /^\d+[.)]\s+(.+)$/.exec(lineTrimmed);
        if (matchItem && indent <= baseIndent + 1) {
          items.push({ text: matchItem[1]!.trim(), children: null });
          i += 1;
          continue;
        }

        if (indent >= baseIndent + 2 && items.length > 0 && !/^(`{3,}|~{3,})/.test(lineTrimmed)) {
          const lastItem = items[items.length - 1]!;
          lastItem.text += " " + lineTrimmed;
          i += 1;
          continue;
        }

        break;
      }
      if (i === startIndex) {
        i += 1;
        continue;
      }

      const listKey = `${listKind}-${blockKey++}`;
      const renderedItems = items.map((item, itemIndex) => (
        <li key={`${listKey}-li-${itemIndex}`}>
          {renderSkillInline(item.text, `${listKey}-li-${itemIndex}`)}
          {item.children ? (
            item.children.kind === "ul" ? (
              <ul className="si-skill-md-list is-nested">
                {item.children.items.map((sub, subIndex) => (
                  <li key={`${listKey}-sub-${itemIndex}-${subIndex}`}>
                    {renderSkillInline(sub, `${listKey}-sub-${itemIndex}-${subIndex}`)}
                  </li>
                ))}
              </ul>
            ) : (
              <ol className="si-skill-md-list is-nested">
                {item.children.items.map((sub, subIndex) => (
                  <li key={`${listKey}-sub-${itemIndex}-${subIndex}`}>
                    {renderSkillInline(sub, `${listKey}-sub-${itemIndex}-${subIndex}`)}
                  </li>
                ))}
              </ol>
            )
          ) : null}
        </li>
      ));

      blocks.push(
        listKind === "ul"
          ? <ul key={listKey} className="si-skill-md-list">{renderedItems}</ul>
          : <ol key={listKey} className="si-skill-md-list">{renderedItems}</ol>,
      );
      continue;
    }

    const paragraphLines: string[] = [];
    while (i < lines.length) {
      const candidateRaw = lines[i] ?? "";
      const candidate = candidateRaw.trim();
      if (
        !candidate
        || /^(`{3,}|~{3,})/.test(candidate)
        || /^(#{1,4})\s+/.test(candidate)
        || /^(?:-{3,}|\*{3,}|_{3,})$/.test(candidate)
        || /^>\s?/.test(candidate)
        || /^[-*+]\s+/.test(candidate)
        || /^\d+[.)]\s+/.test(candidate)
        || (isTableCandidateLine(candidateRaw) && i + 1 < lines.length && parseTableDelimiter(lines[i + 1] ?? "", splitTableCells(candidateRaw).length) !== null)
      ) {
        break;
      }
      paragraphLines.push(candidate);
      i += 1;
    }

    if (paragraphLines.length > 0) {
      const pKey = `p-${blockKey++}`;
      blocks.push(
        <p key={pKey} className="si-skill-md-p">
          {renderSkillInline(paragraphLines.join(" "), pKey)}
        </p>,
      );
    } else if (i === startIndex) {
      i += 1;
    }
    if (i <= startIndex) {
      i = startIndex + 1;
    }
  }

  return <div className="si-skill-markdown">{blocks}</div>;
}
