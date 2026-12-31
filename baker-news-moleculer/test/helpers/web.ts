import { spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { type AddressInfo, createServer } from "node:net";

import type { Page } from "@playwright/test";

import { createChannels, natsUrl } from "#moleculer.config.ts";
import CommentsWorkerService from "#services/comments/comments--worker.service.ts";
import CommentsService from "#services/comments/comments.service.ts";
import PostsWorkerService from "#services/posts/posts--worker.service.ts";
import PostsService from "#services/posts/posts.service.ts";
import UsersWorkerService from "#services/users/users--worker.service.ts";
import UsersService from "#services/users/users.service.ts";

import { startBrokerWith } from "./broker.ts";
import { createTestDatabase } from "./database.ts";
import { deleteStreams } from "./nats.ts";

export type WebApp = Awaited<ReturnType<typeof startWebApp>>;

export async function findFreePort() {
  const server = createServer().listen(0);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

const SESSION_SECRET = "test-secret";

const productionServer = ["srvx", "serve", "--prod", "--static", "../client", "dist/server/server.js"];
export const developmentServer = ["vite", "dev"];

/**
 * Runs the web app in its own process, with real services and an empty database. Uses the built app, as in production,
 * unless you pass `developmentServer`.
 */
export async function startWebApp([command, ...args] = productionServer) {
  // A new namespace keeps it apart from the services of the running app
  const namespace = `test-${randomUUID()}`;
  const database = await createTestDatabase();
  const transporter = { type: "NATS", options: { url: natsUrl } } as const;
  const options = { namespace, transporter, middlewares: [createChannels()] };
  const all = [
    PostsService,
    PostsWorkerService,
    UsersService,
    UsersWorkerService,
    CommentsService,
    CommentsWorkerService,
  ];
  const services = await startBrokerWith(options, database.url, ...all);

  const port = await findFreePort();
  const url = `http://localhost:${port}`;
  const web = spawn(`node_modules/.bin/${command}`, args, {
    cwd: "web",
    env: {
      ...process.env,
      PORT: String(port),
      NAMESPACE: namespace,
      SESSION_SECRET,
      VITE_CACHE_DIR: "node_modules/.vite-test",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });

  async function stop() {
    if (web.exitCode === null) {
      web.kill();
      await once(web, "exit");
    }
    await services.stop();
    await deleteStreams(namespace);
    await database.drop();
  }

  while (!(await fetch(url).catch(() => null))) {
    if (web.exitCode !== null) {
      await stop();
      throw new Error("The web app stopped");
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  // Moleculer tells the other nodes about a new service up to a second later. Until then, they send it no events
  await services.waitForServices("web", 5_000);

  return { url, db: database.db, databaseUrl: database.url, services, stop };
}

/** Returns a cookie that the web app accepts, for example one that expires soon. */
export function sessionCookie(session: { userId: number; expiresAt: number }) {
  const payload = Buffer.from(JSON.stringify(session)).toString("base64url");
  const signature = createHmac("sha256", SESSION_SECRET).update(payload).digest("base64url");
  return { name: "baker_news_session", value: `${payload}.${signature}` };
}

/** Signs in as this user, and creates the account if it doesn't exist. */
export async function signIn(page: Page, app: WebApp, username: string) {
  // Waits for the scripts, which send the form
  await page.goto(`${app.url}/sign-in`, { waitUntil: "networkidle" });
  await page.getByLabel("Username").fill(username);
  // Not a click, which would leave the mouse over the next page
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Sign Out" }).waitFor();
}
