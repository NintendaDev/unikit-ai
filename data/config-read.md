# Config reads — how a skill reads a UniKit setting

Settings live in two files: `.unikit/config.yaml` of the project and `config.yaml` of the global folder (`~/.unikit/`, or the folder named by the `UNIKIT_GLOBAL_DIR` environment variable). A project value wins over a global one; a key set in neither file is unset.

## Reading a value

Run `unikit-ai config get <key> --json` and use the JSON it prints: `{"value": <value or null>, "source": "project" | "global" | "merged" | "unset"}`.

- `<key>` is a dotted path: `language.ui`, `git.base_branch`, `subagents.model.<agent>.<role>`.
- A section — `language`, `git`, `testing.run`, `subagents` — returns its mapping with both files merged key by key. Read the section a step needs in one call instead of its keys one by one; `source` is `merged` when both files contribute.
- `unset` is a normal answer, not a failure: use the default that the reading text gives for that key.
- An empty value is a value: `"value": null` with source `project` means the project left the key empty on purpose (for example `git.base_branch` in a project without git). Do not replace it with a default or with a global value.

Never open `.unikit/config.yaml` or the global file to read a value: the command applies the order of the two files, the `UNIKIT_GLOBAL_DIR` variable and the home folder, and a file read by hand applies none of them.

## When the command cannot run

If `unikit-ai` cannot be run from the shell (the command is not found, or there is no shell tool), read `.unikit/config.yaml` yourself and print once per run:

`WARN [config] unikit-ai config unavailable — read the project file only`

Global values do not apply then. If the command runs but exits with an error, print its first error line once as `WARN [config] <that line>` and use the defaults of the keys you needed.

## Once per run

Read the values a run needs at the step that first needs them, once, and keep them for the rest of the run.

## Writing

Reading never writes. Changing a setting is the job of the step that says so: `/unikit` writes `.unikit/config.yaml` itself; `unikit-ai config set --project|--global <key> <value>` writes one value; `unikit-ai config edit` is a table for a person.
