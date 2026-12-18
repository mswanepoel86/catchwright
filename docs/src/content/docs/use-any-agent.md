---
title: Use any agent
description: Run Catchwright with Claude Code, GitHub Copilot CLI, a command of your own, or an agent in your editor.
---

Catchwright doesn't call a model. It writes a brief, runs a coding agent on it, and checks what the
agent wrote. This guide shows the three ways to bring an agent: a built-in one, a command of your
own, or any agent you drive by hand between `prepare` and `verify`.
[Decision 0002](../decisions/0002-drive-an-agent-you-have/) explains why.

## Use Claude Code or GitHub Copilot CLI

Sign in to the tool first, then pick it with `--agent` or the `agent` key:

```sh
npx catchwright run --base origin/main --agent copilot --model gpt-5
```

`claude` is the default. Catchwright starts the agent in the project root with the brief's path on
its command line. It allows file edits and a shell, because the agent has to run tests. It denies
web tools and these shell commands: `git`, `curl`, `wget`, `ssh`, `scp`, `npm publish` and `gh`.
The agent may also write to the run directory, where its notes go.

The agent gets `agentTimeoutMinutes` (30 by default). When it times out or exits with an error,
Catchwright checks whatever it wrote anyway.

## Run your own command

Set `agent` to `"command"` and give the command as a list of arguments:

```json
{
  "agent": "command",
  "command": ["my-agent", "--task-file", "{prompt}", "--workdir", "{root}"]
}
```

Catchwright fills in three placeholders before it runs the command in the project root:

| Placeholder | Becomes |
|---|---|
| `{prompt}` | The path of the brief, `prompt.md` in the run directory. |
| `{root}` | The project root. |
| `{dir}` | The run directory, where the agent writes `notes.json`. |

The command runs without a shell. Catchwright denies nothing for a command of your own, so limit
its tools in the agent's own settings. Whatever it does, the checks afterwards still revert edits
to existing files and remove anything that isn't a test.

## Drive an agent by hand

Split the run in two when the agent lives in your editor or you want to watch it work.

1. Write the brief:

   ```sh
   npx catchwright prepare --base origin/main --out /tmp/cw
   ```

   ```text
   Brief: /tmp/cw/prompt.md
   When the agent is done: catchwright verify --out /tmp/cw
   ```

   When there is nothing to catch, `prepare` prints why in place of these two lines. If the
   existing tests already catch everything, it says so and the brief asks for a bug hunt instead.

2. Give `/tmp/cw/prompt.md` to your agent and let it add test files. The brief tells it where
   tests go, how to run one file, and to write its notes to `/tmp/cw/notes.json`.

3. Check the result:

   ```sh
   npx catchwright verify --out /tmp/cw
   ```

   `verify` prints the report and writes `report.md` and `report.json` to `/tmp/cw`.

4. If the report lists mutants the agent judged equivalent, you can have a fresh agent try them:

   ```sh
   npx catchwright challenge --out /tmp/cw --issue issue.md
   ```

   Give the new brief to a fresh agent session, then run `verify --out /tmp/cw` again. The earlier
   round's files stay in `/tmp/cw` as `plan-1.json`, `report-1.md` and so on.

Don't edit or commit anything between `prepare` and `verify`. `verify` compares the working tree
with the snapshot `prepare` took, and treats every difference as the agent's work.

## Check that it worked

The report's `Kept` section lists the new files that passed every check. If it lists nothing,
the `Dropped` section gives each file's reason. [Review a run](../review-a-run/) explains each
section.
