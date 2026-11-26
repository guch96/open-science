# Model Connection Feasibility

This document records the phase-two boundary for model authentication. It deliberately separates
the external Agent that calls OpenScience MCP from the Agent framework that OpenScience uses for
research.

## Supported paths

| Source or choice               | OpenScience path                                                             | Result                                                                             |
| ------------------------------ | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Codex subscription             | `codex` framework, or `open-science-agent` when a Codex harness is available | Re-login or approved file-based import, then validate the target Profile and model |
| Claude subscription            | `claude-code` shared or isolated authentication                              | User login or same-machine shared Profile, then validate the target model          |
| CodeBuddy subscription         | `codebuddy` shared or isolated authentication                                | CodeBuddy CLI login and site/issuer validation are required                        |
| Existing API configuration     | `save_api_provider` with a user-named `apiKeyEnv` or `credentialRef`         | Validate endpoint, protocol, model and permissions without copying a secret        |
| New API key                    | `save_api_provider` without a credential reference                           | OpenScience returns a terminal handoff for hidden local input                      |
| Existing or manual model setup | `list_providers`, `activate_provider`, `open_setup`                          | User chooses the target Profile and activation is rechecked                        |

`list_providers` is discovery only. Saving a provider does not activate it; activation must use the
current Profile, framework and active-selection revision. Opening the Web settings page reports
`launch_requested`, not successful authentication.

## Security and account boundaries

Subscription tokens, OAuth sessions and product-specific credentials are not placed in `.science`
packages, MCP arguments, chat messages or long-lived handoff records. A WorkBuddy desktop Profile
is only a discovery hint; it is not evidence that CodeBuddy CLI can reuse the account. The user must
complete CodeBuddy login and OpenScience must validate the resulting Provider and model.

For API keys, an external Agent may relay non-secret metadata and a credential reference explicitly
named by the user. Otherwise the target-machine terminal handoff is used. The Agent never reads an
external secret store or requests the key in chat.

## Handoff states

Any future subscription or settings handoff must bind the handoff ID to the receiving Profile,
framework, Provider and model. The observable states are `requested`, `user_action_required`,
`completed`, `cancelled`, `expired` and `failed`. Only `completed` means that authentication and
the target model were validated. A browser being opened is not completion; an expired or cancelled
handoff must not silently switch accounts, activate a different model or start a new login.

Handoff metadata is stored as version-1 JSON below the selected Profile's
`.open-science-agent/handoffs` directory. The record contains only the Profile fingerprint,
framework, Provider/model identifiers, the explicitly named non-secret `credentialRef` or
`apiKeyEnv`, state and timestamps. Reads fail closed for malformed or unknown versions; there is no
implicit migration or background cleanup. An expired record is marked when it is read, and explicit
removal is idempotent. Removing the Profile's app-managed data removes these records with it; no
process scan or credential-store cleanup is performed by the handoff helper. A future format change
must add an explicit migration and compatibility test before changing the version literal.

## Evidence boundary

The current repository contains deterministic adapter and provider tests plus non-secret provider
handoff coverage. Real subscription reuse still requires a dedicated account and platform test. In
particular, WorkBuddy desktop login being present does not prove CodeBuddy CLI reuse, and system
keychain state must not be treated as silently importable. Until those tests exist, report the path
as `login_required` or `manual_setup_required`, not `migrated`.
