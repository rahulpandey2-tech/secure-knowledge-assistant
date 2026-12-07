/**
 * The one and only reply for "nothing found". A missing document, a restricted document
 * and a question with no answer all return exactly this text, so the reply never reveals
 * whether a restricted document exists.
 */
export const NOT_FOUND_MESSAGE =
  "I don't know. I couldn't find an answer to that in the documents available to you.";

export const UNAUTHORIZED_BODY = { error: "unauthorized" } as const;
