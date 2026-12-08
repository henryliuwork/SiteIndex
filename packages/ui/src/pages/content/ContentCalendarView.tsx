import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import type { BlogPost } from "@siteindex/shared";
import { api } from "../../api";
import { ApiErrorNotice, Button, Chip } from "../../components";

export function articleSchemaLabel(post: BlogPost): string {
  return post.has_article_schema === true ? "有文章 Schema" : post.has_article_schema === false ? "缺少文章 Schema" : "文章 Schema 未确认";
}

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"] as const;

function parseDateParts(value: string | null | undefined): { year: number; month: number; day: number; iso: string } | null {
  if (!value) return null;
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!Number.isFinite(year) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day, iso: `${match[1]}-${match[2]}-${match[3]}` };
}

function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

export function ContentCalendarView({
  projectId,
  onSelectPost,
  onOpenUrl,
}: {
  projectId: string;
  onSelectPost: (post: BlogPost) => void;
  onOpenUrl: (url: string) => void;
}) {
  const today = useMemo(() => new Date(), []);
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;

  const allPostsQuery = useQuery({
    queryKey: ["content", "blogs-calendar", projectId],
    queryFn: () => api.content.listBlog(projectId, { page: 1, pageSize: 0, filters: {} }),
  });

  const allPosts = allPostsQuery.data?.rows ?? [];

  const latestPostDate = useMemo(() => {
    const parsed = allPosts
      .map((post) => parseDateParts(post.published_at))
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => b.iso.localeCompare(a.iso));
    return parsed[0] ?? null;
  }, [allPosts]);

  const [monthState, setMonthState] = useState<{ year: number; month: number } | null>(null);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);

  const activeYear = monthState?.year ?? latestPostDate?.year ?? today.getFullYear();
  const activeMonth = monthState?.month ?? latestPostDate?.month ?? (today.getMonth() + 1);
  const activeMonthPrefix = monthKey(activeYear, activeMonth);

  const postsByDay = useMemo(() => {
    const map = new Map<string, BlogPost[]>();
    for (const post of allPosts) {
      const parsed = parseDateParts(post.published_at);
      if (!parsed) continue;
      const list = map.get(parsed.iso) ?? [];
      list.push(post);
      map.set(parsed.iso, list);
    }
    return map;
  }, [allPosts]);

  const monthPosts = useMemo(() => {
    return allPosts
      .filter((post) => parseDateParts(post.published_at)?.iso.startsWith(activeMonthPrefix))
      .sort((a, b) => (b.published_at || "").localeCompare(a.published_at || ""));
  }, [allPosts, activeMonthPrefix]);

  const visiblePosts = useMemo(() => {
    if (!selectedDay) return monthPosts;
    return postsByDay.get(selectedDay) ?? [];
  }, [monthPosts, postsByDay, selectedDay]);

  const calendarCells = useMemo(() => {
    const firstOfMonth = new Date(activeYear, activeMonth - 1, 1);
    const startWeekday = (firstOfMonth.getDay() + 6) % 7; // Monday = 0
    const daysInMonth = new Date(activeYear, activeMonth, 0).getDate();
    const cells: { iso: string | null; day: number | null; count: number }[] = [];
    for (let i = 0; i < startWeekday; i += 1) {
      cells.push({ iso: null, day: null, count: 0 });
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const iso = `${activeMonthPrefix}-${String(day).padStart(2, "0")}`;
      cells.push({ iso, day, count: postsByDay.get(iso)?.length ?? 0 });
    }
    while (cells.length % 7 !== 0) {
      cells.push({ iso: null, day: null, count: 0 });
    }
    return cells;
  }, [activeYear, activeMonth, activeMonthPrefix, postsByDay]);

  const shiftMonth = (delta: number) => {
    const next = new Date(activeYear, activeMonth - 1 + delta, 1);
    setMonthState({ year: next.getFullYear(), month: next.getMonth() + 1 });
    setSelectedDay(null);
  };

  const jumpToCurrentMonth = () => {
    setMonthState({ year: today.getFullYear(), month: today.getMonth() + 1 });
    setSelectedDay(null);
  };

  if (allPostsQuery.isLoading && !allPostsQuery.data) {
    return <div className="si-query-loading" role="status">正在加载内容日历…</div>;
  }
  if (allPostsQuery.isError && !allPostsQuery.data) {
    return <ApiErrorNotice label="内容日历加载失败。" error={allPostsQuery.error} onRetry={() => void allPostsQuery.refetch()} />;
  }

  return (
    <div className="si-content-calendar-layout">
      <section className="si-content-calendar-card" aria-label="发布月历">
        <div className="si-content-calendar-header">
          <div className="si-content-calendar-title">
            <h3>{activeYear} 年 {activeMonth} 月</h3>
            <span className="si-muted">本月 {monthPosts.length} 篇</span>
          </div>
          <div className="si-content-calendar-nav">
            <Button size="small" onClick={jumpToCurrentMonth}>本月</Button>
            <Button size="small" aria-label="上个月" icon={<ChevronLeft size={14} />} onClick={() => shiftMonth(-1)} />
            <Button size="small" aria-label="下个月" icon={<ChevronRight size={14} />} onClick={() => shiftMonth(1)} />
          </div>
        </div>
        <div className="si-content-calendar-weekdays" aria-hidden="true">
          {WEEKDAYS.map((day) => <span key={day}>{day}</span>)}
        </div>
        <div className="si-content-calendar-grid" role="grid" aria-label={`${activeYear} 年 ${activeMonth} 月发布日历`}>
          {calendarCells.map((cell, index) => {
            if (!cell.iso || cell.day === null) {
              return <div key={`empty-${index}`} className="si-calendar-cell is-empty" aria-hidden="true" />;
            }
            const isSelected = selectedDay === cell.iso;
            const isToday = cell.iso === todayIso;
            const hasPosts = cell.count > 0;
            return (
              <button
                key={cell.iso}
                type="button"
                className={`si-calendar-cell${hasPosts ? " has-posts" : ""}${isSelected ? " is-selected" : ""}${isToday ? " is-today" : ""}`}
                aria-pressed={isSelected}
                aria-label={`${cell.iso}${hasPosts ? `，${cell.count} 篇文章` : "，无发布"}`}
                onClick={() => setSelectedDay((current) => current === cell.iso ? null : cell.iso)}
              >
                <span className="si-calendar-day-num">{cell.day}</span>
                {hasPosts && <span className="si-calendar-day-badge">{cell.count} 篇</span>}
              </button>
            );
          })}
        </div>
      </section>

      <section className="si-content-calendar-list-card" aria-label="日历文章列表">
        <div className="si-content-calendar-list-header">
          <div className="si-content-calendar-title">
            <h3>{selectedDay ? `${selectedDay} 发布` : `${activeYear} 年 ${activeMonth} 月文章`}</h3>
            <span className="si-muted">共 {visiblePosts.length} 篇</span>
          </div>
          {selectedDay && <Button size="small" variant="quiet" onClick={() => setSelectedDay(null)}>查看全月</Button>}
        </div>
        <div className="si-content-calendar-list-scroll">
          {visiblePosts.length === 0 ? (
            <p className="si-content-calendar-empty">
              {selectedDay ? `${selectedDay} 暂无发布文章。` : `${activeYear} 年 ${activeMonth} 月暂无发布文章。`}
            </p>
          ) : (
            <ul className="si-content-calendar-items">
              {visiblePosts.map((post) => (
                <li key={post.url} className="si-content-calendar-item">
                  <button type="button" className="si-content-calendar-item-main" onClick={() => onSelectPost(post)}>
                    <span className="si-content-calendar-item-date">{post.published_at || "未标注日期"}</span>
                    <strong className="si-content-calendar-item-title">{post.title}</strong>
                    <span className="si-content-calendar-item-meta">
                      <span>{post.word_count != null ? `${post.word_count} 字` : "字数未统计"}</span>
                      <span>内链 {post.links_internal.length} / {post.links_in ?? 0}</span>
                      <Chip tone={post.has_article_schema === true ? "ok" : post.has_article_schema === false ? "danger" : "neutral"}>{articleSchemaLabel(post)}</Chip>
                      <span>FAQ {post.has_faq ? "有" : "无"}</span>
                    </span>
                  </button>
                  <Button
                    size="small"
                    variant="quiet"
                    icon={<ExternalLink size={14} />}
                    aria-label={`打开 ${post.title}`}
                    title="打开文章"
                    onClick={() => onOpenUrl(post.url)}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
