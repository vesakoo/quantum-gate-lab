import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerAgentTools } from '../../src/agent/webmcp';
import { AGENT_TOOLS } from '../../src/agent/tools';
import type { AgentContext } from '../../src/agent/types';
import { emptyCircuit } from '../../src/model/circuit';

const ctx: AgentContext = { get: () => emptyCircuit(), set: () => {}, lastWriter: () => 'learner' };

function install(mc: unknown) {
  Object.defineProperty(document, 'modelContext', { value: mc, configurable: true, writable: true });
}
afterEach(() => {
  delete (document as any).modelContext;
  vi.restoreAllMocks();
});

describe('registerAgentTools', () => {
  it('does nothing without modelContext', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cleanup = registerAgentTools(ctx);
    expect(() => cleanup()).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it('registers all tools with one signal', () => {
    const calls: any[] = [];
    install({ registerTool: (d: any, o: any) => { calls.push([d, o]); } });
    const cleanup = registerAgentTools(ctx);
    expect(calls).toHaveLength(12);
    const signal = calls[0][1].signal as AbortSignal;
    expect(calls.every((c) => c[1].signal === signal)).toBe(true);
    expect(signal.aborted).toBe(false);
    cleanup();
    expect(signal.aborted).toBe(true);
  });

  it('omits undefined annotation keys and returns JSON text', async () => {
    const calls: any[] = [];
    install({ registerTool: (d: any) => { calls.push(d); return Promise.resolve(); } });
    registerAgentTools(ctx);
    const d = calls.find((x) => x.name === 'get_circuit');
    const text = await d.execute({}, { signal: new AbortController().signal });
    const parsed = JSON.parse(text);
    expect(parsed.ok).toBe(true);
    for (const x of calls) {
      if (x.annotations) for (const v of Object.values(x.annotations)) expect(v).not.toBeUndefined();
    }
  });

  it('logs a rejection once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    install({ registerTool: () => Promise.reject(new Error('nope')) });
    registerAgentTools(ctx);
    await new Promise((r) => setTimeout(r, 0));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toBe('WebMCP tool registration failed:');
  });

  it('does not warn when its own cleanup aborted a pending registration (StrictMode remount)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    install({
      registerTool: (_d: unknown, o: { signal: AbortSignal }) =>
        new Promise((_, reject) => o.signal.addEventListener('abort', () => reject(o.signal.reason))),
    });
    const cleanup = registerAgentTools(ctx);
    cleanup();
    await new Promise((r) => setTimeout(r, 0));
    expect(warn).not.toHaveBeenCalled();
  });

  it('survives a synchronous throw', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    install({ registerTool: () => { throw new Error('sync'); } });
    expect(() => registerAgentTools(ctx, AGENT_TOOLS)).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
