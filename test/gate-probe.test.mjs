// 门禁探针（临时）：故意失败，验证 required check 真的拦合并、且失败是真问题
import { test } from "node:test";
import assert from "node:assert/strict";
test("门禁探针：故意失败", () => { assert.equal(1, 2, "probe: this must fail the CI"); });
