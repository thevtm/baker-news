import { HydrationScript } from "@solidjs/web";
import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/solid-router";
import { Loading } from "solid-js";

import { Header } from "#web/components/header.tsx";
import { followUserChanges, loadOrKeep } from "#web/components/user-changes.ts";
import { getCurrentUser } from "#web/server/functions.ts";

import styles from "#web/styles.css?url";

// Lets you call the services from the browser's console in development. The build removes this line.
if (import.meta.env.DEV && !import.meta.env.SSR) void import("#console/client.ts");

const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><text y=".9em" font-size="90">🥖</text></svg>`;

export const Route = createRootRoute({
  loader: (context) => loadOrKeep(context, async () => ({ user: await getCurrentUser() })),
  head: () => ({
    meta: [{ name: "viewport", content: "width=device-width, initial-scale=1" }, { title: "Baker News" }],
    links: [
      { rel: "stylesheet", href: styles },
      { rel: "icon", href: `data:image/svg+xml,${encodeURIComponent(icon)}` },
    ],
  }),
  component: RootPage,
});

function RootPage() {
  const data = Route.useLoaderData();
  followUserChanges(() => data().user?.id);

  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <HydrationScript />
      </head>
      <body class="bg-gray-100 font-sans text-gray-600 antialiased lg:my-2 lg:text-sm">
        <HeadContent />
        <Loading>
          <Header user={data().user} />
          <main class="container mx-auto bg-orange-100">
            <Outlet />
          </main>
          <footer class="container mx-auto flex justify-center bg-orange-200 py-4">
            © {new Date().getFullYear()} Baker News Ltda.
          </footer>
        </Loading>
        <Scripts />
      </body>
    </html>
  );
}
