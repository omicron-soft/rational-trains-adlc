# Security policy

## Reporting a vulnerability

Report a vulnerability in Rational Trains privately, in the public repository
[`omicron-soft/rational-trains-adlc`](https://github.com/omicron-soft/rational-trains-adlc),
through **GitHub's private vulnerability reporting**: its
[**Security** tab](https://github.com/omicron-soft/rational-trains-adlc/security),
then **Report a vulnerability**
([the form](https://github.com/omicron-soft/rational-trains-adlc/security/advisories/new)).
The report reaches the maintainers alone, and stays private until a fix is
released.

**Until that form is switched on**, the Security tab shows no **Report a
vulnerability** button, and the form's link does not open. Send the report by
email to **dev@omicron.software** instead, with `Security:` at the start of the
subject. It reaches the maintainers alone too.

**Never report a vulnerability in a public issue**, a discussion or a pull
request: everything there is public at once, to anyone.

Say in the report:

- the version (`rational-trains/VERSION` in your repository, or the plugin's);
- what an attacker can do, and what they need first;
- the steps that show it, as small as you can make them.

Never include a real secret, yours or anyone's. Where a step needs one, name
it (`GITHUB_TOKEN`, a Google Cloud service account key) and say where it
lives, never its value.

## What happens next

The maintainers answer where the report came in, in the report itself or by
email, and keep you posted there until the fix is released.

## Supported versions

Only the latest release is supported: a fix ships as a new release, and an
installation takes it with the update (`docs/designs/updating.md`).
