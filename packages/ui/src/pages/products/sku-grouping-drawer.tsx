import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import type { SkuGroupingRule } from "@siteindex/shared";
import { api } from "../../api";
import {
  Button,
  Drawer,
  DrawerFooter,
  DrawerKeyValueList,
  DrawerList,
  DrawerMetricGrid,
  DrawerSection,
  DrawerState,
  InfoTooltip,
} from "../../components";
import { fetchSkuGroupingPreview, skuGroupingPreviewQueryKey } from "../project-settings-config/sku-grouping-preview";

export interface SkuGroupingRuleDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  rule: SkuGroupingRule;
  title?: string;
  helpText?: string;
  notice?: ReactNode;
  onOpenSettings: () => void;
}

export function SkuGroupingRuleDrawer({
  open,
  onOpenChange,
  projectId,
  rule,
  title = "SKU 父子规则预览",
  helpText = "预览由 Core 计算，不代表父 SKU 的库存或在线率。",
  notice,
  onOpenSettings,
}: SkuGroupingRuleDrawerProps) {
  const previewQuery = useQuery({
    queryKey: skuGroupingPreviewQueryKey(projectId, rule),
    queryFn: () => fetchSkuGroupingPreview(api, projectId, rule),
    enabled: open,
    staleTime: 60_000,
  });
  const preview = previewQuery.data;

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
          <Button variant="primary" onClick={onOpenSettings}>前往项目设置</Button>
        </DrawerFooter>
      }
    >
      <div className="si-products-grouping-preview">
        {notice}
        <DrawerSection title="当前规则">
          <DrawerKeyValueList
            items={[
              { label: "匹配方式", value: rule.type },
              { label: "规则表达式", value: <code>{rule.value}</code> },
            ]}
          />
        </DrawerSection>
        <DrawerState
          loading={previewQuery.isLoading}
          loadingLabel="正在通过 Core 计算 SKU 分组预览…"
          error={previewQuery.isError ? previewQuery.error : null}
          errorLabel="SKU 分组预览加载失败。"
          onRetry={() => void previewQuery.refetch()}
          empty={!previewQuery.isLoading && !previewQuery.isError && !preview}
          emptyTitle="正在准备 SKU 分组预览"
        >
          {preview && (
            <>
              <DrawerSection title="匹配概览">
                <DrawerMetricGrid
                  columns={3}
                  items={[
                    { label: "父 SKU", value: `${preview.parents} 个` },
                    { label: "已匹配子 SKU", value: `${preview.children} 个`, tone: "ok" },
                    { label: "未匹配 SKU", value: `${preview.unmatched} 个`, tone: preview.unmatched > 0 ? "warn" : "default" },
                  ]}
                />
              </DrawerSection>
              <DrawerSection title="分组样例" meta={preview.samples.length ? `${Math.min(preview.samples.length, 6)} / ${preview.samples.length}` : undefined}>
                <DrawerState
                  empty={preview.samples.length === 0}
                  emptyTitle="暂无分组样例"
                  emptyDescription="当前规则没有可展示的分组样例。"
                >
                  <DrawerList
                    ariaLabel="SKU 分组样例"
                    items={preview.samples.slice(0, 6).map((sample) => ({
                      key: sample.parent,
                      primary: sample.parent,
                      secondary: `${sample.children.slice(0, 4).join("、")}${sample.children.length > 4 ? " …" : ""}`,
                      trailing: <span className="si-muted">{sample.children.length} 个子 SKU</span>,
                    }))}
                  />
                </DrawerState>
              </DrawerSection>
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
      </div>
    </Drawer>
  );
}
