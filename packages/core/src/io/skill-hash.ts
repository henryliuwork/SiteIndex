import { createHash } from "node:crypto";

/** Matches Desktop skill-service hashContent for UTF-8 Skill markdown. */
export function hashSkillContent(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}
