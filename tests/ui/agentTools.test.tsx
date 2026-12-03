import { StrictMode } from 'react';
import { act, cleanup, render, screen, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from '../../src/ui/App';

type Reg = { name: string; execute: (i: unknown) => Promise<string> | string; signal: AbortSignal };
let regs: Reg[];

beforeEach(() => {
  history.replaceState(null, '', '/');
  regs = [];
  Object.defineProperty(document, 'modelContext', {
    configurable: true,
    writable: true,
    value: {
      registerTool: (d: any, o: any) => {
        regs.push({ name: d.name, execute: d.execute, signal: o.signal });
        return Promise.resolve();
      },
    },
  });
});
afterEach(() => {
  cleanup();
  delete (document as any).modelContext;
});

const call = async (name: string, input: unknown) => {
  const r = [...regs].reverse().find((x) => x.name === name && !x.signal.aborted)!;
  return JSON.parse(await r.execute(input));
};

describe('agent tools in App', () => {
  it('agent edits appear in the grid', async () => {
    render(<App />);
    const before = screen.getAllByText('H').length;
    const r = await act(() => call('place_gate', { gate: 'H', step: 1, wires: [0] }));
    expect(r.ok).toBe(true);
    expect(screen.getAllByText('H').length).toBe(before + 1);
  });

  it('consecutive calls see each other', async () => {
    render(<App />);
    let a: any, b: any;
    await act(async () => {
      a = call('place_gate', { gate: 'H', step: 1, wires: [0] });
      b = call('place_gate', { gate: 'X', step: 2, wires: [1] });
      await Promise.all([a, b]);
    });
    const c = await call('get_circuit', {});
    expect(JSON.stringify(c)).toContain('"H"');
    expect(JSON.stringify(c)).toContain('"X"');
  });

  it('two agent writes with a render between keep the writer as agent', async () => {
    render(<App />);
    await act(() => call('set_circuit', { numQubits: 2, initial: [0, 0], steps: [{ ops: [{ gate: 'H', wires: [0] }] }] }));
    await act(() => call('place_gate', { gate: 'X', step: 2, wires: [1] }));
    const r = await act(() => call('set_circuit', { numQubits: 2, initial: [0, 0], steps: [] }));
    expect(r.ok).toBe(true);
  });

  it('UI edit after agent write re-arms the guard', async () => {
    render(<App />);
    const first = await act(() =>
      call('set_circuit', { numQubits: 2, initial: [0, 0], steps: [{ ops: [{ gate: 'H', wires: [0] }] }] }),
    );
    expect(first.ok).toBe(true);
    fireEvent.click(screen.getByLabelText('Initial state of q[0]'));
    const r = await act(() => call('set_circuit', { numQubits: 2, initial: [0, 0], steps: [] }));
    expect(r.ok).toBe(false);
  });

  /** Agent places a gate on the empty circuit, then the learner toggles an input bit: learner-owned, non-empty. */
  const learnerOwned = async () => {
    render(<App />);
    expect((await act(() => call('place_gate', { gate: 'H', step: 1, wires: [0] }))).ok).toBe(true);
    fireEvent.click(screen.getByLabelText('Initial state of q[0]'));
  };
  const replaceAll = () => act(() => call('set_circuit', { numQubits: 2, initial: [0, 0], steps: [] }));

  it('a no-op write does not disarm the guard', async () => {
    await learnerOwned();
    const cur = await call('get_circuit', {});
    expect((await act(() => call('set_initial', { initial: cur.initial }))).ok).toBe(true);
    const r = await replaceAll();
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('confirm: true');
  });

  it('a small edit on the learner circuit keeps the learner as owner', async () => {
    await learnerOwned();
    expect((await act(() => call('place_gate', { gate: 'X', step: 2, wires: [1] }))).ok).toBe(true);
    expect((await replaceAll()).ok).toBe(false);
    expect((await act(() => call('set_circuit', { numQubits: 2, initial: [0, 0], steps: [], confirm: true }))).ok).toBe(true);
  });

  it('a write on an empty circuit claims it for the agent', async () => {
    render(<App />);
    expect((await act(() => call('place_gate', { gate: 'H', step: 1, wires: [0] }))).ok).toBe(true);
    expect((await replaceAll()).ok).toBe(true);
  });

  it('StrictMode leaves exactly 12 live registrations', () => {
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    expect(regs.filter((r) => !r.signal.aborted)).toHaveLength(12);
  });
});
