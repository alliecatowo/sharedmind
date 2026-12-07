import wrangler from "../../../api/wrangler.json";

const target = process.env.SHAREDMIND_WEB_TARGET ?? "staging";
if (target !== "development" && target !== "staging" && target !== "production") {
  throw new Error("Unknown SHAREDMIND_WEB_TARGET for the install fixture.");
}

export const installTarget = target;
export const installOrigin = target === "development" ? wrangler.vars.ORIGIN : wrangler.env[target].vars.ORIGIN;
