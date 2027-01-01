/**
 * The chat tools that change a user-level setting after their own single-use
 * card (agents/chatEditApproval.ts): each with the header its card is asked
 * under. The MCP catalog (services/mcpServer.ts) and Pi (agents/pi/piTools.ts)
 * register them from this one table.
 */
import { botEditTool } from './botEditTool';
import type { ChatEditCaller } from './chatEditApproval';
import { customAgentEditTool } from './customAgentEditTool';
import type { HostApprover } from './hostApproval';
import { editSkillTool } from './skillEditTool';
import { saveWorkflowTool } from './saveWorkflowTool';
import type { McpTextResult } from './tools/types';
import { userInstructionsTool } from './userInstructionsTool';

export interface ChatEditTool {
  tool: (caller: ChatEditCaller, raw: unknown, approve: HostApprover) => Promise<McpTextResult>;
  /** The ask_user header of its card. */
  header: string;
  /** Pi's label for the call. */
  label: string;
}

export const CHAT_EDIT_TOOLS: Readonly<Record<'update_user_instructions' | 'edit_skill' | 'edit_custom_agent' | 'edit_bot' | 'save_workflow', ChatEditTool>> = {
  update_user_instructions: { tool: userInstructionsTool, header: 'Instructions', label: 'Update your instructions' },
  edit_skill: { tool: editSkillTool, header: 'Skill', label: 'Edit skill' },
  edit_custom_agent: { tool: customAgentEditTool, header: 'Agent', label: 'Edit custom agent' },
  edit_bot: { tool: botEditTool, header: 'Bot', label: 'Edit Bot' },
  save_workflow: { tool: saveWorkflowTool, header: 'Workflow', label: 'Save workflow' },
};
