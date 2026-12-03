import { describe, expect, it } from 'vitest';
import { checkState, checkUnitary, parseTarget, readTolerance, unitaryPart } from '../../src/agent/check';
import { getState } from '../../src/agent/inspect';
import type { AgentContext } from '../../src/agent/types';
import { emptyCircuit, type Circuit, type Op } from '../../src/model/circuit';

const ctxOf = (c: Circuit): AgentContext => ({ get: () => c, set: () => {}, lastWriter: () => 'learner' });

let nextId = 0;
const op = (gate: Op['gate'], wires: number[], params: string[] = []): Op => ({ id: `o${nextId++}`, gate, wires, params });

function oneGate(gate: Op['gate'], params: string[] = []): Circuit {
  const c = emptyCircuit(1, 3);
  c.steps[0].ops.push(op(gate, [0], params));
  return c;
}

const Z = [[[1, 0], [0, 0]], [[0, 0], [-1, 0]]];
const iZ = [[[0, 1], [0, 0]], [[0, 0], [0, -1]]];
const H4 = [[[0.7071, 0], [0.7071, 0]], [[0.7071, 0], [-0.7071, 0]]];

/** H, Sdg, controlled-S, H on the ancilla q0, then MEASURE q0; q1 starts in |1⟩. */
function hadamardTest(): Circuit {
  const c = emptyCircuit(2, 12);
  c.initial = [0, 1];
  c.steps[0].ops.push(op('H', [0]));
  c.steps[1].ops.push(op('Sdg', [0]));
  c.steps[2].ops.push(op('S', [1]));
  c.steps[2].controls.push({ wire: 0, kind: 'on1' });
  c.steps[3].ops.push(op('H', [0]));
  c.steps[4].ops.push(op('MEASURE', [0]));
  return c;
}

/** The full amplitude vector from get_state's ket terms. */
function stateVector(r: any, dim: number): [number, number][] {
  const v: [number, number][] = Array.from({ length: dim }, () => [0, 0]);
  for (const t of r.terms) v[parseInt(t.basis.slice(1, -1), 2)] = [t.re, t.im];
  return v;
}

describe('check_unitary', () => {
  it('is equal up to global phase', () => {
    const r = checkUnitary.run({ target: iZ }, ctxOf(oneGate('Z'))) as any;
    expect(r.ok).toBe(true);
    expect(r.equal).toBe(true);
    // target × e^{i·globalPhase} = circuit: i·Z·e^{-iπ/2} = Z
    expect(r.globalPhase).toBeCloseTo(-Math.PI / 2, 9);
    expect(r.maxDeviation).toBeLessThan(1e-12);
    expect(r.compared).toEqual({ from: 1, to: 1 });
  });
  it('reports a different circuit', () => {
    const r = checkUnitary.run({ target: Z }, ctxOf(oneGate('S'))) as any;
    expect(r.ok).toBe(true);
    expect(r.equal).toBe(false);
    expect(r.maxDeviation).toBeCloseTo(Math.SQRT2, 9);
  });
  it('accepts angle strings and refuses a bad one naming row and column', () => {
    const target = [[['1', '0'], ['0', '0']], [['0', '0'], ['0', '1']]];
    const r = checkUnitary.run({ target }, ctxOf(oneGate('S'))) as any;
    expect(r.ok).toBe(true);
    expect(r.equal).toBe(true);
    const bad = [[['1', '0'], ['0', '0']], [['0', '0'], ['0', 'pi/']]];
    const e = checkUnitary.run({ target: bad }, ctxOf(oneGate('S'))) as any;
    expect(e.ok).toBe(false);
    expect(e.reason).toMatch(/row 1/);
    expect(e.reason).toMatch(/column 1/);
  });
  it('honours tolerance', () => {
    const c = oneGate('H');
    expect((checkUnitary.run({ target: H4 }, ctxOf(c)) as any).equal).toBe(false);
    const loose = checkUnitary.run({ target: H4, tolerance: 1e-3 }, ctxOf(c)) as any;
    expect(loose.equal).toBe(true);
    expect(loose.maxDeviation).toBeGreaterThan(1e-6);
    expect((checkUnitary.run({ target: H4, tolerance: 0.01 }, ctxOf(c)) as any).ok).toBe(false);
  });
  it('refuses a size mismatch', () => {
    const r = checkUnitary.run({ target: Z }, ctxOf(emptyCircuit(2, 3))) as any;
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/4 rows \(the circuit has dimension 4\), got 2/);
  });
  it('is not fooled by a transposed matrix (S·H)', () => {
    const c = emptyCircuit(1, 3);
    c.steps[0].ops.push(op('H', [0]));
    c.steps[1].ops.push(op('S', [0]));
    const s = Math.SQRT1_2;
    const SH = [[[s, 0], [s, 0]], [[0, s], [0, -s]]];
    const transposed = [[[s, 0], [0, s]], [[s, 0], [0, -s]]];
    expect((checkUnitary.run({ target: SH }, ctxOf(c)) as any).equal).toBe(true);
    expect((checkUnitary.run({ target: transposed }, ctxOf(c)) as any).equal).toBe(false);
  });
  it('is not fooled by qubit-reversed CX', () => {
    const c = emptyCircuit(2, 3);
    c.steps[0].ops.push(op('X', [1]));
    c.steps[0].controls.push({ wire: 0, kind: 'on1' });
    const perm = (p: number[]) => [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((col) => (p[col] === r ? [1, 0] : [0, 0])));
    const cx01 = perm([0, 1, 3, 2]); // control q0 (MSB): |10⟩ ↔ |11⟩
    const cx10 = perm([0, 3, 2, 1]); // control q1: |01⟩ ↔ |11⟩
    expect((checkUnitary.run({ target: cx01 }, ctxOf(c)) as any).equal).toBe(true);
    expect((checkUnitary.run({ target: cx10 }, ctxOf(c)) as any).equal).toBe(false);
  });
  it('refuses more than 4 qubits', () => {
    const r = checkUnitary.run({ target: Z }, ctxOf(emptyCircuit(5, 3))) as any;
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/4 qubits/);
  });
  it('compares an empty circuit with the identity', () => {
    const r = checkUnitary.run({ target: [[[1, 0], [0, 0]], [[0, 0], [1, 0]]] }, ctxOf(emptyCircuit(1, 3))) as any;
    expect(r.equal).toBe(true);
    expect(r.compared).toBeNull();
    expect(r.note).toMatch(/identity/);
  });
  it('refuses a mid-circuit measure naming its step', () => {
    const c = emptyCircuit(1, 4);
    c.steps[1].ops.push(op('MEASURE', [0]));
    c.steps[2].ops.push(op('X', [0]));
    const r = checkUnitary.run({ target: Z }, ctxOf(c)) as any;
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/step 2\b/);
  });
  it('refuses a circuit with an invalid angle', () => {
    const r = checkUnitary.run({ target: Z }, ctxOf(oneGate('RZ', ['pi/']))) as any;
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/step 1\b/);
  });
});

describe('check_state', () => {
  it('compares the state before trailing measures (Hadamard test)', () => {
    const c = hadamardTest();
    const at4 = getState.run({ step: 4 }, ctxOf(c)) as any;
    const r = checkState.run({ target: stateVector(at4, 4) }, ctxOf(c)) as any;
    expect(r.ok).toBe(true);
    expect(r.equal).toBe(true);
    expect(r.fidelity).toBeCloseTo(1, 9);
    expect(r.compared).toEqual({ from: 1, to: 4 });
    const all = getState.run({}, ctxOf(c)) as any;
    expect(all.qubits[0].p1).toBeCloseTo(0, 9);
  });
  it('is equal up to global phase and reports fidelity', () => {
    const c = oneGate('H');
    const s = Math.SQRT1_2;
    const r = checkState.run({ target: [[0, s], [0, s]] }, ctxOf(c)) as any;
    expect(r.equal).toBe(true);
    expect(r.globalPhase).toBeCloseTo(-Math.PI / 2, 9);
    const minus = checkState.run({ target: [[s, 0], [-s, 0]] }, ctxOf(c)) as any;
    expect(minus.equal).toBe(false);
    expect(minus.fidelity).toBeCloseTo(0, 9);
    const zero = checkState.run({ target: [[1, 0], [0, 0]] }, ctxOf(c)) as any;
    expect(zero.equal).toBe(false);
    expect(zero.fidelity).toBeCloseTo(0.5, 9);
  });
  it('refuses a trailing reset naming its step', () => {
    const c = emptyCircuit(1, 4);
    c.steps[0].ops.push(op('X', [0]));
    c.steps[1].ops.push(op('RESET', [0]));
    const r = checkState.run({ target: [[0, 0], [1, 0]] }, ctxOf(c)) as any;
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/reset at step 2\b/);
    const late = emptyCircuit(1, 4);
    late.steps[0].ops.push(op('X', [0]));
    late.steps[1].ops.push(op('MEASURE', [0]));
    late.steps[2].ops.push(op('RESET', [0]));
    const u = checkUnitary.run({ target: [[[0, 0], [1, 0]], [[1, 0], [0, 0]]] }, ctxOf(late)) as any;
    expect(u.ok).toBe(false);
    expect(u.reason).toMatch(/reset at step 3\b/);
  });
  it('refuses a target whose norm is off by more than the tolerance', () => {
    const r = checkState.run({ target: [[1, 0], [1, 0]] }, ctxOf(oneGate('H'))) as any;
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/norm/);
  });
  it('refuses a mid-circuit measure', () => {
    const c = emptyCircuit(1, 4);
    c.steps[1].ops.push(op('MEASURE', [0]));
    c.steps[2].ops.push(op('X', [0]));
    const r = checkState.run({ target: [[1, 0], [0, 0]] }, ctxOf(c)) as any;
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/step 2\b/);
  });
});

describe('helpers', () => {
  it('unitaryPart stops before the first measure', () => {
    const p = unitaryPart(hadamardTest()) as any;
    expect(p.compared).toEqual({ from: 1, to: 4 });
    expect(p.circuit.steps.some((s: any) => s.ops.some((o: any) => o.gate === 'MEASURE'))).toBe(false);
    const same = emptyCircuit(1, 3);
    same.steps[0].ops.push(op('MEASURE', [0]));
    const sameStep = emptyCircuit(2, 3);
    sameStep.steps[0].ops.push(op('MEASURE', [0]), op('X', [1]));
    expect((unitaryPart(sameStep) as any).ok).toBe(false);
    expect((unitaryPart(same) as any).compared).toBeNull();
  });
  it('parseTarget checks shape and entries', () => {
    expect(parseTarget([[1, 0], [0, 0]], 2, 'vector')).toEqual(new Float64Array([1, 0, 0, 0]));
    expect((parseTarget([[1, 0]], 2, 'vector') as any).ok).toBe(false);
    expect((parseTarget([[1, 0], [0]], 2, 'vector') as any).reason).toMatch(/index 1/);
    expect((parseTarget([[1, 0], [NaN, 0]], 2, 'vector') as any).ok).toBe(false);
    expect((parseTarget([[1, 0], [Infinity, 0]], 2, 'vector') as any).ok).toBe(false);
    expect((parseTarget([[1, 0], [true, 0]], 2, 'vector') as any).ok).toBe(false);
    expect((parseTarget('x', 2, 'vector') as any).ok).toBe(false);
    expect((parseTarget(null, 2, 'vector') as any).reason).toMatch(/got null/);
    expect((parseTarget([[[1, 0]], [[0, 0]]], 2, 'matrix') as any).ok).toBe(false);
    expect(parseTarget([['pi/4', '-1/2']], 1, 'vector')).toEqual(new Float64Array([Math.PI / 4, -0.5]));
  });
  it('readTolerance', () => {
    expect(readTolerance(undefined)).toBe(1e-6);
    expect(readTolerance(1e-3)).toBe(1e-3);
    expect((readTolerance(0) as any).ok).toBe(false);
    expect((readTolerance(-1) as any).ok).toBe(false);
    expect((readTolerance(2e-3) as any).ok).toBe(false);
    expect((readTolerance('1e-4') as any).ok).toBe(false);
    expect((readTolerance(NaN) as any).ok).toBe(false);
  });
});
