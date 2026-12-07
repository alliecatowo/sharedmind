// Next embeds these two public values from the selected Wrangler environment.
export const webOrigin = process.env.NEXT_PUBLIC_SHAREDMIND_ORIGIN!;
export const webEnvironment = process.env.NEXT_PUBLIC_SHAREDMIND_ENVIRONMENT as "development" | "staging" | "production";
