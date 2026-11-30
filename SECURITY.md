# Security policy

## Reporting a vulnerability

Report it privately, not in a public issue, pull request or discussion:

1. Open <https://github.com/rullopat/bazilion/security/advisories/new> (the repository's
   **Security** tab, **Report a vulnerability**). It needs a GitHub account.
2. Say what is affected and how: the Bazilion release (`bazilion --version`), the system, where
   commands run (`BAZILION_BASH_SANDBOX`), the steps that show it, and what someone gains by it.
3. Leave out real keys, tokens and conversations. If the report needs a home to show it, make a
   scratch one (`BAZILION_HOME`).

Only the maintainers see the report. The answer, and the fix when there is one, come on that
advisory; you are credited there unless you ask not to be.

## What is covered

The latest release. A fix ships as a new release, and Bazilion offers it under
**Setup → System**; earlier releases are not patched.

[Security](docs/security.md) says what Bazilion protects and what it does not. What that guide
names as not protected is known, not a vulnerability: with commands on the host
(`BAZILION_BASH_SANDBOX=off`) an Agent acts as you, every token has full access, and what an
Agent reads can steer it. A way around what the guide says is protected is one: reaching the API
without a token, another user of the computer reading your Bazilion home or driving an Agent's
browser, leaving the Docker sandbox by Bazilion's doing, reading a saved secret from the
database alone, a fetch or the browser reaching a private address.

A fault in a dependency (Pi, Playwright, Node.js, a model provider) goes to its own project,
unless Bazilion's use of it is what makes it exploitable.
