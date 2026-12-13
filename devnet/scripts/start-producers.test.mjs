import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("pool funding checks for a UTxO before retrying and stops after three attempts", () => {
  const script = readFileSync(new URL("./start-producers.sh", import.meta.url), "utf8");
  const helpers = script.match(/^(?:wait_utxo|fund_owner)\(\) \{.*?^\}/gms).join("\n");
  const txin = `${"a".repeat(64)}#0`;
  for (const { fundedOn, okOn, delay = 0, unreadable } of [
    { fundedOn: 2, okOn: 2 },
    { fundedOn: 1, okOn: 0 },
    { fundedOn: 1, okOn: 0, delay: 10 },
    { fundedOn: 0, okOn: 0 },
    { fundedOn: 0, okOn: 0, unreadable: "failed" },
    { fundedOn: 0, okOn: 0, unreadable: "malformed" },
  ]) {
    const result = spawnSync("sh", ["-eu", "-c", `
      ${helpers}
      CLI=query ADMIN_URL=http://unused MAGIC=42 SOCK=unused posts=0 elapsed=0
      sleep() { elapsed=$((elapsed + 1)); }
      curl() {
        posts=$((posts + 1))
        echo POST >&2
        [ "$posts" -eq ${okOn} ] || return 22
      }
      query() {
        if ${unreadable === "failed"}; then return 1; fi
        if ${unreadable === "malformed"}; then echo invalid; return; fi
        if [ "$posts" -eq ${fundedOn} ] && [ "$elapsed" -ge ${delay} ]; then
          echo '{"${txin}":{}}'
        else
          echo '{}'
        fi
      }
      txin=$(fund_owner addr_test REEF)
      echo "$txin"
    `], { encoding: "utf8", timeout: 5000 });
    assert.equal(result.status, fundedOn ? 0 : 1, result.stderr);
    assert.equal(result.stdout, fundedOn ? `${txin}\n` : "");
    const error = unreadable
      ? "✗ Could not query the devnet node for the REEF owner address.\n"
      : "✗ The devnet faucet did not fund the owner address for REEF after 3 attempts.\n";
    const posts = unreadable ? 1 : fundedOn || 3;
    assert.equal(result.stderr, "POST\n".repeat(posts) + (fundedOn ? "" : error));
  }
});
