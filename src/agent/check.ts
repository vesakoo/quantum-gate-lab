import type { Circuit } from '../model/circuit';
import { circuitMatrices, MAX_MATRIX_QUBITS } from '../model/matrices';
import { parseAngle } from '../sim/angle';
import { GATE_INFO } from '../sim/gates';
import { simulate } from '../sim/simulate';
import { prefix, round } from './inspect';
import { fail, stepCount, type AgentTool, type ToolResult } from './types';

const DEFAULT_TOLERANCE = 1e-6;
const MAX_TOLERANCE = 1e-3;

type UnitaryPart = { circuit: Circuit; compared: { from: 1; to: number } };

const isFail = (v: unknown): v is ToolResult =>
  typeof v === 'object' && v !== null && !(v instanceof Float64Array) && (v as { ok?: unknown }).ok === false;

/**
 * The unitary part of the circuit: every step before the first one with a MEASURE or RESET.
 * Refuses (naming 1-based steps) when a unitary gate shares that step or comes later, and when a
 * compared gate has an angle that does not parse (the simulator would silently treat it as I).
 */
export function unitaryPart(c: Circuit): UnitaryPart | ToolResult {
  const isMR = (g: string) => g === 'MEASURE' || g === 'RESET';
  const m = c.steps.findIndex((s) => s.ops.some((o) => isMR(o.gate)));
  const end = m < 0 ? c.steps.length : m;
  if (m >= 0) {
    const kind = c.steps[m].ops.some((o) => o.gate === 'MEASURE') ? 'measure' : 'reset';
    for (let s = m; s < c.steps.length; s++) {
      if (c.steps[s].ops.some((o) => GATE_INFO[o.gate].kind === 'unitary')) {
        return fail(
          `the first ${kind} is at step ${m + 1} and step ${s + 1} has a gate ` +
            `${s === m ? 'in the same step' : 'after it'} (mid-circuit measurement/reset): there is no single ` +
            'unitary or pure state to compare; move measures/resets to the end of the circuit',
        );
      }
    }
    for (let s = m; s < c.steps.length; s++) {
      if (c.steps[s].ops.some((o) => o.gate === 'RESET')) {
        return fail(
          `reset at step ${s + 1}: a reset changes the state, so the result cannot be compared with a unitary ` +
            'or pure state; only measures may come after the compared steps',
        );
      }
    }
  }
  for (let s = 0; s < end; s++) {
    for (const o of c.steps[s].ops) {
      if (GATE_INFO[o.gate].kind === 'unitary' && o.params.some((p) => parseAngle(p) === null)) {
        return fail(`step ${s + 1}: ${o.gate} on q[${o.wires.join('], q[')}] has an angle that does not parse; fix it first`);
      }
    }
  }
  const circuit = prefix(c, end);
  return { circuit, compared: { from: 1, to: stepCount(circuit) } };
}

function readPart(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') return parseAngle(v);
  return null;
}

/**
 * Reads a target of `[re, im]` entries (each part a number or an angle-syntax string) into interleaved
 * re/im numbers: `dim` entries for a vector, `dim` rows of `dim` entries (row-major) for a matrix.
 */
export function parseTarget(v: unknown, dim: number, shape: 'vector' | 'matrix'): Float64Array | ToolResult {
  const out = new Float64Array(shape === 'vector' ? 2 * dim : 2 * dim * dim);
  const entry = (e: unknown, at: number, where: string): ToolResult | null => {
    if (!Array.isArray(e) || e.length !== 2) return fail(`target ${where} must be an [re, im] pair`);
    const re = readPart(e[0]);
    const im = readPart(e[1]);
    if (re === null || im === null) {
      return fail(`target ${where}: each part must be a finite number or an angle-syntax string (numbers, pi, + - * /, parentheses)`);
    }
    out[at] = re;
    out[at + 1] = im;
    return null;
  };
  if (!Array.isArray(v) || v.length !== dim) {
    const what = shape === 'vector' ? `${dim} entries` : `${dim} rows`;
    return fail(`target must be an array of ${what} (the circuit has dimension ${dim}), got ${Array.isArray(v) ? v.length : v === null ? 'null' : typeof v}`);
  }
  if (shape === 'vector') {
    for (let i = 0; i < dim; i++) {
      const e = entry(v[i], 2 * i, `index ${i}`);
      if (e) return e;
    }
    return out;
  }
  for (let r = 0; r < dim; r++) {
    const row = v[r];
    if (!Array.isArray(row) || row.length !== dim) {
      return fail(`target row ${r} must have ${dim} entries, got ${Array.isArray(row) ? row.length : row === null ? 'null' : typeof row}`);
    }
    for (let col = 0; col < dim; col++) {
      const e = entry(row[col], 2 * (r * dim + col), `row ${r}, column ${col}`);
      if (e) return e;
    }
  }
  return out;
}

export function readTolerance(v: unknown): number | ToolResult {
  if (v === undefined) return DEFAULT_TOLERANCE;
  if (typeof v !== 'number' || !(v > 0) || !(v <= MAX_TOLERANCE)) {
    return fail(`tolerance must be a number > 0 and <= ${MAX_TOLERANCE} (default ${DEFAULT_TOLERANCE})`);
  }
  return v;
}

/** Multiplies `t` by e^{iφ} and returns max |a_k − t_k·e^{iφ}|. */
function maxDeviation(a: ArrayLike<number>, t: ArrayLike<number>, phi: number): number {
  const c = Math.cos(phi);
  const s = Math.sin(phi);
  let max = 0;
  for (let k = 0; k + 1 < t.length; k += 2) {
    const dr = a[k] - (t[k] * c - t[k + 1] * s);
    const di = a[k + 1] - (t[k] * s + t[k + 1] * c);
    const d = Math.hypot(dr, di);
    if (Number.isNaN(d)) return Infinity; // overflowing target entries never compare equal
    if (d > max) max = d;
  }
  return max;
}

const input = (v: unknown) => (v ?? {}) as { target?: unknown; tolerance?: unknown };

const PHASE_NOTE =
  'globalPhase φ (radians) means target × e^{i·globalPhase} = circuit. ';
const DIGITS_NOTE =
  'Each entry is [re, im]; each part is a number or a string in angle syntax (numbers, pi, + - * /, parentheses; ' +
  'no sqrt), so give at least 8 significant digits (e.g. 0.70710678). ';
const TOLERANCE_SCHEMA = {
  type: 'number',
  exclusiveMinimum: 0,
  maximum: MAX_TOLERANCE,
  description: `Max absolute deviation per element after phase alignment (default ${DEFAULT_TOLERANCE}, at most ${MAX_TOLERANCE}).`,
};
const PAIR_SCHEMA = {
  type: 'array',
  minItems: 2,
  maxItems: 2,
  items: { type: ['number', 'string'] },
  description: '[re, im]',
};
const MEASURE_NOTE =
  'Compares the unitary part: the steps before the first measure/reset (reported as compared, 1-based); ' +
  'a gate in or after the first measure/reset step is refused, and so is any reset (it changes the state); ' +
  'trailing measures are fine. ';

export const checkUnitary: AgentTool = {
  name: 'check_unitary',
  description:
    'Call before telling the learner the circuit is correct. Checks whether the circuit unitary equals the target ' +
    `matrix up to a global phase (up to ${MAX_MATRIX_QUBITS} qubits; basis order has q[0] as the most significant bit). ` +
    MEASURE_NOTE +
    DIGITS_NOTE +
    PHASE_NOTE +
    'Returns equal, globalPhase, maxDeviation (look at it to tell "almost" from "wrong") and compared.',
  inputSchema: {
    type: 'object',
    properties: {
      target: { type: 'array', description: '2ⁿ rows of 2ⁿ [re, im] entries.', items: { type: 'array', items: PAIR_SCHEMA } },
      tolerance: TOLERANCE_SCHEMA,
    },
    required: ['target'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
  run(raw, ctx) {
    const c = ctx.get();
    const { target, tolerance } = input(raw);
    if (c.numQubits > MAX_MATRIX_QUBITS) {
      return fail(`check_unitary works up to ${MAX_MATRIX_QUBITS} qubits (the circuit has ${c.numQubits}); use check_state`);
    }
    const tol = readTolerance(tolerance);
    if (typeof tol !== 'number') return tol;
    const p = unitaryPart(c);
    if (isFail(p)) return p;
    const part = p as UnitaryPart;
    const m = circuitMatrices(part.circuit);
    if (!m) return fail(`check_unitary works up to ${MAX_MATRIX_QUBITS} qubits`);
    const dim = m.product.dim;
    const t = parseTarget(target, dim, 'matrix');
    if (isFail(t)) return t;
    const T = t as Float64Array;
    const U = m.product.data;
    let k = 0;
    let best = -1;
    for (let i = 0; i < T.length; i += 2) {
      const a = Math.hypot(T[i], T[i + 1]);
      if (a > best) {
        best = a;
        k = i;
      }
    }
    if (!(best > 0)) return fail('target is the zero matrix');
    const phi = Math.atan2(U[k + 1], U[k]) - Math.atan2(T[k + 1], T[k]);
    const globalPhase = Math.atan2(Math.sin(phi), Math.cos(phi));
    const dev = maxDeviation(U, T, globalPhase);
    return {
      ok: true,
      equal: dev <= tol,
      globalPhase: round(globalPhase),
      maxDeviation: round(dev),
      tolerance: tol,
      numQubits: c.numQubits,
      compared: part.compared,
    };
  },
};

export const checkState: AgentTool = {
  name: 'check_state',
  description:
    'Call before telling the learner the circuit is correct. Checks whether the state the circuit produces from ' +
    'its input state equals the target state vector up to a global phase (2ⁿ entries; basis order has q[0] as the ' +
    'most significant bit; the target must be normalised within the tolerance). ' +
    MEASURE_NOTE +
    'Read measured outcomes with get_state. ' +
    DIGITS_NOTE +
    PHASE_NOTE +
    'Returns equal, fidelity |⟨target|ψ⟩|², globalPhase, maxDeviation and compared.',
  inputSchema: {
    type: 'object',
    properties: {
      target: { type: 'array', description: '2ⁿ [re, im] amplitudes.', items: PAIR_SCHEMA },
      tolerance: TOLERANCE_SCHEMA,
    },
    required: ['target'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
  run(raw, ctx) {
    const c = ctx.get();
    const { target, tolerance } = input(raw);
    const tol = readTolerance(tolerance);
    if (typeof tol !== 'number') return tol;
    const p = unitaryPart(c);
    if (isFail(p)) return p;
    const part = p as UnitaryPart;
    const dim = 1 << c.numQubits;
    const t = parseTarget(target, dim, 'vector');
    if (isFail(t)) return t;
    const T = t as Float64Array;
    let norm2 = 0;
    for (let i = 0; i < T.length; i++) norm2 += T[i] * T[i];
    const norm = Math.sqrt(norm2);
    if (!(Math.abs(norm - 1) <= tol)) {
      return fail(`target norm is ${round(norm)}, not 1 within the tolerance ${tol}; normalise it (give more digits)`);
    }
    const r = simulate(part.circuit);
    const psi = r.amplitudes;
    if (!psi) return fail('the compared part has no pure state');
    // ⟨t|ψ⟩ = Σ conj(t_i)·ψ_i
    let ore = 0;
    let oim = 0;
    for (let i = 0; i < T.length; i += 2) {
      ore += T[i] * psi[i] + T[i + 1] * psi[i + 1];
      oim += T[i] * psi[i + 1] - T[i + 1] * psi[i];
    }
    const globalPhase = Math.atan2(oim, ore) + 0;
    const dev = maxDeviation(psi, T, globalPhase);
    return {
      ok: true,
      equal: dev <= tol,
      fidelity: round(ore * ore + oim * oim),
      globalPhase: round(globalPhase),
      maxDeviation: round(dev),
      tolerance: tol,
      numQubits: c.numQubits,
      compared: part.compared,
    };
  },
};
