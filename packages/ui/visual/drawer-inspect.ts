import type { Page } from "playwright-core";

export interface DrawerCheckFailure {
  rule: string;
  message: string;
}

export interface DrawerInspectResult {
  failures: DrawerCheckFailure[];
  warnings: string[];
  checkedCount: number;
}

/**
 * 抽屉均已完成 v0.9.8 迁移，DR1–DR8 全量严格校验（G9.8-2）。
 */
export const UNMIGRATED_DRAWERS = new Set<string>();

const OBJECT_IDENTITY_PATTERNS: readonly RegExp[] = [
  /^SKU\s+\S+/i,
  /^https?:\/\//i,
  /^[a-z0-9.-]+\.[a-z]{2,}(\s*·\s*.+)?$/i,
  /^[^。！？]{1,40}\s*·\s*[^。！？]{1,40}$/,
];

function isValidObjectIdentityDescription(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (/[。！？]/.test(trimmed)) return false;
  return OBJECT_IDENTITY_PATTERNS.some((pattern) => pattern.test(trimmed));
}

async function closeAnyDrawer(page: Page): Promise<void> {
  const drawer = page.locator(".si-drawer");
  if (await drawer.count()) {
    await page.keyboard.press("Escape").catch(() => undefined);
    await drawer.waitFor({ state: "detached", timeout: 3_000 }).catch(() => undefined);
  }
}

async function clickHeaderAction(page: Page, label: string): Promise<boolean> {
  const direct = page.getByRole("button", { name: label, exact: true });
  if (await direct.count()) {
    if (await direct.first().isVisible().catch(() => false)) {
      await direct.first().click();
      return true;
    }
  }
  const more = page.getByRole("button", { name: "更多操作", exact: true });
  if (!await more.count()) return false;
  await more.first().click();
  const item = page.getByRole("menuitem", { name: label });
  if (!await item.count()) {
    await page.keyboard.press("Escape").catch(() => undefined);
    return false;
  }
  await item.first().click();
  return true;
}

async function inspectCurrentDrawer(page: Page, drawerId: string): Promise<DrawerCheckFailure[]> {
  const raw = await page.evaluate(() => {
    const drawer = document.querySelector<HTMLElement>(".si-drawer");
    if (!drawer) return null;
    const rect = drawer.getBoundingClientRect();
    const titleBarHeight = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--si-title-bar-height")) || 38;
    const isStandard = drawer.classList.contains("si-drawer-standard");
    const isWide = drawer.classList.contains("si-drawer-wide");
    const content = drawer.querySelector<HTMLElement>(".si-drawer-content");
    const desc = drawer.querySelector<HTMLElement>(".si-drawer-description")?.textContent?.trim() ?? "";
    const footer = drawer.querySelector<HTMLElement>(".si-drawer-footer");
    const footerContainer = footer?.querySelector<HTMLElement>(".si-drawer-footer-actions") ?? footer;
    const footerButtons = footer ? [...footer.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.offsetParent !== null) : [];
    const footerJustify = footerContainer ? getComputedStyle(footerContainer).justifyContent : "";
    const footerGap = footerContainer ? Number.parseFloat(getComputedStyle(footerContainer).columnGap || getComputedStyle(footerContainer).gap || "0") : 0;
    const primaryIndex = footerButtons.findIndex((b) => b.classList.contains("si-button-primary"));
    const footerRightAligned = footerContainer && footerButtons.length > 0
      ? Math.abs(footerContainer.getBoundingClientRect().right - footerButtons[footerButtons.length - 1]!.getBoundingClientRect().right) <= 4
      : true;

    const verticalScrollContainers = [...drawer.querySelectorAll<HTMLElement>("*")].filter((el) => {
      if (el.closest(".si-table-scroll")) return false;
      const style = getComputedStyle(el);
      const oy = style.overflowY;
      return (oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight + 2;
    }).length;

    const h3Count = content ? content.querySelectorAll("h3").length : 0;
    const nonLogPreCount = content
      ? [...content.querySelectorAll("pre")].filter((el) => el.dataset.drawerLog !== "true").length
      : 0;

    return {
      width: Math.round(rect.width),
      topOffset: Math.round(rect.top - titleBarHeight),
      rightOffset: Math.round(window.innerWidth - rect.right),
      bottomOffset: Math.round(window.innerHeight - rect.bottom),
      isStandard,
      isWide,
      verticalScrollContainers,
      contentOverflowX: content ? Math.round(content.scrollWidth - content.clientWidth) : 0,
      desc,
      footerButtonCount: footerButtons.length,
      footerJustify,
      footerRightAligned,
      footerGap: Math.round(footerGap),
      primaryIndex,
      h3Count,
      nonLogPreCount,
      viewportWidth: window.innerWidth,
    };
  });

  if (!raw) return [];
  const findings: DrawerCheckFailure[] = [];

  // DR1: 外壳偏移 顶 12px / 右 14px / 下 14px（±2px 容差）
  if (raw.viewportWidth > 520) {
    if (Math.abs(raw.topOffset - 12) > 2 || Math.abs(raw.rightOffset - 14) > 2 || Math.abs(raw.bottomOffset - 14) > 2) {
      findings.push({ rule: "DR1", message: `[${drawerId}] 外壳偏移应为 12/14/14px，实测 ${raw.topOffset}/${raw.rightOffset}/${raw.bottomOffset}px。` });
    }
  }

  // DR2: 宽度只能是 standard (<=720) 或 wide (<=960)
  if ((!raw.isStandard && !raw.isWide) || (raw.isStandard && raw.width > 722) || (raw.isWide && raw.width > 962)) {
    findings.push({ rule: "DR2", message: `[${drawerId}] 宽度档位不合规：standard=${raw.isStandard} wide=${raw.isWide} width=${raw.width}px。` });
  }

  // DR3: 抽屉内最多 1 个纵向滚动容器
  if (raw.verticalScrollContainers > 1) {
    findings.push({ rule: "DR3", message: `[${drawerId}] 抽屉内检测到 ${raw.verticalScrollContainers} 个纵向滚动容器（仅允许内容区 1 个）。` });
  }

  // DR4: 内容区无横向溢出
  if (raw.contentOverflowX > 2) {
    findings.push({ rule: "DR4", message: `[${drawerId}] 抽屉内容区横向溢出 ${raw.contentOverflowX}px。` });
  }

  // DR5: description 非空时必须是对象标识
  const skillDrawer = drawerId === "skills-io" || drawerId === "skills-targets";
  if (skillDrawer ? !/^siteindex-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(raw.desc) : raw.desc && !isValidObjectIdentityDescription(raw.desc)) {
    findings.push({ rule: "DR5", message: `[${drawerId}] description 含非对象标识说明文案：“${raw.desc}”。` });
  }

  // DR6: 底部按钮右对齐、主按钮最右、间距 12px
  if (raw.footerButtonCount > 0) {
    const justifyOk = raw.footerJustify === "flex-end" || raw.footerJustify === "end" || raw.footerJustify === "right" || raw.footerRightAligned;
    if (!justifyOk) {
      findings.push({ rule: "DR6", message: `[${drawerId}] 底部按钮未右对齐（justify-content=${raw.footerJustify || "none"}），请使用共享 DrawerFooter。` });
    }
    if (raw.footerButtonCount >= 2 && Math.abs(raw.footerGap - 12) > 2) {
      findings.push({ rule: "DR6", message: `[${drawerId}] 底部按钮间距应为 12px，实测 ${raw.footerGap}px。` });
    }
    if (raw.primaryIndex >= 0 && raw.primaryIndex !== raw.footerButtonCount - 1) {
      findings.push({ rule: "DR6", message: `[${drawerId}] 主按钮未位于底部最右侧。` });
    }
  }

  // DR7: 无私有 h3 分区、无非日志 <pre>
  if (raw.h3Count > 0) {
    findings.push({ rule: "DR7", message: `[${drawerId}] 抽屉内存在 ${raw.h3Count} 个私有 h3 标题，应改用 DrawerSection (h4)。` });
  }
  if (raw.nonLogPreCount > 0) {
    findings.push({ rule: "DR7", message: `[${drawerId}] 抽屉内存在 ${raw.nonLogPreCount} 个非日志 <pre> 等宽块。` });
  }

  return findings;
}

export async function inspectDrawersForRoute(page: Page, routeName: string): Promise<DrawerInspectResult> {
  const failures: DrawerCheckFailure[] = [];
  const warnings: string[] = [];
  let checkedCount = 0;

  const record = (drawerId: string, items: DrawerCheckFailure[]) => {
    checkedCount += 1;
    if (UNMIGRATED_DRAWERS.has(drawerId)) {
      for (const item of items) warnings.push(`[WARN ${item.rule}] ${item.message}`);
    } else {
      failures.push(...items);
    }
  };

  const checkOpenedDrawer = async (drawerId: string, openAction: () => Promise<boolean>) => {
    await closeAnyDrawer(page);
    const opened = await openAction().catch(() => false);
    if (!opened) return;
    const visible = await page.locator(".si-drawer").waitFor({ state: "visible", timeout: 5_000 }).then(() => true).catch(() => false);
    if (!visible) return;
    await page.waitForTimeout(120);
    record(drawerId, await inspectCurrentDrawer(page, drawerId));
    await closeAnyDrawer(page);
  };

  const inspectListDrawer = async (drawerId: string, trigger: RegExp, list: string) => {
    await closeAnyDrawer(page);
    try {
      await page.getByRole("button", { name: trigger }).click({ timeout: 5_000 });
      await page.getByRole("list", { name: list }).waitFor({ state: "visible", timeout: 5_000 });
      const drawer = page.locator(".si-drawer");
      await drawer.evaluate(async (el) => { await Promise.all(el.getAnimations().map((animation) => animation.finished)); });
      record(drawerId, await inspectCurrentDrawer(page, drawerId));
      if (drawerId === "skills-targets") {
        const heights = await drawer.locator(".si-drawer-list-trailing > .si-button").evaluateAll((buttons) =>
          buttons.map((button) => Math.round(button.getBoundingClientRect().height)));
        if (!heights.length || heights.some((height) => height !== 32)) {
          failures.push({ rule: "skill-target-button-height", message: `Skill 安装按钮高度应为 32px，实际 ${heights.join("、") || "未渲染"}。` });
        }
      }
    } catch (error) {
      failures.push({ rule: "DR8", message: `[${drawerId}] 抽屉检查未完成，${String(error)}` });
    } finally {
      await closeAnyDrawer(page);
    }
  };

  if (routeName === "skills") {
    await inspectListDrawer("skills-io", /^数据读写/, "读取路径列表");
    await inspectListDrawer("skills-targets", /^安装位置/, "目标目录列表");
  } else if (routeName === "project-center") {
    if (await page.getByRole("button", { name: "查看明细", exact: true }).isVisible()) {
      await inspectListDrawer("center-orphans", /^查看明细$/, "待清理任务");
    }
    const views = page.getByRole("group", { name: "项目中心视图" });
    if (!await views.isVisible()) return { failures, warnings, checkedCount };
    await views.getByRole("button", { name: "定时调度", exact: true }).click();
    await checkOpenedDrawer("center-schedule-config", async () => {
      await page.getByRole("button", { name: "配置计划", exact: true }).first().click({ timeout: 5000 });
      return true;
    });
    await views.getByRole("button", { name: "最近运行", exact: true }).click();
    await checkOpenedDrawer("center-run-detail", async () => {
      const row = page.locator('[aria-label="project-center.runs 数据表"] tbody tr[data-row-id]').first();
      await row.click({ timeout: 5000 });
      return true;
    });
    await views.getByRole("button", { name: "项目列表", exact: true }).click();
    await checkOpenedDrawer("center-attention", async () => {
      const btn = page.getByRole("button", { name: /待处理提醒/ });
      if (!await btn.count()) return false;
      await btn.first().click();
      return true;
    });
  } else if (routeName === "products") {
    await checkOpenedDrawer("products-detail", async () => {
      const row = page.locator('[aria-label="products.merged 数据表"] tbody tr[data-row-id]').first();
      if (!await row.count()) return false;
      await row.click();
      return true;
    });
    await checkOpenedDrawer("products-trend", () => clickHeaderAction(page, "趋势与分类在线率"));
    await checkOpenedDrawer("products-report", () => clickHeaderAction(page, "查看今日日报"));
    await checkOpenedDrawer("products-tags", () => clickHeaderAction(page, "标签管理"));
    await checkOpenedDrawer("products-grouping", () => clickHeaderAction(page, "SKU 父子规则预览与设置"));
  } else if (routeName === "seo") {
    await checkOpenedDrawer("seo-rules", () => clickHeaderAction(page, "规则设置"));
    await checkOpenedDrawer("seo-detail", async () => {
      const row = page.locator("table tbody tr[data-row-id]").first();
      if (!await row.count()) return false;
      await row.click();
      return true;
    });
  } else if (routeName === "todos") {
    await checkOpenedDrawer("todos-rules", () => clickHeaderAction(page, "规则配置"));
    await checkOpenedDrawer("todos-detail", async () => {
      const row = page.locator("table tbody tr[data-row-id]").first();
      if (!await row.count()) return false;
      await row.click();
      return true;
    });
  } else if (routeName === "edm") {
    await checkOpenedDrawer("edm-grouping", () => clickHeaderAction(page, "SKU 父子规则预览与设置"));
    await checkOpenedDrawer("edm-media-history", () => clickHeaderAction(page, "最近图片任务结果"));
  }

  return { failures, warnings, checkedCount };
}
