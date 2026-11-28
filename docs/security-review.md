# Security review — 29 November 2026

This is a bounded source and dependency review of the current single-card slice,
not a production security certification. The host explicitly selects one owned
project folder. The editor remains trusted to record actual rendered evidence;
MCP cannot record validation or accept proposals. See
[first-slice authority and filesystem limits](first-slice.md).

## Confirmed findings and fixes

| Finding | Evidence | Change |
| --- | --- | --- |
| Vulnerable npm dependency cohort | `npm audit --json` reported five vulnerable package entries: Storybook/addon-vitest (critical), SvelteKit and Undici (high), adapter-static (moderate) | Storybook 10.6.9 cohort, SvelteKit 3.4.1, adapter-static 4.0.1 and transitive Undici 7.30.2; deduplicated Storybook so no old peer copy remains |
| Vulnerable Rust lockfile entries | `cargo audit` reported cookie 0.18.2 (RUSTSEC-2026-0594) and url 2.5.8 (RUSTSEC-2026-0592), plus a Tokio unsoundness warning | Locked cookie 0.18.3, url 2.5.9 and Tokio 1.54.1; no architecture or capability expansion |
| Editor test bridge could compile into a release executable when explicitly enabled | `cargo check --release --features test-bridge --locked` succeeded before the fix | The application includes a compiler guard rejecting `test-bridge` without debug assertions; default builds still reject bridge mode before project access |
| Hard-linked transaction lock could overwrite an unrelated file | A disposable project lock hard-linked to a synthetic outside sentinel was truncated by lock recovery | Require a regular, single-link lock inode before locking/truncating; regression covers recovery, proposal refusal, unchanged project/outside bytes and recovery after removing the malicious link |

The compiler guard has four real-rustc configuration checks (debug assertions
on/off, feature on/off), including an observed failing-before/passing-after
release-feature case. It also rejects the actual Cargo release-feature check.
The bridge remains explicitly enabled development tooling, not an endpoint in
default builds. Do not distribute binaries built with test tooling enabled.

Dependency advisories describe affected library behavior; they do not by
themselves prove every vulnerable API is reachable in this desktop app. Storybook
is development tooling. The static adapter does not deploy a Vercel service here.
The application implements no private-cookie service or process-forking cookie
workflow. Updates remove the affected locked versions without claiming a live
application exploit for each advisory.

The Storybook build resolves its presets from the app workspace. This allows
the audited versions to load when npm installs them in the workspace rather
than at the repository root.

Primary advisory evidence:
[Storybook preview origin validation](https://github.com/storybookjs/storybook/security/advisories/GHSA-f2ph-cmg5-wxc8),
[SvelteKit server-only import guard](https://github.com/sveltejs/kit/security/advisories/GHSA-m9j8-jcmv-hp69),
[cookie nonce reuse](https://rustsec.org/advisories/RUSTSEC-2026-0594.html),
[url origin recursion](https://rustsec.org/advisories/RUSTSEC-2026-0592.html).

## Reviewed boundaries

- Tauri grants the named project commands to the local `main` window. No remote
  origins or generic filesystem, shell, updater or HTTP plugin permissions are
  declared. See [Tauri capability semantics](https://v2.tauri.app/security/capabilities/).
- CSP limits resources to the application, owned SVG data images and local IPC;
  inline styles support declared card geometry. It does not permit remote script
  or network origins. Native runtime enforcement was not exercised by this review.
- IPC uses typed native command arguments and the shared session validation.
  Project reads are bounded to 5 MB, asset payloads to 1 MB and new text to
  20,000 bytes. MCP frames are bounded to 100,000 bytes before JSON parsing.
  These limits do not prove total resource bounds for arbitrarily many proposals.
- Descriptor-relative no-follow operations reject symlink/traversal paths;
  proposal identifiers restrict path construction. Asset bytes are hashed,
  checked for supported static SVG content and rendered as images. User text is
  rendered through Svelte text interpolation. No generic command execution or
  network service is implemented.
- Editor validation is bound to the exact proposal snapshot, revision, project
  hash and session. Cooperating writers use the persistent advisory lock and
  atomic replacement. Unrelated OS writers and hostile filesystem races retain
  the limitations stated in the first-slice contract.
- There are no GitHub workflow files, updater or release/publishing scripts in
  this tree. The local gate uses a digest-pinned, network-disabled Semgrep
  container and checks original asset hashes/public ancestry. A local pass does
  not publish, deploy or certify native IPC/CSP behavior.

## Remaining evidence and upstream work

After updates, npm audit reports zero vulnerabilities. Cargo audit reports zero
vulnerability entries but retains three informational warnings: unmaintained
chrono and proc-macro-error, and glib VariantStrIter unsoundness in the older
platform toolkit cohort. These are not suppressed or presented as a clean
security certification. Track target/feature reachability and upstream resolution
in [the Rust dependency follow-up](https://github.com/squid-quarters/artificer/issues/28).

Native WKWebView input/IPC/CSP, screen-reader and distribution checks remain
separate from headless Chromium/Playwright WebKit and native Rust regressions.
They require the coordinated slot and verified scoped controller described in
[native testing](native-testing.md), tracked in
[desktop verification](https://github.com/squid-quarters/artificer/issues/23).
No native GUI input, permission changes, credentials, signing, installation or
deployment is part of this review.
