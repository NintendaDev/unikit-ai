# Re-measuring an engine bridge

An engine bridge is described in three places: its card (`engine-bridges/<engine>/<key>.json`), its rules tree (`engine-bridges/<engine>/rules/<key>/`) and, for most bridges, a stack rule of the same name in the rules repository ([unikit-ai-rules](https://github.com/NintendaDev/unikit-ai-rules), `code/<engine>/stack/<key>.md` and its references). All three describe behaviour that was measured on a live editor at given versions of the bridge's tools. When a tool ships a new version, that behaviour has to be measured again. This page is the procedure. It is written for the maintainers of UniKit AI; nothing on it is installed into a project.

## When to re-measure

- A new version of a tool a card depends on is out: a command line, an editor package, an MCP server or an editor plugin - anything the card names in `requires`, `detect`, a version probe or its `Measured on` note.
- A user reports that a form in `BRIDGES.md` no longer answers as its notes say.

## Ground rules

1. **One executor per editor, for the whole re-measure.** Before you start, list the other agent sessions on the machine and the running processes of the tool, and stop if another session drives the same editor. Two sessions that drove one editor at once mixed their test runs, ended each other's runs with a compile and deleted each other's probe files.
2. **Measure in a sandbox project.** Use a project that exists only for measurements, with the tools at the versions under test. In a project with real work in it, make read-only calls only.
3. **Back up what you change, and use a probe folder of your own.** A sandbox that is not under version control has no other undo. Put every probe file into one folder named for your session (in a Unity project, `Assets/_UniKitProbe_<date>-<time>`) and remove it through the bridge at the end.
4. **Compare exit codes and error codes, not message text.** A tool can print its own messages in the language of the system (the Unity CLI 1.4.0 does), so a note, a rule or a guard that quotes such a message breaks on another machine. Messages that come from the editor stay in English; quote them only where nothing else tells the cases apart.
5. **Record every measurement.** Give each one an id (M1, M2, …) and write down the versions, the date, the command, the exit code, the time it took and the first lines of the answer. A fact taken from a changelog or a help page is written down as such - "from the changelog, not measured" - until a measurement replaces it.
6. **Floors follow the card.** Keep `requires` at the oldest measured version on which the card works, and record a newer measured version as "also tested on <version>, <date>". Raise a floor only when the card needs something the older version lacks, and then write the decision down together with its alternatives: every user below the new floor has to update.

## The procedure

1. **Sources.** Read the changelog of every version since the last measurement: the tool's own and that of its editor package.
2. **Snapshot before.** On the old versions, take the command tree of the tool and the command catalog of the editor.
3. **Update - in the sandbox only.** Update the tool, upgrade the package of the sandbox, let the open editor refresh the project and wait until it is ready. Keep a way back.
4. **Snapshot after, and diff.** The diff lists every new and removed command, option, parameter, catalog field and exit code.
5. **Forms.** Run every form of the card on the new versions. Copy the forms from a `BRIDGES.md` that the current branch rendered, not from memory. When the card has two parts - a command line and a package - also run the new command line against the old package.
6. **Behaviour.** For every note of the card, every row of the rules tree and every changelog entry that changes behaviour, run a probe that confirms or refutes it: a success, a failure, a timeout, unsaved editor state, a domain reload.
7. **What is new - mandatory.** For every new command, option, parameter and catalog field, write one row: what it does, how useful it is for the UniKit pipeline (high, medium, low or none, and why), whether it was probed, and where the result goes - the card, the rules tree of the bridge, or the stack rule and its references in the rules repository (new commands and recipes). Probe every row rated high before you write it into a rule.
8. **Decide.** The floors (ground rule 6), the forms that change, the notes and tree rows that change, the open questions.
9. **Edit this repository.** The card, the rules tree, the guards that pin them (`scripts/test-bridges.mjs`, and the floors and forms that `scripts/test-install.sh` and `scripts/test-update.sh` assert) and the user documentation (`docs/configuration.md`); then `npm run build && npm run lint && npm test`.
10. **Edit the rules repository.** The stack rule and its references, with the `version` of the rule raised; check the command names against the snapshot by script; rebuild the manifest with `node scripts/build-manifest.js`.
11. **Clean up.** Stop a Play Mode you started, remove the probe folder through the bridge, discard the scene edits of the probes, and compare the files you backed up.

## Unity CLI (`unity-cli`)

The card has two parts: the Unity CLI and the `com.unity.pipeline` package in the project (`requires.cli`, `requires.package`). The planner's grant, `command --detail compact`, reads only as long as every command that takes a `detail` parameter only reads, so that list is part of every re-measure.

- **Changelogs.** The CLI prints its own: `unity changelog --target <version> --format json`. The package's is `https://docs.unity3d.com/Packages/com.unity.pipeline@<major.minor>/changelog/CHANGELOG.html`, and `unity pipeline list-versions --format json` lists the package versions.
- **Update and the way back.** `unity self-update --target <version> --yes` updates the CLI and keeps the previous binary for `unity self-update --rollback`. In the sandbox only, `unity pipeline upgrade --project-path "<sandbox>" --no-skill` upgrades the package. An open editor with Auto Refresh switched off loads the new package only after Assets > Refresh, and until then the status form and the ready form answer `ready` on the old package: only the catalog shows which package runs.

### Snapshot and diff

`scripts/bridge-remeasure/unity-cli.mjs` does the mechanical part. It runs the Unity CLI without a shell and reads only its answers; it changes nothing in the project.

```bash
node scripts/bridge-remeasure/unity-cli.mjs snapshot \
  --out <before> --project-path "<sandbox>"
node scripts/bridge-remeasure/unity-cli.mjs diff \
  --before <before> --after <after> --report diff.md
node scripts/bridge-remeasure/unity-cli.mjs names \
  --snapshot <after> <rules-repo>/code/unity/stack
```

- `snapshot` writes `cli-version.txt` (`unity --version`), `cli-tree.json` (`unity commands --format json`, with `--compact` when the CLI takes it) and, with `--project-path`, `catalog.json` (the full catalog of the open editor). Exit code 2: a call of the CLI failed, and the message names it and its exit code.
- `diff` prints a Markdown report: the new and removed commands of the CLI and their changed options, the changed exit codes, the new and removed commands of the catalog, their changed parameters and boolean fields (`readOnly`, `destructive`, `mainThreadRequired`, `idempotent`, `mayReloadDomain` and any field that appears), the commands that take a `detail` parameter, and an empty "what is new" table with one row per new item, for step 7. Exit code 3: a command that takes a `detail` parameter does not only read - the planner's grant would widen.
- `names` checks every `unity command <group> <name>` and every `unity <command>` written in the Markdown files and folders it is given against the snapshot: a command that does not exist, a parameter the command does not have, an option the command does not take. It knows the aliases of the commands (`unity licenses` is `unity license`), takes `--help` and `-h` everywhere and reads global options written before the command. Exit code 4: findings, one per line as `<file>:<line>: <finding> — <invocation>`. A page can show a refused call on purpose, and a hidden command (one the CLI runs but its tree does not list) is reported too: check such a command with its `--help`, then list these invocations, one per line, in a file outside the rules repository and pass it with `--allow <file>`.

`--verbose` prints what the script runs and writes. Exit code 0 means no finding, 1 a usage error.

### Probes

The probes of the measurement of CLI 1.4.0 with package 1.2.0, to repeat on every new version:

| What | How | What it showed |
|---|---|---|
| Ready | the ready form after a refresh of the project | exit 0 once the domain reload ended |
| Compile | a file written around the bridge, then the compile form; a file with an error | `completed`; exit 6 with the errors as fields |
| Tests | a passing, a failing and a 40-second test in a probe assembly, run with `--wait` | exit 0 with every test; exit 6 `COMMAND_FAILED` with no test in it, read by `test status --detail failures`; exit 14 `WAIT_TIMEOUT` with an operation id |
| Unsaved scene | an object created, then `scene open`, `scene create`, a test run | `scene open` exit 6, nothing changed; the test run exit 2, no test ran; `scene create --dry-run` exit 0 |
| Play Mode entry | `editor.playmode start`, then calls during the domain reload | a call answered `EDITOR_CONNECTION_LOST` although it ran |
| New CLI, old package | `unity command --wait …` with package 1.0.1 | a warning and an answer at once |
| Large suite | 16,000 empty EditMode tests through `test run`, and through `TestRunnerApi` with an empty filter | 566 s against 85–96 s from the call to the end |
| Parameter spelling | a parameter written with an underscore | exit 2, the hint names `--include-components` |
| Refresh of the project | a file written around the bridge, then `asset refresh` | exit 0; the file is found only after `asset refresh` and the ready form |
| Depth of the hierarchy | `scene get_hierarchy --root` with `--depth 0` and `--depth 1` | 3 / 1 / 2 nodes for no depth / depth 0 / depth 1 |
| A run by its id | `test status --id <id>` while a run under `--wait` goes on | exit 0, status `running` with the same id; `unity wait operation` then exit 0, `completed` |

### Facts of the sandbox that cost time

- The probe test assembly needs `com.unity.test-framework` in the project; package 1.2.0 no longer brings it.
- Never compile while a test run is queued or running: the queued run ends with an error.
- A large suite starts slowly and holds the main thread of the editor for minutes: send no other call meanwhile.
- A test run started with `--wait` outlives the shell that started it: follow it with `unity wait operation --status-command "test status" --id <id>`.
- The events of the Test Framework reach every listener in the editor: a plugin that observes test runs can log errors into the console on every run, and the runs of a second client mix with yours.
- An assembly definition deleted while the editor still has its assembly loaded can stay known to the compilation: a new one of the same name fails to compile until a compile succeeds. Give the probe assembly a name of its own on every re-measure.

## Other bridges

The procedure above applies to every bridge. A section like the one for the Unity CLI is written at a bridge's next re-measure; until then, this is what each card records.

### Unity Biome CLI (`unity-biome-cli`)

- Card: `engine-bridges/unity/unity-biome-cli.json`, kind `cli`, binary `ubiome`.
- Version: the version form `ubiome version`; floors: `ubiome` 3.0.3, Unity 6000.0.
- Rules tree: `engine-bridges/unity/rules/unity-biome-cli/`; Context7 `/german-krasnikov/unity-biome-mcp`.
- Last measurement (the card's note): Unity Biome 3.0.3 with Unity 6000.3 on Windows, in Git Bash and PowerShell, on 2026-11-29.

### Unity Biome MCP (`unity-biome-mcp`)

- Card: `engine-bridges/unity/unity-biome-mcp.json`, kind `mcp`, code `unity-biome-mcp`.
- Version: the `@v<version>` pin in the MCP settings files of the project (the card's `versionProbe`); no floor in the card.
- Rules tree: `engine-bridges/unity/rules/unity-biome-mcp/`; Context7 `/german-krasnikov/unity-biome-mcp`.
- Last measurement: the card records none; see the git history of its rules tree.

### Coplay Unity MCP (`coplay-unity-mcp`)

- Card: `engine-bridges/unity/coplay-unity-mcp.json`, kind `mcp`, code `UnityMCP`.
- Version: no version probe and no floor in the card.
- Rules tree: `engine-bridges/unity/rules/coplay-unity-mcp/`; Context7 `/coplaydev/unity-mcp`.
- Last measurement: the card records none; see the git history of its rules tree.

### Fennara Godot AI (`fennara-godot-mcp`)

- Card: `engine-bridges/godot/fennara-godot-mcp.json`, kind `mcp`, code `fennara`, a binary per platform (`configByPlatform`).
- Version: no version probe and no floor in the card.
- Rules tree: `engine-bridges/godot/rules/fennara-godot-mcp/`; Context7 `/fennaraofficial/fennara-godot-ai`.
- Last measurement: the card records none; see the git history of its rules tree.

### GDAI Godot MCP (`gdai-godot-mcp`)

- Card: `engine-bridges/godot/gdai-godot-mcp.json`, kind `mcp`, code `godot-mcp`.
- Version: no version probe and no floor in the card.
- Rules tree: `engine-bridges/godot/rules/gdai-godot-mcp/`; Context7 `/3ddelano/gdai-mcp-plugin-godot`.
- Last measurement: the card records none; see the git history of its rules tree.

### Coding-Solo Godot MCP (`coding-solo-godot-mcp`)

- Card: `engine-bridges/godot/coding-solo-godot-mcp.json`, kind `mcp`, code `godot`.
- Version: no version probe and no floor in the card.
- Rules tree: `engine-bridges/godot/rules/coding-solo-godot-mcp/`; Context7 `/coding-solo/godot-mcp`.
- Last measurement: the card records none; see the git history of its rules tree.

### ChiR24 Unreal MCP (`chir24-unreal-mcp`)

- Card: `engine-bridges/unreal-engine-5/chir24-unreal-mcp.json`, kind `mcp`, code `unreal-engine`.
- Version: no version probe and no floor in the card.
- Rules tree: `engine-bridges/unreal-engine-5/rules/chir24-unreal-mcp/`; Context7 `/chir24/unreal_mcp`.
- Last measurement: the card records none; see the git history of its rules tree.

## See Also

- [Configuration](../configuration.md#unity-cli-order-1-kind-cli) - the Unity CLI bridge as users see it
- [Engine bridge rules trees](../configuration.md#engine-bridge-rules-trees) - what a rules tree may say
