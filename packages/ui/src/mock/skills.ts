import type { SiteIndexApi, SiteIndexError } from "@siteindex/shared";
import { clone, mockSkillBodies, mockSkillTargets, mockSkills, reply } from "./context";

export function createSkillsMock(): SiteIndexApi["skills"] {
  // Cleanup removes entries only from this API instance. Keep the live has_update getters.
  let skills = mockSkills.slice();
  const targetsBySkill = { ...mockSkillTargets };
  return {
    list: () => reply(() => {
      const emptyListMode = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("mock") === "empty-skills";
      return emptyListMode ? [] : clone(skills);
    }),
    get: (name) => reply(() => {
      const info = skills.find((skill) => skill.name === name);
      if (!info) throw new Error("找不到 Skill：" + name);
      return { info: clone(info), body: mockSkillBodies[name] ?? "# " + name + "\n\n请先阅读项目 README，再根据当前数据完成任务。" };
    }),
    targets: (name) => reply(() => clone(targetsBySkill[name] ?? [])),
    cleanRetired: () => reply(() => {
      const retired = skills.filter((skill) => skill.retired);
      let removed_count = 0;
      const removed_skills: string[] = [];
      for (const { name } of retired) {
        const installed = targetsBySkill[name]?.filter(({ status }) => status === "latest" || status === "outdated") ?? [];
        removed_count += installed.length;
        if (installed.length) removed_skills.push(name);
        delete targetsBySkill[name];
      }
      skills = skills.filter((skill) => !skill.retired);
      return { removed_count, removed_skills, skipped: [] };
    }),
    install: (name, targetId) => reply(() => {
      if (mockSkills.find((skill) => skill.name === name)?.retired) {
        throw { code: "CONFIG_INVALID", message: "此 Skill 已退役，不能重新安装。", detail: name } satisfies SiteIndexError;
      }
      const target = targetsBySkill[name]?.find((item) => item.target_id === targetId);
      if (!target) throw new Error("找不到 Skill 安装位置：" + targetId);
      if (target.local_newer) return clone(target);
      target.status = "latest";
      target.dir ??= "C:/SiteIndex/mock-skills/" + name;
      return clone(target);
    }),
    syncAllProjects: () => reply(() => {
      for (const targets of Object.values(targetsBySkill)) {
        for (const target of targets) if (target.target_id.startsWith("project:")) target.status = "latest";
      }
    }),
  };
}
