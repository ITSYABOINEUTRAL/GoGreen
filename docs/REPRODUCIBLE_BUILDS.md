# Reproducible Soroban Contract Builds

GoGreen Soroban contracts use a pinned toolchain so that two builds from the same
source revision produce identical `.wasm` artifact hashes.

## Toolchain requirements

| Tool            | Pinned version          | How to install                          |
|-----------------|-------------------------|-----------------------------------------|
| Rust            | see `rust-toolchain.toml` | `rustup show` / `rustup update`       |
| wasm32 target   | matches Rust toolchain  | `rustup target add wasm32-unknown-unknown` |
| Stellar CLI     | see `contracts/Cargo.toml` workspace metadata | `cargo install stellar-cli` |

The `rust-toolchain.toml` file at the repo root pins the exact toolchain channel and
components required for a reproducible build.

## Building

```bash
cd contracts
cargo build --target wasm32-unknown-unknown --release
```

The `.wasm` files are written to `contracts/target/wasm32-unknown-unknown/release/`.

## Verifying reproducibility

After building, compute the artifact hash:

```bash
sha256sum contracts/target/wasm32-unknown-unknown/release/gogreen_escrow.wasm
```

Compare the output against the `artifact_hash` recorded in `contracts/deploy-manifest.json`
for the matching release version.

A mismatch means either the source has local changes, the toolchain differs from
the pinned version, or build inputs were not normalized. Use `git status` and
`rustup show` to diagnose.

## CI verification

The `contracts/scripts/verify-deployment.sh` script automates this comparison against
the on-chain deployed contract hash and exits non-zero on a mismatch.

## Why builds may differ

- Toolchain version mismatch (most common cause)
- Local uncommitted source changes
- Different optimization flags (`--release` vs debug)
- Timestamps or non-deterministic metadata embedded by build tools

Pinning via `rust-toolchain.toml` and building with `--release` resolves the
toolchain and optimization flag sources of non-determinism.
