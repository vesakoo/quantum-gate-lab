import type { Circuit } from '../model/circuit';
import { circuitOperators } from '../model/operators';
import { MAX_MATRIX_QUBITS } from '../model/matrices';
import { MAX_QUBITS } from '../model/edit';
import { MAX_STEPS } from '../model/serialize';
import { simulate } from '../sim/simulate';
import { GATE_INFO, type GateId } from '../sim/gates';
import { GATE_DOCS } from '../ui/gateDocs';
import { formatOperators } from '../ui/operatorText';
import type { AgentTool } from './types';

/** Non-empty steps with 1-based step numbers; shared by every write tool's result. */
export function summarize(c: Circuit) {
  return {
    numQubits: c.numQubits,
    initial: [...c.initial],
    steps: c.steps.flatMap((s, i) =>
      s.ops.length === 0 && s.controls.length === 0
        ? []
        : [{
            step: i + 1,
            ops: s.ops.map((o) => ({ id: o.id, gate: o.gate, wires: [...o.wires], params: [...o.params] })),
            controls: s.controls.map((k) => ({ wire: k.wire, kind: k.kind })),
          }],
    ),
  };
}

export const describeSimulator: AgentTool = {
  name: 'describe_simulator',
  description:
    'Call first. Lists every gate (id, label, arity, parameters, kind, name, description), the control kinds, ' +
    'the size limits and the conventions (indexing, bit order) used by all other tools.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
  run() {
    const gates = (Object.keys(GATE_INFO) as GateId[]).map((id) => {
      const info = GATE_INFO[id];
      const doc = GATE_DOCS[id];
      return {
        id, label: info.label, arity: info.arity, params: [...info.params], kind: info.kind,
        name: doc.name, description: doc.description, basis: doc.basis ?? [],
      };
    });
    const controls = (['on1', 'on0'] as const).map((kind) => {
      const doc = GATE_DOCS[`ctl:${kind}` as const];
      return { kind, name: doc.name, description: doc.description, basis: doc.basis ?? [] };
    });
    return {
      ok: true,
      gates,
      controls,
      limits: { maxQubits: MAX_QUBITS, maxSteps: MAX_STEPS, maxMatrixQubits: MAX_MATRIX_QUBITS },
      conventions: [
        'Steps are 1-based, matching the step labels in the UI; step 0 means the input state.',
        'Qubits are 0-based: q[0] is the top wire and the most significant bit in basis labels and state indices.',
        'For multi-qubit gates wires[0] is the most significant bit of the gate matrix (the H / control end of B).',
        'Controls in a step apply to all unitary ops in that step; controls cannot share a step with measure, reset or barrier.',
        'There is no CX/CNOT/CZ gate id: a controlled gate is the gate plus a control (on1/on0) on another wire in the same step; the controls apply to every unitary op in that step.',
        'Angles are strings such as "pi/2" or "0.5"; measure is modelled as dephasing (no random collapse).',
      ],
    };
  },
};

export const getCircuit: AgentTool = {
  name: 'get_circuit',
  description:
    'Returns the current circuit: qubit count, input state, the non-empty steps (step numbers match the UI), ' +
    'the circuit as an operator product, and warnings for gates whose angle does not parse.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
  run(_input, ctx) {
    const c = ctx.get();
    const warnings = simulate(c).warnings.map((w) => ({ step: w.step + 1, opId: w.opId, param: w.param }));
    return {
      ok: true,
      ...summarize(c),
      operators: formatOperators(circuitOperators(c)),
      warnings,
    };
  },
};
