import { CharSet, isAction } from "@antithesishq/bombadil/actions";
import { actions, type Fingerprint, weighted } from "@antithesishq/bombadil/browser";
import {
  clicks,
  hovers,
  inputs,
  lastAction,
  navigation,
  reload,
  scroll,
  viewports,
  waitOnce,
} from "@antithesishq/bombadil/browser/defaults/actions";

import { fields, page } from "./page.ts";

// What Bombadil does. By default it clicks every link and button equally often. The list of posts has more than a
// hundred of them, so it would almost never sign in or write anything.

const clicksOn = (matches: (target: Fingerprint) => boolean) =>
  clicks.filter((action) => isAction(action, "Click") && matches(action.Click.fingerprint));

const isField = ({ tag }: Fingerprint) => tag === "input" || tag === "textarea";
const isVote = ({ accessibleName }: Fingerprint) => accessibleName?.startsWith("Vote ") ?? false;
const hasText = (target: Fingerprint, ...texts: string[]) => texts.includes(target.textContent?.trim() ?? "");
const isSubmitButton = (target: Fingerprint) => hasText(target, "Add Comment", "Reply") || isSignInOrSubmit(target);
const isSignInOrSubmit = (target: Fingerprint) => target.tag === "button" && hasText(target, "Submit");
const isSignOut = (target: Fingerprint) => hasText(target, "Sign Out");
const isSignIn = (target: Fingerprint) => target.tag === "a" && hasText(target, "Sign In", "Sign in");
const isSubmitLink = (target: Fingerprint) => target.tag === "a" && hasText(target, "Submit");
const isOther = (target: Fingerprint) =>
  ![isField, isVote, isSubmitButton, isSignOut, isSignIn, isSubmitLink].some((matches) => matches(target));

const isFormPage = () => page.current.hasHeading; // only the pages to sign in and to submit have one

/** Text that is right for the field, or only just wrong. Random text is almost never a username or a link. */
const usefulText = actions(() => {
  const field = fields.current.find(({ isFocused }) => isFocused);
  if (!field || field.value) return [];
  switch (field.name) {
    case "Username":
      // The last one is as long as allowed, with the widest letter. "alice" has posts and votes from the start.
      return [
        { TypeText: { text: { Regexp: "[a-zA-Z0-9_.-]{3,32}" } } },
        { TypeText: { text: { CharSet: CharSet.fromLiterals("alice", "ALICE", "bob", "W".repeat(32)) } } },
        { TypeText: { text: { Regexp: "[a-z]{1,2}|[a-z]{33,40}|[a-z]{3,10}[é!/ ][a-z]{1,5}" } } },
      ];
    case "Title":
      return [{ TypeText: { text: { Text: [5, 255] } } }, { TypeText: { text: { Regexp: "W{5,255}|[a-z]{1,4}" } } }];
    case "Link":
      return [
        { TypeText: { text: { Regexp: "https?://[a-z]{1,60}\\.example/[a-z0-9/?=&#%]{0,80}" } } },
        { TypeText: { text: { Regexp: "(javascript|ftp|mailto|data):[a-z(),/]{1,20}" } } },
      ];
    default:
      return [{ TypeText: { text: { Text: [1, 2_100] } } }, { TypeText: { text: { Regexp: "W{1,300}" } } }];
  }
});

/** Whether the page still has to react to a click. That takes milliseconds, unless something is broken. */
const isReacting = () => {
  const { isBusy, focused, user, alerts } = page.current;
  const hasSent = focused === "Submit" && alerts.length === 0 && fields.current.every((field) => field.isAccepted);
  return isBusy || hasSent || (focused === "Sign Out" && user !== null);
};
const hasWaited = () => lastAction.current === "Wait";
const wait = actions(() => ["Wait"]);

const phone = actions(() => [{ SetViewport: { width: [320, 430], height: [500, 900] } }]);

export const use = weighted([
  [40, clicksOn(isVote)],
  [40, clicksOn(isField)],
  [40, clicksOn(isSubmitButton)],
  // The pages with only a form have few other links. Clicking those often would leave the form before it is filled in.
  [20, clicksOn(isOther).when(() => !isFormPage())],
  [15, clicksOn(isOther).when(isFormPage)],
  [10, clicksOn(isSubmitLink).when(() => !isFormPage())],
  [20, clicksOn(isSignIn).when(() => page.current.user === null)],
  [2, clicksOn(isSignOut)],
  [15, clicksOn(isSignOut).when(() => fields.current.some(({ value }) => value))], // must not lose the text
  [150, usefulText],
  [20, inputs],
  [10, hovers],
  [20, scroll],
  [10, navigation],
  [4, reload],
  [3, viewports],
  [3, phone],
  [1, waitOnce],
  // Half of the time, do something else before the page has reacted. Otherwise wait, so that the rules can notice if it
  // never does.
  [400, wait.when(() => isReacting() && !hasWaited())],
  [20_000, wait.when(() => isReacting() && hasWaited())],
]);
