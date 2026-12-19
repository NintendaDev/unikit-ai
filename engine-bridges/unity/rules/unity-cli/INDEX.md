# Unity CLI

Reference for ordinary use - the rule of this bridge, when one is installed (the `guide` row of its block in `BRIDGES.md`), and Context7 `/websites/unity_en-us_unity-cli_unity-cli-reference` (the library its block in `BRIDGES.md` names).
**This file is an amendment to it.** Take names and signatures from the live catalog, not from the reference and not from here.

## Access

**The authority is the listing the bridge gives now.** The catalog follows the editor version and the packages installed in the project: a command the reference describes can be absent, and a command the catalog lists can need a package the project does not have. Confirm a name in the live listing before you plan around it.

**The compact listing reports zero parameters for every command.** That number does not mean "no parameters". Read the parameters from the schema of the command or from the listing of its group.

## Live failure classes

| class | here | what it turns into |
|---|---|---|
| false success | yes | the answer says done while the editor refused the call or the write missed its target |
| eaten parameter | yes | a name or a path the call accepted may take no effect, or land somewhere other than asked |
| stale read | yes | a read after a failed compile or after a flood of messages describes the past |
| destructive default | no | opening or creating a scene over an unsaved one, or a test run with unsaved scenes, would lose the unsaved work; the call refuses and changes nothing unless it is told to save or discard |
| transport ambiguity | yes | a refusal that reads like a lost connection can be a failure of the call itself, and a lost connection can hide a change that did happen |

A `yes` means the matching check from `dev-principles` is mandatory. This is a prior probability, not a guarantee: a class may have been fixed.
A `no` means a targeted run on this version did not reproduce the class; its detector still applies.

## Shape and cost

Reading a whole scene has no bound: about 130 bytes, 30 to 35 tokens, per object, so six hundred objects cost about twenty thousand tokens and the cost grows with every object added. Read narrowly - find objects by name, tag or type, take the counts of the open-scene list, or read one subtree of the hierarchy - and keep whole-scene reads for small scenes.
Creating a script file through the bridge starts an import and a domain reload by itself, although the reference says it does not and although the editor does not refresh automatically. A file written around the bridge stays invisible to the editor until a compile or a refresh of the project is requested.
A command whose schema says it may reload the domain - a test run, a compile, a play mode change, a package change - is followed by the wait for readiness before the next call.

## Check

| id | area | confirm that |
|---|---|---|
| scene-1 | scene | before a whole-scene read the nesting depth is below sixty-three: an answer that only calls the response format invalid is the depth, not the connection, and a chain several hundred deep hangs the command lane |
| scene-2 | scene | before a scene is opened or created in place of an unsaved one, the open scenes were read for unsaved changes: the call refuses and changes nothing, the dry run of a creation answers success over them without a word, and saving or discarding them is the user's answer |
| scene-3 | scene | a path used as a target names one object across all open scenes: with the same path in two scenes the object of the inactive one may be taken without a word - address by instance id, or by global id when the scene is a saved asset |
| scene-4 | scene | before a test run no open scene had unsaved changes, and what happened to any that had was the user's answer: a run with unsaved scenes is refused and no test runs; the save a run can make before it starts writes those changes over the scene file, so it comes only with that answer |
| scene-5 | scene | a read of the open scenes that was queued behind a test run, or made right after the run answered, was taken again: either read can describe the temporary scene the test runner opens, and the next read waits until the scenes are back |
| compile-1 | compile | after entering play mode the editor's play state says it is playing: a text of success with a stopped state means the entry was refused, and the reason is in the console |
| compile-2 | compile | a compile failure is read from the failed flag and the error list of the compile answer; reads after a failed compile describe the last good build |
| console-1 | console | a clean read of errors after a noisy run was checked against the dropped flag and the editor's own error counters: the buffer holds two thousand entries and a flood pushes an error out |
| console-2 | console | an error that appeared in the console during a test run and names no file of the change was checked against the packages that observe test runs: such a package can log errors of its own on every run, and they are not evidence against the change |
| ui-1 | ui | uGUI · an element created under a child of a screen-space overlay canvas sits where intended: its rectangle was read back after creation |
| settings-1 | settings | a settings write by name took effect: a misspelled key answers success with nothing applied, so the value was read back |
| anim-1 | anim | a curve written by property name exists on the target: an unknown property name is accepted and leaves a dead curve, a dry run included |
| asset-1 | asset | markup or style text written to a file is valid: a broken file is accepted as a success, and its parse error shows only in the console |
| visual-1 | visual | a screenshot written to a save path landed inside the assets folder and was imported there - the documented project-relative path is not the project root |
| transport-1 | transport | after a package change that waited for its result, a broken connection is not evidence of failure: the package may be in, so its state was read; after an upgrade with the editor open, the package the editor runs was read from the catalog, because the editor answers ready on the old one until it refreshes the project |
| transport-2 | transport | after a test call ended in a timeout, the run was not started again: it goes on in the editor to its end and holds the lane until then; a run waited for in the background is followed by the identifier the timeout named, while a synchronous run that timed out keeps no result - start runs in the background |
| transport-3 | transport | the answer of a test run was read whole, test by test: a short form of the answer keeps the count of failures and drops their text, a failed run waited for by the call answers an unknown error with no test in it - its failed tests are read from the status of the run -, and a run with a part started in the background (play mode) has not ended until that part reported through the status of the run |
| transport-4 | transport | a call that answered a lost connection while the editor changed play mode or reloaded its code was not repeated before the state was read: the editor may have run it |

## Irreversible

Unsaved scene edits are gone for good when they are discarded by a call told to open or create a scene, or to close the editor, in their place, and when the editor has to be restarted after a hung call; a save writes every unsaved change of a scene, the caller's or not, over its file. The editor's undo journal brings none of them back. Save, and commit, before the phase that does any of them.

## Lane

One executor per editor instance. Calls of parallel clients are queued; a long synchronous call holds the lane for everyone, and a queued call waits as long as its own timeout allows and then runs. A queue is not isolation: a compile one client asks for while a test run of another waits in the queue ends that run with an error, the events of a test run reach every listener in the editor, so the runs of two clients mix, and one client's clean-up can delete another's files. While a large run starts, the main thread of the editor is busy for minutes and other calls run out of time; a call that ran out of time then was not run later in the measurement, so read the state before you send it again.

## When this file is silent

Two reasons to ask for more:
- an unfamiliar area - what approaches the authors propose (once per area per session);
- a dead end - the schema is there, the capability is not.

Read the rule of this bridge first, when one is installed, then the documentation library its block in `BRIDGES.md` names, as `dev-principles` D8 says. What you take from either describes **intent, not behaviour** and carries the same evidence obligations. A rule or a library nobody installed or configured is not a capability this bridge lacks.
