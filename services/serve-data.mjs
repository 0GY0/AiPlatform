import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "data");
const PORT = Number(process.env.PORT ?? 8787);

const TYPES = {
  ".json": "application/json; charset=utf-8",
};

createServer(async (req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
  const filePath = path.normalize(path.join(ROOT, urlPath));
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403).end();
    return;
  }
  try {
    await stat(filePath);
    const body = await readFile(filePath);
    res.writeHead(200, {
      "content-type": TYPES[path.extname(filePath)] ?? "application/octet-stream",
      "access-control-allow-origin": "*",
      "cache-control": "no-cache",
    });
    res.end(body);
    console.log(`200 ${urlPath}`);
  } catch {
    res.writeHead(404, { "access-control-allow-origin": "*" });
    res.end("not found");
    console.log(`404 ${urlPath}`);
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`data server on http://127.0.0.1:${PORT}`);
});
