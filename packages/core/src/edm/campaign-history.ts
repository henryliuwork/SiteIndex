import type { EdmCampaign, ISODate } from "@siteindex/shared";

/** Return the effective date for an already-sent campaign, excluding future records. */
export function sentCampaignDate(campaign: Pick<EdmCampaign, "date" | "send_date" | "status">, asOf: string): ISODate | null {
  if (campaign.status !== "sent") return null;
  const date = campaign.send_date || campaign.date;
  return date && date <= asOf ? date : null;
}

export function isInCampaignCooldown(sentDate: string, asOf: string, cooldownDays: number): boolean {
  const elapsedDays = Math.floor((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${sentDate}T00:00:00Z`)) / 86_400_000);
  return elapsedDays >= 0 && elapsedDays < cooldownDays;
}
