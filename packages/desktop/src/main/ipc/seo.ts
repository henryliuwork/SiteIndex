import type { IpcHandlerImplementations } from "../ipc-registry.js";
import type { IpcContext } from "./context.js";

export function createSeoHandlers(context: IpcContext): IpcHandlerImplementations {
  return {
    "seo.summary": (id) => context.withProject(id, (projectId) => context.core.seo.summary(projectId)),
    "seo.pageBrief": (...args) =>
      context.withProject(args[0], (id) => context.core.seo.pageBrief!(id, args[1] as string)),
    "seo.issueCandidates": (...args) =>
      context.withProject(args[0], (id) => context.core.seo.issueCandidates!(id, args[1] as string | undefined)),
    "seo.internalLinkContext": (...args) =>
      context.withProject(args[0], (id) => context.core.seo.internalLinkContext!(id, args[1] as string)),
    "seo.listIssues": (...args) =>
      context.withProject(args[0], (id) =>
        context.core.seo.listIssues(id, args[1] as Parameters<typeof context.core.seo.listIssues>[1]),
      ),
    "seo.setIssueStatus": (...args) =>
      context.withProject(args[0], (id) =>
        context.core.seo.setIssueStatus(id, args[1] as Parameters<typeof context.core.seo.setIssueStatus>[1]),
      ),
    "seo.setRuleIgnored": (...args) =>
      context.withProject(args[0], (id) =>
        context.core.seo.setRuleIgnored(id, args[1] as Parameters<typeof context.core.seo.setRuleIgnored>[1], args[2] as boolean),
      ),
    "seo.getRuleSettings": (id) =>
      context.withProject(id, (projectId) => context.core.seo.getRuleSettings(projectId)),
    "seo.listPages": (...args) =>
      context.withProject(args[0], (id) =>
        context.core.seo.listPages(id, args[1] as Parameters<typeof context.core.seo.listPages>[1]),
      ),
    "seo.listPageRows": (...args) =>
      context.withProject(args[0], (id) =>
        context.core.seo.listPageRows(id, args[1] as Parameters<typeof context.core.seo.listPageRows>[1]),
      ),
    "seo.listLinks": (...args) =>
      context.withProject(args[0], (id) =>
        context.core.seo.listLinks(id, args[1] as Parameters<typeof context.core.seo.listLinks>[1]),
      ),
    "seo.orphanPages": (id) => context.withProject(id, (projectId) => context.core.seo.orphanPages(projectId)),
    "seo.getPage": (...args) => context.withProject(args[0], (id) => context.core.seo.getPage(id, args[1] as string)),
    "seo.googleSiteUrl": (url) => context.core.seo.googleSiteUrl(url as string),
    "seo.checkIndex": (id) =>
      context.withProject(id, (projectId) =>
        context.jobs.run({ projectPath: context.projects.resolveProject(projectId), job: "index-check" }),
      ),
    "seo.indexHistory": (...args) =>
      context.withProject(args[0], (id) => context.core.seo.indexHistory!(id, args[1] as string | undefined)),
  };
}
