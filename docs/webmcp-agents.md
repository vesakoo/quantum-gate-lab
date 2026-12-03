# Using an AI agent with Quantum Gate Lab (WebMCP)

The app registers 12 WebMCP tools in the page (`document.modelContext`). An agent that can call them
builds, inspects and verifies circuits in the editor while you watch, and explains them in its chat.
This page shows three ways to connect an agent: Google's Chrome extensions, Claude Desktop and
Claude Code.

## 1. Prerequisites

- **Chrome with WebMCP.** WebMCP is experimental.
  - Beta site: https://vesakoo.github.io/quantum-gate-lab/beta/ carries an origin-trial token (valid until 2027-03-30), so Chrome 149 or newer should enable WebMCP there without a flag.
  - Anywhere else, e.g. `npm run dev` on http://localhost:5173/: enable `chrome://flags/#enable-webmcp-testing` and relaunch Chrome.
  - The flag also helps if the beta shows no tools.
- **Check the tools without any AI.** Open the app, then DevTools → **Application** → **WebMCP**. All 12 tools should be listed under Available tools:
  - `describe_simulator`, `get_circuit`
  - `get_state`, `get_unitary`
  - `check_unitary`, `check_state`
  - `set_circuit`, `place_gate`, `place_control`, `remove`, `set_params`, `set_initial`

  Click a tool and **Run tool** to call it by hand. **Invoked tools** logs every call an agent makes, with input and output.

## 2. Google's Chrome extensions

The extensions run inside your own Chrome, so set the flag (or use the beta) in that Chrome. Both
extensions are separate from Gemini in Chrome, which does not use page tools.

- **[Model Context Tool Inspector](https://chromewebstore.google.com/detail/model-context-tool-inspec/gbpdfapgefenggkahomfgkhfehlcenpd)** (simplest)
  1. Install it from the Chrome Web Store.
  2. Open the app and then the extension.
  3. Enter a Gemini API key in the extension.
  4. Type a prompt. The extension lists the page's tools and lets Gemini call them.
  - Gemini's test service is often busy; "try again later" is a server-side limit, not an app error.
- **[Example Agentic Chrome Extension](https://github.com/GoogleChromeLabs/webmcp-extension/)**
  - Uses a small local Node server with an API key in its `.env`, or Chrome's built-in Prompt API (`chrome://flags/#prompt-api-tool-use`, no key; the on-device model is weaker at multi-step circuits).
  - Setup is in its README.

## 3. Claude Desktop

Claude Desktop drives a separate Chrome through the
[Chrome DevTools MCP server](https://github.com/ChromeDevTools/chrome-devtools-mcp). The server's
`--categoryExperimentalWebmcp` option adds the tools `list_webmcp_tools` and `execute_webmcp_tool`.

1. Quit Claude Desktop (⌘Q). Edit `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) and add, at the top level:

   ```json
   "mcpServers": {
     "chrome-devtools": {
       "command": "/opt/homebrew/bin/npx",
       "args": ["chrome-devtools-mcp@latest", "--categoryExperimentalWebmcp"]
     }
   }
   ```

   Use the full path of `npx` (`which npx`): Claude Desktop does not see Homebrew's `PATH`. Keep the existing keys and back up the file first.
2. Start Claude Desktop. **Settings → Developer** should list `chrome-devtools`.
3. Give it a prompt that names the page, e.g. the ones in section 5. The first call takes a moment while `npx` downloads the server and Chrome starts.

## 4. Claude Code

1. In the project folder, run:

   ```
   claude mcp add chrome-devtools -- npx chrome-devtools-mcp@latest --categoryExperimentalWebmcp
   ```

2. Restart Claude Code (`claude --continue` keeps the conversation).
3. For the local app, start `npm run dev` first and point the prompt at http://localhost:5173/; or use the beta URL.

## Chrome profile (Desktop and Code together)

The DevTools MCP server's Chrome uses its own profile (`~/.cache/chrome-devtools-mcp/chrome-profile`).
It is not your normal Chrome, so a flag set in your own Chrome does not apply there. Open
`chrome://flags/#enable-webmcp-testing` in the window the server opens, enable it and relaunch.

Only one Chrome can use that profile at a time. If one client fails with "a Chrome instance is
already using the DevTools profile", close the other client's DevTools Chrome window, or quit its
process:

```
pkill -f "chrome-devtools-mcp/chrome-profile"
```

## 5. Example prompts

```
Use the quantum simulator tools on this page. First call describe_simulator. Then build a 2-qubit Bell state (|00⟩+|11⟩)/√2 starting from |00⟩, verify it with check_state, and explain step by step what each gate does, using the step numbers shown in the editor.
```

```
Open https://vesakoo.github.io/quantum-gate-lab/beta/, list its WebMCP tools, then build a circuit that measures the imaginary part of ⟨ψ|U|ψ⟩ for U = S and |ψ⟩ = |1⟩ (q[0] = ancilla, q[1] = ψ). Verify it with check_state and get_state before explaining why it works.
```

Expected for the second prompt:
- q[1] starts in 1.
- q[0] gets H, S†, then H, with S on q[1] controlled by q[0] in between, and a final measure on q[0].
- `check_state` returns `equal: true` with `compared: { from: 1, to: 4 }`.
- P(q[0] = 0) = 1, so Im⟨1|S|1⟩ = P(0) − P(1) = 1.

## How the tools behave

- **Numbering:** steps are 1-based like the UI labels; qubits are 0-based, and q[0] is the most significant bit.
- **Verification:** `check_unitary` and `check_state` compare up to a global phase.
  - Tolerance: default 1e-6, at most 1e-3.
  - They compare only the steps before the first measure or reset. A gate after it is refused, and any reset is refused.
- **Protecting your circuit:** if you edited the circuit last and it is not empty, `set_circuit` is refused until the agent asks you and retries with `confirm: true`. The agent's small edits (`place_gate` and the like) do not lift this.
- **Explanations:** these come from the agent; the tools only edit, inspect and verify.
