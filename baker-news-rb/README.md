# Baker News (Ruby on Rails)

*Work in progress.* A Hacker News clone built while learning Ruby on Rails.

## Stack

- Ruby 4.0.1 (see [.ruby-version](.ruby-version)), [Rails 8](https://rubyonrails.org/), Puma
- [Hotwire](https://hotwired.dev/) (Turbo + Stimulus), Tailwind CSS
- MySQL, [Solid Queue](https://github.com/rails/solid_queue)

## Running

```sh
docker compose up --detach # start MySQL and phpMyAdmin
bin/setup                  # install gems, prepare the database and start the dev server
bin/dev                    # start the dev server later (Rails + Tailwind watcher)
```

## Services

| Service    | URL                                  |
| ---------- | ------------------------------------ |
| App        | <http://localhost:3000/>             |
| phpMyAdmin | <http://localhost:50080/>            |
| MySQL      | `localhost:3306` (`root`/`password`) |

## Tests

```sh
bin/rails test
```
