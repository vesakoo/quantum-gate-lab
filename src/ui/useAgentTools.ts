import { useEffect, useRef } from 'react';
import { registerAgentTools } from '../agent/webmcp';
import type { AgentContext, Writer } from '../agent/types';
import type { Circuit } from '../model/circuit';

/**
 * Exposes the circuit to the WebMCP agent tools. `circuitRef` is updated synchronously by agent
 * writes so consecutive tool calls see each other before React re-renders; any committed circuit
 * the agent did not produce is a learner edit and re-arms the replace-confirmation guard.
 */
export function useAgentTools(circuit: Circuit, replace: (c: Circuit) => void): void {
  const circuitRef = useRef(circuit);
  const writerRef = useRef<Writer>('learner');
  const agentCircuits = useRef(new WeakSet<Circuit>());
  const replaceRef = useRef(replace);
  replaceRef.current = replace;

  const ctx = useRef<AgentContext | null>(null);
  if (ctx.current === null) {
    ctx.current = {
      get: () => circuitRef.current,
      set: (c) => {
        circuitRef.current = c;
        agentCircuits.current.add(c);
        writerRef.current = 'agent';
        replaceRef.current(c);
      },
      lastWriter: () => writerRef.current,
    };
  }

  useEffect(() => {
    if (!agentCircuits.current.has(circuit)) {
      circuitRef.current = circuit;
      writerRef.current = 'learner';
    }
  }, [circuit]);

  useEffect(() => registerAgentTools(ctx.current!), []);
}
