import { memo } from "react";
import { CopyableCell } from "../../components";

export const SeoUrlCell = memo(function SeoUrlCell({ url, baseUrl, children }: { url: string; baseUrl?: string; children: React.ReactNode }) {
  let absoluteUrl = url;
  try {
    if (!/^https?:\/\//i.test(url)) absoluteUrl = new URL(url, baseUrl).toString();
    if (!/^https?:\/\//i.test(absoluteUrl)) return <>{children}</>;
  } catch {
    return <>{children}</>;
  }
  return <CopyableCell value={absoluteUrl} label="复制 URL" toastMessage="已复制 URL">{children}</CopyableCell>;
});
