import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { randomUUID, createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { destination, item, type Destination } from "../shared/sync";

type PaseoApi = PluginHandlerContext["paseo"];
type Hosts = Pick<PaseoApi["hosts"], "list" | "client">;
export function directory(hosts: Hosts) {
  return bounded(hosts.list());
}
export async function online(hosts: Hosts) {
  const { self, hosts: entries } = await directory(hosts);
  return entries.flatMap((h) =>
    h.enabled &&
    h.status === "online" &&
    h.serverId &&
    h.serverId !== self.serverId &&
    destination.shape.serverId.safeParse(h.serverId).success
      ? [{ key: h.serverId, label: h.label || h.serverId }]
      : [],
  );
}
async function bounded<T>(work: Promise<T>, ms = 8000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error()), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function connected<T>(
  hosts: Hosts,
  id: string,
  fn: (api: PaseoApi, spaces: { key: string; label: string }[]) => Promise<T>,
) {
  async function check() {
    if (!(await online(hosts)).some((h) => h.key === id)) throw Error();
  }
  await check();
  const pending = hosts.client(id);
  let api: PaseoApi;
  try {
    api = await bounded(pending);
  } catch (e) {
    void pending.then((a) => a.dispose()).catch(() => {});
    throw e;
  }
  try {
    const spaces = [];
    let cursor: string | undefined;
    do {
      const { entries, pageInfo } = await bounded(
        api.workspaces.list({ page: { limit: 100, cursor } }),
      );
      for (const w of entries)
        spaces.push({
          key: w.id,
          label: w.projectDisplayName || w.workspaceDirectory || w.id,
        });
      cursor = pageInfo.nextCursor ?? undefined;
      if (spaces.length > 5000 || (cursor && !entries.length)) throw Error();
    } while (cursor);
    await check();
    return await fn(api, spaces);
  } finally {
    await bounded(api.dispose(), 2000);
  }
}
export function workspaces(hosts: Hosts, id: string) {
  return connected(hosts, id, async (_, spaces) => spaces);
}

// The only variable in the script is a base64 JSON data record.
export function command(serverId: string, nonce: string, source?: string) {
  const record = Buffer.from(
    JSON.stringify({
      serverId,
      nonce,
      source:
        source === undefined ? null : item.shape.source.unwrap().parse(source),
    }),
  ).toString("base64");
  const script = String.raw`
$ErrorActionPreference='Stop'
$d=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${record}')) | ConvertFrom-Json
try {
  Set-Location -LiteralPath $env:SystemRoot
  Get-ChildItem Env: | Where-Object Name -Match '^PASEO_(HOST|SERVER|ENDPOINT|DAEMON_URL)' | ForEach-Object { Remove-Item -LiteralPath ("Env:"+$_.Name) }
  $cli=@("$env:ProgramFiles\Paseo","$env:ProgramW6432\Paseo","$env:LOCALAPPDATA\Programs\Paseo") | ForEach-Object { "$_\resources\bin\paseo.cmd" } | Where-Object {Test-Path -LiteralPath $_ -PathType Leaf} | Select-Object -First 1
  if(!$cli -or $cli -notmatch '^[A-Za-z]:\\' -or $cli -match '[%!"^&|<>]'){throw 1}
  $s=(& $cli status --json 2>$null) -join " "
  if($LASTEXITCODE -ne 0){throw 1}
  if(!$s.Trim().StartsWith('{')){throw 1}
  $s=ConvertFrom-Json -InputObject $s
  if($s.serverId -isnot [string] -or $s.localDaemon -isnot [string]){throw 1}
  if($s -is [array] -or $s.serverId -cne $d.serverId -or $s.localDaemon -cne 'running'){throw 1}
  if($null -ne $d.source){
    if($d.source -cnotmatch '^[a-z0-9]+(-[a-z0-9]+)*/[a-z0-9]+(-[a-z0-9]+)*$'){throw 1}
    & $cli plugin install ("plugins.paseo.sh/"+$d.source) --json 2>$null | Out-Null
    if($LASTEXITCODE -ne 0){throw 1}
    $json='true'
  }else{
    $raw=((& $cli plugin ls --json 2>$null) -join " ").Trim()
    if($LASTEXITCODE -ne 0 -or !$raw.StartsWith('[') -or !$raw.EndsWith(']')){throw 1}
    # Keep singleton and empty arrays intact in Windows PowerShell 5.1.
    $parsed=(ConvertFrom-Json -InputObject ('{"rows":'+$raw+'}')).rows
    if($parsed -isnot [array]){throw 1}
    $rows=@(foreach($plugin in $parsed){
      if($plugin.id -isnot [string] -or $plugin.id -cnotmatch '^[a-z][a-z0-9-]{0,127}$' -or $plugin.enabled -isnot [bool] -or $plugin.status -isnot [string]){throw 1}
      $r=@{id=$plugin.id;enabled=$plugin.enabled;status=$(if($plugin.status -ceq 'running'){'running'}else{'other'})}
      $i=$plugin.installation.identity
      if($i.kind -is [string] -and $i.kind -cin @('npm','git')){
        $identity=@{kind=$i.kind}
        if($i.registry.url -is [string] -and $i.registry.id -is [string] -and $i.registry.url -ceq 'https://plugins.paseo.sh' -and $i.registry.id -cmatch '^[a-z0-9-]+/[a-z0-9-]+$'){
          $identity.registry=@{url='https://plugins.paseo.sh';id=$i.registry.id}
        }
        $r.installation=@{identity=$identity}
      }
      $r
    })
    if(!$rows.Count -and $raw -notmatch '^\[\s*\]$'){throw 1}
    $json=ConvertTo-Json -Compress -Depth 8 -InputObject $rows
  }
  $b=[Text.Encoding]::UTF8.GetBytes($json)
  $m=New-Object IO.MemoryStream
  $g=[IO.Compression.GZipStream]::new($m,[IO.Compression.CompressionMode]::Compress)
  $g.Write($b,0,$b.Length)
  $g.Dispose()
  $bytes=$m.ToArray()
  $hash=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-','')
  [Console]::WriteLine($d.nonce+':'+$hash+':'+[Convert]::ToBase64String($bytes)+':END')
}catch{[Console]::WriteLine($d.nonce+':FAIL')}
Start-Sleep -Seconds 12
`;
  return {
    command: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    args: [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
  };
}
export function frame(lines: string[], nonce: string) {
  const text = stripVTControlCharacters(lines.join("")).replace(/\s/g, "");
  const start = text.indexOf(nonce + ":");
  if (start < 0) return;
  const body = text.slice(start + nonce.length + 1);
  if (body.startsWith("FAIL")) throw Error();
  const end = body.indexOf(":END");
  if (end < 0) return;
  const match = /^([A-F0-9]{64}):([A-Za-z0-9+/]+=*)$/.exec(body.slice(0, end));
  if (!match) throw Error();
  const bytes = Buffer.from(match[2], "base64");
  if (
    bytes.toString("base64") !== match[2] ||
    createHash("sha256").update(bytes).digest("hex").toUpperCase() !== match[1]
  )
    throw Error();
  return JSON.parse(gunzipSync(bytes, { maxOutputLength: 4194304 }).toString());
}
export function remoteCli(hosts: Hosts, d: Destination) {
  destination.parse(d);
  function run(source?: string, beforeWrite?: () => Promise<void>) {
    return connected(hosts, d.serverId, async (api, spaces) => {
      if (!spaces.some((s) => s.key === d.workspaceId)) throw Error();
      if (beforeWrite) await beforeWrite();
      const nonce = randomUUID();
      const pending = api.terminals.create({
        workspaceId: d.workspaceId,
        name: "Plugin Sync " + nonce,
        size: { cols: 160, rows: 80 },
        ...command(d.serverId, nonce, source),
      });
      let terminal;
      try {
        terminal = await bounded(pending);
      } catch (e) {
        void pending.then((t) => t.kill()).catch(() => {});
        throw e;
      }
      try {
        const until = Date.now() + (source ? 90000 : 16000);
        while (Date.now() < until) {
          const { lines } = await bounded(
            terminal.capture({ stripAnsi: true, start: 0 }),
          );
          const result = frame(lines, nonce);
          if (result !== undefined) return result;
          await delay(300);
        }
        throw Error();
      } finally {
        await bounded(terminal.kill(), 2500);
      }
    });
  }
  return {
    list: () => run(),
    async install(source: string, beforeWrite?: () => Promise<void>) {
      if ((await run(source, beforeWrite)) !== true) throw Error();
    },
  };
}
