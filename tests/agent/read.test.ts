import { describe, expect, it } from 'vitest';
import { describeSimulator, getCircuit } from '../../src/agent/read';
import { readStep, type AgentContext } from '../../src/agent/types';
import { emptyCircuit, type Circuit } from '../../src/model/circuit';
import { circuitOperators } from '../../src/model/operators';
import { GATE_INFO } from '../../src/sim/gates';
import { GATE_DOCS } from '../../src/ui/gateDocs';
import { formatOperators } from '../../src/ui/operatorText';

const ctxOf = (c: Circuit): AgentContext => ({ get: () => c, set: () => {}, lastWriter: () => 'learner' });

describe('describe_simulator', () => {
  it('lists every gate', () => {
    const r = describeSimulator.run({}, ctxOf(emptyCircuit())) as any;
    expect(r.ok).toBe(true);
    expect(r.gates.map((g: any) => g.id)).toEqual(Object.keys(GATE_INFO));
    const h = r.gates.find((g: any) => g.id === 'H');
    expect(h).toMatchObject({
      id: 'H', label: 'H', arity: 1, params: [], kind: 'unitary',
      name: GATE_DOCS.H.name, description: GATE_DOCS.H.description,
    });
    expect(r.controls.map((c: any) => c.kind)).toEqual(['on1', 'on0']);
    expect(r.limits).toEqual({ maxQubits: 10, maxSteps: 500, maxMatrixQubits: 4 });
    const conv = r.conventions.join(' ');
    expect(conv).toContain('1-based');
    expect(conv).toContain('q[0]');
    expect(conv).toContain('most significant');
    expect(conv).toMatch(/no CX\/CNOT\/CZ gate id/);
  });
});

describe('get_circuit', () => {
  it('reports 1-based steps', () => {
    const c = emptyCircuit(2, 5);
    c.steps[2].ops.push({ id: 'a', gate: 'H', wires: [1], params: [] });
    const r = getCircuit.run({}, ctxOf(c)) as any;
    expect(r.numQubits).toBe(2);
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0].step).toBe(3);
    expect(r.steps[0].ops[0]).toEqual({ id: 'a', gate: 'H', wires: [1], params: [] });
  });
  it('includes operators text', () => {
    const c = emptyCircuit(2, 3);
    c.steps[0].ops.push({ id: 'a', gate: 'H', wires: [0], params: [] });
    const r = getCircuit.run({}, ctxOf(c)) as any;
    expect(r.operators).toBe(formatOperators(circuitOperators(c)));
  });
  it('lists invalid angles', () => {
    const c = emptyCircuit(1, 4);
    c.steps[1].ops.push({ id: 'r', gate: 'RX', wires: [0], params: ['pi/'] });
    const r = getCircuit.run({}, ctxOf(c)) as any;
    expect(r.warnings).toEqual([{ step: 2, opId: 'r', param: 'pi/' }]);
  });
});

describe('readStep', () => {
  it('rejects 0, negatives, non-integers and past-the-end', () => {
    const c = emptyCircuit(1, 12);
    for (const v of [0, -1, 1.5, 13, '2', null, undefined]) {
      const r = readStep({ step: v }, 'step', c, { allowZero: false }) as any;
      expect(r.ok).toBe(false);
      expect(r.reason).toContain('1 to 12');
    }
    expect(readStep({ step: 12 }, 'step', c, { allowZero: false })).toBe(12);
    expect(readStep({ step: 0 }, 'step', c, { allowZero: true })).toBe(0);
    expect((readStep({ step: 0 }, 'step', c, { allowZero: true }) as any).ok).toBeUndefined();
  });
});
