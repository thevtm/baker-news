import * as fc from "fast-check";

/** Text with characters that often cause trouble, between ordinary ones. */
export const text = (length: { minLength?: number; maxLength: number }) =>
  fc.string({
    ...length,
    size: "max", // or it would only make short texts, whatever the longest length is
    unit: fc.oneof(
      { weight: 8, arbitrary: fc.string({ unit: "grapheme-ascii", minLength: 1, maxLength: 1 }) },
      { weight: 1, arbitrary: fc.string({ unit: "grapheme", minLength: 1, maxLength: 1 }) },
      // Spaces, control characters, half of an emoji, changed text direction, and characters with a meaning elsewhere
      { weight: 1, arbitrary: fc.constantFrom(" ", "\0", "\n", "\r", "\x1b", "\ud83e", "\u202e", "'", "\\", "%", "<") },
    ),
  });

export const vote = fc.constantFrom("up", "down", "none");
