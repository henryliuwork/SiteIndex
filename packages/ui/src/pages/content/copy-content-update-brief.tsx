import { useState } from "react";
import { Clipboard } from "lucide-react";
import type { BlogPost, OverviewData } from "@siteindex/shared";
import { api, apiErrorMessage } from "../../api";
import { Button, useToast } from "../../components";
import { buildContentUpdateBrief } from "./update-brief";

export function CopyContentUpdateBriefButton({
  projectId,
  url,
  article,
  fallbackTitle,
  analytics,
  analyticsUnavailable,
  analyticsLoading = false,
}: {
  projectId: string;
  url: string;
  article?: BlogPost | null;
  fallbackTitle?: string | null;
  analytics?: OverviewData["analytics"];
  analyticsUnavailable?: boolean;
  analyticsLoading?: boolean;
}) {
  const [copying, setCopying] = useState(false);
  const toast = useToast();

  const copyBrief = async () => {
    if (copying) return;
    setCopying(true);
    try {
      const brief = await buildContentUpdateBrief(api, projectId, url, article, fallbackTitle, analytics, analyticsUnavailable);
      await api.shell.copyText(brief.text);
      toast.success(brief.missingFields.length
        ? `内容更新简报已复制，包含 ${brief.missingFields.length} 项待补充信息。`
        : "内容更新简报已复制。请根据其中标注的信息复核。" );
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "内容更新简报复制失败，剪贴板未更新。"));
    } finally {
      setCopying(false);
    }
  };

  return <Button size="small" icon={<Clipboard size={14} />} disabled={copying || analyticsLoading} onClick={() => void copyBrief()}>
    {analyticsLoading ? "正在读取分析数据…" : copying ? "正在整理简报…" : "复制内容更新简报"}
  </Button>;
}
