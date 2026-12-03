import { checkState, checkUnitary } from './check';
import { getState, getUnitary } from './inspect';
import { describeSimulator, getCircuit } from './read';
import { fail, type AgentContext, type AgentTool, type ToolResult } from './types';
import {
  placeControlTool, placeGateTool, removeTool, setCircuitTool, setInitialTool, setParamsTool,
} from './write';

export const AGENT_TOOLS: readonly AgentTool[] = [
  describeSimulator, getCircuit, getState, getUnitary, checkUnitary, checkState,
  setCircuitTool, placeGateTool, placeControlTool, removeTool, setParamsTool, setInitialTool,
];

/** Runs a tool; a throw becomes a failure result so the agent always gets an answer. */
export function runTool(tool: AgentTool, input: unknown, ctx: AgentContext): ToolResult {
  try {
    return tool.run(input, ctx);
  } catch (e) {
    return fail(`Internal error: ${e instanceof Error ? e.message : String(e)}`);
  }
}
