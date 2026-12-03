import { describe, expect, it, vi } from 'vitest';
import {
  placeControlTool, placeGateTool, removeTool, setCircuitTool, setInitialTool, setParamsTool, whyRejected,
} from '../../src/agent/write';
import type { AgentContext, Writer } from '../../src/agent/types';
import { emptyCircuit, type Circuit } from '../../src/model/circuit';
import { placeGate } from '../../src/model/edit';
import { parseCircuit } from '../../src/model/serialize';

function mk(c: Circuit, writer: Writer = 'agent') {
  const state = { c, writer };
  const set = vi.fn((n: Circuit, opts?: { claim?: boolean }) => {
    state.c = n;
    if (opts?.claim) state.writer = 'agent';
  });
  const ctx: AgentContext = { get: () => state.c, set, lastWriter: () => state.writer };
  return { ctx, set, state };
}
const ok = { numQubits: 2, initial: [0, 0], steps: [{ ops: [{ gate: 'H', wires: [0] }] }, { ops: [{ gate: 'X', wires: [1] }], controls: [{ wire: 0, kind: 'on1' }] }] };

describe('set_circuit', () => {
  it('builds and assigns ids', () => {
    const { ctx, state } = mk(emptyCircuit(2));
    const r: any = setCircuitTool.run(ok, ctx);
    expect(r.ok).toBe(true);
    expect(r.circuit.steps).toHaveLength(2);
    const ids = state.c.steps.flatMap((s) => s.ops.map((o) => o.id));
    expect(new Set(ids).size).toBe(2);
    expect(state.c.steps.length).toBeGreaterThanOrEqual(12);
    expect(parseCircuit(JSON.stringify(state.c)).ok).toBe(true);
  });
  it('passes parseCircuit errors through with 1-based steps', () => {
    const bad = { numQubits: 2, initial: [0, 0], steps: [{ ops: [{ gate: 'H', wires: [0] }, { gate: 'X', wires: [0] }] }] };
    const { ctx, set } = mk(emptyCircuit(2));
    const r: any = setCircuitTool.run(bad, ctx);
    expect(r).toEqual({ ok: false, reason: 'Step 1: wire 0 used more than once' });
    expect(set).not.toHaveBeenCalled();
    expect((setCircuitTool.run({ ...ok, numQubits: 11 }, ctx) as any).reason).toBe('numQubits must be an integer from 1 to 10');
  });
  it('defaults omitted params like place_gate', () => {
    const { ctx, state } = mk(emptyCircuit(1));
    expect((setCircuitTool.run({ numQubits: 1, initial: [0], steps: [{ ops: [{ gate: 'U', wires: [0] }, ] }] }, ctx) as any).ok).toBe(true);
    expect(state.c.steps[0].ops[0].params).toEqual(['pi/2', '0', 'pi']);
  });
  it('refuses an unparsable angle', () => {
    const { ctx } = mk(emptyCircuit(2));
    const r: any = setCircuitTool.run({ numQubits: 1, initial: [0], steps: [{}, { ops: [{ gate: 'RX', wires: [0], params: ['pi/'] }] }] }, ctx);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/step 2/);
    expect(r.reason).toMatch(/RX/);
    expect(r.reason).toMatch(/pi\//);
  });
  it('guards the learner circuit', () => {
    const learnerC = placeGate(emptyCircuit(2), 'H', 0, 0);
    const a = mk(learnerC, 'learner');
    const r: any = setCircuitTool.run(ok, a.ctx);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('confirm: true');
    expect(r.reason).toMatch(/ask the learner/i);
    expect(a.set).not.toHaveBeenCalled();
    expect((setCircuitTool.run({ ...ok, confirm: true }, a.ctx) as any).ok).toBe(true);
    expect((setCircuitTool.run(ok, mk(emptyCircuit(2), 'learner').ctx) as any).ok).toBe(true);
    expect((setCircuitTool.run(ok, mk(learnerC, 'agent').ctx) as any).ok).toBe(true);
    expect(setCircuitTool.annotations?.consequentialHint).toBe(true);
  });
});

describe('ownership', () => {
  const learnerC = () => placeGate(emptyCircuit(2), 'H', 0, 0);
  it('a no-op write does not call set and keeps the guard armed', () => {
    const a = mk(learnerC(), 'learner');
    const r: any = setInitialTool.run({ initial: [0, 0] }, a.ctx);
    expect(r.ok).toBe(true);
    expect(r.circuit.steps).toHaveLength(1);
    expect(a.set).not.toHaveBeenCalled();
    expect((setCircuitTool.run(ok, a.ctx) as any).ok).toBe(false);
  });
  it('small edits on a learner circuit do not claim it', () => {
    const a = mk(learnerC(), 'learner');
    expect((placeGateTool.run({ gate: 'X', step: 2, wires: [1] }, a.ctx) as any).ok).toBe(true);
    expect(a.set).toHaveBeenLastCalledWith(expect.anything(), { claim: false });
    expect((setCircuitTool.run(ok, a.ctx) as any).ok).toBe(false);
  });
  it('writes on an empty circuit and set_circuit claim it', () => {
    const a = mk(emptyCircuit(2), 'learner');
    expect((placeGateTool.run({ gate: 'X', step: 1, wires: [1] }, a.ctx) as any).ok).toBe(true);
    expect(a.set).toHaveBeenLastCalledWith(expect.anything(), { claim: true });
    expect((setCircuitTool.run(ok, a.ctx) as any).ok).toBe(true);
    expect(a.set).toHaveBeenLastCalledWith(expect.anything(), { claim: true });
    expect((placeGateTool.run({ gate: 'Z', step: 3, wires: [1] }, a.ctx) as any).ok).toBe(true);
    expect((setCircuitTool.run(ok, a.ctx) as any).ok).toBe(true);
  });
});

describe('place_gate', () => {
  it('uses 1-based steps, explicit wires, defaults and returns opId', () => {
    const { ctx, state } = mk(emptyCircuit(3));
    const r: any = placeGateTool.run({ gate: 'SWAP', step: 2, wires: [2, 0] }, ctx);
    expect(r.ok).toBe(true);
    expect(state.c.steps[1].ops[0].wires).toEqual([2, 0]);
    expect(r.opId).toBe(state.c.steps[1].ops[0].id);
    const g: any = placeGateTool.run({ gate: 'RX', step: 1, wires: [0] }, ctx);
    expect(state.c.steps[0].ops[0].params).toEqual(['pi/2']);
    expect(g.opId).toBeTruthy();
    const p: any = placeGateTool.run({ gate: 'RX', step: 3, wires: [0], params: ['pi/4'] }, ctx);
    expect(p.ok).toBe(true);
    expect(state.c.steps[2].ops[0].params).toEqual(['pi/4']);
  });
  it('names the occupying gate and validates params', () => {
    const { ctx } = mk(placeGate(emptyCircuit(2), 'H', 0, 0));
    const r: any = placeGateTool.run({ gate: 'X', step: 1, wires: [0] }, ctx);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/H/);
    expect((placeGateTool.run({ gate: 'RX', step: 2, wires: [0], params: ['pi/'] }, ctx) as any).reason).toMatch(/param/);
    expect((placeGateTool.run({ gate: 'RX', step: 2, wires: [0], params: [] }, ctx) as any).ok).toBe(false);
    expect((placeGateTool.run({ gate: 'NOPE', step: 2, wires: [0] }, ctx) as any).ok).toBe(false);
  });
  it('refuses a step beyond the step limit', () => {
    const c = emptyCircuit(1, 501);
    const { ctx, set } = mk(c);
    const r: any = placeGateTool.run({ gate: 'X', step: 501, wires: [0] }, ctx);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/500/);
    const k: any = placeControlTool.run({ step: 501, wire: 0, kind: 'on1' }, ctx);
    expect(k.ok).toBe(false);
    expect(k.reason).toMatch(/500/);
    expect(set).not.toHaveBeenCalled();
  });
});

describe('place_control / remove', () => {
  it('place_control refuses next to a measure', () => {
    const { ctx } = mk(placeGate(emptyCircuit(2), 'MEASURE', 0, 1));
    const r: any = placeControlTool.run({ step: 1, wire: 0, kind: 'on1' }, ctx);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/measure/i);
    expect(whyRejected(ctx.get(), 0, [0], 'X')).toBe('');
  });
  it('removes by opId and by step+wire', () => {
    const c0 = placeGate(emptyCircuit(2), 'H', 0, 0);
    const a = mk(c0);
    const id = c0.steps[0].ops[0].id;
    expect((removeTool.run({ opId: id }, a.ctx) as any).ok).toBe(true);
    expect(a.state.c.steps[0].ops).toHaveLength(0);
    expect((removeTool.run({ opId: 'nope' }, a.ctx) as any).ok).toBe(false);
    const b = mk(emptyCircuit(2));
    expect((placeControlTool.run({ step: 2, wire: 1, kind: 'on0' }, b.ctx) as any).ok).toBe(true);
    expect((removeTool.run({ step: 2, wire: 1 }, b.ctx) as any).ok).toBe(true);
    expect(b.state.c.steps[1].controls).toHaveLength(0);
    expect((removeTool.run({ step: 2, wire: 1 }, b.ctx) as any).ok).toBe(false);
    expect((removeTool.run({ opId: id, step: 1, wire: 0 }, b.ctx) as any).ok).toBe(false);
    expect((removeTool.run({}, b.ctx) as any).ok).toBe(false);
  });
});

describe('integer validation', () => {
  it('gives specific reasons', () => {
    const { ctx } = mk(emptyCircuit(2));
    expect((placeGateTool.run({ gate: 'X', step: 1, wires: [0.5] }, ctx) as any).reason).toMatch(/integer/);
    expect((placeControlTool.run({ step: 1, kind: 'on1' }, ctx) as any).reason).toMatch(/wire must be an integer/);
    expect((removeTool.run({ step: 1 }, ctx) as any).reason).toMatch(/wire must be an integer/);
    expect((removeTool.run({ wire: 0 }, ctx) as any).reason).toMatch(/step must be an integer/);
  });
});

describe('set_params / set_initial', () => {
  it('refuses an unparsable angle and leaves the circuit', () => {
    const c0 = placeGate(emptyCircuit(1), 'RX', 0, 0);
    const { ctx, set } = mk(c0);
    const r: any = setParamsTool.run({ opId: c0.steps[0].ops[0].id, params: ['pi/'] }, ctx);
    expect(r.ok).toBe(false);
    expect(set).not.toHaveBeenCalled();
    const g: any = setParamsTool.run({ opId: c0.steps[0].ops[0].id, params: ['pi/3'] }, ctx);
    expect(g.ok).toBe(true);
    expect(ctx.get().steps[0].ops[0].params).toEqual(['pi/3']);
  });
  it('set_initial', () => {
    const { ctx, state } = mk(emptyCircuit(3));
    expect((setInitialTool.run({ initial: [1, 0] }, ctx) as any).ok).toBe(false);
    expect((setInitialTool.run({ initial: [1, 0, 2] }, ctx) as any).ok).toBe(false);
    expect((setInitialTool.run({ initial: [1, 0, 1] }, ctx) as any).ok).toBe(true);
    expect(state.c.initial).toEqual([1, 0, 1]);
  });
});
