## Gate calibration

| gate | reachable | what proves it |
|---|---|---|
| compilation | partly | errors with file, line, column and code, read after the editor state says it is no longer compiling - the compile request itself answers at once. No call checks the compiled assemblies against the sources: a claim that needs that check is closed on a bridge that has it |
| console | partly | a read taken after the change and compared with the time before it; there is no marker. The connected and disconnected lines of this bridge's own calls, and the error line of each failed call, are not the project's. No read reports an overflow of the buffer |
| structure | yes | reading the state back; the answers are raw, with no cache and no diff |
| references | yes | the built-in integrity check: a broken reference is reported as missing, counted apart from errors; a root with no reference fields answers zero of both and proves nothing |
| tests | yes | a run started with your own request key and read to the end of its record. **Require: number of tests > 0** and no open scene with unsaved changes; what happens to such a scene is the user's answer, it is never saved or discarded unasked. The verdict is the outcome, the counts and whether the build matched the sources - a failed run exits with success too |
| behaviour | yes | a scenario run, in Edit Mode when the scenario asks for it and in Play Mode once the editor state says it is playing and its world is ready; a pass and a fail both exit with success, so the verdict is the count line and the failing step |
| visual | partly | a frame at the size asked, found as the newest file in the screenshots folder of the project because the call answers with nothing; there is no baseline and no comparison on this bridge |

`GATE LIFTED` is not pre-declared here. Unreachability is established by a run:
you tried, the affordance is absent, you produced the evidence of its absence —
only then is the gate lifted, and with a reason.
