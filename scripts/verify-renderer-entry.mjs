import path from "node:path";

// Validate the entry document itself, not just the existence of a JS bundle:
// an archive can contain every file and still open a blank file:// window.
export function verifyRendererEntry(html, entries) {
  const available = new Set(entries.map((entry) => entry.replaceAll("\\", "/").replace(/^\//, "")));
  const assets = [];
  for (const tag of String(html).matchAll(/<(script|link)\b[^>]*>/gi)) {
    const attribute = tag[1].toLowerCase() === "script" ? "src" : "href";
    const reference = tag[0].match(new RegExp(`\\b${attribute}\\s*=\\s*["']([^"']+)["']`, "i"))?.[1];
    if (!reference) continue;
    if (/^(?:[\\/]|[a-z][a-z\d+.-]*:)/i.test(reference)) {
      throw new Error(`桌面界面资源必须使用相对路径：${reference}`);
    }
    const resource = path.posix.normalize(path.posix.join("dist/client", reference.split(/[?#]/)[0]));
    if (!resource.startsWith("dist/client/") || !available.has(resource)) {
      throw new Error(`桌面界面资源不存在或超出界面目录：${reference}`);
    }
    assets.push(resource);
  }
  if (!assets.some((asset) => asset.endsWith(".js")) || !assets.some((asset) => asset.endsWith(".css"))) {
    throw new Error("桌面界面入口缺少 JavaScript 或样式文件引用");
  }
  return assets;
}
