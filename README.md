# Orma

**Robotics for Mac.**<br>
*Map. Simulate. Explore.*

Orma is an experimental Mac app for the Unitree Go2 PRO. Plan a route across a room, move a stop and see how the path changes. Try a blocked passage or a sensor outage in simulation before you consider using hardware.

![A four-stop route through the sample living room, starting and ending at the green base](docs/images/room.png)

The sample living room has four stops and a return trip to base. In the Mac app, choose **Try without a robot** and start the simulation. Use **Simulate event** to see how the virtual robot responds. The sample route covers about 22.9 m.

| [Preview a gesture](docs/images/wave.png) | [Explore a reconstruction](docs/images/kitchen.png) |
| --- | --- |
| ![Go2 gesture catalog with a 3D preview](docs/images/wave.png) | ![Kitchen reconstructed from 21 synthetic views](docs/images/kitchen.png) |
| Rotate the Go2, pause a movement or slow it down. | Switch between the point cloud and a Gaussian splat. |

## Run the sample on a Mac

Use an Apple silicon Mac with macOS 14 or later, Xcode Command Line Tools with Swift, and Node.js 22.12 or later with npm. Run these commands from the repository root.

```sh
npm ci --prefix work
zsh -f work/dimos/panel/build.zsh
./orma open
```

The build produces a locally signed app at `outputs/macos/Orma-3.1/Orma.app`. Keep it in that folder so it can find optional tools. The samples run offline without Python, a robot or a Unitree account.

### Browser preview

After the Mac build, generate the standalone preview and open it locally.

```sh
node work/dimos/panel/build-demo.cjs outputs/macos/Orma-3.1/Explore
open outputs/macos/Orma-3.1/Explore/index.html
```

The preview includes the movement catalog, the sample route and the synthetic kitchen. It has no connection to the Go2 or your saved rooms.

## Explore from the terminal

The command line and the local [MCP server](AGENTS.md) share the same six tools. The following example pauses the simulated trip for a guest who appears five seconds after departure.

```sh
npm ci --prefix work/agents --ignore-scripts
./orma catalog '{"query":"wave"}'
./orma plan_route '{"source":"demo"}'
./orma simulate_route '{"source":"demo","events":[{"type":"guest","at":5,"seconds":4}]}'
```

Check `ok`, `finished` and `outcome` in the simulation result. A simulated return says nothing about a physical robot's position. Use `./orma help simulate_route` to see the available events and options.

## Optional hardware and 3D reconstruction

Read the [user guide](work/dimos/panel/ui/Guide.txt) before connecting. Physical driving and posture changes require manual interaction. Keep the Go2 in sight and its remote within reach. A route preview cannot establish clearance, balance or a physical stop.

The hardware integration and full test suite use a separate Python 3.12 environment. Use the pinned requirements below. Orma uses the dimOS WebRTC connector without the optional perception extra.

```sh
python3.12 -m venv work/dimos/.venv
work/dimos/.venv/bin/python -m pip install -r work/dimos/requirements.txt
```

For local reconstruction of new scans, run `zsh -f work/install-3d.zsh` after installing the Python dependencies. It downloads Brush and PyCOLMAP and verifies the archives. The sample kitchen works without these tools.

### Private data

- Device selection uses `~/Library/Application Support/Orma/robot.json`. Set only `ip` and `serial` as described in the guide. Orma requires one exact serial match. There is no default robot.
- Connecting uses the global Unitree account service. Saving credentials in macOS Keychain is optional. Keep credentials out of configuration files.
- Saved plans and captures stay in the local `Rooms` and `Scans3D` folders under Orma's Application Support directory. Photo capture requires separate consent. Use only synthetic fixtures in issues, screenshots and tests.
- Agent sharing is off by default. Enabling it for a session can expose route coordinates and recent status to a client and its provider. The tools cannot drive the robot.

## Development

The native shell uses Swift, AppKit and WebKit. The [panel](work/dimos/panel/) contains the interface, simulation and Python bridge. The [agent tools](work/agents/) share the simulator with the app.

```sh
npm test --prefix work/agents
zsh -f verify.command
```

The full offline suite needs both npm installs, the Python environment and Google Chrome. It builds a temporary app and runs tests with synthetic input. Leave the Go2 off. With the Codex CLI installed, `node work/agents/test-codex.mjs` also checks local MCP discovery.

## License

Orma's original code is licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for attribution.

Third-party components and assets retain their own licenses. See the notices for [Unitree](work/dimos/panel/ui/Unitree-LICENSE.txt), [Three.js](work/dimos/panel/ui/Three-LICENSE.txt) and the [3D tools](work/dimos/panel/ui/Tools3D-Licenses.txt).

Orma is an independent project. The samples illustrate the software and have no physical validation.
