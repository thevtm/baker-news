import { always, eventually, type Formula, next, now } from "@antithesishq/bombadil";
import { isAction } from "@antithesishq/bombadil/actions";
import { lastAction } from "@antithesishq/bombadil/browser/defaults/actions";

import { fields, type Item, items, page } from "./page.ts";

// The rules that the pages must follow, whatever someone does. Bombadil checks every export, and reports it by its name.

// Comes with Bombadil: no errors in the browser's console, and no page that the server answers with an error
export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults/properties";

export { use } from "./actions.ts";

/** How long the page can take to show a result. */
const SECONDS = 2;

const soon = (isTrue: () => boolean) => eventually(isTrue).within(SECONDS, "seconds");

/** Checks something as soon as the page is ready for it. `nothingStaysBusy` makes sure that this happens. */
const once = (isReady: () => boolean, isTrue: () => boolean): Formula =>
  now(() => (isReady() ? isTrue() : next(once(isReady, isTrue))));

/** A rule about the pages of the web app, and not about other websites. */
const alwaysHere = (isTrue: () => boolean) => always(() => page.current.isOutside || isTrue());

/** Remembers something about this step, and then checks a rule about the next one. */
function afterEveryStep<Before>(remember: () => Before, rule: (before: Before) => Formula | boolean) {
  return always(() => {
    const before = remember();
    return next(() => rule(before));
  });
}

const click = () => {
  const action = lastAction.current;
  return action && isAction(action, "Click") ? action.Click : undefined;
};
const hasClicked = (...texts: string[]) => texts.includes(click()?.fingerprint.textContent?.trim() ?? "");
const hasClickedButton = (text: string) => click()?.fingerprint.tag === "button" && hasClicked(text);

const hasClickedVote = () => click()?.fingerprint.accessibleName?.startsWith("Vote ") ?? false;

// The headings of these pages
const SIGN_IN = "Sign in / Register";
const SUBMIT = "Submit a post";

let visit = { key: "", start: 0 };

/**
 * Whether the page has been open for half a second. Someone who comes back to a page first sees what was there before, such as
 * old votes, while the page loads again.
 */
function isSettled() {
  const { address, shown, loadedAt, user, time } = page.current;
  const key = [address, shown, loadedAt, user].join();
  if (key !== visit.key || click()?.fingerprint.tag === "a") visit = { key, start: time };
  return time - visit.start > 500;
}

const snapshot = () => ({
  ...page.current,
  items: items.current,
  fields: fields.current,
  isSettled: isSettled(),
});
type Snapshot = ReturnType<typeof snapshot>;
const isSamePage = (before: Snapshot) =>
  page.current.address === before.address &&
  page.current.shown === before.shown &&
  page.current.post === before.post &&
  page.current.hasCommentForm === before.hasCommentForm &&
  page.current.loadedAt === before.loadedAt;
const valueOf = (name: string, from = fields.current) => from.find((field) => field.name === name)?.value;

// ---- Every page ----

export const everyPageHasHeaderMainAndFooter = alwaysHere(() => page.current.parts.every((count) => count === 1));

export const everyPageHasTitle = alwaysHere(() => page.current.title === "Baker News");

/** The services always run, and every link leads to a page that exists. */
export const noErrorMessages = always(() =>
  [...page.current.messages, ...page.current.alerts].every(
    (text) => !/^(Something went wrong|This page does not exist)/.test(text),
  ),
);

/** On a phone, a long word must not make the page wider than the screen. */
export const noSidewaysScrolling = always(() => page.current.hiddenWidth <= 0);

/** People who use a screen reader hear this name. */
export const everyControlHasName = always(() => page.current.withoutName.length === 0);

export const nothingStaysBusy = always(
  now(() => page.current.isBusy || items.current.some(({ isVoting }) => isVoting)).implies(
    soon(() => !page.current.isBusy && !items.current.some(({ isVoting }) => isVoting)),
  ),
);

// ---- Signing in and out ----

export const headerMatchesUser = alwaysHere(() => {
  const expected = page.current.user === null ? ["Sign In"] : ["Submit", "Sign Out"];
  return page.current.headerActions.slice(1).join() === expected.join();
});

export const signInShowsUsernameOrError = afterEveryStep(snapshot, (before) => {
  const username = valueOf("Username", before.fields)?.trim();
  if (before.shown !== SIGN_IN || !hasClickedButton("Submit") || !username) return true;
  const isValid = /^[a-zA-Z0-9_.-]{3,32}$/.test(username);
  return soon(() => {
    if (page.current.user?.toLowerCase() === username.toLowerCase()) return isValid;
    if (!isSamePage(before)) return true; // went somewhere else before it was done
    return !isValid && page.current.alerts.length > 0;
  });
});

export const signOutWorks = afterEveryStep(snapshot, () => {
  return hasClickedButton("Sign Out") ? soon(() => page.current.user === null) : true;
});

/** Whether a click can still change who is signed in. */
let isUserChanging = false;
let previousUser: string | null = null;

export const reloadKeepsYouSignedIn = always(() => {
  const { user } = page.current;
  if (hasClickedButton("Submit") || hasClickedButton("Sign Out")) isUserChanging = true;
  else if (user !== previousUser || lastAction.current === "Reload") isUserChanging = false;
  previousUser = user;
  if (isUserChanging) return true;
  return next(() => page.current.isOutside || lastAction.current !== "Reload" || page.current.user === user);
});

const isSignedOutAlert = (alert: string) => alert.startsWith("You are signed out");

export const onlySignedOutPeopleAreToldSo = always(
  now(() => page.current.user !== null && page.current.alerts.some(isSignedOutAlert)).implies(
    soon(() => page.current.user === null || !page.current.alerts.some(isSignedOutAlert)),
  ),
);

// ---- Posts and comments ----

/** Such as "12 points by alice 5 minutes ago | 3 comments". Never "NaN points" or "by undefined". */
export const detailsAreReadable = always(() =>
  items.current.every(({ kind, details }) => {
    const end = kind === "post" ? "\\d+ comments" : "reply";
    const author = "([a-zA-Z0-9_.-]{3,32}|unknown user)";
    const age = "(just now|\\d+ (minute|hour|day|month|year)s? ago)";
    return new RegExp(`^-?\\d+ points by ${author} ${age} ?\\| ?${end}$`).test(details.trim());
  }),
);

export const linksOpenWebsites = always(() =>
  items.current.every(({ kind, link }) => kind === "comment" || /^https?:\/\//.test(link ?? "")),
);

export const noPostIsShownTwice = always(() => {
  const posts = items.current.filter(({ kind }) => kind === "post");
  return new Set(posts.map(({ key }) => key)).size === posts.length;
});

export const pagesAreFull = always(() => {
  if (!page.current.hasMore) return true;
  return page.current.shown === "list" ? items.current.length === 30 : items.current.length > 100;
});

/** Highest score first, then newest first. Votes don't move posts until the list loads again. */
export const loadedPostsAreSorted = always(() => {
  if (page.current.shown !== "list" || lastAction.current !== "Reload") return true;
  return items.current.every((post, index) => {
    const above = items.current[index - 1];
    if (!above || above.score > post.score) return true;
    return above.score === post.score && Number(above.key.split("/")[2]) > Number(post.key.split("/")[2]);
  });
});

export const postsStayInPlaceWhileVoting = afterEveryStep(snapshot, (before) => {
  if (before.shown !== "list" || !before.isSettled || !isSamePage(before) || !hasClickedVote()) return true;
  return before.items.map(({ key }) => key).join() === items.current.map(({ key }) => key).join();
});

// ---- Votes ----

const voteOf = ({ voteButtons }: Item) => voteButtons.find(({ isPressed }) => isPressed)?.value ?? 0;
/** Finds the same post or comment in another step. Comments that look alike can't be told apart. */
const findAgain = ({ key }: Item, from = items.current) => {
  const found = from.filter((item) => item.key === key);
  return found.length === 1 ? found[0] : undefined;
};

export const noVoteUpAndDownTogether = always(() =>
  items.current.every(({ voteButtons }) => voteButtons.filter(({ isPressed }) => isPressed).length <= 1),
);

export const signedOutPeopleHaveNoVotes = always(
  now(() => page.current.user === null && items.current.some((item) => voteOf(item) !== 0)).implies(
    soon(() => page.current.user !== null || items.current.every((item) => voteOf(item) === 0)),
  ),
);

/** A click on a vote button presses it, or takes the vote back. If you are signed out, it opens the page to sign in. */
export const voteButtonsWork = afterEveryStep(snapshot, (before) => {
  const point = click()?.point;
  if (!point) return true;
  const isHit = (button: Item["voteButtons"][number]) =>
    point.x >= button.left && point.x <= button.right && point.y >= button.top && point.y <= button.bottom;
  const item = before.items.find(({ voteButtons }) => voteButtons.some(isHit));
  if (!item || item.isVoting || !findAgain(item, before.items)) return true;
  // If the page moved just before the click, for example because a form closed, the click hit something else
  const top = findAgain(item)?.voteButtons[0]?.top;
  if (top !== undefined && top !== item.voteButtons[0]?.top) return true;
  if (before.user === null) return soon(() => page.current.shown === SIGN_IN || !isSamePage(before));

  if (!before.isSettled) return true;
  const { value, isPressed } = item.voteButtons.find(isHit)!;
  const expected = isPressed ? 0 : value;
  const hasLeft = () => !isSamePage(before) || page.current.user !== before.user || !findAgain(item);
  return once(
    () => hasLeft() || !findAgain(item)!.isVoting,
    () => hasLeft() || voteOf(findAgain(item)!) === expected,
  );
});

/** Nobody else votes during the test. So a score changes only with your own vote, and by the same amount. */
export const scoresChangeOnlyByYourVote = afterEveryStep(snapshot, (before) => {
  if (!before.isSettled) return true;
  const settled = before.items.filter((item) => !item.isVoting && findAgain(item, before.items));
  const othersOnly = (item: Item) => item.score - voteOf(item);
  const isRight = () =>
    settled.every((item) => {
      const now = findAgain(item);
      return !now || now.isVoting || othersOnly(now) === othersOnly(item);
    });
  const hasLeft = () => !isSamePage(before) || page.current.user !== before.user;
  return once(
    () => hasLeft() || !items.current.some(({ isVoting }) => isVoting),
    () => hasLeft() || isRight(),
  );
});

/** A page that has just loaded can be a moment behind, until it gets the live scores. */
export const votesSurviveReload = afterEveryStep(snapshot, (before) => {
  if (lastAction.current !== "Reload" || before.items.some(({ isVoting }) => isVoting)) return true;
  const reloaded = snapshot();
  const isRight = () =>
    !isSamePage(reloaded) ||
    page.current.user !== before.user ||
    before.items.every((item) => {
      const now = findAgain(item);
      if (!now || !findAgain(item, before.items)) return true;
      return hasClickedVote() || (voteOf(now) === voteOf(item) && now.score === item.score);
    });
  return soon(isRight);
});

// ---- Writing ----

/** Whether the page says what is wrong. Right input can only fail because you have just signed out. */
const isExplained = (isValid: boolean) => page.current.alerts.some((alert) => !isValid || isSignedOutAlert(alert));

export const newCommentIsShownOrExplained = afterEveryStep(snapshot, (before) => {
  const text = valueOf("Your comment", before.fields)?.trim();
  if (!hasClickedButton("Add Comment") || !text || before.isBusy) return true;
  const isValid = before.user !== null && text.length <= 2_000 && /^[\P{Cc}\t\n\r]*$/u.test(text);
  const isShown = () => items.current.some((item) => item.kind === "comment" && item.text === text);
  return once(
    () => !isSamePage(before) || !page.current.isBusy,
    () => !isSamePage(before) || isExplained(isValid) || (isValid && isShown() && !valueOf("Your comment")),
  );
});

const countComments = () => {
  const [post, ...comments] = items.current;
  const isWhole = page.current.shown === "post" && !page.current.hasMore && !page.current.address.includes("page=");
  return post && isWhole ? { counted: post.commentCount, visible: comments.length } : { counted: 0, visible: 0 };
};

/**
 * The link counts the comments below it. If a page loads right after a new comment, its count can be behind. But a new
 * comment that appears always changes both.
 */
export const commentCountMatchesComments = always(() => {
  const before = { ...snapshot(), ...countComments() };
  return next(() => {
    const { counted, visible } = countComments();
    if (!isSamePage(before) || visible === before.visible || counted === visible) return true;
    return counted - before.counted === visible - before.visible;
  });
});

export const replyButtonMatchesReplyForm = always(() =>
  items.current.every((item) => item.kind === "post" || item.isReplyOpen === item.isReplyFieldShown),
);

export const newPostIsShownOrExplained = afterEveryStep(snapshot, (before) => {
  const title = valueOf("Title", before.fields)?.trim() ?? "";
  const isWebsite = /^https?:\/\/[a-z]+\.example\//.test(valueOf("Link", before.fields) ?? "");
  const isValid = before.user !== null && title.length >= 5 && title.length <= 255 && isWebsite;
  const isAccepted = before.fields.every((field) => field.isAccepted);
  if (before.shown !== SUBMIT || !hasClickedButton("Submit") || !isAccepted || before.isBusy) return true;
  return once(
    () => !page.current.isBusy,
    () => {
      if (isSamePage(before)) return isExplained(isValid);
      const isElsewhere =
        page.current.shown !== "post" || lastAction.current === "Back" || lastAction.current === "Forward";
      return isElsewhere || items.current[0]?.text === title;
    },
  );
});

/** Otherwise you could send it to the wrong post. */
export const textStaysWithItsPost = afterEveryStep(snapshot, (before) => {
  const text = valueOf("Your comment", before.fields);
  return !text || page.current.post === before.post || valueOf("Your comment") !== text;
});

/** Text that you have not sent yet stays when you do something else on the page, such as voting or signing out. */
export const unsentTextStays = afterEveryStep(snapshot, (before) => {
  const action = lastAction.current;
  const isTyping = action !== null && typeof action === "object" && ("TypeText" in action || "PressKey" in action);
  const isSending = before.isBusy || hasClicked("Submit", "Add Comment", "Reply");
  if (!isSamePage(before) || isTyping || isSending || before.shown === SIGN_IN) return true;
  const texts = fields.current.map(({ value }) => value);
  return before.fields.every(({ value }) => !value || texts.includes(value));
});
