// The stdio editor bridge is test tooling, never a release capability.
#[cfg(all(feature = "test-bridge", not(debug_assertions)))]
compile_error!("test-bridge requires debug assertions; release builds must exclude it");
