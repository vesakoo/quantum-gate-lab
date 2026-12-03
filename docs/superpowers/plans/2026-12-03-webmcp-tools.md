# WebMCP Agent Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose the circuit editor to a browser AI agent through WebMCP tools (read, step-wise inspect, verify, edit), with a site-enforced guard for the learner's circuit.

**Architecture:** Pure tool functions in `src/agent/` take an `AgentContext` and return JSON-serializable `ToolResult`s; they reuse `parseCircuit`, `edit.ts`, `simulate`, `circuitOperators`/`circuitMatrices`, `GATE_INFO`, `GATE_DOCS`, `formatOperators`. A thin adapter registers them with `document.modelContext.registerTool` when present. A React hook in `App` provides the context (ref-backed circuit, last-writer tracking).

**Tech Stack:** TypeScript (strict), React, Vitest + jsdom. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-03-webmcp-tools-design.md`

## Global Constraints

- Branch `feature/webmcp`; never merge to `main` unless the user asks (merge = Pages deploy).
- No new npm dependencies.
- Only `document.modelContext` is used (`navigator.modelContext` is removed in Chrome 152).
- Without `document.modelContext`, nothing is registered, nothing is logged, no UI changes.
- Tool API steps are **1-based** (UI labels); qubits 0-based `q[0]…`; q[0] is the MSB.
- Matrices only up to `MAX_MATRIX_QUBITS` (4); `get_state` lists at most 64 ket terms.
- Check tolerance: default `1e-6` absolute per element after phase alignment; caller may raise it up to `1e-3`.
- Every loaded/replaced circuit goes through `parseCircuit`.
- `npm run typecheck`, `npm test`, `npm run a11y` stay green.

## Review Focus

1. Agent input that violates the schema (numbers as strings, missing fields, step 0, wire ≥ numQubits, unknown gate, unknown op id) → `{ ok: false, reason }`, never a throw. Test: Task 5 `runTool never throws`.
2. Learner edits between two agent calls → guard flips back to `learner`, `set_circuit` needs `confirm` again. Test: Task 6 `UI edit after agent write re-arms the guard`.
3. 10-qubit circuit → `get_state` truncates to 64 terms with `truncated: true`; `get_unitary`/`check_unitary` refuse with a reason. Test: Task 2.
4. Unparsable angle in `set_circuit`, `place_gate` or `set_params` → refused naming the op/param, nothing stored. Test: Task 4.
5. React StrictMode double mount / `registerTool` rejecting → no duplicate live registrations, app keeps working. Test: Task 5 and Task 6.

---

### Task 1: Agent core types, step helpers, `describe_simulator`, `get_circuit`

**Files:**
- Create: `src/agent/types.ts`, `src/agent/read.ts`
- Test: `tests/agent/read.test.ts`

**Interfaces:**
- Produces (`types.ts`):
  - `type Writer = 'agent' | 'learner'`
  - `interface AgentContext { get(): Circuit; set(c: Circuit): void; lastWriter(): Writer }` — `set` marks the writer as `agent`.
  - `type ToolResult = ({ ok: true } & Record<string, unknown>) | { ok: false; reason: string }`
  - `const fail = (reason: string): ToolResult`
  - `interface AgentTool { name: string; description: string; inputSchema: object; annotations?: { readOnlyHint?: boolean; consequentialHint?: boolean }; run(input: unknown, ctx: AgentContext): ToolResult }`
  - `function stepCount(c: Circuit): number` — index of last non-empty step + 1 (0 if empty).
  - `function readStep(input: unknown, key: string, c: Circuit, { allowZero }: { allowZero: boolean }): number | ToolResult` — validates an integer 1..stepCount(c)+1 (or 0 when `allowZero`), returns it unchanged (1-based); the reason names the valid range.
- Produces (`read.ts`): `describeSimulator: AgentTool`, `getCircuit: AgentTool`, and `summarize(c: Circuit): { numQubits; initial; steps: { step: number; ops: { id; gate; wires; params }[]; controls: { wire; kind }[] }[] }` (non-empty steps only, `step` 1-based) — used by every write tool.

- [ ] **Step 1: Write failing tests** in `tests/agent/read.test.ts`:
  - `describe_simulator lists every gate`: result `gates` has one entry per `GATE_INFO` key with `{ id, label, arity, params, kind, name, description }` (name/description from `GATE_DOCS`), plus `controls` entries for `on1`/`on0`, `limits: { maxQubits: 10, maxSteps: 500, maxMatrixQubits: 4 }`, and a `conventions` string array mentioning "1-based", "q[0]", "most significant".
  - `get_circuit reports 1-based steps`: H placed at index 2 on q1 → `steps[0].step === 3`, empty steps omitted.
  - `get_circuit includes operators text`: equals `formatOperators(circuitOperators(c))`.
  - `get_circuit lists invalid angles`: RX with `"pi/"` → `warnings` has `{ step: <1-based>, opId, param: 'pi/' }`.
  - `readStep rejects 0, negatives, non-integers and past-the-end` with a reason containing the range.
- [ ] **Step 2:** `npx vitest run tests/agent/read.test.ts` → FAIL (modules missing).
- [ ] **Step 3: Implement** `types.ts` and `read.ts`. `get_circuit` warnings come from `simulate(c).warnings` (convert `step` to 1-based). Both tools `readOnlyHint: true`. Descriptions: `describe_simulator` says "Call first"; `get_circuit` says step numbers match the UI.
- [ ] **Step 4:** same command → PASS.
- [ ] **Step 5: Commit** `feat(agent): tool types, describe_simulator and get_circuit`.

### Task 2: `get_state` and `get_unitary` (with optional `step`)

**Files:**
- Create: `src/agent/inspect.ts`
- Test: `tests/agent/inspect.test.ts`

**Interfaces:**
- Consumes: `AgentTool`, `readStep`, `fail` (Task 1).
- Produces: `getState: AgentTool`, `getUnitary: AgentTool`, `prefix(c: Circuit, k: number): Circuit` (first k steps, `numQubits`/`initial` kept), `toPairs(data: ArrayLike<number>): [number, number][]` and `matrixRows(m: Mat): [number, number][][]` (rounded to 12 significant digits). Task 3 uses `prefix`.

- [ ] **Step 1: Write failing tests:**
  - `get_state after step`: circuit H(q0) at step 1, CNOT-as-control(q0)+X(q1) at step 2 → `step: 0` gives single term `|00⟩`; `step: 1` gives `|00⟩`,`|10⟩` each prob 0.5; no `step` gives `|00⟩`,`|11⟩`. Each term `{ basis: '|..⟩', re, im, prob }`; also `backend`, `purity`, `qubits: [{ p1, bloch: { x, y, z } }]`, `step` (the 1-based step reported, `stepCount` when omitted).
  - `get_state threshold`: terms with prob ≤ threshold (default 1e-9) omitted.
  - `get_state truncates at 64`: 10 qubits with H on every wire → 64 terms, `truncated: true`, `totalTerms: 1024`.
  - `get_state mixed`: H then MEASURE on q0 → `amplitudes`-based terms absent, `terms` built from `probabilities` with `re`/`im` omitted, `purity` ≈ 0.5.
  - `get_unitary`: X on q0 of 1 qubit → `matrix` `[[[0,0],[1,0]],[[1,0],[0,0]]]`; with `step: 0` → identity.
  - `get_unitary refuses over 4 qubits` (reason mentions 4) and reports `stoppedAt: { step (1-based), kind }` when a measure exists.
- [ ] **Step 2:** run `npx vitest run tests/agent/inspect.test.ts` → FAIL.
- [ ] **Step 3: Implement.** `get_state` = `simulate(prefix(c, k))`, Bloch from `bloch[last]`. `get_unitary` = `circuitMatrices(prefix(c, k))`. Both `readOnlyHint: true`; `step` optional, `allowZero: true`.
- [ ] **Step 4:** same command → PASS.
- [ ] **Step 5: Commit** `feat(agent): get_state and get_unitary with step`.

### Task 3: `check_unitary` and `check_state`

**Files:**
- Create: `src/agent/check.ts`
- Test: `tests/agent/check.test.ts`

**Interfaces:**
- Consumes: `prefix` (Task 2), `fail` (Task 1).
- Produces: `checkUnitary: AgentTool`, `checkState: AgentTool`, `unitaryPart(c: Circuit): { circuit: Circuit; compared: { from: 1; to: number } } | ToolResult` (stops before the first step containing MEASURE/RESET; refuses naming the 1-based step when any unitary op is in that step or later), `parseTarget(v: unknown, dim: number, shape: 'vector' | 'matrix'): Float64Array | ToolResult` (entries `[re, im]`, each number or angle-syntax string via `parseAngle`), `readTolerance(v: unknown): number | ToolResult` (default 1e-6, max 1e-3, must be > 0).

Algorithm (not determined by tests): state phase = arg(Σ conj(tᵢ)·ψᵢ); unitary phase = arg(U_k) − arg(T_k) at the entry k of largest |T_k|; multiply the target by e^{iφ}, then `maxDeviation` = max |difference| per element; `equal = maxDeviation ≤ tolerance`. Fidelity = |⟨t|ψ⟩|².

- [ ] **Step 1: Write failing tests:**
  - `check_unitary equal up to global phase`: circuit `Z` vs target `[[ [0,1],[0,0] ],[ [0,0],[0,-1] ]]` (= i·Z) → `equal: true`, `globalPhase` ≈ π/2 (or −π/2 by the sign convention you document in the result as "target × e^{i·globalPhase} = circuit").
  - `check_unitary different`: circuit `S` vs `Z` target → `equal: false`, `maxDeviation` ≈ √2.
  - `check_unitary accepts angle strings`: circuit `P` with param `pi/4` vs target `[[ [1,0],[0,0] ],[ [0,0],["cos(...)"…` is not expressible (no trig in `parseAngle`), so use RZ-free strings: circuit `S` vs target `[[ ["1","0"],["0","0"] ],[ ["0","0"],["0","1"] ]]` (string entries) → `equal: true`; an entry `"pi/"` → refused naming the row/column.
  - `tolerance`: H target with 4-digit entries fails at default, passes with `tolerance: 1e-3`; `tolerance: 0.01` refused.
  - `trailing measures ok`: Hadamard test (ancilla q0: H, S† [for Im], controlled-U, H, MEASURE q0; U = S on q1 with q1 initial 1), target = the amplitudes `get_state` reports at `step: 4` → `check_state` gives `equal: true`, `compared: { from: 1, to: 4 }`; and `get_state` (whole circuit) gives `qubits[0].p1` ≈ 0 (P(0) = (1 + Im⟨1|S|1⟩)/2 = 1: |+⟩ → S† → (|0⟩ − i|1⟩)/√2 → controlled-S (S on q1, `on1` control on q0, same step) → (|0⟩ + |1⟩)/√2 → H → |0⟩).
  - `mid-circuit measure refused`: MEASURE at step 2 then X at step 3 → `ok: false`, reason names step 2.
  - `size mismatch` and `> 4 qubits` refused (unitary); `check_state` target norm off by more than tolerance refused.
- [ ] **Step 2:** run `npx vitest run tests/agent/check.test.ts` → FAIL.
- [ ] **Step 3: Implement.** Both `readOnlyHint: true`; descriptions: "Call before telling the learner the circuit is correct"; "give at least 8 significant digits".
- [ ] **Step 4:** same command → PASS.
- [ ] **Step 5: Commit** `feat(agent): check_unitary and check_state`.

### Task 4: Write tools and the learner-circuit guard

**Files:**
- Modify: `src/model/edit.ts` (add `placeGateOn`)
- Create: `src/agent/write.ts`
- Test: `tests/model/edit.test.ts` (append), `tests/agent/write.test.ts`

**Interfaces:**
- Produces in `edit.ts`: `placeGateOn(c: Circuit, gate: GateId, step: number /* 0-based */, wires: number[], params?: string[]): Circuit` — like `placeGate` but with explicit wires (uses `fits`); returns `c` on rejection.
- Produces in `write.ts`: `setCircuit`, `placeGate`, `placeControl`, `remove`, `setParams`, `setInitial` (all `AgentTool`), and `whyRejected(c: Circuit, step0: number, wires: number[], gate?: GateId): string` (first matching cause: wire out of range → wire occupied (name what occupies it) → wrong arity → same wire twice → control with measure/reset/barrier).
- Every successful write calls `ctx.set(next)` and returns `{ ok: true, circuit: summarize(next) }` (+ `opId` for `place_gate`).

- [ ] **Step 1: Write failing tests:**
  - `placeGateOn` (edit.test): CNOT-like `SWAP` on `[2, 0]` keeps that order; occupied wire returns same object.
  - `set_circuit builds and assigns ids`: input without ids → `parseCircuit`-valid circuit with unique ids; `steps` length ≥ 12 (normalized).
  - `set_circuit passes parseCircuit errors through`: overlapping wires → reason equals the `parseCircuit` error text.
  - `set_circuit refuses unparsable angle` naming step (1-based), gate and param.
  - Guard: `lastWriter 'learner'` + non-empty circuit → refused, reason tells the agent to ask the learner and retry with `confirm: true`; with `confirm: true` → ok; empty circuit → ok without confirm; `lastWriter 'agent'` → ok without confirm.
  - `place_gate` 1-based step, explicit wires, default params when omitted, returns `opId`; occupied wire → reason names the occupying gate.
  - `place_control` with measure in the same step → reason.
  - `remove` by `opId`, and control by `step`+`wire`; unknown id → reason.
  - `set_params` with `"pi/"` → refused, circuit unchanged (`ctx.set` not called).
  - `set_initial` wrong length → reason; ok sets exactly the given bits.
- [ ] **Step 2:** run `npx vitest run tests/model/edit.test.ts tests/agent/write.test.ts` → FAIL.
- [ ] **Step 3: Implement.** `set_circuit`: build `{ numQubits, initial, steps }` with generated ids (reuse `edit.ts` id generator: export `newId`), `parseCircuit(JSON.stringify(...))`, then angle check with `parseAngle`, then guard, then `ctx.set`. Annotations: `set_circuit` `consequentialHint: true`; others none. `set_initial` builds the new circuit with toggles from `toggleInitial`.
- [ ] **Step 4:** same command → PASS.
- [ ] **Step 5: Commit** `feat(agent): write tools with learner-circuit guard`.

### Task 5: Tool registry and WebMCP adapter

**Files:**
- Create: `src/agent/tools.ts`, `src/agent/webmcp.ts`
- Test: `tests/agent/tools.test.ts`, `tests/agent/webmcp.test.ts`

**Interfaces:**
- Produces in `tools.ts`: `AGENT_TOOLS: readonly AgentTool[]` (all 12 tools, unique names) and `runTool(tool: AgentTool, input: unknown, ctx: AgentContext): ToolResult` (catches any throw → `fail('Internal error: …')`).
- Produces in `webmcp.ts`: `registerAgentTools(ctx: AgentContext, tools?: readonly AgentTool[]): () => void` — returns cleanup that aborts one shared `AbortController`. Registers `{ name, description, inputSchema, annotations, execute: async (input) => JSON.stringify(runTool(tool, input, ctx)) }` via `document.modelContext.registerTool(descriptor, { signal })`; each registration's rejection is caught and logged once with `console.warn('WebMCP tool registration failed:', err)`. Local minimal TS interface for `ModelContext`; no global `declare`.

- [ ] **Step 1: Write failing tests:**
  - `AGENT_TOOLS names` equal the 12 in the spec: `describe_simulator, get_circuit, get_state, get_unitary, check_unitary, check_state, set_circuit, place_gate, place_control, remove, set_params, set_initial`; every `inputSchema` has `type: 'object'`.
  - `runTool never throws`: for each tool, inputs `undefined`, `null`, `42`, `{ step: '2' }`, `{ wires: [99] }` → returns an object with `ok` boolean.
  - `webmcp: no modelContext` → no throw, cleanup callable, `console.warn` not called.
  - `webmcp: registers all with one signal`: fake `document.modelContext.registerTool` records calls; 12 calls, same `signal`; cleanup → `signal.aborted`.
  - `webmcp: execute returns JSON text` of the tool result for `get_circuit`.
  - `webmcp: rejecting registerTool` → warning logged once, no unhandled rejection.
- [ ] **Step 2:** run `npx vitest run tests/agent/tools.test.ts tests/agent/webmcp.test.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** same command → PASS.
- [ ] **Step 5: Commit** `feat(agent): tool registry and WebMCP adapter`.

### Task 6: `useAgentTools` hook and App wiring

**Files:**
- Create: `src/ui/useAgentTools.ts`
- Modify: `src/ui/App.tsx` (one call after `useCircuit`)
- Test: `tests/ui/agentTools.test.tsx`

**Interfaces:**
- Consumes: `registerAgentTools` (Task 5), `AgentContext` (Task 1), `useCircuit`'s `circuit` and `replace`.
- Produces: `useAgentTools(circuit: Circuit, replace: (c: Circuit) => void): void`.

Behaviour: `circuitRef` and `writerRef` (initial `'learner'`); `lastAgentCircuit` ref. `ctx.set(c)` sets `circuitRef = c`, `lastAgentCircuit = c`, `writerRef = 'agent'`, calls `replace(c)`. On each render, if `circuit !== circuitRef.current`: `circuitRef = circuit` and, if `circuit !== lastAgentCircuit`, `writerRef = 'learner'`. Register in `useEffect(() => registerAgentTools(ctx), [])` with `ctx` stable.

- [ ] **Step 1: Write failing tests** (render `App` with a fake `document.modelContext` that stores `execute` by name):
  - `agent edits appear in the grid`: `execute('place_gate', { gate: 'H', step: 1, wires: [0] })` → the H gate is rendered in step 1, q[0].
  - `consecutive calls see each other`: two `place_gate` calls in the same tick (no await between) → both gates present, second sees the first (`get_circuit` after both lists 2 ops).
  - `UI edit after agent write re-arms the guard`: agent `set_circuit` ok; learner toggles q[0] initial via the UI button; agent `set_circuit` without confirm → `ok: false`.
  - `StrictMode`: rendered inside `<StrictMode>` → registrations whose signals are not aborted number exactly 12.
- [ ] **Step 2:** run `npx vitest run tests/ui/agentTools.test.tsx` → FAIL.
- [ ] **Step 3: Implement** the hook and add `useAgentTools(circuit, replace);` in `App`.
- [ ] **Step 4:** same command, then `npm test` → all PASS.
- [ ] **Step 5: Commit** `feat(ui): register agent tools from App`.

### Task 7: Docs and full verification

**Files:**
- Modify: `README.md`, `CLAUDE.md`

- [ ] **Step 1:** README: section "AI agent (experimental, WebMCP)": what it does; that it needs Chrome with WebMCP enabled (state the flag/origin-trial status as found at that time in `chrome://flags`, search "WebMCP"); the three example prompts from the spec; the learner-circuit guard; that explanations come from the agent.
- [ ] **Step 2:** CLAUDE.md Architecture: one line for `src/agent` (pure tools over `AgentContext`, 1-based steps in the tool API, adapter in `webmcp.ts`, hook `useAgentTools`, guard).
- [ ] **Step 3:** Run `npm run typecheck && npm test && npm run build` → all pass; `npm run a11y` → no new findings vs `main`.
- [ ] **Step 4: Commit** `docs: WebMCP agent tools`.
- [ ] **Step 5 (manual, with the user):** Chrome with WebMCP enabled, `npm run dev`, try the three prompts; note problems as follow-ups.
