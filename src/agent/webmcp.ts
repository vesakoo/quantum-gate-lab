import { AGENT_TOOLS, runTool } from './tools';
import type { AgentContext, AgentTool } from './types';

/** Minimal shape of the WebMCP API (Chrome, Nov 2026); kept local because it is still changing. */
interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: object;
  annotations?: { readOnlyHint?: boolean; consequentialHint?: boolean };
  execute(input: unknown, opts?: { signal?: AbortSignal }): Promise<string>;
}
interface ModelContext {
  registerTool(tool: ToolDescriptor, opts: { signal: AbortSignal }): Promise<unknown> | void;
}

function modelContext(): ModelContext | undefined {
  if (typeof document === 'undefined') return undefined;
  const mc = (document as unknown as { modelContext?: Partial<ModelContext> }).modelContext;
  return mc && typeof mc.registerTool === 'function' ? (mc as ModelContext) : undefined;
}

function descriptor(tool: AgentTool, ctx: AgentContext): ToolDescriptor {
  const d: ToolDescriptor = {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    execute: async (input) => JSON.stringify(runTool(tool, input, ctx)),
  };
  const annotations: NonNullable<ToolDescriptor['annotations']> = {};
  if (tool.annotations?.readOnlyHint !== undefined) annotations.readOnlyHint = tool.annotations.readOnlyHint;
  if (tool.annotations?.consequentialHint !== undefined) annotations.consequentialHint = tool.annotations.consequentialHint;
  if (Object.keys(annotations).length > 0) d.annotations = annotations;
  return d;
}

/** Registers the tools with WebMCP if the browser has it. The returned cleanup unregisters them. */
export function registerAgentTools(ctx: AgentContext, tools: readonly AgentTool[] = AGENT_TOOLS): () => void {
  const controller = new AbortController();
  const mc = modelContext();
  if (!mc) return () => controller.abort();
  let warned = false;
  const warn = (err: unknown) => {
    // our own cleanup aborted it (e.g. React StrictMode remount in dev): not a failure
    if (warned || controller.signal.aborted) return;
    warned = true;
    console.warn('WebMCP tool registration failed:', err);
  };
  for (const tool of tools) {
    try {
      const r = mc.registerTool(descriptor(tool, ctx), { signal: controller.signal });
      if (r && typeof (r as Promise<unknown>).then === 'function') (r as Promise<unknown>).then(undefined, warn);
    } catch (err) {
      warn(err);
    }
  }
  return () => controller.abort();
}
