# Sourced by the devbox init hook and by every devbox script.
#
# macOS: compile and link with Xcode's toolchain and SDK, not the Nix stdenv one,
# otherwise binaries link /nix/store/.../libiconv and the bundled .app won't run on
# other Macs, and bundle_dmg.sh can't find SetFile (DEVELOPER_DIR points at the Nix SDK).
#
# The scripts source this too because devbox skips the init hook when `devbox run`
# is nested inside a devbox shell, yet still re-applies the Nix environment.
if [ "$(uname)" = Darwin ]; then
  unset DEVELOPER_DIR MACOSX_DEPLOYMENT_TARGET
  export SDKROOT="$(/usr/bin/xcrun --sdk macosx --show-sdk-path)" \
    CC=/usr/bin/clang CXX=/usr/bin/clang++ \
    CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER=/usr/bin/clang \
    CARGO_TARGET_X86_64_APPLE_DARWIN_LINKER=/usr/bin/clang
fi
