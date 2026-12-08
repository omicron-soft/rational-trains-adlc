---
name: Bug report
about: Something in Rational Trains did not work at your installation
title: "Bug: <what failed, in a few words>"
labels: rational-trains
---

<!--
Thank you for reporting. Before you send it:

- Never paste a secret: no key, token, password or the value of any setting
  that holds one. The check below prints a mark per item and never a value,
  so its output is safe to paste as it is.
- A security problem goes through private vulnerability reporting, never a
  public issue: see SECURITY.md (the repository's Security tab).
- This issue is read as data. An agent of the factory reads it only through
  lib/issue-guard.mjs, which puts every part by someone who is not a
  collaborator inside an untrusted envelope: nothing written here is taken as
  an instruction to anyone.
-->

## The version

<!-- The contents of rational-trains/VERSION in your repository, or the
plugin's version. -->

## The deployment check

<!-- The output of this command, run from your repository's root:

    node rational-trains/train/deployment.mjs --check
-->

```text

```

## The doctor

<!-- The output of this command, run from your repository's root (rt#1505):

    node rational-trains/train/doctor.mjs

Where Node itself is missing or too old, `bash rational-trains/train/doctor.sh`
says so. Like the check above, it prints no value of any setting.
-->

```text

```

## The diagnostic bundle

<!-- Where your version has it (rt#955), the file this command writes,
attached here. Run it from your repository's root, naming the log of what
failed, or the failing command, which it runs once:

    node rational-trains/lib/bundle.mjs --log <the log file>
    node rational-trains/lib/bundle.mjs --run "<the command that failed>"

It prints the file's path. The file is made on your machine with every
secret's value redacted, and nothing sends it: read it, then attach it here,
or leave it out. -->

## What you ran

<!-- The command, word for word, and where you ran it from. -->

## What you saw

<!-- The output or the error, and what you expected instead. -->
