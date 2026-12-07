# Security

## Reporting

Please do not open a public issue for a security problem. Report it privately through
GitHub's **Security → Report a vulnerability** on this repository, or contact the maintainer
listed on the repository profile.

Include the browser version, the page type, and enough detail to reproduce it.

## Scope

In scope:

- Sending data to a host the user did not approve
- Reading or exfiltrating cookies, tokens or account credentials
- Executing remote code, or treating a model response as code
- Bypassing the provider-permission check

Out of scope:

- YouTube changing its DOM and breaking comment detection
- Judgement quality of a language model you configured yourself
- Cost incurred on your own provider account

## Design commitments

- No remote code. Every executable line is bundled in this repository.
- No analytics, telemetry, advertising or accounts.
- The API key is stored locally and sent only to the provider origin the user granted.
- Exporting settings never includes the API key.
- Nothing is posted, liked or hearted without a user click.
