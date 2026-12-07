import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const adapterDir = join(root, "src-tauri", "src", "adapters");
const failures = [];

const forbiddenInAdapters = [
  [/std::fs::write|File::create|OpenOptions/, "适配器不得写入任何文件（登录态只读）"],
  [/println!|print!|eprintln!|dbg!|log::|tracing::/, "适配器不得打印日志（防凭证泄漏）"],
  [/http:\/\//, "适配器只允许 https 官方域名"],
];

for (const file of readdirSync(adapterDir).filter((name) => name.endsWith(".rs"))) {
  const full = readFileSync(join(adapterDir, file), "utf8");
  const source = full.split("#[cfg(test)]")[0];
  for (const [pattern, reason] of forbiddenInAdapters) {
    if (pattern.test(source)) failures.push(`${file}: ${reason}`);
  }
  if (file !== "mod.rs" && !source.includes("ensure_allowed(")) {
    failures.push(`${file}: 缺少官方域名白名单校验 ensure_allowed`);
  }
}

const engine = readFileSync(join(root, "src-tauri", "src", "claims", "mod.rs"), "utf8");
if (/\.post\(|\.put\(|\.delete\(|\.patch\(/.test(engine)) {
  failures.push("claims 引擎不得直接发起写请求，写操作只能经适配器 claim");
}

if (failures.length > 0) {
  console.error("适配器安全门禁失败：\n" + failures.join("\n"));
  process.exit(1);
}
console.log("适配器安全门禁通过");
