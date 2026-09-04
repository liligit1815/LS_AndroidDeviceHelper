import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const BinaryXmlParser = require("app-info-parser/src/xml-parser/binary");
const MAX_ICON_BYTES = 2 * 1024 * 1024;
const MAX_RESOURCE_DEPTH = 12;

function escapeXml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function attribute(node, name) {
  return node?.attributes?.find((entry) => entry?.name === name) ?? null;
}

function typedValue(attributeValue) {
  return attributeValue?.value ?? attributeValue?.typedValue?.value ?? null;
}

function floatFromRawBits(value) {
  if (!Number.isInteger(value)) return null;
  const bytes = Buffer.allocUnsafe(4);
  bytes.writeUInt32LE(value >>> 0, 0);
  const result = bytes.readFloatLE(0);
  return Number.isFinite(result) ? result : null;
}

function numericAttribute(node, name, fallback = null) {
  const item = attribute(node, name);
  const value = typedValue(item);
  if (item?.typedValue?.rawType === 4) return floatFromRawBits(value) ?? fallback;
  if (value && typeof value === "object" && Number.isFinite(value.value)) return value.value;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function resourceIdFrom(value) {
  if (Number.isInteger(value) && value > 0x00ffffff) return value >>> 0;
  const match = String(value ?? "").match(/^resourceId:0x([0-9a-f]+)$/i);
  return match ? Number.parseInt(match[1], 16) >>> 0 : null;
}

function colorFromAttribute(item) {
  const value = typedValue(item);
  const type = item?.typedValue?.type;
  const raw = String(value ?? "").replace(/^#/, "").toLowerCase();
  if (!/^[0-9a-f]+$/.test(raw)) return null;
  if (type === "rgb8") return `#${raw.padStart(6, "0").slice(-6)}`;
  if (type === "argb8") {
    const argb = raw.padStart(8, "0").slice(-8);
    return `#${argb.slice(2)}${argb.slice(0, 2)}`;
  }
  if (type === "rgb4") {
    const rgb = raw.padStart(3, "0").slice(-3);
    return `#${[...rgb].map((part) => part.repeat(2)).join("")}`;
  }
  if (type === "argb4") {
    const argb = raw.padStart(4, "0").slice(-4);
    return `#${[...argb.slice(1)].map((part) => part.repeat(2)).join("")}${argb[0].repeat(2)}`;
  }
  return raw.length === 6 ? `#${raw}` : raw.length === 8 ? `#${raw.slice(2)}${raw.slice(0, 2)}` : null;
}

function bitmapMimeType(fileName, data) {
  if (data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (data.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))) return "image/jpeg";
  if (data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  const extension = path.extname(fileName).toLowerCase();
  if (extension === ".png") return "image/png";
  if (extension === ".webp") return "image/webp";
  if ([".jpg", ".jpeg"].includes(extension)) return "image/jpeg";
  return null;
}

function bitmapIcon(apk, fileName) {
  const data = apk.readFile(fileName);
  if (!data || data.length === 0 || data.length > MAX_ICON_BYTES) return null;
  const mimeType = bitmapMimeType(fileName, data);
  if (!mimeType) return null;
  return { fileName, dataUrl: `data:${mimeType};base64,${data.toString("base64")}` };
}

function parseBinaryXml(data) {
  if (!data || data.length === 0 || data.length > MAX_ICON_BYTES) return null;
  const originalDebug = console.debug;
  try {
    // app-info-parser logs Android TYPE_FLOAT values as a debug fallback.
    // Parsing is synchronous, so suppress only this local parser call.
    console.debug = () => {};
    return new BinaryXmlParser(data).parse();
  } catch {
    return null;
  } finally {
    console.debug = originalDebug;
  }
}

function resolveResourceValues(resources, resourceId) {
  try {
    return resources.resolve(resourceId).map((entry) => entry?.value).filter((value) => value !== null && value !== undefined);
  } catch {
    return [];
  }
}

function directColor(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return /^#[0-9a-f]{3,8}$/i.test(normalized) ? normalized : null;
}

function renderPath(node) {
  const pathData = typedValue(attribute(node, "pathData"));
  if (typeof pathData !== "string" || !pathData.trim()) return "";
  const fill = colorFromAttribute(attribute(node, "fillColor")) || "none";
  const stroke = colorFromAttribute(attribute(node, "strokeColor"));
  const fillAlpha = numericAttribute(node, "fillAlpha", 1);
  const strokeAlpha = numericAttribute(node, "strokeAlpha", 1);
  const strokeWidth = numericAttribute(node, "strokeWidth", 0);
  const fillType = Number(typedValue(attribute(node, "fillType"))) === 1 ? "evenodd" : "nonzero";
  return `<path d="${escapeXml(pathData)}" fill="${escapeXml(fill)}" fill-opacity="${fillAlpha}" fill-rule="${fillType}"${stroke ? ` stroke="${escapeXml(stroke)}" stroke-opacity="${strokeAlpha}" stroke-width="${strokeWidth}"` : ""}/>`;
}

function renderVectorChildren(nodes = []) {
  return nodes.map((node) => {
    if (node?.nodeName === "path") return renderPath(node);
    if (node?.nodeName !== "group") return "";
    const rotation = numericAttribute(node, "rotation", 0);
    const pivotX = numericAttribute(node, "pivotX", 0);
    const pivotY = numericAttribute(node, "pivotY", 0);
    const scaleX = numericAttribute(node, "scaleX", 1);
    const scaleY = numericAttribute(node, "scaleY", 1);
    const translateX = numericAttribute(node, "translateX", 0);
    const translateY = numericAttribute(node, "translateY", 0);
    const transform = `translate(${translateX} ${translateY}) translate(${pivotX} ${pivotY}) rotate(${rotation}) scale(${scaleX} ${scaleY}) translate(${-pivotX} ${-pivotY})`;
    return `<g transform="${transform}">${renderVectorChildren(node.childNodes)}</g>`;
  }).join("");
}

function svgDataUrl(svg) {
  if (!svg || Buffer.byteLength(svg) > MAX_ICON_BYTES) return null;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

function renderVector(node) {
  const viewportWidth = numericAttribute(node, "viewportWidth", 512);
  const viewportHeight = numericAttribute(node, "viewportHeight", 512);
  if (!(viewportWidth > 0) || !(viewportHeight > 0)) return null;
  const body = renderVectorChildren(node.childNodes);
  if (!body) return null;
  const alpha = numericAttribute(node, "alpha", 1);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewportWidth} ${viewportHeight}" preserveAspectRatio="xMidYMid meet"><g opacity="${alpha}">${body}</g></svg>`;
}

function embeddedImage(icon) {
  return icon?.dataUrl ? `<image x="0" y="0" width="512" height="512" preserveAspectRatio="xMidYMid meet" href="${escapeXml(icon.dataUrl)}"/>` : "";
}

function referencedIcon(apk, resources, value, state) {
  const resourceId = resourceIdFrom(value);
  if (!resourceId) return null;
  return resolveIconResource(apk, resources, resourceId, state);
}

function renderShape(node) {
  const fill = node?.childNodes?.map((child) => child?.nodeName === "solid" ? colorFromAttribute(attribute(child, "color")) : null).find(Boolean) || "transparent";
  const shape = Number(typedValue(attribute(node, "shape")) ?? 0);
  return shape === 1
    ? `<circle cx="256" cy="256" r="256" fill="${escapeXml(fill)}"/>`
    : `<rect x="0" y="0" width="512" height="512" fill="${escapeXml(fill)}"/>`;
}

function renderLayerItem(apk, resources, item, state) {
  const drawable = referencedIcon(apk, resources, typedValue(attribute(item, "drawable")), state);
  if (drawable) return embeddedImage(drawable);
  return (item?.childNodes || []).map((child) => {
    if (child.nodeName === "shape") return renderShape(child);
    if (child.nodeName === "vector") return embeddedImage({ dataUrl: svgDataUrl(renderVector(child)) });
    return "";
  }).join("");
}

function renderLayerList(apk, resources, node, state) {
  const body = (node?.childNodes || []).filter((child) => child.nodeName === "item").map((item) => renderLayerItem(apk, resources, item, state)).join("");
  return body ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${body}</svg>` : null;
}

function renderAdaptiveIcon(apk, resources, node, state) {
  const layers = ["background", "foreground"].map((name) => node?.childNodes?.find((child) => child.nodeName === name)).filter(Boolean);
  const body = layers.map((layer) => embeddedImage(referencedIcon(apk, resources, typedValue(attribute(layer, "drawable")), state))).join("");
  return body ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${body}</svg>` : null;
}

function xmlIcon(apk, resources, fileName, state) {
  const document = parseBinaryXml(apk.readFile(fileName));
  if (!document) return null;
  const svg = document.nodeName === "vector"
    ? renderVector(document)
    : document.nodeName === "layer-list"
      ? renderLayerList(apk, resources, document, state)
      : document.nodeName === "adaptive-icon"
        ? renderAdaptiveIcon(apk, resources, document, state)
        : null;
  const dataUrl = svgDataUrl(svg);
  return dataUrl ? { fileName, dataUrl } : null;
}

function resolveIconResource(apk, resources, resourceId, state) {
  if (state.depth >= MAX_RESOURCE_DEPTH || state.visited.has(resourceId)) return null;
  const nextState = { depth: state.depth + 1, visited: new Set(state.visited).add(resourceId) };
  const values = resolveResourceValues(resources, resourceId);
  for (const value of values) {
    const nestedId = resourceIdFrom(value);
    if (nestedId) {
      const nested = resolveIconResource(apk, resources, nestedId, nextState);
      if (nested) return nested;
      continue;
    }
    if (typeof value !== "string") continue;
    if (/\.(png|webp|jpe?g)$/i.test(value)) {
      const bitmap = bitmapIcon(apk, value);
      if (bitmap) return bitmap;
    }
    if (/\.xml$/i.test(value)) {
      const rendered = xmlIcon(apk, resources, value, nextState);
      if (rendered) return rendered;
    }
    const color = directColor(value);
    if (color) {
      const dataUrl = svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="${escapeXml(color)}"/></svg>`);
      if (dataUrl) return { fileName: "resource-color", dataUrl };
    }
  }
  return null;
}

export function resolveApkIcon(apk, resources, iconId) {
  if (!Number.isInteger(iconId)) return null;
  return resolveIconResource(apk, resources, iconId >>> 0, { depth: 0, visited: new Set() });
}
