import type { EdmCampaign, ISODate } from "@siteindex/shared";

/** Return the effective date for an already-sent campaign, excluding future records. */
export function sentCampaignDate(campaign: Pick<EdmCampaign, "date" | "send_date" | "status">, asOf: string): ISODate | null {
  if (campaign.status !== "sent") return null;
  const date = campaign.send_date || campaign.date;
  return date && date <= asOf ? date : null;
}
