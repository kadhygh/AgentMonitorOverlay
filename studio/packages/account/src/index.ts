// @amo-studio/account: the team login and the shared files under %APPDATA%\AMO, for every AMO tool.
//   Read only (any tool):  readAccountInfo() (sync, no key), readAccount() (with the key), amoHome(), programsFile() …
//   Write (the platform):  login(), register() (+ serverInfo()), logout(), saveAccount(), clearAccount(), rememberServer()
//   资料 (the platform's 账号 page): fetchProfile(), updateProfile() (+ profileProblem()), with the account's key
export * from "./paths.js";
export * from "./json.js";
// A file or folder another program has open for a moment: renamePatiently(), whileHeld() (sync, short)
export * from "./rename.js";
export * from "./dpapi.js";
export * from "./account.js";
// This computer (device.json): readDevice(), ensureDevice(), setDeviceName(), for pairing devices (remote sessions)
export * from "./device.js";
// 崩溃转储 (2026-11-10): every program's Crashpad, by the platform's channel: startCrashDumps(), crashDumpsChoice()
export * from "./crash-dumps.js";
