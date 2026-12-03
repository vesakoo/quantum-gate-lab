import type { Circuit, ControlKind } from '../model/circuit';
import {
  defaultParams, newId, placeControl, placeGateOn, removeControl, removeOp, setParams, toggleInitial,
} from '../model/edit';
import { MAX_PARAM_LENGTH, MAX_STEPS, parseCircuit } from '../model/serialize';
import { parseAngle } from '../sim/angle';
import { GATE_INFO, type GateId } from '../sim/gates';
import { summarize } from './read';
import { fail, readStep, type AgentContext, type AgentTool, type ToolResult } from './types';

const isFail = (v: unknown): v is ToolResult =>
  typeof v === 'object' && v !== null && (v as { ok?: unknown }).ok === false;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isGate = (g: unknown): g is GateId => typeof g === 'string' && Object.prototype.hasOwnProperty.call(GATE_INFO, g);
const q = (wires: number[]) => wires.map((w) => `q[${w}]`).join(', ');

/**
 * Why an edit at 0-based `step0` would be rejected (the edit functions return the same circuit without a reason).
 * First matching cause; '' when none matches.
 */
export function whyRejected(c: Circuit, step0: number, wires: number[], gate?: GateId): string {
  const bad = wires.find((w) => !Number.isInteger(w) || w < 0 || w >= c.numQubits);
  if (bad !== undefined) return `wire ${String(bad)} is out of range (the circuit has q[0]..q[${c.numQubits - 1}])`;
  const step = c.steps[step0];
  if (step) {
    for (const w of wires) {
      const o = step.ops.find((x) => x.wires.includes(w));
      if (o) return `q[${w}] at step ${step0 + 1} is already used by ${o.gate} on ${q(o.wires)}`;
      const k = step.controls.find((x) => x.wire === w);
      if (k) return `q[${w}] at step ${step0 + 1} is already used by a control (${k.kind})`;
    }
  }
  if (gate && wires.length !== GATE_INFO[gate].arity) {
    return `${gate} needs ${GATE_INFO[gate].arity} wire(s), got ${wires.length}`;
  }
  if (wires.length === 2 && wires[0] === wires[1]) return 'a two-wire gate needs two different wires';
  if (step) {
    const nonUnitary = (g: GateId) => GATE_INFO[g].kind !== 'unitary';
    if (gate ? nonUnitary(gate) && step.controls.length > 0 : step.ops.some((o) => nonUnitary(o.gate))) {
      return `controls cannot share a step with measure/reset/barrier (step ${step0 + 1})`;
    }
  }
  return '';
}

function readParams(gate: GateId, v: unknown): string[] | ToolResult {
  const names = GATE_INFO[gate].params;
  if (!Array.isArray(v) || v.length !== names.length || v.some((p) => typeof p !== 'string')) {
    return fail(`${gate} needs ${names.length} string param(s)${names.length ? ` (${names.join(', ')})` : ''}`);
  }
  for (let i = 0; i < v.length; i++) {
    if ((v[i] as string).length > MAX_PARAM_LENGTH || parseAngle(v[i] as string) === null) {
      return fail(`param ${i + 1} (${names[i]}) of ${gate} does not parse as an angle: ${JSON.stringify(v[i])} (use numbers, pi, + - * /, parentheses)`);
    }
  }
  return v as string[];
}

const isEmpty = (c: Circuit) => c.steps.every((s) => s.ops.length === 0 && s.controls.length === 0);

/**
 * Commits a successful write. A write that changes nothing is not committed (committing the same
 * object would mark the learner's circuit as agent-written without a re-render). The agent claims
 * the circuit only with `set_circuit` (`claim`) or when the circuit was empty.
 */
const done = (
  ctx: AgentContext, next: Circuit, extra: Record<string, unknown> = {}, claim = false,
): ToolResult => {
  const cur = ctx.get();
  if (next !== cur) ctx.set(next, { claim: claim || isEmpty(cur) });
  return { ok: true, ...extra, circuit: summarize(next) };
};

/** Refuses a 1-based step beyond MAX_STEPS (the circuit could no longer be saved or loaded). */
const beyondLimit = (step: number): ToolResult | null =>
  step > MAX_STEPS ? fail(`step ${step} is beyond the limit of ${MAX_STEPS} steps`) : null;

const STEP_NOTE = 'Steps are 1-based, as in the UI. Qubits are 0-based; q[0] is the most significant bit.';

export const setCircuitTool: AgentTool = {
  name: 'set_circuit',
  description:
    'Replaces the whole circuit. Read describe_simulator first; afterwards verify with check_unitary or check_state ' +
    'before telling the learner it is correct. If the learner changed the circuit last and it is not empty, this is ' +
    'refused until you ask the learner and retry with confirm: true. ' + STEP_NOTE +
    ' Step order is the array order (first entry = step 1). Op ids are generated. Omitted params default to pi/2 per angle (U: pi/2, 0, pi).',
  inputSchema: {
    type: 'object',
    properties: {
      numQubits: { type: 'integer', minimum: 1, maximum: 10 },
      initial: { type: 'array', items: { enum: [0, 1] }, description: 'One 0/1 per qubit.' },
      steps: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            ops: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  gate: { type: 'string' },
                  wires: { type: 'array', items: { type: 'integer' } },
                  params: { type: 'array', items: { type: 'string' }, description: 'Defaults to pi/2 per angle (U: pi/2, 0, pi).' },
                },
                required: ['gate', 'wires'],
              },
            },
            controls: {
              type: 'array',
              items: {
                type: 'object',
                properties: { wire: { type: 'integer' }, kind: { enum: ['on1', 'on0'] } },
                required: ['wire', 'kind'],
              },
            },
          },
        },
      },
      confirm: { type: 'boolean', description: 'Set only after the learner agreed to replace their circuit.' },
    },
    required: ['numQubits', 'initial', 'steps'],
  },
  annotations: { consequentialHint: true },
  run(raw, ctx) {
    const inp = isObj(raw) ? raw : {};
    const steps = Array.isArray(inp.steps)
      ? inp.steps.map((s) => {
          if (!isObj(s)) return s;
          const ops = Array.isArray(s.ops)
            ? s.ops.map((o) => (isObj(o) ? { ...o, id: newId(), params: o.params ?? (isGate(o.gate) ? defaultParams(o.gate) : []) } : o))
            : s.ops === undefined ? [] : s.ops;
          return { ops, controls: s.controls ?? [] };
        })
      : inp.steps;
    const parsed = parseCircuit(JSON.stringify({ numQubits: inp.numQubits, initial: inp.initial, steps }));
    if (!parsed.ok) {
      // parseCircuit counts steps from 0; the tool API is 1-based like the UI
      return fail(parsed.error.replace(/^Step (\d+)/, (_, n) => `Step ${Number(n) + 1}`));
    }
    const next = parsed.circuit;
    for (let s = 0; s < next.steps.length; s++) {
      for (const o of next.steps[s].ops) {
        const i = o.params.findIndex((p) => parseAngle(p) === null);
        if (i >= 0) {
          return fail(`step ${s + 1}: ${o.gate} on ${q(o.wires)}: param ${i + 1} (${GATE_INFO[o.gate].params[i]}) does not parse as an angle: ${JSON.stringify(o.params[i])}`);
        }
      }
    }
    if (ctx.lastWriter() === 'learner' && !isEmpty(ctx.get()) && inp.confirm !== true) {
      return fail(
        'the learner changed the circuit last and it is not empty; replacing it would discard their work. ' +
          'Ask the learner first, then retry with confirm: true.',
      );
    }
    return done(ctx, next, {}, true);
  },
};

export const placeGateTool: AgentTool = {
  name: 'place_gate',
  description:
    'Adds one gate to a step. ' + STEP_NOTE + ' wires has 1 entry (2 for SWAP, ISWAP, SQSWAP, B; wires[0] is the ' +
    'most significant end). params defaults to pi/2 per angle (U: pi/2, 0, pi). Returns the new opId.',
  inputSchema: {
    type: 'object',
    properties: {
      gate: { type: 'string' },
      step: { type: 'integer', minimum: 1 },
      wires: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 2 },
      params: { type: 'array', items: { type: 'string' } },
    },
    required: ['gate', 'step', 'wires'],
  },
  run(raw, ctx) {
    const inp = isObj(raw) ? raw : {};
    const c = ctx.get();
    if (!isGate(inp.gate)) return fail(`unknown gate ${JSON.stringify(inp.gate)}; see describe_simulator`);
    const gate = inp.gate;
    const step = readStep(inp, 'step', c, { allowZero: false });
    if (typeof step !== 'number') return step;
    const over = beyondLimit(step);
    if (over) return over;
    if (!Array.isArray(inp.wires) || inp.wires.length === 0) return fail('wires must be a non-empty array of qubit indices');
    const wires = inp.wires as number[];
    const nonInt = wires.find((w) => !Number.isInteger(w));
    if (nonInt !== undefined) return fail(`wires must be integers (qubit indices), got ${JSON.stringify(nonInt)}`);
    let params: string[] | undefined;
    if (inp.params !== undefined) {
      const p = readParams(gate, inp.params);
      if (isFail(p)) return p;
      params = p as string[];
    }
    const next = placeGateOn(c, gate, step - 1, wires, params);
    if (next === c) return fail(whyRejected(c, step - 1, wires, gate) || 'the gate cannot be placed there');
    const placed = next.steps[step - 1].ops[next.steps[step - 1].ops.length - 1];
    return done(ctx, next, { opId: placed.id });
  },
};

export const placeControlTool: AgentTool = {
  name: 'place_control',
  description:
    'Adds a control to a step; it applies to every unitary gate in that step. kind on1 = control on |1>, on0 = on |0>. ' +
    STEP_NOTE,
  inputSchema: {
    type: 'object',
    properties: {
      step: { type: 'integer', minimum: 1 },
      wire: { type: 'integer', minimum: 0 },
      kind: { enum: ['on1', 'on0'] },
    },
    required: ['step', 'wire', 'kind'],
  },
  run(raw, ctx) {
    const inp = isObj(raw) ? raw : {};
    const c = ctx.get();
    const step = readStep(inp, 'step', c, { allowZero: false });
    if (typeof step !== 'number') return step;
    const over = beyondLimit(step);
    if (over) return over;
    if (inp.kind !== 'on1' && inp.kind !== 'on0') return fail('kind must be "on1" or "on0"');
    const wire = inp.wire;
    if (typeof wire !== 'number' || !Number.isInteger(wire)) return fail('wire must be an integer (qubit index)');
    const next = placeControl(c, inp.kind as ControlKind, step - 1, wire);
    if (next === c) return fail(whyRejected(c, step - 1, [wire]) || 'the control cannot be placed there');
    return done(ctx, next);
  },
};

export const removeTool: AgentTool = {
  name: 'remove',
  description: 'Removes a gate by opId, or a control by step + wire (give one form, not both). ' + STEP_NOTE,
  inputSchema: {
    type: 'object',
    properties: {
      opId: { type: 'string' },
      step: { type: 'integer', minimum: 1 },
      wire: { type: 'integer', minimum: 0 },
    },
  },
  run(raw, ctx) {
    const inp = isObj(raw) ? raw : {};
    const c = ctx.get();
    const hasOp = inp.opId !== undefined;
    const hasCtl = inp.step !== undefined || inp.wire !== undefined;
    if (hasOp === hasCtl) return fail('give either opId, or step and wire for a control (exactly one of the two forms)');
    if (hasOp) {
      const next = typeof inp.opId === 'string' ? removeOp(c, inp.opId) : c;
      if (next === c) return fail(`no gate with opId ${JSON.stringify(inp.opId)}; read the ids with get_circuit`);
      return done(ctx, next);
    }
    const step = readStep(inp, 'step', c, { allowZero: false });
    if (typeof step !== 'number') return step;
    const wire = inp.wire;
    if (typeof wire !== 'number' || !Number.isInteger(wire)) return fail('wire must be an integer (qubit index)');
    const next = removeControl(c, step - 1, wire);
    if (next === c) return fail(`no control on q[${wire}] at step ${step}`);
    return done(ctx, next);
  },
};

export const setParamsTool: AgentTool = {
  name: 'set_params',
  description: 'Sets the angle parameters of a gate (by opId). Each is a string in angle syntax such as "pi/2" or "0.5"; an unparsable angle is refused.',
  inputSchema: {
    type: 'object',
    properties: { opId: { type: 'string' }, params: { type: 'array', items: { type: 'string' } } },
    required: ['opId', 'params'],
  },
  run(raw, ctx) {
    const inp = isObj(raw) ? raw : {};
    const c = ctx.get();
    const op = typeof inp.opId === 'string' ? c.steps.flatMap((s) => s.ops).find((o) => o.id === inp.opId) : undefined;
    if (!op) return fail(`no gate with opId ${JSON.stringify(inp.opId)}; read the ids with get_circuit`);
    const p = readParams(op.gate, inp.params);
    if (isFail(p)) return p;
    return done(ctx, setParams(c, op.id, p as string[]));
  },
};

export const setInitialTool: AgentTool = {
  name: 'set_initial',
  description: 'Sets the input basis state: one 0/1 per qubit (index 0 = q[0], the most significant bit).',
  inputSchema: {
    type: 'object',
    properties: { initial: { type: 'array', items: { enum: [0, 1] } } },
    required: ['initial'],
  },
  run(raw, ctx) {
    const inp = isObj(raw) ? raw : {};
    const c = ctx.get();
    const v = inp.initial;
    if (!Array.isArray(v) || v.length !== c.numQubits || v.some((b) => b !== 0 && b !== 1)) {
      return fail(`initial must be an array of ${c.numQubits} values, each 0 or 1`);
    }
    let next = c;
    v.forEach((b, i) => {
      if (next.initial[i] !== b) next = toggleInitial(next, i);
    });
    return done(ctx, next);
  },
};
