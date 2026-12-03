# WebMCP tools: let a browser AI agent build circuits

Branch: `feature/webmcp` (long-lived, experimental; merged only when the user asks).

## Intent

A learner asks the browser's AI agent for a circuit in plain language, e.g. "draw a circuit that
implements U", "build a circuit equal to this matrix", or "measure the imaginary part of the
expectation value ⟨ψ|U|ψ⟩" (Hadamard test). The agent builds it in the simulator through tools the
page exposes with WebMCP, checks it with the simulator, and explains it in its chat. The learner then
studies the result with the panels that already exist (per-step Bloch spheres, operators, matrices,
ket, probabilities) and keeps asking: "why is the S† there?", "now do the real part".

The purpose is learning the subject, not learning the UI. In practice prompts become the example
library, and they explain themselves.

## Goals

- The agent can read the circuit, change it (whole or piece by piece), and check its own work against
  a target unitary or state before answering.
- Iterative dialogue works: small edits keep the rest of the circuit, including the learner's own
  changes.
- Zero effect for users whose browser has no WebMCP: no errors, no UI change, no new dependencies.

## Non-goals (for now)

- Step annotations / explanations stored on the page. That is a separate later feature; explanations
  stay in the agent's chat.
- Animated or step-by-step presentation of the agent's construction. The circuit appears as a whole.
- A polyfill / extension bridge (e.g. MCP-B) for other agents. Can be added later without changing the
  tools.
- Circuit synthesis inside the site. The agent does the decomposition; the site only verifies.
- OpenQASM as input.
- Calling any AI from the page.

## Anti-goals

- **An agent confidently presenting a wrong circuit.** For a learner this is the worst failure,
  because they cannot tell. Hence the verification tools and tool descriptions that tell the agent to
  verify before claiming correctness.
- Silently destroying the learner's circuit (there is no undo in the app).
- Tool numbering that does not match what the learner sees, so the agent's "step 3" points at the
  wrong column.

## Constraints

- WebMCP is in origin trial and its API still changes (see "API facts"). Everything API-specific lives
  in one small adapter file.
- Feature-detect `document.modelContext`; `navigator.modelContext` was removed in Chrome 152 and is
  not supported.
- Must pass `npm run typecheck`, `npm test`, and keep `npm run a11y` green (no UI change expected).
- Loaded circuits must go through the same guard as files and links (`parseCircuit`), since the
  backends do not validate wire overlap.
- Matrices only up to `MAX_MATRIX_QUBITS` (4); circuits up to 10 qubits, so state output must be
  bounded.

## Approaches

1. **Native WebMCP only (chosen).** Tools are pure functions in `src/agent/`; a thin adapter registers
   them with `document.modelContext.registerTool` when present. Light, standards-based, no
   dependencies. Only works in Chrome with the flag/origin trial and Chrome's own agent for now.
2. **Native plus a polyfill/extension bridge.** Reaches other agents (e.g. Claude through an
   extension) today, but adds a third-party dependency that may diverge from the standard and a second
   path to test. Deferred: the tool layer is independent, so it can be added later.
3. *(Dropped)* WebMCP's declarative form API: the editor is drag-and-drop, not forms.

The user picked 1: the branch is experimental anyway and waits for Chrome to settle the API.

## Design

### Layers

- `src/agent/tools.ts`: tool definitions (name, description, input schema, annotations, `run`).
  Pure: each `run(input, ctx)` takes a context `{ get(): Circuit; set(c: Circuit): void }` and returns
  a JSON-serializable result. Uses existing code only: `parseCircuit`, `edit.ts` functions,
  `simulate`, `circuitMatrices`, `parseAngle`, `GATE_INFO`.
- `src/agent/webmcp.ts`: the adapter. If `document.modelContext?.registerTool` exists, registers each
  tool with one shared `AbortController` and returns a cleanup that aborts. Wraps `run` in `execute`,
  returns its result (string or object, per what the current Chrome accepts; see below), and turns a
  thrown error into an error result the model can read.
- `src/ui/useAgentTools.ts`: hook called once in `App` with `circuit` and `replace` from
  `useCircuit`. Keeps a ref to the newest circuit. `set` updates the ref **immediately** and calls
  `replace`, so consecutive tool calls see each other's edits before React re-renders. Registers on
  mount, aborts on unmount.

### Conventions exposed to the agent

- **Steps are 1-based in the tool API**, matching the UI labels the learner sees. (Code stays
  0-based; the tools convert.) Qubits are `q[0]…` 0-based, as in the UI.
- q[0] is the most significant bit in basis labels, state indices and matrix rows/columns.
- `wires[0]` is the MSB of two-qubit gates and the H/control end of the B gate.
- Controls in a step apply to every unitary op in that step; controls cannot share a step with
  measure/reset/barrier.
- Measure is dephasing, not collapse; after the first measure/reset there is no single unitary.
- Angles are strings in the app's angle syntax (e.g. `pi/2`, `-3*pi/4`).

These go in a `describe_simulator` tool and, briefly, in the descriptions of the tools they affect.

### Tools

Read (all `readOnlyHint: true`):

| Tool | Input | Returns |
|------|-------|---------|
| `describe_simulator` | none | conventions above, gate catalogue from `GATE_INFO` (id, label, arity, parameter names, kind), angle syntax, limits (10 qubits, 500 steps, matrices ≤ 4 qubits) |
| `get_circuit` | none | `numQubits`, `initial`, and the non-empty steps as `{step (1-based), ops:[{id, gate, wires, params}], controls:[{wire, kind}]}`; warnings for unparsable angles |
| `get_state` | optional `threshold` | backend, purity, per-qubit P(1) and Bloch vector, probabilities and (if pure) amplitudes as ket terms above threshold (default 1e-9), capped at 64 terms with a "truncated" flag, and `warnings` for gates skipped because an angle does not parse (1-based step, opId, gate, param) |
| `get_unitary` | none | the product matrix U as rows of `[re, im]` (≤ 4 qubits), plus where the unitary part stops (first measure/reset); refuses a gate in or after that step (naming it), a gate whose angle does not parse, and > 4 qubits; verifying against a target is `check_unitary`'s job |
| `check_unitary` | `target`: 2ⁿ×2ⁿ matrix of `[re, im]`, optional `tolerance` | `equal` (up to global phase), the global phase found, max element deviation, and the step range compared; refuses if sizes differ or > 4 qubits |
| `check_state` | `target`: 2ⁿ vector of `[re, im]`, optional `tolerance` | `equal` up to global phase, fidelity \|⟨target\|ψ⟩\|², global phase, and the step range compared |

**Explaining a circuit (user's decision).** The agent writes explanations itself; the page supplies
exact, checkable facts in the learner's own notation. There is no "explain" tool.

- `get_state` and `get_unitary` take an optional `step` (0 = the input, k = after UI step k; default
  = the whole circuit). Implemented by simulating the circuit truncated to its first k steps, so the
  agent can walk through the circuit and every claim matches the Bloch spheres the learner sees at that
  step. `get_unitary` with `step` gives the product of the factors up to step k.
- `get_circuit` also returns `operators`: the Dirac operator product as the "Circuit as operators"
  panel shows it (`formatOperators(circuitOperators(c))`).
- `describe_simulator` includes the gate-card texts from `GATE_DOCS` (name, description, basis
  action) for every gate and control kind, so the agent's terms match the app's.

**Circuits with measure/reset (builder-check answer, Claude's call).** Both check tools and
`get_unitary` compare the **unitary part**: everything before the first step with a measure or reset
(shared helper `unitarySteps` in `inspect.ts`); the check tools always say which steps were compared
(`compared: null` with a short `note` when no gate comes before the cut, i.e. the identity). Gates in
the compared part whose angle does not parse are refused too. If any unitary op
comes *after* that first measure/reset (a mid-circuit measurement), they refuse and name the step,
so nothing is silently ignored. Trailing measures (the usual textbook ending, incl. the Hadamard test's
ancilla measure) are therefore fine: `check_state` compares the pure state just before them, and the
measured outcome itself is read with `get_state` (probabilities / per-qubit P(1)).
A reset anywhere from the cut on is refused by both check tools (naming its step), because a reset
changes the state and the result could not be compared; only measures may trail.

**Number format and tolerance (Claude's call).** Each entry is `[re, im]` where each part is a
number or a string in the app's angle syntax (`parseAngle`: numbers, `pi`, + − * /, parentheses; no
`sqrt`, so the agent writes enough digits). Default tolerance 1e-6 absolute per element after phase
alignment; the caller may raise it up to 1e-3. The result always includes the max deviation, so the
agent can tell "almost" from "wrong". Descriptions ask for at least 8 significant digits.

Write:

| Tool | Input | Notes |
|------|-------|-------|
| `set_circuit` | `numQubits`, `initial`, `steps` as `[{ops:[{gate, wires, params?}], controls?:[{wire, kind}]}]` (step order = position), optional `confirm` | Op ids are generated. Validated with `parseCircuit`; its error message is returned verbatim. Replaces the circuit (`consequentialHint: true`); guarded, see below. |
| `place_gate` | `gate`, `step`, `wires` (1 or 2), `params?` | Wraps `placeGate` (and the two-wire placement path used by the UI). Returns the new op id. |
| `place_control` | `step`, `wire`, `kind` (`on1`/`on0`) | Wraps `placeControl`. |
| `remove` | `opId`, or `step` + `wire` for a control | Wraps `removeOp` / `removeControl`. |
| `set_params` | `opId`, `params` | Wraps `setParams`; reports an unparsable angle as an error instead of storing it. |
| `set_initial` | `initial`: array of 0/1 | Sets the input basis state via `toggleInitial`. |
| `insert_steps` (builder may drop) | `at`, `count` | Only if placing before existing gates turns out to need it; see "Left to the builder". |

Every write returns `{ ok: true, circuit summary }` or `{ ok: false, reason }`. Edit functions return
the same object when they reject, without a reason, so the tool computes a reason by checking the
usual causes first (wire out of range, wire occupied, wrong arity, control with non-unitary op, unknown
op id).

Qubit count changes go through `set_circuit` (no separate add/remove-qubit tools).

**Protecting the learner's circuit (user's decision: the site enforces it).** `useAgentTools` tracks
who owns the circuit (the last writer). It starts as `learner`, and any change the agent did not make
(UI edit, Load, Clear, a pasted link) makes it `learner` again. The agent becomes the owner only after a
successful `set_circuit`, or after any successful write on an empty circuit; the small edit tools
(`place_gate`, `place_control`, `remove`, `set_params`, `set_initial`) on a non-empty circuit the learner
owns keep the learner as owner. A write that changes nothing is not committed and changes no ownership.
If the owner is `learner` and the circuit has any op or control, `set_circuit` refuses unless
`confirm: true`, with a reason telling the agent to ask the learner first. An empty circuit or one the
agent owns needs no confirm. The small edit tools are not guarded (they keep the rest of the circuit).
Detection: every circuit an agent write produces is remembered (by reference); any other committed
`circuit` from `useCircuit` is a learner change. Tests cover: refuse without confirm after a UI edit,
accept with confirm, accept on an empty circuit, accept after the agent's own `set_circuit` (also after a
small edit following it), refuse after a small edit or a no-op write on the learner's circuit, accept
after a small edit that started from an empty circuit.

Tool descriptions say: read `describe_simulator` first; after building, verify with `check_unitary` or
`check_state` before claiming the circuit is correct; refer to steps by the numbers the tools use.

### API facts the adapter follows (Chrome docs, Nov 2026)

- `await document.modelContext.registerTool(tool, { signal })`; unregister by aborting the signal.
- Descriptor: `name`, `description`, `inputSchema` (JSON Schema), optional `outputSchema` (Chrome
  159+), `annotations` (`readOnlyHint`, `consequentialHint`, …), `execute(input, { signal })`.
- Examples return plain strings; `outputSchema` tools return a JSON-serializable value. The adapter
  returns JSON text by default; using `outputSchema` for the read tools is optional.
- Registration can reject: wrap in try/catch and log once.

### Testing

- `tests/agent/tools.test.ts`: every tool against an in-memory context. Key cases: Hadamard-test
  circuit for Im⟨ψ|U|ψ⟩ built with `set_circuit` and checked with `check_state`/probabilities;
  `check_unitary` true for a circuit equal up to global phase and false for one that differs; step
  numbering 1-based round trip; rejection reasons; `set_circuit` with overlapping wires is refused by
  `parseCircuit`; `get_state` truncation at 10 qubits.
- `tests/agent/webmcp.test.ts`: a fake `document.modelContext` records registrations; all tools are
  registered with a signal; unmount aborts; no `modelContext` means no calls and no errors;
  a rejecting `registerTool` does not break the app.
- Sequential edits through the hook see each other (ref updated before re-render).
- Manual: Chrome with WebMCP enabled, the three example prompts from "Intent".

### Docs

- README: short "AI agent (experimental)" section: what it does, how to enable WebMCP in Chrome,
  example prompts.
- CLAUDE.md: one architecture line for `src/agent`.

## Left to the builder

- The exact JSON Schemas and description wording (keep descriptions concise: what the tool does and
  when to call it).
- Whether read tools also declare `outputSchema` (Chrome 159+).
- Whether `insert_steps` is needed, judged by whether an agent can reasonably build with
  `set_circuit` + `place_gate` in practice.
- How to enable WebMCP for local testing (flag name) and whether an origin trial token is added for
  GitHub Pages; that is decided at merge time, not on this branch.
