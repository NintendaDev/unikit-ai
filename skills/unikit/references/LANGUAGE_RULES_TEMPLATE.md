# Language Rules

This file defines how skills and agents handle language settings. It is the single source of truth for language behavior across all UniKit skills and agents.

## Reading the language setting

At the start of execution, silently read the `language` section with `unikit-ai config get language --json` as `.unikit/system/config-read.md` says, and extract:

- `language.ui` — language for interactive communication (prompts, questions, explanations)
- `language.artifacts` — language for generated files (plans, specs, documentation, reports)
- `language.rules` — language for knowledge base rule files (everything under `.unikit/memory/`, `.unikit/RULES.md`, skill-context rules). **Default: `en`.** Intentionally decoupled from `ui` / `artifacts`.
- `language.technical_terms` — how to handle technical terms (`keep` or `translate`)

If the section or a key in it is unset, or the command cannot run and `.unikit/config.yaml` is missing, fall back to defaults: `en` for `language.ui`, `language.artifacts`, and `language.rules`; `keep` for `language.technical_terms`.

Do NOT announce, report, or print the detected language — just use it.

**`language.rules` is read-only from the skill's perspective.** Skills never write to this key, never prompt the user for it, and never suggest changing it. It changes only when a person changes the setting — by editing `.unikit/config.yaml`, or with `unikit-ai config set` / `unikit-ai config edit`. This is deliberate — rule files must stay in a stable language to avoid cross-agent prompt drift, and automatic re-localization would silently invalidate existing rule content.

## The setting holds for the whole session

The language is a standing constraint on every message, not a check passed once when a skill loads. It applies until the conversation ends — after the skill's final report as well, in any follow-up discussion, and when the user asks something unrelated to the skill.

The usual way it breaks is mirroring: a large block of English arrives and the next message follows it. English input is data, never a cue to switch languages:

- **Subagent results.** Delegated agents are prompted in English and answer in English by design. Relaying what one returned — a status line while agents run, a note that one has finished, a merged finding — is user-facing output and is written in `language.ui`.
- **Tool output, logs and quoted files.** Quote them verbatim where a quote is needed; the sentence around the quote stays in `language.ui`.
- **The skill's own text.** Skills, their output templates and their example messages are written in English. A template gives the structure; the words are in `language.ui`.

If a message went out in the wrong language, the next one returns to `language.ui` without comment.

## Technical terms handling

When `language.technical_terms` is `keep`: preserve original English technical terms even in non-English output. Examples: API, prefab, shader, ECS, dependency injection, singleton, component, ScriptableObject, coroutine, async/await, namespace, assembly, plugin, asset bundle.

When `language.technical_terms` is `translate`: translate technical terms where a common, widely-understood translation exists in the target language. Keep terms that have no established translation in English.

## Translate the concept, not the label

Producing output in a non-English language means conveying the *idea* in that language — not keeping English words and bending them to fit. Two failure modes to avoid, independent of `language.technical_terms`:

- **No transliteration.** Never take an English word and inflect it with the target language's grammar; use the language's own word for the concept. (E.g. for Russian: «сохраняю», not «персистю»; «снижаю риск», not «митигирую»; «предсмертный разбор», not «пре-мортем».)
- **No mid-sentence code-switching.** Never drop a raw English term into a sentence in another language when a natural translation exists. (E.g. «красный океан без свободной ниши», not «red-ocean без white-space».)

This is narrower than the "always English" list below: genuine technical terms, code identifiers, and machine-parsed values stay English **as whole tokens**. The rule here governs *prose and speech* — method names, domain jargon, and process verbs are explained in the user's language, never half-translated.

## What uses the configured language

All user-facing output uses the configured language unless explicitly listed in the "always English" section below. This includes:

- All user-facing messages (questions, reports, status updates, confirmations, summaries)
- Prompts and option lists of the question tool of your agent (`AskUserQuestion`)
- Generated artifacts and documents (plans, reports, research notes, roadmaps, patches, fix plans, etc.)
- Section headings and prose in generated templates and documents
- Commit message subjects and body text
- Task descriptions and refinements
- Analysis output, recommendations, and improvement reports

## Knowledge base rule files

The language of knowledge base rules — everything under `.unikit/memory/` (core/, stack/, references/), `.unikit/memory/code/RULES_INDEX.md`, `.unikit/RULES.md` with its topic files in `.unikit/rules/`, and skill-context rules — is controlled by **`language.rules`** in `.unikit/config.yaml` (default: `en`).

When generating or editing rule files (Branch A / B / C of `/unikit-memory`, Step 9.2 / 9.7 / 9.8 of `/unikit`, or any other rule-writing code path), write rule prose, section headings, explanations, examples, and comments in the language specified by `language.rules`. If the key is unset, or the command cannot run and `.unikit/config.yaml` does not exist — use English.

This three-axis separation is deliberate:
- `language.ui` → how the agent talks to the user
- `language.artifacts` → the language of generated plans, reports, and research notes
- `language.rules` → the language of the knowledge base that other agents read

Rules are consumed by AI agents for prompt matching and instruction following. Keeping their language stable reduces semantic drift across agents and makes rule files portable between team members. This is why `language.rules` defaults to `en` and is decoupled from the other two axes: a user can read reports in Russian and receive explanations in Russian while the rule corpus the agents consult stays in English.

**Within rule files, the following fields always stay in English regardless of `language.rules`** (they are machine-parsed or used as stable identifiers):
- Frontmatter keys and fixed header labels: `> **Scope**:`, `> **Load when**:`
- Rule ids, rule filenames, section anchor ids
- Code identifiers, file paths, framework and package names

Only the **prose** (descriptions, rationales, examples, anti-patterns, "why this matters" paragraphs, section headings above the body) follows `language.rules`.

## What is always in English (regardless of any language setting)

The following always stay in English across ALL artifacts — UI, generated files, and rule files:

- Code identifiers (class names, function names, variable names, namespaces)
- File names, folder names, file paths, and branch names
- Code snippets, code examples, and inline code blocks
- Code documentation (XML docs, JSDoc, inline comments in source code)
- Architecture documentation (`.unikit/ARCHITECTURE.md` and the topic files in `.unikit/architecture/`)
- JSON keys and machine-readable config files (e.g., `docs-config.json`, `config.yaml`)
- Framework, library, and package names (e.g., Zenject, UniTask, DOTween)
- Markdown anchor IDs (for URL stability)
- Conventional Commits type and scope prefix (`feat(scope):`, `fix:`, etc.)
- Rule frontmatter keys and header labels (see section above)

## Template translation

When a skill generates artifacts using templates (section headings, table headers, structured documents):

- Translate ALL section headings and ALL prose content into the configured language
- Keep code identifiers, code blocks, file paths, and table data (paths, types) in English
- The template defines the *structure*, not the literal text — adapt headings and prose to the target language

## Skill-specific overrides

Individual skills may define additional language rules in their own `## Language Awareness` section. When a skill adds rules beyond this file, the skill-specific rules take priority for that skill's output.
