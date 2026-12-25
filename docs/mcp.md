# Orma MCP server for Unitree Go2 PRO

Use Orma to plan a virtual route, test an obstacle or inspect the Go2 command catalog. The [Model Context Protocol tool catalog](mcp-tools.json) lists the six tools with input schemas and annotations. The server runs locally over stdio. It has no physical control tools.

## Try a route without a robot

Use Node.js 22.12 or later and npm. The sample needs no Python, macOS app, API key or Unitree account.

```sh
git clone https://github.com/LBSamurai/Orma.git
cd Orma
npm ci --prefix work/agents --ignore-scripts
node work/agents/main.mjs simulate_route '{"source":"demo"}'
```

Look for `ok: true`, `finished: true`, `outcome: "returned"` and `meters: 22.87`. The route includes the return to base. Try a simulated sensor outage next.

```sh
node work/agents/main.mjs simulate_route '{"source":"demo","events":[{"type":"fault","at":0,"seconds":1}]}'
```

The simulator should pause with `finished: false` and `outcome: "sensor_fault"`. A successful tool call can represent an interrupted trip.

## Connect a client

### Codex CLI on macOS

From the repository root, register Orma with an absolute path so the client can start it from another directory.

```sh
codex mcp add orma -- "$PWD/orma" mcp
```

Start a new session and try this prompt.

> Use Orma with the demo room. Compare the four-stop route with the order 3, 1, 4, 2. Simulate both and report the total distance, whether each returned to base and the difference in meters.

### Other MCP clients

On macOS, `./orma config` prints a ready-to-copy JSON entry for clients that use `mcpServers`. Keep the generated path private. For a Node.js launch, set the command to `node` and use the absolute path to the script as the first argument. Replace the example path below.

```json
{
  "mcpServers": {
    "orma": {
      "command": "node",
      "args": ["/absolute/path/to/Orma/work/agents/main.mjs", "mcp"]
    }
  }
}
```

Use the client's tool discovery command or MCP `tools/list`. After installation, the local server and synthetic example work offline. An AI client may still transmit results to its provider.

## Choose a tool

| Tool | Purpose | Example input |
| --- | --- | --- |
| `status` | Check whether the app is sharing and read the connection state | `{}` |
| `catalog` | Find command descriptions without executing them | `{"query":"wave"}` |
| `plan_route` | Compare stop orders, distances and the return leg | `{"source":"demo","stopNumbers":[3,1,4,2]}` |
| `simulate_route` | Run an accelerated trip with a temporary obstacle | `{"source":"demo","events":[{"type":"thing","at":1,"seconds":3}]}` |
| `preview_route` | Show a temporary proposal in the Mac app | `{"source":"demo","start":false}` |
| `control_preview` | Play, pause, reset or close that preview | `{"previewId":"REPLACE_WITH_RETURNED_ID","action":"close"}` |

Coordinates start at (1, 1) in the upper left. Each cell represents 10 cm. The x axis runs right and the y axis runs down. Choose at most one of `stops`, `stopNumbers` or `autoStops`. Event times and durations are in virtual seconds.

## Use the open plan on a Mac

1. Start with `status`. If `appAvailable` is false, the robot's physical state is unknown.
2. To share the open plan, the user opens [Orma](../README.md#run-the-sample-on-a-mac) and chooses **Codex and AI agents → Enable for this session**. Sharing can expose current route coordinates and recent readings to local clients.
3. Use `{"source":"current"}` for the open plan. If it is unavailable, report the error. Never substitute the demo for a requested plan.
4. Previews require a disconnected Go2. Pass the returned `previewId` to `control_preview`. Closing restores the previous draft. Only the user can choose **Use in Rooms** or **Save a copy**.

A simulation cannot establish a real robot's position, safe clearance or physical stop. For details, read the [user guide](../work/dimos/panel/ui/Guide.txt) and [agent instructions](../AGENTS.md).
