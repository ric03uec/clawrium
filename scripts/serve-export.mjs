import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";

const [root, portText] = process.argv.slice(2);
const port = Number(portText);
if (!root || !Number.isInteger(port) || port < 1 || port > 65535) process.exit(64);
const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
createServer((request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  const candidate = normalize(join(root, path === "/" ? "index.html" : path.replace(/^\//, "")));
  const html = `${candidate}.html`;
  const index = join(candidate, "index.html");
  const file = existsSync(candidate) && statSync(candidate).isFile() ? candidate : existsSync(index) ? index : existsSync(html) ? html : "";
  if (!file || !file.startsWith(normalize(root))) { response.writeHead(404); response.end(); return; }
  response.writeHead(200, { "content-type": mime[extname(file)] || "application/octet-stream" });
  createReadStream(file).pipe(response);
}).listen(port, "127.0.0.1");
