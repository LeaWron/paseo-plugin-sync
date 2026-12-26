import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { join, win32, isAbsolute, delimiter } from "node:path";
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
  const paths = [
    ...(process.env.PATH ?? process.env.Path ?? "").split(delimiter),
    join(homedir(), ".local", "bin"),
    ...(win ? [] : ["/Applications/Paseo.app/Contents/Resources/bin"]),
  ];
  for (const dir of paths) {
    if (!isAbsolute(dir) || dir === process.cwd()) continue;
    const file = join(dir, win ? "paseo.exe" : "paseo");
    if (existsSync(file)) return { file, prefix: [] as string[] };
    if (win) {
      const script = join(
        dir,
        "node_modules",
        "@getpaseo",
        "cli",
        "bin",
        "paseo",
      );
      const node = paths
        .filter((d) => isAbsolute(d) && d !== process.cwd())
        .map((d) => join(d, "node.exe"))
        .find((d) => existsSync(d));
      if (node && existsSync(script)) return { file: node, prefix: [script] };
    }
  }
  throw Error();
}
export function localCli(target: string) {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  if (!isAbsolute(home)) throw Error();
  const env = { ...process.env, PASEO_HOME: home };
  for (const key of Object.keys(env))
    if (/^PASEO_(HOST|SERVER|ENDPOINT|DAEMON_URL)/i.test(key))
      delete (env as NodeJS.ProcessEnv)[key];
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
      await check();
      await beforeWrite();
      await run(
        "plugin",
        "install",
        "plugins.paseo.sh/" + item.shape.source.unwrap().parse(source),
      );
    },
  };
}
