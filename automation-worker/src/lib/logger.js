// Minimal structured logger for job start, completion, and error reporting.
const formatError = (error) => (error instanceof Error ? error.message : String(error));

export const log = {
    start: (ctx = {}) => console.log("[START]", ctx),
    done: (ctx = {}) => console.log("[DONE]", ctx),
    info: (where, ctx = {}) => console.log("[INFO]", where, ctx),
    warn: (where, ctx = {}) => console.warn("[WARN]", where, ctx),
    error: (where, error, ctx = {}) => console.error("[ERROR]", where, formatError(error), ctx)
};
