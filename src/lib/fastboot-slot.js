export function defaultFastbootSlot(currentSlot) {
  const normalized = String(currentSlot ?? "").trim().toLowerCase().replace(/^_/, "");
  return normalized === "a" || normalized === "b" ? normalized : "";
}
