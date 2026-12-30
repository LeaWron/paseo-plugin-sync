import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { posixPaths } from "./posix";
import { join, win32, isAbsolute } from "node:path";
import { item } from "../shared/sync";
const exec = promisify(execFile);
export function desktopScripts(env: NodeJS.ProcessEnv) {
  const roots = [
    env.ProgramFiles ?? env.PROGRAMFILES,
    env.ProgramW6432 ?? env.PROGRAMW6432,
    env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, "Programs"),
  ];
  return roots
    .filter((x): x is string => !!x && /^[a-z]:\\/i.test(x))
    .map((root) => win32.join(root, "Paseo", "resources", "bin", "paseo.cmd"));
}
export function desktopCommand(
  script: string,
  home: string,
  args: string[],
  root = process.env.SystemRoot ?? process.env.SYSTEMROOT,
) {
  if (
    !root ||
    ![root, script, home].every(
      (x) => /^[a-z]:\\/i.test(x) && !/[%"!^&|<>\x00-\x1f]/.test(x),
    )
  )
    throw Error();
  let action: string;
  const vars: NodeJS.ProcessEnv = {
    PASEO_SYNC_SCRIPT: script,
    PASEO_HOME: home,
  };
  if (args.length === 1 && args[0] === "status") action = "status";
  else if (args.length === 2 && args[0] === "plugin" && args[1] === "ls")
    action = "plugin ls";
  else if (
    args.length === 3 &&
    args[0] === "plugin" &&
    args[1] === "install" &&
    args[2].startsWith("plugins.paseo.sh/")
  ) {
    const source = item.shape.source
      .unwrap()
      .parse(args[2].slice("plugins.paseo.sh/".length));
    vars.PASEO_SYNC_SOURCE = "plugins.paseo.sh/" + source;
    action = 'plugin install "%PASEO_SYNC_SOURCE%"';
  } else throw Error();
  // cmd strips the outer pair with /s. Only fixed templates enter the command line.
  return {
    file: win32.join(root, "System32", "cmd.exe"),
    argv: [
      "/d",
      "/v:off",
      "/s",
      "/c",
      '""%PASEO_SYNC_SCRIPT%" ' + action + ' --home "%PASEO_HOME%" --json"',
    ],
    vars,
  };
}
function binary() {
  const win = process.platform === "win32";
  if (win) {
    const file = desktopScripts(process.env).find((x) => existsSync(x));
    if (file) return { file, prefix: [] };
  }
  if (!win) {
    const file = posixPaths(
      process.platform === "darwin" ? "macos" : "linux",
      homedir(),
    ).find((p) => existsSync(p));
    if (file) return { file, prefix: [] };
  } else {
    const { ProgramFiles, PROGRAMFILES, APPDATA } = process.env;
    const roots = [ProgramFiles ?? PROGRAMFILES, APPDATA].filter(
      (p): p is string => !!p && /^[a-z]:\\/i.test(p),
    );
    const dirs = roots
      .flatMap((p) => [join(p, "nodejs"), join(p, "npm")])
      .concat(join(homedir(), ".local", "bin"));
    for (const dir of dirs) {
      const file = join(dir, "paseo.exe");
      if (existsSync(file)) return { file, prefix: [] };
      const script = join(
        dir,
        "node_modules",
        "@getpaseo",
        "cli",
        "bin",
        "paseo",
      );
      const node = dirs
        .map((p) => join(p, "node.exe"))
        .find((p) => existsSync(p));
      if (node && existsSync(script)) return { file: node, prefix: [script] };
    }
  }
  throw Error();
}
export function localCli(target: string) {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  if (!isAbsolute(home)) throw Error();
  const env: NodeJS.ProcessEnv = { ...process.env, PASEO_HOME: home };
  if (process.platform !== "win32")
    env.PATH =
      (process.platform === "darwin" ? "/opt/homebrew/bin:" : "") +
      "/usr/local/bin:/usr/bin:/bin";
  for (const key of Object.keys(env))
    if (
      /^(PASEO_(HOST|SERVER|ENDPOINT|DAEMON_URL|CLI)|NODE_|ELECTRON_|BASH_ENV|ENV$|LD_|DYLD_)/i.test(
        key,
      )
    )
      delete (env as NodeJS.ProcessEnv)[key];
  if (process.platform === "win32") {
    const root = env.SystemRoot ?? env.SYSTEMROOT;
    if (!root || !/^[a-z]:\\/i.test(root)) throw Error();
    for (const key of Object.keys(env))
      if (/^(path|comspec)$/i.test(key)) delete env[key];
    env.PATH = win32.join(root, "System32") + ";" + root;
    env.ComSpec = win32.join(root, "System32", "cmd.exe");
  }
  const { file, prefix } = binary();
  async function run(...args: string[]) {
    const batch =
      process.platform === "win32" && file.endsWith(".cmd")
        ? desktopCommand(file, home, args)
        : undefined;
    const { stdout } = await exec(
      batch?.file ?? file,
      batch?.argv ?? [...prefix, ...args, "--home", home, "--json"],
      {
        cwd: home,
        env: { ...env, ...batch?.vars },
        windowsVerbatimArguments: !!batch,
        encoding: "utf8",
        windowsHide: true,
        timeout: args.includes("install") ? 90000 : 12000,
        maxBuffer: 4194304,
      },
    );
    return JSON.parse(stdout);
  }
  async function check() {
    const s = await run("status");
    if (!target || s.serverId !== target || s.localDaemon !== "running")
      throw Error();
  }
  return {
    async list() {
      await check();
      return run("plugin", "ls");
    },
    async install(source: string, beforeWrite: () => Promise<void>) {
      const slug = item.shape.source.unwrap().parse(source);
      await check();
      await beforeWrite();
      await check();
      await run("plugin", "install", "plugins.paseo.sh/" + slug);
    },
  };
}
