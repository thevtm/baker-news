export type User = { id: number; username: string };

/** The input and output of every action of this service. */
export interface UsersActions {
  "users.getMany": { params: { ids: number[] }; result: User[] };
  "users.signIn": { params: { username: string }; result: User };
}

/** The data of every event that this service sends. */
export interface UsersEvents {
  /** The users service may have saved messages in its outbox. Tells its worker to send them now. */
  "users.messagesSaved": object;
}

/** The data of every message that this service stores in a channel. */
export interface UsersMessages {
  /** Someone signed in for the first time. */
  "users.created": User;
}
