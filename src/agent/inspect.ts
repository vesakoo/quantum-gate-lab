import type { Circuit } from '../model/circuit';
import { circuitMatrices, MAX_MATRIX_QUBITS } from '../model/matrices';
import { parseAngle } from '../sim/angle';
import type { Mat } from '../sim/complex';
import { GATE_INFO } from '../sim/gates';
import { simulate } from '../sim/simulate';
import { basisLabel } from '../ui/ProbabilityChart';
import { fail, readStep, stepCount, type AgentTool, type ToolResult } from './types';

const MAX_TERMS = 64;
const DEFAULT_THRESHOLD = 1e-9;

/** The first k steps; qubit count and input state are kept. */
export function prefix(c: Circuit, k: number): Circuit {
  return { numQubits: c.numQubits, initial: c.initial.slice(), steps: c.steps.slice(0, k) };
}

export type UnitarySteps = { end: number; first: { step: number; kind: 'measure' | 'reset' } | null };

/**
 * Where the unitary part of `c` ends: the 0-based index of the first step with a MEASURE or RESET
 * (`first`, 0-based), or the step count when there is none. Refuses (naming 1-based steps) when a
 * unitary gate shares that step or comes later (mid-circuit measurement/reset), and when a gate in the
 * unitary part has an angle that does not parse (the simulator would silently treat it as I).
 */
export function unitarySteps(c: Circuit): UnitarySteps | ToolResult {
  const isMR = (g: string) => g === 'MEASURE' || g === 'RESET';
  const m = c.steps.findIndex((s) => s.ops.some((o) => isMR(o.gate)));
  const end = m < 0 ? c.steps.length : m;
  let first: UnitarySteps['first'] = null;
  if (m >= 0) {
    const kind = c.steps[m].ops.some((o) => o.gate === 'MEASURE') ? 'measure' : 'reset';
    first = { step: m, kind };
    for (let s = m; s < c.steps.length; s++) {
      if (c.steps[s].ops.some((o) => GATE_INFO[o.gate].kind === 'unitary')) {
        return fail(
          `the first ${kind} is at step ${m + 1} and step ${s + 1} has a gate ` +
            `${s === m ? 'in the same step' : 'after it'} (mid-circuit measurement/reset): there is no single ` +
            'unitary or pure state for the circuit; move measures/resets to the end of the circuit',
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
  return { end, first };
}

/** Rounds to 12 significant digits and turns -0 into 0. */
export const round = (x: number): number => Number(x.toPrecision(12)) + 0;

/** Interleaved re/im numbers as [re, im] pairs. */
export function toPairs(data: ArrayLike<number>): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < data.length; i += 2) out.push([round(data[i]), round(data[i + 1])]);
  return out;
}

export function matrixRows(m: Mat): [number, number][][] {
  const rows: [number, number][][] = [];
  for (let r = 0; r < m.dim; r++) rows.push(toPairs(m.data.subarray(2 * r * m.dim, 2 * (r + 1) * m.dim)));
  return rows;
}

const stepSchema = {
  type: 'integer',
  minimum: 0,
  description: 'Optional. Look after this many steps (1-based as in the UI; 0 = the input state). Default: the whole circuit.',
};

/** Resolves the optional `step` input: the number of steps to keep, and the step to report. */
function resolveStep(input: unknown, c: Circuit): number | ReturnType<typeof fail> {
  const given = (input as Record<string, unknown> | null | undefined)?.step;
  if (given === undefined) return stepCount(c);
  return readStep(input, 'step', c, { allowZero: true });
}

export const getState: AgentTool = {
  name: 'get_state',
  description:
    'Returns the quantum state after an optional step (default: the whole circuit; 0 = the input state): ' +
    'the ket terms with amplitude and probability (at most 64, basis labels have q[0] leftmost), ' +
    'per-qubit P(1) and Bloch vector, the backend and the purity. A mixed state (after measure/reset) ' +
    'lists probabilities only. warnings lists gates skipped because an angle does not parse (they act as I).',
  inputSchema: {
    type: 'object',
    properties: {
      step: stepSchema,
      threshold: { type: 'number', minimum: 0, description: 'Omit terms with probability at or below this (default 1e-9).' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
  run(input, ctx) {
    const c = ctx.get();
    const k = resolveStep(input, c);
    if (typeof k !== 'number') return k;
    const t = (input as { threshold?: unknown } | null | undefined)?.threshold;
    if (t !== undefined && (typeof t !== 'number' || !(t >= 0))) return fail('threshold must be a number >= 0');
    const threshold = t ?? DEFAULT_THRESHOLD;

    const r = simulate(prefix(c, k));
    const n = r.numQubits;
    const all: { basis: string; re?: number; im?: number; prob: number }[] = [];
    for (let i = 0; i < r.probabilities.length; i++) {
      const prob = r.probabilities[i];
      if (!(prob > threshold)) continue;
      const basis = `|${basisLabel(i, n)}⟩`;
      all.push(
        r.amplitudes
          ? { basis, re: round(r.amplitudes[2 * i]), im: round(r.amplitudes[2 * i + 1]), prob: round(prob) }
          : { basis, prob: round(prob) },
      );
    }
    const last = r.bloch[r.bloch.length - 1];
    const warnings = r.warnings.map((w) => ({ step: w.step + 1, opId: w.opId, gate: w.gate, param: w.param }));
    return {
      ok: true,
      step: k,
      numQubits: n,
      backend: r.backend,
      purity: round(r.purity),
      terms: all.slice(0, MAX_TERMS),
      truncated: all.length > MAX_TERMS,
      totalTerms: all.length,
      qubits: r.qubitP1.map((p1, q) => ({
        p1: round(p1),
        bloch: { x: round(last[q].x), y: round(last[q].y), z: round(last[q].z) },
      })),
      warnings,
    };
  },
};

export const getUnitary: AgentTool = {
  name: 'get_unitary',
  description:
    `Returns the unitary matrix of the circuit up to an optional step (default: the whole circuit; 0 = identity), ` +
    `as rows of [re, im] pairs; basis order has q[0] as the most significant bit. Up to ${MAX_MATRIX_QUBITS} qubits. ` +
    'The product stops before the first measure/reset (reported as stoppedAt); a gate in or after that step is ' +
    'refused (mid-circuit measurement/reset), and so is a gate whose angle does not parse. This only shows the ' +
    'matrix: to verify a circuit against a target use check_unitary.',
  inputSchema: { type: 'object', properties: { step: stepSchema }, additionalProperties: false },
  annotations: { readOnlyHint: true },
  run(input, ctx) {
    const c = ctx.get();
    const k = resolveStep(input, c);
    if (typeof k !== 'number') return k;
    if (c.numQubits > MAX_MATRIX_QUBITS) {
      return fail(`matrices are only available up to ${MAX_MATRIX_QUBITS} qubits (the circuit has ${c.numQubits})`);
    }
    const u = unitarySteps(prefix(c, k));
    if ('ok' in u) return u;
    const m = circuitMatrices(prefix(c, u.end));
    if (!m) return fail(`matrices are only available up to ${MAX_MATRIX_QUBITS} qubits (the circuit has ${c.numQubits})`);
    return {
      ok: true,
      step: k,
      numQubits: m.numQubits,
      dim: m.product.dim,
      matrix: matrixRows(m.product),
      ...(u.first ? { stoppedAt: { step: u.first.step + 1, kind: u.first.kind } } : {}),
    };
  },
};
