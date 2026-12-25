# Orma for Mac

Orma provides a local Model Context Protocol (MCP) server for Unitree Go2 PRO route simulation. Read the [MCP setup guide](docs/mcp.md) and [tool input schemas](docs/mcp-tools.json). Use the [documentation index](llms.txt) for direct text links.

For a synthetic test, run these commands from the repository root with Node.js 22.12 or later. No Mac app, Python, device or account is required.

```sh
npm ci --prefix work/agents --ignore-scripts
node work/agents/main.mjs simulate_route '{"source":"demo"}'
```

Expect `ok: true`, `finished: true`, `outcome: "returned"` and `meters: 22.87`. On macOS, use `./orma <operation> '<JSON>'` or start the stdio server with `./orma mcp`. Keep the output of `./orma config` private because it includes an absolute local path.

## Tools

- Start with `status` when reading the app. If `appAvailable` is false, physical state is unknown. The user can choose **Codex and AI agents → Enable for this session** in Orma.
- Use `source:"demo"` for synthetic examples. Always use `source:"current"` for the open plan. If it is unavailable, report that to the user. Never substitute the sample.
- Use `catalog` for command descriptions and `plan_route` for distances and alternatives. Coordinates start at (1, 1) in the upper left. Each cell measures 10 cm. The x axis runs right and the y axis runs down.
- Use `simulate_route` to test events. Check `ok`, `finished` and `outcome` before reporting a result. Only a virtual marker moves. Never infer physical safety, location or a stop from a simulation.
- With the Go2 disconnected, use `preview_route` for a temporary proposal and `control_preview` with its `previewId` to play or close it. Closing restores the previous draft. Only the user chooses **Use in Rooms** and **Save a copy**.

## Development

Edit the sources under `work/dimos/panel` and `work/agents`. The app bundle and the files `ui/panel.js`, `ui/symbols.css` and `ui/Licenses.txt` are generated. Preserve all manual confirmations. Use only synthetic data and keep credentials, real rooms, video and device identifiers out of logs.

Run `npm test --prefix work/agents` for the tool tests. After changing tool definitions, run `node work/agents/export-tools.mjs` to update the JSON catalog. Run `zsh -f verify.command` for the isolated offline suite. Use `zsh -f work/dimos/panel/build.zsh` for a local app build. Leave the robot off during development.
