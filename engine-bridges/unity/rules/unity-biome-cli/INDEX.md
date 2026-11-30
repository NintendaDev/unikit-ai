# Unity Biome CLI

Reference for ordinary use - the rule of this bridge, when one is installed (the `guide` row of its block in `BRIDGES.md`; its domain pages are the ones of the Unity Biome MCP rule), and Context7 `/german-krasnikov/unity-biome-mcp` (the library its block in `BRIDGES.md` names).
**This file is an amendment to it.** Take names and signatures from the live catalog of this bridge, not from the reference and not from here.

## Access

**The authority is the listing this bridge gives now - and it names more than answers.** The listing is the catalog of the MCP server of the same package, and part of that catalog runs only inside that server: such a tool answers, with a success exit, that it is served only there. On this bridge that tool is absent. There is no route for it here: take the next bridge in the order, and do not try it here again.

**The outcome is in the text, never in the exit code.** An error of the editor, a refused argument, a failed test run, a failed scenario, an empty answer and an editor that is not running all exit with success. Only a refusal of the command line itself - a tool it does not know, a missing or malformed argument - exits otherwise.

**Every call addresses the editor of this project.** The port of a call is read from the port file that names the root of this project. A call without a port goes to whichever editor's port file sorts first, another project's included; a call with one reaches whatever editor holds that port, and its answer does not say which project that is - only the record of a test run names the root of its project.

**Project-relative paths are written from the content root down**, with the root folder itself as the first segment and forward slashes throughout - `<root>/Sub/File.ext`.

## Live failure classes

| class | here | what it turns into |
|---|---|---|
| false success | yes | ok on a structurally broken artifact: the editor builds what it was asked and its answer does not check the result |
| eaten parameter | yes | an argument the shell rewrote reaches the editor as another value, and the answer names the rewritten one |
| catalog phantom | yes | a tool the listing names answers that it is not served here |
| opaque aggregate | yes | a batch line or a check summary reads clean while a part inside it failed or found a missing reference |
| stale read | yes | no console read reports that its buffer overflowed |
| destructive default | yes | opening or creating a scene in place of an unsaved one discards the unsaved work, and a create may ignore the path it was given |

A `yes` means the matching check from `dev-principles` is mandatory. This is a prior probability, not a guarantee: a class may have been fixed.

## Shape and cost

A call starts a process, connects to the editor, sends one command and leaves: about one and a half seconds once the command line is installed as a tool, seven to fifteen through a one-off runner. Group compatible steps into one batch call that carries them as text.
Answers are raw: nothing is served from a cache, nothing is cut down to a diff, no hint lines are added.
A compile request answers at once, before the editor has compiled anything. A test run answers at once with the key of its record, and the record is read until it says the run ended. A screenshot answers with nothing; the frame is a file in the screenshots folder of the project.

## Check

| id | area | confirm that |
|---|---|---|
| ui-1 | ui | uGUI · scroll container: the viewport lies within its scroll rect and the content is able to exceed the viewport |
| scene-1 | scene | before a scene is opened or created in place of the current one, every open scene was saved: the call neither asks nor warns, and a create may ignore the path it was given |
| scene-2 | scene | a scene-object path reached the editor as written: in Git Bash a path that starts with one slash is rewritten into a file path before the call, so it is written with two slashes there; inside the text of a script or a batch, and in PowerShell, it keeps one |
| batch-1 | batch | several steps went as one call of the batch tool that carries them as text: the batch form of the command line itself answers its first line and loses the rest |
| batch-2 | batch | a batch that ended with every line ok was still read line by line: a reference check inside it counts a missing reference apart from errors |
| compile-1 | compile | after a compile request the editor state said it is no longer compiling before the error list was read: the request answers at once and proves nothing |
| compile-2 | compile | a clean error list was not taken as proof that the editor compiled this change: no call of this bridge compares the assemblies with the sources, so a claim that needs it is closed on a bridge that can |
| console-1 | console | the lines of this bridge's own calls - a connected and a disconnected line per call, an error line per failed call - were set apart before the console was judged |
| console-2 | console | a read after an operation that could log more than the buffer holds was taken as incomplete: no read reports an overflow, and a read that returns exactly the size of the buffer after a large operation is the sign |
| transport-1 | transport | the port was read from this project's port files before this group of calls and again after a refused connection: of several files that name this project the newest is taken and, when it refuses, the next |
| transport-2 | transport | a test run was read to the end of its record under your own request key, the record named the root of this project, and the verdict came from the outcome, the counts and whether the build matched the sources - never from the exit code |
| visual-1 | visual | the frame landed and was opened: the call answers with nothing, so the newest file in the screenshots folder of the project is the frame, and it has the size asked |

## Irreversible

Unsaved scene edits are gone when a scene is opened or created in place of the current one; the editor's undo journal does not bring them back. Any write that reached the asset database is outside that journal - git is the only rollback. Save, and commit, before the phase that does either.

## Lane

One executor per editor instance. This bridge and the MCP server of the same package are two clients of one editor: calls made one after another did not disturb each other; calls made at the same time were not measured.

## When this file is silent

Two reasons to ask for more:
- an unfamiliar area - what approaches the authors propose (once per area per session);
- a dead end - the schema is there, the capability is not.

Read the rule of this bridge first, when one is installed, then the documentation library its block in `BRIDGES.md` names, as `dev-principles` D8 says. What you take from either describes **intent, not behaviour** and carries the same evidence obligations. A rule or a library nobody installed or configured is not a capability this bridge lacks.
