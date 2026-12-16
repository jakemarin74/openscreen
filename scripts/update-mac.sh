#!/bin/bash
# Build the newest OpenScreen of this fork on this Mac and install it to /Applications.
#
# Set up once (see --setup), then run `update-openscreen` in Terminal.
#
# The interface changes in almost every update; the native parts (recording helpers, Metal
# compositor, ffmpeg, speech-to-text) rarely do, and need full Xcode, Rust and an ffmpeg build.
# So those are taken from the newest GitHub build made from the SAME native sources, and kept in
# a cache. Only an update that changes them needs a new GitHub build, or Xcode here.
#
# Runs under macOS's own bash 3.2.

set -euo pipefail

REPO="jakemarin74/openscreen"
BRANCH="${OPENSCREEN_BRANCH:-phase-1}"
HOME_DIR="${OPENSCREEN_BUILD_HOME:-$HOME/OpenScreenBuild}"
SRC="$HOME_DIR/openscreen"
APP_DEST="${OPENSCREEN_APP_DEST:-/Applications/Openscreen.app}"
CACHE="$HOME_DIR/native"
LOG="$HOME_DIR/last-build.log"
BIN="electron/native/bin/darwin-arm64"
IDENTITY="OpenScreen Local Build"
ARTIFACT="openscreen-mac-arm64"
# What the native parts are compiled from. Their git ids, together, name a set of native parts.
NATIVE_SOURCES="crates electron/native scripts/build-macos-compositor-addon.mjs scripts/build-macos-screencapturekit-helper.mjs scripts/fetch-ffmpeg-macos.mjs scripts/fetch-onnxruntime.mjs scripts/build-whisper-stt.sh"

say() { printf '%s\n' "$*"; }
die() { printf '\nSTOPPED: %s\nYour installed OpenScreen was not changed.\n' "$*" >&2; exit 1; }

# Run one step quietly; show the end of its output only when it fails.
step() { # <what it does> <command...>
	local label="$1"
	shift
	say "- $label"
	printf '\n=== %s\n' "$label" >>"$LOG"
	# Not `if ! "$@"`: bash ignores `set -e` in everything a condition runs, so a function's failed
	# command would be skipped over and the step would pass.
	local code=0
	set +e
	(
		set -e
		"$@"
	) >>"$LOG" 2>&1
	code=$?
	set -e
	if [ "$code" -ne 0 ]; then
		# This step's own output, its end, without the very long lines.
		awk '/^=== /{out=""} {out=out substr($0,1,200) "\n"} END{printf "%s", out}' "$LOG" | tail -n 25 >&2
		die "\"$label\" failed. The full log is in $LOG"
	fi
}

install_node() {
	local want dir name
	want="$(sed -n 's/^[[:space:]]*"node": "\([0-9.]*\)".*/\1/p' package.json | head -n 1)"
	name="node-v$want-darwin-arm64"
	dir="$HOME_DIR/$name"
	if [ ! -x "$dir/bin/node" ]; then
		local url="https://nodejs.org/dist/v$want" tmp="$HOME_DIR/node-download"
		mkdir -p "$tmp"
		curl -fsSL "$url/SHASUMS256.txt" -o "$tmp/sums"
		curl -fsSL "$url/$name.tar.gz" -o "$tmp/$name.tar.gz"
		(cd "$tmp" && grep " $name.tar.gz\$" sums | shasum -a 256 -c -)
		tar -xzf "$tmp/$name.tar.gz" -C "$HOME_DIR"
		rm -rf "$tmp"
	fi
}

native_key() { # <commit>
	local path
	for path in $NATIVE_SOURCES; do git rev-parse "$1:$path" || return 1; done | shasum -a 256 | cut -c1-40
}

# The native parts and the licence texts that belong to them, out of a finished app.
save_native_from_app() { # <app> <key>
	local resources="$1/Contents/Resources"
	[ -f "$resources/electron/native/bin/darwin-arm64/compositor_view.node" ] || return 1
	rm -rf "$CACHE.new"
	mkdir -p "$CACHE.new"
	ditto "$resources/electron/native/bin/darwin-arm64" "$CACHE.new/bin"
	cp "$resources/THIRD-PARTY-LICENSES.txt" "$CACHE.new/"
	printf '%s\n' "$2" >"$CACHE.new/key"
	rm -rf "$CACHE"
	mv "$CACHE.new" "$CACHE"
}

download_native() { # <run id> <key>
	local tmp="$HOME_DIR/native-download" zip app
	rm -rf "$tmp"
	mkdir -p "$tmp/app"
	gh run download "$1" -R "$REPO" -n "$ARTIFACT" -D "$tmp"
	zip="$(find "$tmp" -maxdepth 1 -name '*.zip' | head -n 1)"
	[ -n "$zip" ] || return 1
	ditto -x -k "$zip" "$tmp/app"
	app="$(find "$tmp/app" -maxdepth 2 -name '*.app' | head -n 1)"
	[ -n "$app" ] || return 1
	save_native_from_app "$app" "$2"
	rm -rf "$tmp"
}

list_builds() {
	gh api "repos/$REPO/actions/artifacts?name=$ARTIFACT&per_page=30" \
		--jq '.artifacts[] | select(.expired == false) | "\(.workflow_run.id) \(.workflow_run.head_sha)"' \
		>"$HOME_DIR/builds"
}

# The newest unexpired GitHub build whose native sources are these. Prints its run id.
find_native_build() { # <key>
	local id sha
	while read -r id sha; do
		git cat-file -e "$sha^{commit}" 2>/dev/null ||
			git fetch -q --depth 1 origin "$sha" </dev/null 2>/dev/null || continue
		if [ "$(native_key "$sha" 2>/dev/null)" = "$1" ]; then
			say "$id"
			return 0
		fi
	done <"$HOME_DIR/builds"
	return 1
}

compile_native() { # <key>
	if [ ! -x "$HOME/.cargo/bin/cargo" ]; then
		step "Installing Rust" bash -c "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path"
	fi
	rm -rf "$BIN"
	step "Fetching speech-to-text" bash scripts/stage-whisper-stt.sh darwin-arm64
	step "Building the recording helpers" npm run build:native:mac
	step "Building ffmpeg (first time only, several minutes)" npm run fetch:ffmpeg:mac
	step "Building the graphics engine (several minutes)" npm run build:native:compositor:mac
	step "Fetching the camera background library" npm run fetch:onnxruntime
	step "Collecting licences" npm run licenses:generate
	rm -rf "$CACHE"
	mkdir -p "$CACHE"
	ditto "$BIN" "$CACHE/bin"
	cp build-licenses/THIRD-PARTY-LICENSES.txt "$CACHE/"
	printf '%s\n' "$1" >"$CACHE/key"
}

prepare_native() {
	local key run
	key="$(native_key HEAD)" || die "Could not read the app's source."
	if [ "$(cat "$CACHE/key" 2>/dev/null || true)" != "$key" ]; then
		command -v gh >/dev/null || die "The GitHub tool is missing. Run: brew install gh && gh auth login"
		step "Looking for matching recording and graphics parts" list_builds
		if run="$(find_native_build "$key")"; then
			step "Downloading the recording and graphics parts (only when they change)" download_native "$run" "$key"
		elif xcodebuild -version >/dev/null 2>&1; then
			compile_native "$key"
		else
			die "This update changes the recording or graphics engine, which this Mac can only build with Xcode. Either wait for a GitHub build, or install Xcode from the App Store, open it once, and run this again."
		fi
	fi
	rm -rf "$BIN" build-licenses
	mkdir -p "$(dirname "$BIN")" build-licenses
	cp -R "$CACHE/bin" "$BIN"
	cp "$CACHE/THIRD-PARTY-LICENSES.txt" build-licenses/
}

package_app() {
	rm -rf release
	# Only this Mac's kind of app, as a plain .app. Signed below, not by electron-builder.
	CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dir --arm64 \
		-c.mac.target=dir -c.npmRebuild=false --publish never
}

# macOS ties the Screen Recording and Accessibility permissions to who signed the app, so every
# build here is signed with one certificate, made on this Mac and kept in its own keychain.
ensure_certificate() {
	local dir="$HOME_DIR/signing" pass
	[ -f "$dir/ready" ] && return 0
	rm -rf "$dir"
	(umask 077 && mkdir -p "$dir")
	pass="$(uuidgen)"
	(umask 077 && printf '%s' "$pass" >"$dir/password")
	cat >"$dir/cert.cnf" <<-CNF
		[req]
		distinguished_name = dn
		x509_extensions = ext
		prompt = no
		[dn]
		CN = $IDENTITY
		[ext]
		basicConstraints = critical,CA:false
		keyUsage = critical,digitalSignature
		extendedKeyUsage = critical,codeSigning
	CNF
	# macOS's own openssl: a newer one writes a file `security` cannot read.
	/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 7300 -config "$dir/cert.cnf" \
		-keyout "$dir/key.pem" -out "$dir/cert.pem"
	/usr/bin/openssl pkcs12 -export -name "$IDENTITY" -inkey "$dir/key.pem" -in "$dir/cert.pem" \
		-out "$dir/cert.p12" -passout "pass:$pass"
	security create-keychain -p "$pass" "$dir/signing.keychain-db"
	security unlock-keychain -p "$pass" "$dir/signing.keychain-db"
	security import "$dir/cert.p12" -k "$dir/signing.keychain-db" -P "$pass" -T /usr/bin/codesign
	security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$pass" "$dir/signing.keychain-db" >/dev/null
	rm -f "$dir/key.pem" "$dir/cert.p12" "$dir/cert.cnf"
	touch "$dir/ready"
}

# codesign only finds a certificate in the keychains macOS searches, so ours joins that list
# while it signs and leaves it again whatever happens.
sign_app() ( # <app>
	keychain="$HOME_DIR/signing/signing.keychain-db"
	before=()
	while IFS= read -r line; do
		line="${line#"${line%%[![:space:]]*}"}"
		line="${line#\"}"
		line="${line%\"}"
		if [ -n "$line" ] && [ "$line" != "$keychain" ]; then before+=("$line"); fi
	done < <(security list-keychains -d user)
	[ "${#before[@]}" -gt 0 ] || { echo "Could not read the keychain list."; exit 1; }
	trap 'security list-keychains -d user -s "${before[@]}"' EXIT
	security unlock-keychain -p "$(cat "$HOME_DIR/signing/password")" "$keychain"
	security list-keychains -d user -s "${before[@]}" "$keychain"
	codesign --force --deep --sign "$IDENTITY" --options runtime --entitlements macos.entitlements "$1"
)

check_app() { # <app>
	codesign --verify --deep --strict "$1"
	[ "$(codesign -dv --verbose=2 "$1" 2>&1 | sed -n 's/^Identifier=//p')" = "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$1/Contents/Info.plist")" ]
	[ "$(lipo -archs "$1/Contents/MacOS/Openscreen")" = arm64 ]
	[ -f "$1/Contents/Resources/electron/native/bin/darwin-arm64/compositor_view.node" ]
}

quit_app() {
	local waited=0
	pgrep -x Openscreen >/dev/null || return 0
	osascript -e 'quit app "Openscreen"' >/dev/null 2>&1 || true
	while [ "$waited" -lt 20 ]; do
		pgrep -x Openscreen >/dev/null || return 0
		sleep 1
		waited=$((waited + 1))
	done
	die "OpenScreen is still open. Save your project, quit it, and run update-openscreen again."
}

install_app() { # <app>
	local staged="$APP_DEST.new"
	rm -rf "$staged"
	ditto "$1" "$staged"
	rm -rf "$HOME_DIR/previous.app"
	if [ -d "$APP_DEST" ]; then mv "$APP_DEST" "$HOME_DIR/previous.app"; fi
	if ! mv "$staged" "$APP_DEST"; then
		[ ! -d "$HOME_DIR/previous.app" ] || mv "$HOME_DIR/previous.app" "$APP_DEST"
		return 1
	fi
}

setup() {
	local rc="$HOME/.zshrc" mark="# OpenScreen: build on this Mac"
	if ! grep -qF "$mark" "$rc" 2>/dev/null; then
		# After any older definition of the same command, so this one is the one that runs.
		printf '\n%s\nupdate-openscreen() { /bin/bash "$HOME/OpenScreenBuild/openscreen/scripts/update-mac.sh" "$@"; }\n' "$mark" >>"$rc"
	fi
}

main() {
	[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || die "This needs a Mac with Apple silicon."
	xcode-select -p >/dev/null 2>&1 || die "Apple's command line tools are missing. Run: xcode-select --install"
	mkdir -p "$HOME_DIR"
	cd "$SRC"
	if [ "${1:-}" != --fetched ]; then
		if [ "${1:-}" = --setup ]; then setup; fi
		: >"$LOG"
		step "Getting the newest version" git fetch -q --depth 1 origin "$BRANCH"
		step "Switching to it" git reset -q --hard FETCH_HEAD
		# This file may just have changed: carry on with the new one.
		exec /bin/bash "$SRC/scripts/update-mac.sh" --fetched
	fi

	local app first=no
	[ -f "$HOME_DIR/signing/ready" ] || first=yes
	step "Getting Node (first time only)" install_node
	PATH="$HOME_DIR/node-v$(sed -n 's/^[[:space:]]*"node": "\([0-9.]*\)".*/\1/p' package.json | head -n 1)-darwin-arm64/bin:$PATH"
	export PATH
	if [ ! -d node_modules ] || [ "$(cat "$HOME_DIR/deps" 2>/dev/null || true)" != "$(git rev-parse HEAD:package-lock.json)" ]; then
		rm -f "$HOME_DIR/deps"
		step "Getting the app's building blocks (only when they change)" npm ci
		git rev-parse HEAD:package-lock.json >"$HOME_DIR/deps"
	fi
	prepare_native
	step "Building the app" npx vite build
	step "Packaging it" package_app
	app="$(find release -maxdepth 3 -name '*.app' -type d | head -n 1)"
	[ -n "$app" ] || die "Packaging made no app. The full log is in $LOG"
	step "Preparing the signature" ensure_certificate
	step "Signing it" sign_app "$app"
	step "Checking it" check_app "$app"
	quit_app
	step "Installing it" install_app "$app"
	rm -rf release
	open "$APP_DEST"
	say ""
	say "Done. OpenScreen is updated to $(git log -1 --format='%h (%cd)' --date=format:'%b %d, %H:%M')."
	if [ "$first" = yes ]; then
		say "First build made on this Mac: macOS will ask for Screen Recording and Accessibility once more."
	fi
}

main "$@"
