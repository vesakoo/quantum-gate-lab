import { describe, expect, it } from 'vitest';
import { AGENT_TOOLS, runTool } from '../../src/agent/tools';
import type { AgentContext } from '../../src/agent/types';
import { emptyCircuit } from '../../src/model/circuit';

const ctx: AgentContext = { get: () => emptyCircuit(), set: () => {}, lastWriter: () => 'learner' };

describe('AGENT_TOOLS', () => {
  it('names', () => {
    expect(AGENT_TOOLS.map((t) => t.name)).toEqual([
      'describe_simulator', 'get_circuit', 'get_state', 'get_unitary', 'check_unitary', 'check_state',
      'set_circuit', 'place_gate', 'place_control', 'remove', 'set_params', 'set_initial',
    ]);
    for (const t of AGENT_TOOLS) expect((t.inputSchema as any).type).toBe('object');
  });
});

describe('runTool', () => {
  it('never throws', () => {
    for (const t of AGENT_TOOLS) {
      for (const input of [undefined, null, 42, { step: '2' }, { wires: [99] }]) {
        const r = runTool(t, input, ctx);
        expect(typeof r.ok).toBe('boolean');
      }
    }
  });
  it('turns a throw into a failure', () => {
    const t = { ...AGENT_TOOLS[0], run: () => { throw new Error('boom'); } };
    const r = runTool(t, {}, ctx);
    expect(r).toEqual({ ok: false, reason: 'Internal error: boom' });
  });
});
