import test from "node:test";
import assert from "node:assert/strict";
import { removeWirelessFavorite, upsertWirelessFavorite, WIRELESS_FAVORITES_LIMIT } from "../../src/lib/wireless-favorites.js";

test("wireless favorites update duplicates and sort by latest connection", () => {
  let favorites = upsertWirelessFavorite([], { host: "192.168.1.2", port: 5555, note: "旧备注", lastConnectedAt: "2026-01-01T00:00:00.000Z" });
  favorites = upsertWirelessFavorite(favorites, { host: "192.168.1.3", port: 5555, lastConnectedAt: "2026-02-01T00:00:00.000Z" });
  favorites = upsertWirelessFavorite(favorites, { host: "192.168.1.2", port: 5555, note: "测试机", lastConnectedAt: "2026-03-01T00:00:00.000Z" });
  assert.equal(favorites.length, 2);
  assert.equal(favorites[0].endpoint, "192.168.1.2:5555");
  assert.equal(favorites[0].note, "测试机");
  assert.equal(removeWirelessFavorite(favorites, "192.168.1.3:5555").length, 1);
});

test("wireless favorites stop at 20 entries", () => {
  let favorites = [];
  for (let index = 0; index < WIRELESS_FAVORITES_LIMIT; index += 1) {
    favorites = upsertWirelessFavorite(favorites, { host: `192.168.1.${index + 1}`, port: 5555 });
  }
  assert.throws(() => upsertWirelessFavorite(favorites, { host: "10.0.0.1", port: 5555 }), (error) => error.code === "FAVORITES_FULL");
});
