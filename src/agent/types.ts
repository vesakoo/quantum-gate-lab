import type { Circuit } from '../model/circuit';

export type Writer = 'agent' | 'learner';

export interface AgentContext {
  get(): Circuit;
  /**
   * Replaces the circuit. With `claim` the agent becomes the last writer (after `set_circuit`, or any
   * write on an empty circuit); without it the owner is unchanged, so small edits on the learner's
   * circuit keep the replace guard armed.
   */
  set(c: Circuit, opts?: { claim?: boolean }): void;
  lastWriter(): Writer;
}

export type ToolResult = ({ ok: true } & Record<string, unknown>) | { ok: false; reason: string };

export const fail = (reason: string): ToolResult => ({ ok: false, reason });

export interface AgentTool {
  name: string;
  description: string;
  inputSchema: object;
  annotations?: { readOnlyHint?: boolean; consequentialHint?: boolean };
  run(input: unknown, ctx: AgentContext): ToolResult;
}

/** Index of the last non-empty step + 1 (0 for an empty circuit). */
export function stepCount(c: Circuit): number {
  for (let i = c.steps.length - 1; i >= 0; i--) {
    if (c.steps[i].ops.length > 0 || c.steps[i].controls.length > 0) return i + 1;
  }
  return 0;
}

/** Validates a 1-based step number (0 allowed with `allowZero`, meaning the input state). */
export function readStep(
  input: unknown,
  key: string,
  c: Circuit,
  { allowZero }: { allowZero: boolean },
): number | ToolResult {
  const v = (input as Record<string, unknown> | null | undefined)?.[key];
  const min = allowZero ? 0 : 1;
  const max = c.steps.length;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    return fail(`${key} must be an integer from ${min} to ${max} (steps are 1-based, as in the UI)`);
  }
  return v;
}
