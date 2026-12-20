# baker-news

![Screenshot of baker-news](https://github.com/thevtm/baker-news/blob/master/baker-news-go/docs/screenshots/index.png?raw=true)

A hacker news clone that I made while learning Go.

## Acknowledgements

- This project's main motivation is to be an environment to help me learn Go and try new things.
- I intentionally didn't bother with things like security in order to speed up development.
- I tried to follow the "standard" Go project structure but not too strictly.
- Someone wrote about how they only used one single git command `git add --all && git commit -m "yolo 😎" && git push`, so I decided to try it.
- I tried making it "portable" | "easy to install". You should only need [mise](https://mise.jdx.dev/) and [Podman](https://podman.io/) (with `podman compose`) to run everything; mise installs Go, and `templ`, `sqlc`, `goose` and `air` run through `go tool` / `go run`.
- I've used Jupyter notebooks to help with development in other languages but the kernels for Go are all broken. I've also tried interpreters but they are also not good enough.

## Usage

### Tooling

Go is pinned in [mise.toml](mise.toml), which also sets the database variables (`DATABASE_URI`, `GOOSE_*`).
You also need [Podman](https://podman.io/) (with `podman compose`). With [mise](https://mise.jdx.dev/) installed:

```sh
mise trust && mise install # install the pinned Go version
mise run setup             # download modules, start services, create and migrate the database
mise run dev               # run the application in watch mode
```

`mise run setup` doesn't seed the database. Run `mise run seed` to fill it with fake data.

Other tasks (`mise tasks` lists them all):

```sh
mise run db:tidy         # create, migrate, dump the schema and generate sqlc code
mise run goose -- status # run any goose command against the database
mise run audit           # tests, vet, staticcheck and govulncheck
mise run db-down         # stop the services
```

### Services

| Service        | URL                                       |
| -------------- | ----------------------------------------- |
| Application    | <http://localhost:8080/>                  |
| Postgres       | `localhost:5432` (`postgres`/`password`)  |
| pgAdmin        | <http://localhost:50080/>                 |
| Redis Insight  | <http://localhost:55540/> (Redis address: `redis:6379`) |
| Dapr Dashboard | <http://localhost:58080/>                 |
| Zipkin         | <http://localhost:59411/>                 |

## Project Structure

Read the `mise.toml` (`mise tasks`) and the `docker-compose.yml` to understand how the project is put together.

```
.
├── app - Contains Web Application Code
├── cmd - Entry point for applications / scripts
│   ├── app-configuration-sync - script to update DAPR configuration
│   ├── baker-news - Web application
│   ├── db-utils - script to help with database management
│   └── seed - script to seed database with fake data
├── commands - Operations that mutate the domain
├── docker-compose - Dev environment docker-compose related things
│   ├── dapr
│   ├── gonb - Jupyter notebook kernel (not used anymore)
│   ├── pgadmin
│   ├── postgres
│   ├── redis
│   └── redis-insight
├── docs
│   └── screenshots
├── events - Domain events definitions
├── notebooks - I tried playing around with notebooks but I wasn't satisfied
├── scratch - Throwaway stuff
├── state - State (database) queries, models and migrations
│   ├── seed
│   └── sql
│       └── migrations
└── worker - Contains async worker code
```

## Learning Resources

- [Go by Example](https://gobyexample.com/)
- [How to shutdown a Go application gracefully](https://josemyduarte.github.io/2023-04-24-golang-lifecycle/)
- [Parse, don’t validate](https://lexi-lambda.github.io/blog/2019/11/05/parse-don-t-validate/)
