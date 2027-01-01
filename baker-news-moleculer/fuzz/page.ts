import { extract } from "@antithesishq/bombadil/browser";

// What the rules know about the page. Bombadil runs these functions in the browser after every step, so they can use
// only what is inside them, and return only plain data.

export type Item = (typeof items.current)[number];

/** The posts and comments on the page, in order. */
export const items = extract(({ document }) => {
  const upButtons = [...document.querySelectorAll("button[aria-label='Vote up']")];
  return upButtons.map((upButton) => {
    const buttons = [...upButton.parentElement!.querySelectorAll("button")];
    const element = upButton.parentElement!.parentElement!;
    // The line with the score, the author and the age
    const details = [...element.querySelectorAll("div")].findLast((div) => div.textContent.includes(" points by "));
    const commentsLink = element.querySelector("a[href^='/post/']");
    const text = element.querySelector(commentsLink ? "a" : "p:not([role])")?.textContent ?? "";
    const replyButton = element.querySelector("button[aria-expanded]");
    const author = details?.textContent.match(/ points by (\S+)/)?.[1] ?? "";
    return {
      kind: commentsLink ? "post" : "comment",
      // Comments show no ID, so two comments with the same author and text have the same key
      key: commentsLink?.getAttribute("href") ?? `${author}: ${text}`,
      text,
      author,
      details: details?.textContent ?? "",
      link: commentsLink && element.querySelector("a")!.getAttribute("href"),
      score: Number(details?.textContent.match(/^-?\d+/)?.[0]),
      commentCount: Number(commentsLink?.textContent.match(/^\d+/)?.[0]),
      voteButtons: buttons.map((button) => {
        const { left, top, right, bottom } = button.getBoundingClientRect();
        const isPressed = button.ariaPressed === "true";
        return { value: button === upButton ? 1 : -1, isPressed, left, top, right, bottom };
      }),
      isVoting: buttons.some((button) => button.disabled),
      isReplyOpen: replyButton?.ariaExpanded === "true",
      isReplyFieldShown: Boolean(element.parentElement?.querySelector("textarea")?.checkVisibility()),
    };
  });
});

/** The fields in which people type, in order. */
export const fields = extract(({ document }) => {
  return [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].map((field) => ({
    name: field.ariaLabel,
    value: field.value,
    isFocused: field === document.activeElement,
    // The browser refuses to send an empty field, or a link that isn't one
    isAccepted: field.validity.valid,
  }));
});

export const page = extract(({ document, window }) => {
  const texts = (selector: string) => [...document.querySelectorAll(selector)].map(({ textContent }) => textContent);
  const header = document.querySelector("header");
  const heading = document.querySelector("h1")?.textContent;
  const isPost = document.querySelector("ol[aria-label=Comments]") !== null;
  const isList = document.querySelector("main ol") !== null;
  return {
    // Bombadil blocks the links to other websites, and the browser then shows its own error page
    isOutside: window.location.protocol === "chrome-error:",
    /** The address can already be that of the next page while this one is still on the screen. */
    address: window.location.pathname + window.location.search,
    hasHeading: heading !== undefined,
    shown: heading ?? (isPost ? "post" : isList ? "list" : "other"),
    /** Only the first page of comments has a form for a new one, or asks you to sign in to get it. */
    hasCommentForm: document.querySelector("textarea[name=content], main p a[href='/sign-in']") !== null,
    /** The link to the post above the comments. */
    post: (isPost && document.querySelector("main a[href^='/post/']")?.getAttribute("href")) || null,
    /** Changes when the browser loads a page, but not when the app shows another one. */
    loadedAt: window.performance.timeOrigin,
    time: window.performance.timeOrigin + window.performance.now(),
    title: document.title,
    parts: ["header", "main", "footer"].map((name) => document.querySelectorAll(name).length),
    headerActions: [...(header?.querySelectorAll("a, button") ?? [])].map(({ textContent }) => textContent),
    /** The username in the header, or null if nobody is signed in. */
    user: header?.querySelector(".truncate")?.textContent ?? null,
    messages: texts("main p:not(li p)"),
    alerts: texts("[role=alert]").filter(Boolean),
    hasMore: texts("main a").includes("More"),
    focused: document.activeElement?.tagName === "BUTTON" ? document.activeElement.textContent : null,
    isBusy: document.querySelector("main button:disabled") !== null,
    /** How many pixels are outside the window, on the right. */
    hiddenWidth: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    // A symbol alone, such as ▲, says too little
    withoutName: [...document.querySelectorAll("button, input, textarea")]
      .filter((element) => !/\p{Letter}/u.test(element.ariaLabel ?? element.textContent))
      .map(({ outerHTML }) => outerHTML),
  };
});
