import z from "@deepseek-ai/schemastery";
// src/index.ts
const inject = [];
const Config = z.object({
	enabled: z.boolean().default(true),
	dataDir: z.string().default(""),
	activeTenant: z.string().default("default")
});
function apply(ctx, config = {}) {
	return () => {};
}
export { Config, apply, inject };
