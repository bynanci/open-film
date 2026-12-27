// SPDX-License-Identifier: Apache-2.0
use sha2::{digest::Output, Sha256};
use std::fmt::Write;

/// The build script and runtime must use identical lowercase, padded input pins.
pub(crate) fn encode(digest: Output<Sha256>) -> String {
    let mut text = String::with_capacity(64);
    for byte in digest {
        write!(text, "{byte:02x}").expect("formatting into a String cannot fail");
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::Digest;

    #[test]
    fn matches_the_sha256_manifest_encoding() {
        assert_eq!(
            encode(Sha256::digest(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
