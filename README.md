# m4rk

**A small, self-hosted whiteboard for planning integrations together.**

![h0neyb0t drawing an integration flow on the m4rk collaborative whiteboard](assets/h0neyb0t-m4rk.png)

## Why I built m4rk

I built m4rk because I needed a way to plan integrations with the people on both sides of a connection. I wanted us to draw the flow together, change it as we talked, and leave the call knowing what we still had to figure out.

Take a partner API that returns a receipt. Did the order go through, or did the partner just accept the request? That one question can change the whole diagram. I wanted both teams to be able to draw the callback, agree on who handles a timeout, and record that decision while everyone was still in the room.

My goal was to keep it **fast, small, and functional**. You can start with a blank board and draw by hand. When it helps, connect your own AI to sketch a first pass, review a design, or draft an implementation plan.

**Chris Russell** · Supported by the h1ve.

## Get started

[Download the starter ZIP](https://github.com/cr00ster/m4rk/releases/latest/download/m4rk-starter.zip) and extract the whole folder somewhere writable. The GitHub source archive is for development and requires a build.

| System | Open | Requirements |
| --- | --- | --- |
| macOS | `Start m4rk.command` | Intel or Apple silicon |
| Windows | `Start m4rk.cmd` | PowerShell on x64 or ARM64 |
| Linux | `Start m4rk.sh` | x64 or ARM64 with curl, tar, xz and sha256sum |

The launchers are unsigned. Use a trusted download and follow your computer's software policy. Windows has a launcher but has not been tested. A compatible Node.js installation (22.13+ or a later major version) lets you start offline. Otherwise the first launch downloads a checksum-verified Node.js runtime from nodejs.org into the local folder.

Leave the launcher window open. If the browser does not open automatically, visit [your local board](http://127.0.0.1:8471). Choose **Save & draw** for a blank canvas. Wait for the saved indicator before stopping the launcher with Ctrl+C. Reopen the same copy and use **Boards** to resume.

## Try a partner integration

1. Choose **Workspace → Library**. Insert **Partner request & receipt**. Use the partner questionnaire to collect the missing facts.
2. Put each service in its owner's lane. Draw the request, immediate response and final confirmation. Mark the unknowns.
3. Use **Symbols** to add infrastructure, **Laser** to point something out, and the board to capture decisions. Export a PNG or SVG for discussion.
4. With AI configured, open **Meeting & architecture tools → Integration plan**. Ask for the service owners, contracts, failure paths, gaps and estimated effort. Review assumptions before exporting the draft as Markdown or JSON.

Try this prompt with your own board.

> Our app submits an order. The partner acknowledges it immediately and sends the final result later. Show how we match the callback to the request, what happens if it arrives twice, and who investigates a missing callback. Flag assumptions and list the questions we need to answer before estimating the work.

## Collaboration and privacy

The starter listens on this computer only. A board link works between tabs on that computer. To draw live across computers, configure the same trusted WebSocket relay on both installations, restart them and use **Invite** to share and join a room. Keep the full invite private. [Relay source](core/relay) is included for self-hosting. The launcher does not deploy a relay.

AI starts off. **AI settings** supports local discovery, OpenAI, OpenRouter and custom OpenAI-compatible endpoints. Test the connection with a sample diagram before saving. Prompts and relevant board content or captured page text go to the displayed provider. **Include workspace context** adds the saved profile and preferences for one request. Review AI suggestions with your team. Website screenshots require a separate Playwright installation.

| Folder | What stays in your copy |
| --- | --- |
| `boards/` | Editable boards, Markdown digests and previews |
| `custom/` | Branding, profiles, prompts, planning rules, templates, symbols, questionnaires and network configuration |
| `local/` | Optional Node runtime and AI settings, including any API key in plaintext |

Keep these folders private and back them up before upgrading. Share the original clean ZIP or a reviewed board. See [START HERE](START%20HERE.txt) for updates, ports and editable examples.

## Credits

Created by Chris Russell. Supported by the h1ve.

m4rk is a fork of [Excalidraw](https://github.com/excalidraw/excalidraw). Thank you to the Excalidraw team and contributors for the open-source editor. The original [MIT license](core/LICENSE) and [project notices](core/NOTICE) are included alongside [font licenses](core/licenses/FONT-NOTICES.txt) and [third-party software notices](core/licenses/THIRD-PARTY-NOTICES.txt). Find the same credits in the main menu under **About m4rk**.

## Build

Use Node 24 and pnpm 11.28.12. From `core/` run

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build:convert
pnpm test:bridge
pnpm test:typecheck
pnpm build
pnpm start
```

The launchers at the repository root also work after a build. The starter bridge is bound to loopback. The web app uses port 8471 by default. Use the launcher or `pnpm start` for full functionality. The separate Vite development origin cannot administer the local bridge.

## Customize

- Read START HERE.txt for the first-run wizard, editable files and safe updates. The launcher seeds custom/ from core/starter/defaults on first use. Put defaults intended for everyone in that seed only after review.
- Change the UI in core/apps/m4rk/src. Rebuild with `pnpm build` after editing. Change the server in core/bridge. Restart to see changes. Run `pnpm build:convert` after changing the underlying editor conversion logic.
- The shared renderer, route selection, symbol strokes and timeline calculation live in core/shared. For new symbol types edit symbols.mjs and the AI mapping in bridge/symbols.mjs. For planning behavior see bridge/plan.mjs and shared/estimate.mjs. Treat model output as a draft.
- The optional CLI is core/bin/m4rk. The starter launcher is the supported startup path. Set M4RK_URL and M4RK_APP_URL in the CLI environment if your port changes.
- core/relay contains optional Worker source. Replace the example hostname with your own, review room access, provision your service separately, then set the relay origin in custom/network.json. A direct board link on loopback is local to one computer.
- Keep custom/, local/, boards/ and private exports outside commits. To upgrade a fork, review changes against your own Git history. Runtime updates do not merge local source edits automatically.

## Share a customized build

Review core/starter/defaults, public assets and source changes for private details. Build from a clean tree. The release script packages files listed in core/scripts/runtime-files.txt and the complete production dist. Update the list when adding runtime files. It skips the working boards, custom and local folders. From core/ with Python 3 installed, choose a fresh output directory and run

```sh
pnpm build
python3 scripts/share-starter.py ../../release
```

Review the resulting m4rk-starter.zip before sharing. To smoke-test a fresh extraction on macOS or Linux, use `node scripts/starter-e2e.mjs /path/to/m4rk-starter` from core/ with Playwright Chromium installed and port 8471 free. This creates sample data in the extraction. Distribute only the unopened ZIP.
