## Gate calibration

| gate | reachable | what proves it |
|---|---|---|
| compilation | yes | errors with file, line, column and code from the compile call; judge by the failed flag and the error list |
| console | yes | a cursor taken before the change and the delta after; the buffer holds two thousand entries, so compare with the dropped flag and the editor's own counters; an error that a package observing test runs logs during a run is not the change's |
| structure | partly | narrow reads of objects, components and the open-scene list, or one subtree of the hierarchy; the whole-scene read has no bound and fails above a nesting depth of sixty-two |
| references | partly | no call finds a lost reference - it reads as an empty field; closed by a scan written for the purpose and run through the code route |
| tests | yes | a run with a readable result. **Require: number of tests > 0** and no open scene with unsaved changes - a run with one is refused and no test runs; what happens to such a scene is the user's answer, it is never saved or discarded unasked. A filter that matches nothing is refused, so it proves nothing about the count. A failed test is still a successful call: read the failed count and the status of each test, and when a failed run waited for by the call answers with no test in it, read them from the status of the run. A run is over only when every part of it has reported: an answer that says a part was started in the background is a half result whatever its success flag says, and that part is read from the status of the run. Runs are started in the background and waited for by the call: a run that outlives the wait goes on and is followed by its identifier, while the answer of a synchronous run that ends in a timeout is kept nowhere |
| behaviour | partly | play mode with a wait on a condition inside the editor and a read of the state afterwards; scripted input is out of reach without the input package |
| visual | partly | a frame as an image at the size asked; there is no baseline and no comparison, and an overlay canvas is outside a camera frame |

`GATE LIFTED` is not pre-declared here. Unreachability is established by a run:
you tried, the affordance is absent, you produced the evidence of its absence —
only then is the gate lifted, and with a reason.
