import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { test } from "node:test";

// Compile the same module included by app_lib, rather than copying its condition.
for (const debug of [false, true]) {
  for (const bridge of [false, true]) {
    test(`bridge build guard: debug=${debug}, feature=${bridge}`, () => {
      const output = mkdtempSync(resolve(tmpdir(), "artificer-bridge-guard-"));
      try {
        const args = [
          "--crate-type=lib",
          "--emit=metadata",
          "--out-dir",
          output,
          "-C",
          `debug-assertions=${debug ? "yes" : "no"}`,
          "app/src-tauri/src/bridge_build_guard.rs",
        ];
        if (bridge) args.push("--cfg", 'feature="test-bridge"');
        const result = spawnSync("rustc", args, { encoding: "utf8", timeout: 30000 });
        assert.ifError(result.error);
        if (bridge && !debug) {
          assert.notEqual(result.status, 0);
          assert.match(result.stderr, /test-bridge requires debug assertions/);
        } else {
          assert.equal(result.status, 0, result.stderr);
        }
      } finally {
        rmSync(output, { recursive: true, force: true });
      }
    });
  }
}
