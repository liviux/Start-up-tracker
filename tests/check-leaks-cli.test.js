"use strict";

// CLI integration checks run a copy of the scanner in isolated temp trees so
// neither the working tree nor tracker data is used as a fixture.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const test = require("node:test");

const source = path.resolve(__dirname, "../tools/check-leaks.js");

function fixture() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "check-leaks-cli-"));
  const root = path.join(parent, "project");
  const tools = path.join(root, "tools");
  fs.mkdirSync(tools, { recursive: true });
  const script = path.join(tools, "check-leaks.js");
  fs.copyFileSync(source, script);
  return {
    parent,
    root,
    script,
    patternFile: path.join(parent, "private-patterns.txt"),
    writePatterns(...patterns) { fs.writeFileSync(this.patternFile, patterns.join("\n")); },
    run(args = [], { patterns = true } = {}) {
      const env = { ...process.env };
      delete env.LEAK_PATTERNS_FILE;
      if (patterns && fs.existsSync(this.patternFile)) env.LEAK_PATTERNS_FILE = this.patternFile;
      return spawnSync(process.execPath, [script, ...args], { cwd: root, env, encoding: "utf8" });
    },
    git(...args) { return execFileSync("git", args, { cwd: root, stdio: "pipe" }); },
    close() { fs.rmSync(parent, { recursive: true, force: true }); },
  };
}

function put(root, rel, value) {
  const filename = path.join(root, rel);
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, value);
  return filename;
}

function join(...parts) { return parts.join(""); }

test("CLI scans only requested paths and reports locations without echoing matched text", () => {
  const temp = fixture();
  try {
    const phrase = join("hidden ", "aurora");
    temp.writePatterns(phrase);
    put(temp.root, "chosen.txt", `First line\n${phrase}\n`);
    put(temp.root, "other.txt", phrase);

    const hit = temp.run(["chosen.txt"]);
    assert.equal(hit.status, 1);
    assert.match(hit.stdout, /ERROR chosen\.txt:2 \[private-pattern-1\]/);
    assert.doesNotMatch(hit.stdout, /hidden aurora/i);
    assert.match(hit.stdout, /1 error\(s\), 0 warning\(s\)/);

    const clean = temp.run(["other.txt"], { patterns: false });
    assert.equal(clean.status, 0);
    assert.match(clean.stdout, /0 error\(s\), 0 warning\(s\)/);

    const missing = temp.run(["missing.txt"]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /check-leaks: .*missing\.txt/);
  } finally {
    temp.close();
  }
});

test("default path scan recurses but skips node_modules and .git; strict mode fails warnings", () => {
  const temp = fixture();
  try {
    const phrase = join("private ", "meteor");
    temp.writePatterns(phrase);
    put(temp.root, "notes/keep.md", "Public notes\n");
    put(temp.root, "media/hidden.txt", phrase);
    put(temp.root, ".env", "KEY=value\n");
    put(temp.root, ".env.example", "KEY=example\n");
    put(temp.root, "node_modules/ignored.txt", phrase);
    put(temp.root, ".git/ignored.txt", phrase);

    const walked = temp.run([]);
    assert.equal(walked.status, 1);
    assert.match(walked.stdout, /ERROR media\/hidden\.txt \[data-folder\]/);
    assert.match(walked.stdout, /ERROR \.env \[env-file\]/);
    assert.doesNotMatch(walked.stdout, /node_modules|\.git\/ignored/);
    assert.doesNotMatch(walked.stdout, /private meteor/i);

    const number = join("+40 7", "12 345 678");
    put(temp.root, "phone.txt", number);
    const warning = temp.run(["phone.txt"], { patterns: false });
    assert.equal(warning.status, 0);
    assert.match(warning.stdout, /warn  phone\.txt:1 \[phone\]/);
    const strict = temp.run(["--strict", "phone.txt"], { patterns: false });
    assert.equal(strict.status, 1);
  } finally {
    temp.close();
  }
});

test("staged and history modes scan Git content and commit messages, not the current file", () => {
  const temp = fixture();
  try {
    const filePhrase = join("hidden ", "comet");
    const messagePhrase = join("private ", "orbit");
    temp.writePatterns(filePhrase, messagePhrase);
    temp.git("init", "-q");
    temp.git("config", "user.name", "Fixture User");
    temp.git("config", "user.email", join("fixture", "@", "example.com"));
    put(temp.root, "staged.txt", filePhrase);
    temp.git("add", "staged.txt");

    const staged = temp.run(["--staged"]);
    assert.equal(staged.status, 1);
    assert.match(staged.stdout, /ERROR staged\.txt:1 \[private-pattern-1\]/);
    assert.doesNotMatch(staged.stdout, /hidden comet/i);

    temp.git("commit", "-qm", `Release ${messagePhrase}`);
    put(temp.root, "staged.txt", "safe working copy");
    const working = temp.run(["staged.txt"], { patterns: false });
    assert.equal(working.status, 0);

    const history = temp.run(["--history"]);
    assert.equal(history.status, 1);
    assert.match(history.stdout, /\(message\):1 \[private-pattern-2\]/);
    assert.match(history.stdout, /staged\.txt:1 \[private-pattern-1\]/);
    assert.doesNotMatch(history.stdout, /hidden comet|private orbit/i);
  } finally {
    temp.close();
  }
});

test("CLI errors cover invalid pattern files, broken allowlists and history outside Git", () => {
  const temp = fixture();
  try {
    put(temp.root, "safe.txt", "safe\n");
    temp.writePatterns("re:[");
    const badPattern = temp.run(["safe.txt"]);
    assert.equal(badPattern.status, 2);
    assert.match(badPattern.stderr, /check-leaks: Invalid regular expression/);

    temp.writePatterns();
    put(temp.root, "tools/leak-allowlist.json", "not JSON");
    const badAllowlist = temp.run(["safe.txt"], { patterns: false });
    assert.equal(badAllowlist.status, 2);
    assert.match(badAllowlist.stderr, /Cannot read tools[\\/]leak-allowlist\.json/);

    fs.rmSync(path.join(temp.root, "tools/leak-allowlist.json"));
    const noGitHistory = temp.run(["--history"], { patterns: false });
    assert.equal(noGitHistory.status, 2);
    assert.match(noGitHistory.stderr, /check-leaks:/);
  } finally {
    temp.close();
  }
});

test("asset allowlist command records temp binary hashes and keeps other settings", () => {
  const temp = fixture();
  try {
    const binary = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01, 0x02]);
    put(temp.root, "assets/font.woff2", binary);
    put(temp.root, "tools/leak-allowlist.json", JSON.stringify({ allow: [{ path: "build/", rules: ["email"] }], largeFiles: { "bundle.js": "known" } }));

    const written = temp.run(["--write-asset-allowlist"], { patterns: false });
    assert.equal(written.status, 0);
    assert.match(written.stdout, /Recorded 1 binary file\(s\)/);
    const allowlist = JSON.parse(fs.readFileSync(path.join(temp.root, "tools/leak-allowlist.json"), "utf8"));
    assert.deepEqual(allowlist.allow, [{ path: "build/", rules: ["email"] }]);
    assert.deepEqual(allowlist.largeFiles, { "bundle.js": "known" });
    assert.match(allowlist.binaries["assets/font.woff2"], /^[a-f0-9]{64}$/);
    assert.equal(temp.run(["assets/font.woff2"], { patterns: false }).status, 0);
  } finally {
    temp.close();
  }
});
