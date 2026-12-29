import fs from "node:fs"; import os from "node:os";
import { runTool } from "../pc/extension/js/tools.js";
const token = JSON.parse(fs.readFileSync(os.homedir() + "/.kashmoni/config.json", "utf8")).token;
const ctx = { settings: { helperUrl: "http://127.0.0.1:8765", helperToken: token, secrets: [], connections: [] }, confirm: async () => true };
const bad = [
  ["bench-work/_chk/a.js", "function f( {\n"],
  ["bench-work/_chk/b.py", "def f(:\n  pass\n"],
  ["bench-work/_chk/c.json", '{"a": 1,}'],
  ["bench-work/_chk/d.txt", "no check for text"],
];
for (const [p, c] of bad) {
  const r = await runTool("write_file", { path: p, content: c }, ctx);
  console.log("=== " + p + "\n" + String(r).slice(-300));
}
const good = await runTool("write_file", { path: "bench-work/_chk/e.py", content: "x = 1\n" }, ctx);
console.log("=== good py\n" + String(good).slice(-200));
const ed = await runTool("edit_file", { path: "bench-work/_chk/e.py", old: "x = 1", new: "x = (1" }, ctx);
console.log("=== broken edit\n" + String(ed).slice(-300));