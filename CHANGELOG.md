# Changelog

Entries through 0.5.2 were backfilled from the GitHub releases. Later entries are generated from Conventional Commits.

## [0.11.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.10.0...v0.11.0) (2026-12-30)


### ⚠ BREAKING CHANGES

* emit SHA-256 digest of session-id anchor in [MCP] Session ID and fallback user_id ([#90](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/90))
* The apiKey form no longer initializes the module-level @amplitude/analytics-node API. Hosts relying on that side effect must call init themselves or pass their client via amplitude.

### Features

* add MCP elicitation and client capability tracking ([#94](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/94)) ([aeee919](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/aeee91933ee7cf32e551eb0808c0c5f8d55aa99d))
* add model attribution and OAuth telemetry ([#93](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/93)) ([3a93128](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/3a9312899dcca66ed9f2cd71c3ffd97e141e2f8f))
* auto-inject optional rationale parameter with fallback ([#95](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/95)) ([5b4cd8b](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/5b4cd8b0332e1a66d5ba7a8764928e62e3263561))
* **playground:** add sanitized capture harness for client attribution ([#70](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/70)) ([b85dc24](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/b85dc247ac7ce43ef7b5dc3018fdfca6908cac9d))
* read HTTP traceparent header and emit [MCP] Trace ID ([#91](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/91)) ([cc4c7c4](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/cc4c7c42cd07c848fc7bbcf8a9a4deae089e3d16))
* upgrade redaction pipeline for structured payloads ([#92](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/92)) ([b259bc5](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/b259bc579a631770fd377cbee2e4e0e7bc7807d8))


### Bug Fixes

* apply privacy redaction and post-redaction cap to feedback comment ([#88](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/88)) ([72ad850](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/72ad85061ea42673cd6cc308271d65a565b84fac))
* cap [MCP] Error Message at 500 characters after sanitization and redaction ([#86](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/86)) ([e724681](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/e724681476e103af6f872886cdd4bd3b009004c5))
* emit a fixed error message for schema_validation and unrecognized tool-call rejections ([#85](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/85)) ([8426929](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/84269293a2f0fb9476db5e03467a584a922e03c0))
* emit SHA-256 digest of session-id anchor in [MCP] Session ID and fallback user_id ([#90](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/90)) ([0e065a8](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/0e065a83437338cd6b0574d92fd740143424535b))
* redact 13–19 digit Luhn-valid credit card numbers ([#89](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/89)) ([2a3076e](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/2a3076eb85db41d5d13d2d3dffbd2d52f1da5870))
* redact emails immediately followed by digits or underscores ([#87](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/87)) ([0d5b0a1](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/0d5b0a1e8aeea87a41166752cf5f0b8a8371d310))
* use a private @amplitude/analytics-node instance for the apiKey option ([#84](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/84)) ([f9a0ed8](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/f9a0ed8aad62cad9e9513e38d80c170aa681c6b5))

## [0.10.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.9.0...v0.10.0) (2026-11-24)


### Features

* normalize MCP client attribution and report negotiated protocol ([#72](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/72)) ([4f3b3e3](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/4f3b3e3f059070b52ca148790b88bd889e81d18b))

## [0.9.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.8.0...v0.9.0) (2026-11-20)


### Features

* support MCP TypeScript SDK v2 servers ([#64](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/64)) ([8e25c3c](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/8e25c3cac04df735b79b4741a418f8a2b02d2e7e))


### Bug Fixes

* read MCP request context from v1 and v2 servers ([#63](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/63)) ([72330b7](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/72330b7d26c55377519b649d06ef94e74e72e393))

## [0.8.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.7.0...v0.8.0) (2026-11-12)


### Features

* emit error fingerprints and normalized error messages on default events ([#67](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/67)) ([21da0e9](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/21da0e9dd25185ef4aea589cb31fb12841cb8afc))

## [0.7.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.6.0...v0.7.0) (2026-10-27)


### Features

* add resolveIdentity to instrumentServer ([#37](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/37)) ([a5cf734](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/a5cf7345c4896216d99273a4af78f549eae9dc90))

## [0.6.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.5.2...v0.6.0) (2026-10-14)


### Features

* opt-in submit_feedback tool ([#55](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/55)) ([4898c97](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/4898c974a437b598f9a3cbe1ad0f148df702c064))
* Read Codex nested turn ids ([#43](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/43)) ([c0a8a25](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/c0a8a251ae0874ca5c930135bd10feadd51fb140))
* redact PII from free-form event content by default ([#58](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/58)) ([f2f0f24](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/f2f0f243ef1ec8e43bbc6b70b23599e77226993f))
* register submit_feedback on the playground ([#56](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/issues/56)) ([bf94b9c](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/commit/bf94b9ce8d49e90e6fee22b3baaee2060f78c85e))

## [0.5.2](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.4.2...v0.5.2) (2026-10-05)

### Features

* Add tiered tool parameter capture ([#36](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/36))
* Capture client episode correlation metadata ([#39](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/39))
* Add a local MCP playground with an ingestion sink ([#40](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/40))

### Documentation

* Add a porting guide for MCP analytics to other languages ([#38](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/38))

### Miscellaneous

* Publish to npm with trusted publishing ([#42](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/42))

## [0.4.2](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.4.1...v0.4.2) (2026-09-11)

### Bug Fixes

* Derive device ids under a private namespace, not NameSpace_OID ([#31](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/31))
* Fix client name resolution on stateless Streamable HTTP ([#32](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/32))

## [0.4.1](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.4.0...v0.4.1) (2026-08-07)

### Features

* Support SDK 1.21+ tool call rejection reporting ([#29](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/29))
* Add a `rate_limited` error type for HTTP 429 failures ([#28](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/28))

## [0.4.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.3.0...v0.4.0) (2026-07-24)

### Features

* Add the [MCP] Tool Call Rejected event for pre-dispatch failures ([#24](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/24))

### Breaking changes

* Remove error type and source as inputs. Callers classify errors with an error code ([#25](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/25))

## [0.3.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.2.1...v0.3.0) (2026-07-14)

### Features

* Add `setRationale()`, [MCP] Error HTTP Status, and [MCP] Response HTTP Status ([#20](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/20))
* Scope analytics to one `McpServer`, and add `emitAnonymousEvent` ([#21](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/21))

### Documentation

* Add an event reference ([#22](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/22))

## [0.2.1](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/compare/v0.1.0...v0.2.1) (2026-06-30)

### Miscellaneous

* Publish from a merged release pull request ([#18](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/pull/18))

0.2.0 was published to npm and has no git tag, so it is not a separate heading here.

## [0.1.0](https://github.com/amplitude/Amplitude-MCP-Analytics-Node/releases/tag/v0.1.0) (2026-06-25)

### Features

* Initial release.
