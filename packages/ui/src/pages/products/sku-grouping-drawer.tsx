import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { SkuGroupingConfig, SkuGroupingRule } from "@siteindex/shared";
import { api } from "../../api";
import {
  Button,
  Chip,
  Drawer,
  DrawerFooter,
  DrawerKeyValueList,
  DrawerList,
  DrawerMetricGrid,
  DrawerSection,
  DrawerState,
  InfoTooltip,
} from "../../components";
import { modeLabels, ruleLabels, skuTemplateForRule } from "../project-settings-config/sku-grouping-presets";
import { fetchSkuGroupingPreview, groupingMode, reasonItems, basisLabels, unmatchedLabels, usesSkuRule, skuGroupingPreviewQueryKey } from "../project-settings-config/sku-grouping-preview";

export interface SkuGroupingRuleDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  grouping?: SkuGroupingConfig;
  rule?: SkuGroupingRule;
  title?: string;
  helpText?: string;
  notice?: ReactNode;
  onOpenSettings: () => void;
}

export function SkuGroupingRuleDrawer({
  open,
  onOpenChange,
  projectId,
  grouping,
  rule,
  title = "SKU 父子规则预览",
  helpText = "分组预览不代表父 SKU 的库存或在线率。",
  notice,
  onOpenSettings,
}: SkuGroupingRuleDrawerProps) {
  const config: SkuGroupingConfig = grouping ?? { enabled: Boolean(rule), rule: rule ?? { type: "separator", value: "-" } };
  const previewQuery = useQuery({
    queryKey: skuGroupingPreviewQueryKey(projectId, config),
    queryFn: () => fetchSkuGroupingPreview(api, projectId, config),
    enabled: open,
    staleTime: 60_000,
  });
  const preview = previewQuery.data;
  const reasons = reasonItems(preview?.by_reason && { manual: 0, title_prefix: 0, ...preview.by_reason });

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      width="standard"
      title={
        <>
          <span>{title}</span>
          <InfoTooltip content={helpText} label={`${title}说明`} />
        </>
      }
      footer={
        <DrawerFooter>
          <Button variant="primary" onClick={onOpenSettings}>前往设置修改规则</Button>
        </DrawerFooter>
      }
    >
      {notice && <DrawerSection>{notice}</DrawerSection>}
      <DrawerSection title="当前规则">
        <DrawerKeyValueList items={[
          { label: "识别方式", value: modeLabels[groupingMode(config)] },
          ...(groupingMode(config) === "off" ? [] : [{ label: "编码模板", value: usesSkuRule(config)
            ? skuTemplateForRule(config.rule)?.label ?? "自定义" + ruleLabels[config.rule.type] : "仅靠自动结构识别" }]),
          { label: "标题前缀识别", value: groupingMode(config) !== "off" && config.use_title_prefix ? "已启用" : "未启用" },
          { label: "示例与手动指定", value: (config.examples?.length ?? 0) + " 组" },
          ...(usesSkuRule(config) ? [{ label: ruleLabels[config.rule.type], value: <code>{config.rule.value}</code> }] : []),
        ]} />
      </DrawerSection>
      <DrawerState
        loading={previewQuery.isLoading}
        loadingLabel="正在计算 SKU 分组预览…"
        error={previewQuery.isError ? previewQuery.error : null}
        errorLabel="SKU 分组预览加载失败。"
        onRetry={() => void previewQuery.refetch()}
        empty={!previewQuery.isLoading && !previewQuery.isError && !preview}
        emptyTitle="正在准备 SKU 分组预览"
      >
        {preview && (
          <>
            <DrawerSection title="匹配概览" meta={!api.sku?.previewFamilies ? "旧版预览仅按命名规则计算" : undefined}>
              <DrawerMetricGrid
                columns={(preview.page_discovered ?? 0) > 0 ? 4 : 3}
                items={[
                  { label: "父 SKU", value: `${preview.parents} 个` },
                  { label: "已匹配子 SKU", value: `${preview.children} 个`, tone: "ok" },
                  { label: "Feed 未归组", value: `${preview.unmatched} 个`, tone: preview.unmatched > 0 ? "warn" : "default" },
                  ...((preview.page_discovered ?? 0) > 0 ? [{ label: "页面发现暂不处理", value: `${preview.page_discovered} 个` }] : []),
                ]}
              />
            </DrawerSection>
            {reasons.length > 0 && <DrawerSection title="识别依据">
              <DrawerKeyValueList items={reasons} />
            </DrawerSection>}
            <DrawerSection title="分组样例" meta={preview.samples.length ? `${Math.min(preview.samples.length, 6)} / ${preview.samples.length}` : undefined}>
              <DrawerState
                empty={preview.samples.length === 0}
                emptyTitle="暂无分组样例"
                emptyDescription="当前规则没有可展示的分组样例。"
              >
                <DrawerList
                  ariaLabel="SKU 分组样例"
                  items={preview.samples.slice(0, 6).map(sample => {
                    const basis = sample.basis ?? sample.reason;
                    return {
                      key: sample.parent,
                      primary: sample.parent,
                      secondary: [sample.title !== sample.parent && sample.title,
                        sample.children.slice(0, 4).join("、") + (sample.children.length > 4 ? " …" : "")].filter(Boolean).join(" · "),
                      trailing: basis && <Chip tone="info">{basisLabels[basis]}</Chip>,
                    };
                  })}
                />
              </DrawerState>
            </DrawerSection>
            {!!preview.unmatched_samples?.length && (
              <DrawerSection title="未归组 SKU 样例">
                <DrawerList ariaLabel="未归组 SKU 样例" items={preview.unmatched_samples.slice(0, 6).map(item => ({
                  key: item.sku, primary: item.sku, secondary: item.title, trailing: unmatchedLabels[item.reason],
                }))} />
              </DrawerSection>
            )}
            {!!preview.page_discovered_samples?.length && (
              <DrawerSection title="页面发现产品（暂不处理）">
                <DrawerList ariaLabel="页面发现产品" items={preview.page_discovered_samples.slice(0, 6).map(item => ({
                  key: item.sku, primary: item.sku, secondary: item.title, trailing: "暂不处理",
                }))} />
              </DrawerSection>
            )}
            {!!preview.conflicts?.length && (
              <DrawerSection title="识别依据冲突" meta={preview.conflicts.length + " 个"}>
                <DrawerList ariaLabel="识别依据冲突" items={preview.conflicts.map(item => ({
                  key: item.sku, primary: item.sku,
                  secondary: basisLabels[item.chosen_basis ?? item.chosen_reason] + " " + item.chosen_parent + " · 规则推断 " + item.rule_parent,
                }))} />
              </DrawerSection>
            )}
            {preview.collisions && preview.collisions.length > 0 && (
              <DrawerSection title="跳过分组（父 SKU 本身在售）" meta={`${preview.collisions.length} 组`}>
                <DrawerList
                  ariaLabel="跳过分组列表"
                  items={preview.collisions.map((collision) => ({
                    key: collision.parent,
                    primary: collision.parent,
                    secondary: `子 SKU：${collision.children.length ? collision.children.join("、") : "未提供明细"}`,
                  }))}
                />
              </DrawerSection>
            )}
          </>
        )}
      </DrawerState>
    </Drawer>
  );
}
