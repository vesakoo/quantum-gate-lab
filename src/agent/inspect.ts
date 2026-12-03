import type { Circuit } from '../model/circuit';
import { circuitMatrices, MAX_MATRIX_QUBITS } from '../model/matrices';
import type { Mat } from '../sim/complex';
import { simulate } from '../sim/simulate';
import { basisLabel } from '../ui/ProbabilityChart';
import { fail, readStep, stepCount, type AgentTool } from './types';

const MAX_TERMS = 64;
const DEFAULT_THRESHOLD = 1e-9;

/** The first k steps; qubit count and input state are kept. */
export function prefix(c: Circuit, k: number): Circuit {
  return { numQubits: c.numQubits, initial: c.initial.slice(), steps: c.steps.slice(0, k) };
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
    'lists probabilities only.',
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
    };
  },
};

export const getUnitary: AgentTool = {
  name: 'get_unitary',
  description:
    `Returns the unitary matrix of the circuit up to an optional step (default: the whole circuit; 0 = identity), ` +
    `as rows of [re, im] pairs; basis order has q[0] as the most significant bit. Up to ${MAX_MATRIX_QUBITS} qubits. ` +
    'The product stops before the first measure/reset (reported as stoppedAt).',
  inputSchema: { type: 'object', properties: { step: stepSchema }, additionalProperties: false },
  annotations: { readOnlyHint: true },
  run(input, ctx) {
    const c = ctx.get();
    const k = resolveStep(input, c);
    if (typeof k !== 'number') return k;
    const m = circuitMatrices(prefix(c, k));
    if (!m) return fail(`matrices are only available up to ${MAX_MATRIX_QUBITS} qubits (the circuit has ${c.numQubits})`);
    return {
      ok: true,
      step: k,
      numQubits: m.numQubits,
      dim: m.product.dim,
      matrix: matrixRows(m.product),
      ...(m.stoppedAt ? { stoppedAt: { step: m.stoppedAt.step + 1, kind: m.stoppedAt.kind } } : {}),
      invalidAngles: m.invalidAngles,
    };
  },
};
