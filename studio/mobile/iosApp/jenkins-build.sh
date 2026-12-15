#!/bin/bash
# The Jenkins job AMOMobile_IOS on the build Mac (2026-12-15, wunaiyu via the user, plans/ios.md「Jenkins」): 点「构建」就从
# GitHub 的 master 出包、传到 TestFlight，每次构建号都变大，不能影响 SurvivorTD_IOS 等游戏的 Job.
# The job's own shell only updates a bare mirror of the repository and runs this file as it is on the fetched master:
#   bash jenkins-build.sh <mirror>
# From Jenkins: BUILD_NUMBER, and IOS_UPLOAD_USER / IOS_UPLOAD_PASSWORD bound from the credential coffee-ci-ios-upload.
# The version is the commit's Version.xcconfig (npm run release -- ios raises it); the build number is
# <commits on master>.<Jenkins build number>: it grows with every build, even of the same commit, stays above the plain
# <commits> that scripts/ios-release.mjs gives the same commit, and still says which commit it is.
# Not touching the games' builds: Jenkins has one executor, so this never runs beside them; the keychain is only
# unlocked, as their builds do (build-on-mac.sh); Gradle gets its own home instead of ~/.gradle (Unity's).
set -u
MIRROR=${1:?仓库镜像目录}
: "${BUILD_NUMBER:?要在 Jenkins 里跑（没有 BUILD_NUMBER）}"

SHA=$(git -C "$MIRROR" rev-parse --verify "master^{commit}") || { echo "✗ 镜像里没有 master"; exit 2; }
VERSION=$(git -C "$MIRROR" show "$SHA:studio/mobile/iosApp/Version.xcconfig" | sed -n 's/^MARKETING_VERSION[[:blank:]]*=[[:blank:]]*\([0-9][0-9.]*\).*/\1/p')
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "✗ Version.xcconfig 里的 MARKETING_VERSION 不对：$VERSION"; exit 2; }
COUNT=$(git -C "$MIRROR" rev-list --count "$SHA")
BUILD=$COUNT.$BUILD_NUMBER
echo "AMOMobile_IOS：提交 ${SHA:0:10}（$(git -C "$MIRROR" log -1 --format='%cd %s' --date=format:'%m-%d %H:%M' "$SHA" | cut -c1-80)）"
echo "版本 $VERSION，构建号 $BUILD"

# What was committed, not a working tree: git archive of studio/mobile, as ios-release.mjs sends it over ssh.
SRC=$HOME/amo-ios-build/src/${SHA:0:10}-j$BUILD_NUMBER
rm -rf "$SRC" && mkdir -p "$SRC" || exit 2
git -C "$MIRROR" -c core.autocrlf=false archive --format=tar "$SHA" studio/mobile | tar -xf - -C "$SRC" || { echo "✗ 取不出 studio/mobile"; exit 2; }

export GRADLE_USER_HOME=$HOME/amo-ios-build/gradle-home
export AMO_ALTOOL_USER=${IOS_UPLOAD_USER:-}
export AMO_ALTOOL_PASSWORD=${IOS_UPLOAD_PASSWORD:-}
exec nice -n 10 bash "$SRC/studio/mobile/iosApp/build-on-mac.sh" "$SRC/studio/mobile" "$VERSION" "$BUILD"
