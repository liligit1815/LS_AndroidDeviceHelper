import test from "node:test";
import assert from "node:assert/strict";
import { verifyRendererEntry } from "../../scripts/verify-renderer-entry.mjs";

const entries = ["/dist/client/assets/index-test.js", "/dist/client/assets/index-test.css"];
const document = (base = "./") => `<script type="module" src="${base}assets/index-test.js"></script><link rel="stylesheet" href="${base}assets/index-test.css">`;

test("desktop entry resolves scripts and styles inside the archive on either host", () => {
  assert.deepEqual(verifyRendererEntry(document(), entries), entries.map((entry) => entry.slice(1)));
  assert.deepEqual(verifyRendererEntry(document(), entries.map((entry) => entry.replaceAll("/", "\\"))), entries.map((entry) => entry.slice(1)));
});

test("desktop entry rejects root-relative URLs that caused the Windows blank window", () => {
  assert.throws(() => verifyRendererEntry(document("/"), entries), /必须使用相对路径/);
  for (const base of ["https://example.com/", "file:///C:/", "//example.com/", "C:/"]) {
    assert.throws(() => verifyRendererEntry(document(base), entries), /必须使用相对路径/);
  }
});

test("desktop entry rejects missing and escaping resources even when bundles exist", () => {
  assert.throws(() => verifyRendererEntry(document(), entries.slice(0, 1)), /资源不存在/);
  assert.throws(() => verifyRendererEntry(document("../"), entries), /超出界面目录/);
  assert.throws(() => verifyRendererEntry('<div id="root"></div>', entries), /入口缺少/);
});
