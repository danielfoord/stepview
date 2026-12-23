# Contributing

Bug reports, ideas and pull requests are welcome. For anything bigger than a fix, open an
issue first, so that we can agree on the approach before you put work into it.

## Reporting a bug

Say what you did, what you expected and what happened, with your system and its version. If a file
doesn't open or looks wrong, attach it, or a smaller one that shows the same problem. Issues
are public: don't attach files that you may not share. `devbox run inspect model.step` prints
what StepView makes of a file, which often helps when you can't share it.

Security problems: see [SECURITY.md](SECURITY.md).

## Set-up

You need macOS with the Xcode command line tools and [Devbox](https://www.jetify.com/devbox),
which brings the right versions of Node and Rust.

```sh
git clone https://github.com/danielfoord/stepview.git
cd stepview
devbox run test     # the first run also installs everything
devbox run dev      # the app, reloading as you edit
```

The [README](README.md#development) has the ways to look at a model without the app window and a
map of the source.

## Pull requests

- Branch off `main`, and keep to one change per pull request.
- Run `devbox run test` before you push. GitHub only runs the tests, on Linux: macOS and Windows have their turn
  every Monday and at a release. After a change to how releases are made, start the Release workflow by hand on your branch.
- Add tests for logic. Tests sit next to the code: `*.test.ts` for the page, `mod tests` in Rust.
- For changes to the interface, add screenshots in the light and the dark theme.
- Colours are variables at the top of `src/styles.css`; a test fails on any other.
- Titles follow [Conventional Commits](https://www.conventionalcommits.org), such as
  `feat: export the parts list` or `fix: keep the zoom when a file reloads`. Pull requests are
  squashed, so the title becomes the commit.
- Only add model files that you made yourself or that may be redistributed, and keep them small.

## Releasing

For maintainers. Versions follow [Semantic Versioning](https://semver.org).

Once, before the first release: `devbox run update-key`. It makes the key that updates are signed with, gives it to
GitHub as a secret, and writes its public half to `src-tauri/tauri.conf.json`, to be merged. **Keep the key and its
password somewhere safe outside GitHub.** Installed apps accept nothing else, so if it is lost, everyone has to
install the next version by hand. Without a key no release is made.

If a release fails with "Wrong password for that key", run `devbox run update-password`. It tries the password on the
key, then gives GitHub both again.

1. `devbox run version 0.2.0` sets the version. Merge that as a pull request, `chore: release 0.2.0`.
2. [Publish a release](https://github.com/danielfoord/stepview/releases/new) with the new tag `v0.2.0` on `main`, and the title
   `StepView 0.2.0`. The text can stay empty. Publishing makes the tag: don't push one yourself.
3. GitHub tests and builds the app for macOS, Windows and Linux, starts each one, and puts the files and their
   checksums on the release. Below your text it adds what is new, from the titles of the merged pull requests
   (`cliff.toml`). `devbox run changelog` shows that beforehand.
4. Until all of it is there, the release is a pre-release. Then it becomes the latest one, and installed apps offer it.
   Tick "Set as a pre-release" yourself to try it first: it stays one until you untick that.

If a build fails, it stays a pre-release without files, which no app offers. Run the failed jobs again, or delete the
release and its tag, fix the problem and publish it again. Once it was the latest one, make a new version instead.

By contributing you agree that your work is under the [MIT licence](LICENSE) of the project.
