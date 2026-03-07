if (Deno.env.get("NODE_ENV") !== "test") {
  throw new Error("Tests must be run with NODE_ENV=test");
}

export const disable_leaks_test_options = {
  sanitizeResources: false,
  sanitizeOps: false,
};
