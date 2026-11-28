import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeFilename, todayStamp } from "../src/utils/naming.js";

test("sanitizeFilename:非法字符折叠为连字符,首尾连字符去除,空串兜底 x", () => {
  assert.equal(sanitizeFilename("SKU-1001"), "SKU-1001");
  assert.equal(sanitizeFilename("母婴/纸尿裤 L码"), "L");
  assert.equal(sanitizeFilename("!!!"), "x");
  assert.equal(sanitizeFilename("-abc-"), "abc");
});

test("todayStamp:本地日期 YYYYMMDD", () => {
  const now = new Date();
  const expect = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
  assert.equal(todayStamp(), expect);
  assert.equal(todayStamp(new Date(2026, 0, 5, 3, 0, 0)), "20260105");
});
