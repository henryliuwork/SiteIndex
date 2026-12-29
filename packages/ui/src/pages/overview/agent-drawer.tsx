import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Clipboard, ExternalLink } from "lucide-react";
import type { ProjectDetail } from "@siteindex/shared";
import { api, apiErrorMessage } from "../../api";
import {
  Button,
  Chip,
  Drawer,
  DrawerFooter,
  DrawerKeyValueList,
  DrawerList,
  DrawerSection,
  DrawerState,
  useToast,
} from "../../components";

interface AgentAccessDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: ProjectDetail;
  agentInstruction: string;
}

export function AgentAccessDrawer({
  open,
  onOpenChange,
  project,
  agentInstruction,
}: AgentAccessDrawerProps) {
  const navigate = useNavigate();
  const toast = useToast();
  const skillsQuery = useQuery({
    queryKey: ["skills", "list", "agent-drawer"],
    queryFn: () => api.skills.list(),
    enabled: open,
  });

  const projectId = project.summary.id;
  const projectPath = project.summary.path;

  const mcpSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            siteindex: {
              command: "siteindex",
              args: ["mcp", "--project", projectPath],
            },
          },
        },
        null,
        2,
      ),
    [projectPath],
  );

  const cliExamples = useMemo(
    () => [
      { key: "query", label: "查询产品/SEO", cmd: `siteindex query ${projectId} products --json` },
      { key: "changes", label: "查看增量变更", cmd: `siteindex changes ${projectId} --json` },
      { key: "todo", label: "查看待办清单", cmd: `siteindex todo list ${projectId} --status open --json` },
      {
        key: "agent-log",
        label: "上报 Agent 产出",
        cmd: `siteindex agent log ${projectId} --agent claude-code --task "<任务说明>" --output "_outputs/<相对路径>"`,
      },
    ],
    [projectId],
  );

  const copyText = async (text: string, label: string) => {
    try {
      await api.shell.copyText(text);
      toast.success(`已复制${label}。`);
    } catch (cause) {
      toast.error(apiErrorMessage(cause, `复制${label}失败。`));
    }
  };

  const activeSkills = (skillsQuery.data ?? []).filter((item) => !item.retired);
  const outdatedSkills = activeSkills.filter((item) => item.has_update).length;

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title="Agent 接入"
      description={project.summary.domain}
      width="standard"
      footer={
        <DrawerFooter>
          <Button
            size="small"
            icon={<ExternalLink size={13} />}
            onClick={() => {
              onOpenChange(false);
              navigate("/skills");
            }}
          >
            {activeSkills.length > 6 ? `查看全部 ${activeSkills.length} 个 Skill` : "管理 Skills"}
          </Button>
          <Button
            variant="primary"
            size="small"
            icon={<Clipboard size={13} />}
            disabled={!agentInstruction}
            onClick={() => void copyText(agentInstruction, "Agent 接入指令")}
          >
            复制接入指令
          </Button>
        </DrawerFooter>
      }
    >
      <div className="si-drawer-stack">
        <DrawerSection title="工作区就绪状态">
          <DrawerKeyValueList
            items={[
              { label: "项目目录", value: projectPath },
              { label: "数据目录", value: "index/（只读消费）" },
              { label: "内置 Skills", value: skillsQuery.isLoading ? "检查中…" : `${activeSkills.length} 个${outdatedSkills > 0 ? `（${outdatedSkills} 个可更新）` : "（已同步）"}` },
            ]}
          />
        </DrawerSection>

        <DrawerSection
          title="常用 CLI 命令"
          meta="支持 --json"
        >
          <DrawerList
            ariaLabel="常用 CLI 命令"
            items={cliExamples.map((item) => ({
              key: item.key,
              primary: item.label,
              secondary: item.cmd,
              trailing: (
                <Button size="small" onClick={() => void copyText(item.cmd, item.label)}>
                  复制
                </Button>
              ),
            }))}
          />
        </DrawerSection>

        <DrawerSection
          title="MCP 配置片段"
          actions={
            <Button size="small" icon={<Clipboard size={13} />} onClick={() => void copyText(mcpSnippet, "MCP 配置")}>
              复制 JSON
            </Button>
          }
        >
          <code className="si-agent-code-block">{mcpSnippet}</code>
        </DrawerSection>

        <DrawerSection title="已内置 Skills" meta={skillsQuery.data ? `${activeSkills.length} 个` : undefined}>
          <DrawerState
            loading={skillsQuery.isLoading}
            error={skillsQuery.isError ? skillsQuery.error : null}
            onRetry={() => void skillsQuery.refetch()}
            empty={!skillsQuery.isLoading && activeSkills.length === 0}
            emptyTitle="暂无内置 Skill"
            emptyDescription="前往 Skill 中心查看可用 Skill。"
          >
            <DrawerList
              ariaLabel="内置 Skill 列表"
              items={activeSkills.slice(0, 6).map((skill) => ({
                key: skill.name,
                primary: skill.name,
                secondary: skill.description,
                trailing: <Chip tone={skill.has_update ? "warn" : "neutral"}>{skill.version}{skill.has_update ? " · 待同步" : ""}</Chip>,
              }))}
            />
          </DrawerState>
        </DrawerSection>
      </div>
    </Drawer>
  );
}
