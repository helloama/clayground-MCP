import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { block, lift, expression, finish } from "../examples/lanternfish.mjs";

test(
  "a new client can read the skill and all four worked batches offline",
  { timeout: 10000 },
  async (t) => {
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(new URL("../mcp.mjs", import.meta.url)),
        "--out",
        mkdtempSync(join(tmpdir(), "clay-lesson-")),
        "--url",
        "http://127.0.0.1:1",
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    t.after(() => child.kill());
    const lines = createInterface({ input: child.stdout })[
      Symbol.asyncIterator
    ]();
    let id = 0;
    async function manual(args) {
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: ++id,
          method: "tools/call",
          params: { name: "sculpt_manual", arguments: args },
        }) + "\n",
      );
      const { result } = JSON.parse((await lines.next()).value);
      assert.ok(!result.isError, result.content[0].text);
      return result.content[0].text;
    }
    const skill = readFileSync(
      new URL("../skills/clayground-sculpting/SKILL.md", import.meta.url),
      "utf8",
    );
    assert.equal(await manual({}), skill);
    assert.equal(await manual({ topic: "artist" }), skill);
    const sample = await manual({ topic: "lanternfish" });
    const batches = sample
      .split("\n")
      .filter((s) => s.startsWith('{"ops"'))
      .map((s) => JSON.parse(s).ops);
    assert.deepEqual(batches, [block, lift, expression, finish]);
    assert.equal(block[0].do, "new");
    assert.ok(
      batches
        .slice(1)
        .flat()
        .every((op) => op.do !== "new"),
    );
  },
);
