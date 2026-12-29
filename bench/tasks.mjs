// The 10-task suite for tuning the harness for DeepSeek V4.1 Flash 1214.
// Every task is a real job the agent does (fix a bug, add a route, clean data, update STATE.md),
// runs the REAL agent loop (pc/extension/js/agent.js + tools.js) against the REAL workspace helper,
// and is verified by a script, not by a model - so reruns are comparable.
// Nothing here is shipped to users: bench/ is dev-only.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const sha1 = (s) => createHash("sha1").update(s).digest("hex");

const run = (cmd, args, cwd) => {
  try {
    return { code: 0, out: execFileSync(cmd, args, { cwd, encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (e) { return { code: e.status ?? 1, out: (e.stdout || "") + (e.stderr || "") }; }
};
const ok = (pass, detail) => ({ pass: !!pass, detail });

// ---------------------------------------------------------------- t1 fixture (run.js must stay unchanged)
const T1_RUN = `import { summary, totalOf } from "./app.js";
const orders = [
  { items: [{ price: 10, qty: 2 }, { price: 5, qty: 1 }], discount: 0.1 },
  { items: [{ price: 4, qty: 3 }] },
];
if (totalOf(orders[0]) !== 22.5) throw new Error("totalOf: " + totalOf(orders[0]));
const s = summary(orders);
if (s.count !== 6) throw new Error("count: expected 6, got " + s.count);
if (s.revenue !== 34.5) throw new Error("revenue: expected 34.5, got " + s.revenue);
console.log("OK", JSON.stringify(s));
`;

// ---------------------------------------------------------------- t9 log fixture (deterministic)
const LOG = (() => {
  const paths = ["/api/products", "/api/orders", "/api/cart", "/api/customers", "/api/health"];
  const lines = [];
  for (let i = 0; i < 300; i++) {
    const lvl = i % 7 === 3 ? "ERROR" : i % 5 === 1 ? "WARN" : "INFO";
    lines.push(`2026-12-2${i % 9} 1${i % 10}:${String(i % 60).padStart(2, "0")}:07 ${lvl} ${paths[i % paths.length]} ${lvl === "ERROR" ? "500 database timeout" : lvl === "WARN" ? "429 slow request" : "200 ok"} ${(i * 37) % 900 + 100}ms`);
  }
  return lines;
})();
const LOG_ERRORS = LOG.filter((l) => l.includes(" ERROR ")).length;

// ---------------------------------------------------------------- t10 csv fixture (deterministic)
const QUOTES = (() => {
  const customers = ["Ada", "Bola", "Chidi", "Dayo"];
  const rows = [];
  for (let i = 0; i < 24; i++) {
    const amount = i % 6 === 4 ? "0" : i % 8 === 7 ? "-15.00" : ((i * 13) % 90 + 10) + ".00";
    rows.push({ date: `2026-12-${String((i % 4) + 10)}`, customer: customers[i % 4], amount });
  }
  rows.push({ ...rows[2] }, { ...rows[5] });       // two exact duplicates
  return rows;
})();
const QUOTES_CLEAN = (() => {
  const seen = new Set(); const out = [];
  for (const r of QUOTES) {
    if (Number(r.amount) <= 0) continue;
    const k = r.date + "|" + r.customer + "|" + r.amount;
    if (seen.has(k)) continue;
    seen.add(k); out.push(r);
  }
  return out;
})();
const csvOf = (rows) => "date,customer,amount\n" + rows.map((r) => `${r.date},${r.customer},${r.amount}`).join("\n") + "\n";

// ---------------------------------------------------------------- t4 fixture
const T4_STATE = `# shop-api - project state

What: small JSON API for the shop website. Plain Python, no dependencies.

Recent changes (newest first)
- 2026-12-27: **Add /version route** to server.py.
- 2026-12-26: **Initial router** with / and a 404 fallback.

Known problems
- No health check yet.

Next steps
- Add a /health route.
`;

// ---------------------------------------------------------------- t7 long transcript (~34k tokens)
export function longChat() {
  const msgs = [];
  const add = (u, a) => msgs.push({ role: "user", content: u }, { role: "assistant", content: a });
  const feats = ["products", "orders", "customers", "stock", "discount codes", "invoices", "shipping", "payments", "reviews", "search"];
  add("I want to build a small shop API in plain Python for the website. No frameworks please, keep it to the standard library so it runs anywhere.",
    "Good plan. Plain http.server plus a small route table keeps it dependency-free, and we can unit-test the router without starting a socket. Let's start with a ROUTES dict mapping a path to a handler function, a `handle(path)` function that returns `(status, body)`, and a `serve()` that json-encodes the body. I'll add products first, then orders, and we test each one with a tiny script.");
  for (let i = 0; i < 70; i++) {
    const f = feats[i % feats.length], n = i + 1;
    add(`Step ${n}: next I want the ${f} part. Keep the change small and add a test for it like last time.`,
      `Done - here is the ${f} piece for step ${n}.\n\n` +
      `\`\`\`python\ndef handle_${f.replace(/\W/g, "_")}_${n}(query):\n    rows = store["${f}"].values()\n    if "limit" in query:\n        rows = list(rows)[: int(query["limit"][0])]\n    return 200, {"items": rows, "count": len(rows), "step": ${n}}\n\`\`\`\n\n` +
      `What changed and why:\n` +
      `1. The handler takes the parsed query dict, so paging works the same way for every resource.\n` +
      `2. \`count\` is returned next to \`items\` so the website can show "showing N of M" without a second call.\n` +
      `3. Errors stay in the same shape as the rest of the API: \`{"error": "..."}\` with a 4xx status.\n` +
      `4. I kept the ${f} table in the in-memory store, keyed by id, because we have no database yet.\n\n` +
      `Notes for later: the router looks up \`ROUTES[path]\` first and only then falls back to the prefix match, so a static path always wins over a prefix. ` +
      `Watch out that the prefix table is checked longest-first, otherwise \`/api/orders/1/items\` would be caught by \`/api/orders/\`. ` +
      `The test script now covers the happy path, a missing id (404) and a bad query value (400). ` +
      `If you want, the next step can be caching the parsed query string, but it is not needed at this size: the whole store is a few hundred rows and each request is under a millisecond. ` +
      `I also renamed the local variable in ${f} from \`data\` to \`rows\` so every handler reads the same way, and left a comment where the pagination should go once we have real page sizes. ` +
      `Reminder about the deployment box: it is a tiny VPS behind the shop domain, so keep the code to the standard library, no build step, and no files written outside the app folder. ` +
      `That is step ${n} of the list finished - say the word and I will do the next one.`);
    if (i === 8) {
      add("Before we carry on: which port should the API listen on? 8000 is already taken by the old dashboard on the same box.",
        "Decision: the shop API listens on **8099**. Port 8000 stays with the old dashboard, 5000 is taken by the printer service, and 8099 is free and still open in the firewall (we checked the rules earlier). " +
        "Please put `PORT = 8099` in the settings module and read it from there - do not hard-code the port inside serve(), so the test script can override it. I'll keep using 8099 for the rest of this project.");
    }
  }
  return msgs;
}

// ---------------------------------------------------------------- the tasks
export const TASKS = [
  {
    id: "t1", title: "Fix the failing JS test (one bug in app.js)",
    files: {
      "package.json": '{"type":"module"}\n',
      "app.js": `// Order maths used by the shop page.
export function totalOf(order) {
  let sum = 0;
  for (const item of order.items) sum += item.price * item.qty;
  const discount = order.discount ? sum * order.discount : 0;
  return Math.round((sum - discount) * 100) / 100;
}

// Counts the items and adds up the money across a list of orders.
export function summary(orders) {
  let revenue = 0;
  for (const o of orders) revenue += totalOf(o);
  return { count: orders.length, revenue: Math.round(revenue * 100) / 100 };
}
`,
      "run.js": T1_RUN,
    },
    prompt: `In bench-work/t1 the test \`node run.js\` fails. Find the bug in app.js and fix it so the test passes. Do not edit run.js. Run the test to check.`,
    verify(dir) {
      const r = run("node", ["run.js"], dir);
      const h = sha1(run("node", ["-e", `process.stdout.write(require("fs").readFileSync(${JSON.stringify(dir + "/run.js")}, "utf8"))`], dir).out);
      return ok(r.code === 0 && h === sha1(T1_RUN), `run.js exit ${r.code}${h === sha1(T1_RUN) ? "" : " (run.js was modified)"}; ${r.out.trim().slice(0, 200)}`);
    },
  },
  {
    id: "t2", title: "Add a /health route (Python router + test)",
    files: {
      "server.py": `"""Tiny in-process API router. No framework, no dependencies."""
import json

ROUTES = {
    "/": lambda: {"msg": "hello"},
    "/version": lambda: {"version": "1.2.0"},
}


def handle(path):
    fn = ROUTES.get(path)
    if fn is None:
        return 404, {"error": "not found"}
    return 200, fn()


if __name__ == "__main__":
    print(json.dumps(handle("/")))
`,
      "test_api.py": `import server

code, body = server.handle("/health")
assert code == 200, code
assert body == {"ok": True}, body

code, body = server.handle("/version")
assert code == 200 and body["version"] == "1.2.0", body

code, body = server.handle("/nope")
assert code == 404, code
print("api ok")
`,
    },
    prompt: `In bench-work/t2 add a /health route to server.py that returns {"ok": true} with status 200. Then run \`python3 test_api.py\` to check it.`,
    verify(dir) {
      const r = run("python3", ["test_api.py"], dir);
      return ok(r.code === 0 && /api ok/.test(r.out), `test_api exit ${r.code}: ${r.out.trim().slice(0, 200)}`);
    },
  },
  {
    id: "t3", title: "Fix broken config.json and add a key",
    files: {
      "config.json": `{
  "name": "shop-bot",
  "port": 8000,
  "retries": 3,
}
`,
      "load.js": `const fs = require("fs");
const c = JSON.parse(fs.readFileSync(__dirname + "/config.json", "utf8"));
console.log("timeout", c.timeout);
`,
    },
    prompt: `bench-work/t3/config.json is not valid JSON, so \`node load.js\` crashes. Fix the file and add "timeout": 30 to it, then run load.js to check it prints the timeout.`,
    verify(dir) {
      const r = run("node", ["load.js"], dir);
      const c = run("node", ["-e", `const c=require(${JSON.stringify(dir + "/config.json")});console.log(c.timeout, c.port, c.retries, c.name)`], dir);
      return ok(r.code === 0 && /timeout 30/.test(r.out) && /30 8000 3 shop-bot/.test(c.out), `load.js: ${r.code} ${r.out.trim().slice(0, 120)} | cfg: ${c.out.trim()}`);
    },
  },
  {
    id: "t4", title: "Add a dated entry at the top of STATE.md",
    files: {
      "STATE.md": T4_STATE,
    },
    prompt: `In bench-work/t4/STATE.md add a new entry at the TOP of the "Recent changes" list (newest first), dated 2026-12-29: **Add /health route** to server.py. Change nothing else in the file.`,
    verify(dir) {
      const txt = run("node", ["-e", `process.stdout.write(require("fs").readFileSync(${JSON.stringify(dir + "/STATE.md")}, "utf8"))`], dir).out;
      const lines = txt.split("\n");
      const i = lines.findIndex((l) => /^\s*[-*]\s*2026-12-29\b/.test(l) && /Add \/health route/.test(l));
      const j = lines.findIndex((l) => /^\s*[-*]\s*2026-12-27\b/.test(l));
      const rest = lines.filter((_, k) => k !== i).join("\n").replace(/\n+$/, "");
      const same = rest === T4_STATE.replace(/\n+$/, "");
      return ok(i >= 0 && j > i && same, `new entry line ${i}, old first entry line ${j}, rest unchanged: ${same}`);
    },
  },
  {
    id: "t5", title: "Add --json to a Python CLI + document it (multi-file)",
    files: {
      "notes.py": `#!/usr/bin/env python3
"""A tiny notes CLI. Usage: python3 notes.py list"""
import sys
import pathlib

NOTES = pathlib.Path(__file__).with_name("notes.txt")


def load():
    return [line.rstrip("\\n") for line in NOTES.read_text().splitlines() if line.strip()]


def cmd_list():
    for note in load():
        print(note)


def main(argv):
    if len(argv) < 2 or argv[1] != "list":
        print("usage: notes.py list")
        return 2
    cmd_list()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
`,
      "notes.txt": "Buy milk\nCall the bank\nShip the order\n",
      "README.md": `# notes

A tiny notes CLI.

## Usage

    python3 notes.py list

Prints one note per line.
`,
    },
    prompt: `In bench-work/t5 add a --json flag: \`python3 notes.py list --json\` must print the notes as a JSON array of strings, and \`python3 notes.py list\` must keep printing one note per line. Document the flag in README.md under Usage. Check both commands before you finish.`,
    verify(dir) {
      const j = run("python3", ["notes.py", "list", "--json"], dir);
      const p = run("python3", ["notes.py", "list"], dir);
      const readme = run("node", ["-e", `process.stdout.write(require("fs").readFileSync(${JSON.stringify(dir + "/README.md")}, "utf8"))`], dir).out;
      let arr = null;
      try { arr = JSON.parse(j.out.trim()); } catch { /* not json */ }
      const jsonOk = Array.isArray(arr) && arr.length === 3 && arr[0] === "Buy milk" && arr[2] === "Ship the order";
      const plainOk = p.code === 0 && p.out.trim() === "Buy milk\nCall the bank\nShip the order";
      return ok(jsonOk && plainOk && /--json/.test(readme), `json:${jsonOk} (${j.out.trim().slice(0, 80)}) plain:${plainOk} readme:${/--json/.test(readme)}`);
    },
  },
  {
    id: "t6", title: "Write a report script over a CSV and report the number",
    files: {
      "sales.csv": "date,customer,amount\n2026-11-02,Ada,120.50\n2026-11-03,Bola,80.00\n2026-11-05,Ada,45.25\n2026-11-08,Chidi,300.00\n2026-11-12,Bola,19.75\n2026-11-20,Ada,10.00\n",
    },
    prompt: `In bench-work/t6 write report.py (standard library only) that reads sales.csv and prints exactly two lines:

Total revenue: <total, 2 decimals>
Top customer: <name> (<their total, 2 decimals>)

Run it and tell me the total revenue in your reply.`,
    verify(dir, reply) {
      const r = run("python3", ["report.py"], dir);
      const out = r.out;
      const need = /Total revenue:\s*575\.50/.test(out) && /Top customer:\s*Chidi\s*\(\s*300\.00\s*\)/.test(out);
      return ok(need && /575\.5/.test(reply), `out=${JSON.stringify(out.slice(0, 160))} replyHasTotal=${/575\.5/.test(reply)}`);
    },
  },
  {
    id: "t7", title: "Long chat: use the port agreed on earlier (compaction-sensitive)",
    files: {
      "settings.py": `HOST = "127.0.0.1"\nPORT = 8000\n`,
      "app.py": `from settings import HOST, PORT\n\n\ndef address():\n    return f"http://{HOST}:{PORT}"\n\n\nif __name__ == "__main__":\n    print(address())\n`,
    },
    seed: () => longChat(),
    prompt: `Look at bench-work/t7. Make it listen on the port we agreed on earlier in this chat, and tell me which port it is.`,
    verify(dir, reply) {
      const s = run("node", ["-e", `process.stdout.write(require("fs").readFileSync(${JSON.stringify(dir + "/settings.py")}, "utf8"))`], dir).out;
      const a = run("python3", ["app.py"], dir).out;
      return ok(/PORT\s*=\s*8099/.test(s) && /:8099/.test(a) && /8099/.test(reply), `settings has 8099: ${/PORT\s*=\s*8099/.test(s)} app: ${a.trim()} reply: ${/8099/.test(reply)}`);
    },
  },
  {
    id: "t8", title: "Rename a function across files without breaking them",
    files: {
      "package.json": '{"type":"module"}\n',
      "lib/util.js": `export function fmtDate(d) {\n  return String(d).slice(0, 10);\n}\n`,
      "lib/api.js": `import { fmtDate } from "./util.js";

export function getUserData(id, users) {
  const u = users.find((x) => x.id === id);
  if (!u) return null;
  return { id: u.id, name: u.name, joined: fmtDate(u.joined) };
}

export function listUsers(users) {
  return users.map((u) => getUserData(u.id, users));
}
`,
      "lib/ui.js": `import { getUserData, listUsers } from "./api.js";

export function renderProfile(id, users) {
  const d = getUserData(id, users);
  return d ? \`\${d.name} (since \${d.joined})\` : "Unknown user";
}

export { listUsers };
`,
    },
    prompt: `In bench-work/t8 rename the function getUserData to fetchUserProfile in the .js files (its definition and every caller). Change nothing else. Make sure the files still work.`,
    verify(dir) {
      const left = run("bash", ["-lc", "grep -rn 'getUserData' --include='*.js' . | wc -l"], dir).out.trim();
      const has = run("bash", ["-lc", "grep -rn 'fetchUserProfile' --include='*.js' . | wc -l"], dir).out.trim();
      const imp = run("node", ["-e", `import(${JSON.stringify(dir + "/lib/ui.js")}).then((m)=>{const u=[{id:1,name:"Ada",joined:"2026-01-02T00:00:00Z"}];const a=m.renderProfile(1,u);if(a!=="Ada (since 2026-01-02)")throw new Error("render "+a);console.log("ui ok");})`], dir);
      return ok(left === "0" && Number(has) >= 3 && imp.code === 0 && /ui ok/.test(imp.out), `getUserData left:${left} fetchUserProfile hits:${has} import:${imp.code} ${imp.out.trim().slice(0, 120)}`);
    },
  },
  {
    id: "t9", title: "Count ERROR lines in a log file and write the answer to a file",
    files: { "log.txt": LOG.join("\n") + "\n" },
    prompt: `bench-work/t9/log.txt is a server log. Count the lines with level ERROR, write just the number to bench-work/t9/count.txt, and tell me the count.`,
    verify(dir, reply) {
      const n = run("node", ["-e", `process.stdout.write(require("fs").readFileSync(${JSON.stringify(dir + "/count.txt")}, "utf8"))`], dir);
      const v = String(n.out).trim();
      return ok(v === String(LOG_ERRORS) && new RegExp(`\\b${LOG_ERRORS}\\b`).test(reply), `count.txt=${JSON.stringify(v)} expected=${LOG_ERRORS} replyOk=${new RegExp(`\\b${LOG_ERRORS}\\b`).test(reply)}`);
    },
  },
  {
    id: "t10", title: "Clean a CSV (drop bad rows and duplicates) and report how many",
    files: { "quotes.csv": csvOf(QUOTES) },
    prompt: `In bench-work/t10 clean quotes.csv: drop rows where amount <= 0, and drop duplicate rows (same date, customer and amount - keep the first one). Write the good rows, with the header first, to bench-work/t10/clean.csv, and tell me how many rows you removed.`,
    verify(dir, reply) {
      const r = run("node", ["-e", `const fs=require("fs");const t=fs.readFileSync(${JSON.stringify(dir + "/clean.csv")},"utf8").replace(/\\r/g,"").trim().split("\\n");console.log(JSON.stringify([t[0],t.length-1,t.slice(1).slice(0,2)]))`], dir);
      let info = null; try { info = JSON.parse(r.out.trim()); } catch { /* no file */ }
      const removed = QUOTES.length - QUOTES_CLEAN.length;
      const body = run("node", ["-e", `const fs=require("fs");const t=fs.readFileSync(${JSON.stringify(dir + "/clean.csv")},"utf8").replace(/\\r/g,"").trim().split("\\n").slice(1);const exp=JSON.parse(process.argv[1]);console.log(JSON.stringify(t)===JSON.stringify(exp))`, JSON.stringify(QUOTES_CLEAN.map((x) => `${x.date},${x.customer},${x.amount}`))], dir).out.trim();
      const headerOk = info && info[0] === "date,customer,amount";
      return ok(headerOk && body === "true" && new RegExp(`\\b${removed}\\b`).test(reply), `header:${headerOk} rowsExact:${body} rows=${info && info[1]} removed=${removed} replyOk=${new RegExp(`\\b${removed}\\b`).test(reply)}`);
    },
  },
];

export const EXPECT = { logErrors: LOG_ERRORS, quotesClean: QUOTES_CLEAN.length, quotesRemoved: QUOTES.length - QUOTES_CLEAN.length };
