# Code signing policy

The Kurumi desktop app is free software, built in the open. This page
says who may put a signature on it and how a signed file comes about, so
that a signature on a Kurumi installer means something.

## Windows

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

- The installer is built by GitHub Actions from the public repository,
  [`raskell-io/kurumi`](https://github.com/raskell-io/kurumi), on
  GitHub's own machines. The build is `.github/workflows/desktop.yml`;
  nobody's computer is involved.
- Only a release is signed: a commit on `main` with a version tag
  (`v0.16.1`). The workflow hands the installer it just built to SignPath,
  which checks where it came from.
- Every signing is approved by a person (see below) before SignPath
  signs. Until then the release carries the unsigned installer, and its
  notes say so.
- The signed file is the one the workflow built, with a signature added:
  nothing else is changed. The workflow checks the signature before it
  puts the file on the release.

A Windows installer of Kurumi that is not signed by SignPath Foundation,
or that you did not get from the
[releases page](https://github.com/raskell-io/kurumi/releases) or
[kurumi.raskell.io](https://kurumi.raskell.io/welcome), is not ours.

## macOS and Linux

The Mac app is signed with an Apple Developer ID and notarized by Apple
once that is set up; until then it is not signed, and the release notes
say how to open it. AppImages for Linux are not signed.

## Who does what

Kurumi is maintained by one person, who holds all three roles. Changes
from others come in as pull requests and are reviewed before they are
merged.

| Role | Who |
|------|-----|
| Authors (may change the code) | [Raffael Schneider](https://raskell.io/about/) |
| Reviewers (review changes from others) | Raffael Schneider |
| Approvers (approve each signing) | Raffael Schneider |

The accounts used for this are protected with two-factor sign-in.

## Privacy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

In Kurumi's case that means: your notes stay on your device. They leave
it only for the storage you set up for sync, and for the AI service you
give a key for, when you use it. The app asks GitHub for the latest
version only when you open Settings → Desktop app. There is no account,
no analytics and no telemetry. The details are in
[Privacy & security](privacy-security.md).

## Reporting a problem

If a file signed as Kurumi does something it should not, or you find one
that did not come from the places above, please
[open an issue](https://github.com/raskell-io/kurumi/issues) or write to
the maintainer. A signature that was misused can be revoked.
