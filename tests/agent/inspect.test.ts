import { describe, expect, it } from 'vitest';
import { getState, getUnitary, matrixRows, prefix, toPairs } from '../../src/agent/inspect';
import type { AgentContext } from '../../src/agent/types';
import { emptyCircuit, type Circuit } from '../../src/model/circuit';

const ctxOf = (c: Circuit): AgentContext => ({ get: () => c, set: () => {}, lastWriter: () => 'learner' });

function bell(): Circuit {
  const c = emptyCircuit(2, 4);
  c.steps[0].ops.push({ id: 'h', gate: 'H', wires: [0], params: [] });
  c.steps[1].ops.push({ id: 'x', gate: 'X', wires: [1], params: [] });
  c.steps[1].controls.push({ wire: 0, kind: 'on1' });
  return c;
}

describe('get_state', () => {
  it('honours step', () => {
    const c = bell();
    const at0 = getState.run({ step: 0 }, ctxOf(c)) as any;
    expect(at0.step).toBe(0);
    expect(at0.terms.map((t: any) => t.basis)).toEqual(['|00⟩']);
    const at1 = getState.run({ step: 1 }, ctxOf(c)) as any;
    expect(at1.terms.map((t: any) => t.basis)).toEqual(['|00⟩', '|10⟩']);
    expect(at1.terms.map((t: any) => t.prob)).toEqual([0.5, 0.5]);
    const all = getState.run({}, ctxOf(c)) as any;
    expect(all.step).toBe(2);
    expect(all.terms.map((t: any) => t.basis)).toEqual(['|00⟩', '|11⟩']);
    expect(all.terms[0]).toEqual({ basis: '|00⟩', re: expect.closeTo(Math.SQRT1_2, 9), im: 0, prob: 0.5 });
    expect(all.backend).toBe('statevector');
    expect(all.purity).toBeCloseTo(1, 9);
    expect(all.qubits).toHaveLength(2);
    expect(all.qubits[0].p1).toBeCloseTo(0.5, 9);
    expect(all.qubits[0].bloch).toEqual({ x: expect.any(Number), y: expect.any(Number), z: expect.any(Number) });
  });
  it('rejects a bad step', () => {
    expect((getState.run({ step: 99 }, ctxOf(bell())) as any).ok).toBe(false);
    expect((getState.run({ step: -1 }, ctxOf(bell())) as any).ok).toBe(false);
  });
  it('omits terms at or below the threshold', () => {
    const c = emptyCircuit(1, 2);
    c.steps[0].ops.push({ id: 'r', gate: 'RX', wires: [0], params: ['0.001'] });
    expect((getState.run({}, ctxOf(c)) as any).terms).toHaveLength(2);
    const r = getState.run({ threshold: 0.01 }, ctxOf(c)) as any;
    expect(r.terms.map((t: any) => t.basis)).toEqual(['|0⟩']);
  });
  it('truncates at 64 terms', () => {
    const c = emptyCircuit(10, 2);
    for (let q = 0; q < 10; q++) c.steps[0].ops.push({ id: `h${q}`, gate: 'H', wires: [q], params: [] });
    const r = getState.run({}, ctxOf(c)) as any;
    expect(r.terms).toHaveLength(64);
    expect(r.truncated).toBe(true);
    expect(r.totalTerms).toBe(1024);
  });
  it('reports mixed states from probabilities', () => {
    const c = emptyCircuit(1, 3);
    c.steps[0].ops.push({ id: 'h', gate: 'H', wires: [0], params: [] });
    c.steps[1].ops.push({ id: 'm', gate: 'MEASURE', wires: [0], params: [] });
    const r = getState.run({}, ctxOf(c)) as any;
    expect(r.backend).toBe('density');
    expect(r.purity).toBeCloseTo(0.5, 9);
    expect(r.terms).toHaveLength(2);
    expect(r.terms[0]).toEqual({ basis: '|0⟩', prob: expect.closeTo(0.5, 9) });
    expect('re' in r.terms[0]).toBe(false);
  });
});

describe('get_unitary', () => {
  const x = () => {
    const c = emptyCircuit(1, 3);
    c.steps[0].ops.push({ id: 'x', gate: 'X', wires: [0], params: [] });
    return c;
  };
  it('returns the matrix, identity at step 0', () => {
    const r = getUnitary.run({}, ctxOf(x())) as any;
    expect(r.ok).toBe(true);
    expect(r.matrix).toEqual([[[0, 0], [1, 0]], [[1, 0], [0, 0]]]);
    const r0 = getUnitary.run({ step: 0 }, ctxOf(x())) as any;
    expect(r0.step).toBe(0);
    expect(r0.matrix).toEqual([[[1, 0], [0, 0]], [[0, 0], [1, 0]]]);
  });
  it('refuses over 4 qubits', () => {
    const r = getUnitary.run({}, ctxOf(emptyCircuit(5, 3))) as any;
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('4');
  });
  it('reports where a measure stops the product', () => {
    const c = x();
    c.steps[1].ops.push({ id: 'm', gate: 'MEASURE', wires: [0], params: [] });
    const r = getUnitary.run({}, ctxOf(c)) as any;
    expect(r.stoppedAt).toEqual({ step: 2, kind: 'measure' });
    expect(r.matrix).toEqual([[[0, 0], [1, 0]], [[1, 0], [0, 0]]]);
    const r1 = getUnitary.run({ step: 1 }, ctxOf(c)) as any;
    expect(r1.stoppedAt).toBeUndefined();
  });
});

describe('get_unitary refusals', () => {
  it('refuses a gate at or after the first measure, naming the steps', () => {
    const c = emptyCircuit(1, 4);
    c.steps[0].ops.push({ id: 'x', gate: 'X', wires: [0], params: [] });
    c.steps[1].ops.push({ id: 'm', gate: 'MEASURE', wires: [0], params: [] });
    c.steps[2].ops.push({ id: 'x2', gate: 'X', wires: [0], params: [] });
    const r = getUnitary.run({}, ctxOf(c)) as any;
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/step 2\b/);
    expect(r.reason).toMatch(/step 3\b/);
    const r2 = getUnitary.run({ step: 2 }, ctxOf(c)) as any;
    expect(r2.ok).toBe(true);
    expect(r2.stoppedAt).toEqual({ step: 2, kind: 'measure' });
  });
  it('refuses a gate whose angle does not parse', () => {
    const c = emptyCircuit(1, 3);
    c.steps[0].ops.push({ id: 'r', gate: 'RX', wires: [0], params: ['pi/'] });
    const r = getUnitary.run({}, ctxOf(c)) as any;
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/step 1\b/);
    expect(r.reason).toMatch(/RX/);
    expect(getUnitary.description).toMatch(/check_unitary/);
  });
});

describe('get_state warnings', () => {
  it('lists ops skipped because an angle does not parse', () => {
    const c = emptyCircuit(1, 3);
    c.steps[1].ops.push({ id: 'r', gate: 'RX', wires: [0], params: ['pi/'] });
    const r = getState.run({}, ctxOf(c)) as any;
    expect(r.warnings).toEqual([{ step: 2, opId: 'r', gate: 'RX', param: 'pi/' }]);
    expect((getState.run({}, ctxOf(bell())) as any).warnings).toEqual([]);
  });
});

describe('helpers', () => {
  it('prefix keeps the first k steps', () => {
    const p = prefix(bell(), 1);
    expect(p.steps).toHaveLength(1);
    expect(p.numQubits).toBe(2);
    expect(p.initial).toEqual([0, 0]);
  });
  it('rounds to 12 significant digits and drops -0', () => {
    expect(toPairs([0.1 + 0.2, -0, 1, 2])).toEqual([[0.3, 0], [1, 2]]);
    expect(matrixRows({ dim: 1, data: new Float64Array([-0, 1]) })).toEqual([[[0, 1]]]);
  });
});
