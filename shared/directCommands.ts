// Shared by the daemon and the client. Keep this module runtime-neutral.
import { destination, item } from "./sync";
import { z } from "zod";

// Records and templates are ASCII. Hermes need not provide Buffer or btoa.
function encode(text: string, wide = false) {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "",
    bits = 0,
    acc = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 127) throw Error();
    acc = (acc << (wide ? 16 : 8)) | (wide ? code << 8 : code);
    bits += wide ? 16 : 8;
    while (bits >= 6) {
      bits -= 6;
      out += alphabet[(acc >>> bits) & 63];
    }
  }
  if (bits) out += alphabet[(acc << (6 - bits)) & 63];
  return out.padEnd(Math.ceil(out.length / 4) * 4, "=");
}

export function posixPaths(platform: "macos" | "linux", home: string) {
  if (platform !== "macos" && platform !== "linux") throw Error();
  return [
    ...(platform === "macos"
      ? [
          "/Applications/Paseo.app/Contents/Resources/bin/paseo",
          home + "/Applications/Paseo.app/Contents/Resources/bin/paseo",
          "/opt/homebrew/bin/paseo",
        ]
      : []),
    "/usr/local/bin/paseo",
    "/usr/bin/paseo",
    home + "/.local/bin/paseo",
    home + "/.npm-global/bin/paseo",
  ];
}

// Isolated interpreter, no shell, no imports from the selected workspace.
const script = String.raw`
import base64, gzip, hashlib, json, os, pwd, re, subprocess, sys, time
d = json.loads(base64.b64decode(sys.argv[1]))
def valid_source(s):
    return isinstance(s,str) and len(s)<=160 and re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*/[a-z0-9]+(?:-[a-z0-9]+)*',s)
def project(p):
    if not re.fullmatch('[a-z][a-z0-9-]{0,127}',p['id']) or type(p['enabled'])!=bool or not isinstance(p['status'],str):
        raise ValueError()
    row = dict(id=p['id'],enabled=p['enabled'],status='running' if p['status']=='running' else 'other')
    install = p.get('installation') or {}
    identity = install.get('identity') or {}
    kind = identity.get('kind')
    if kind in ('npm','git'):
        info = dict(kind=kind)
        reg = identity.get('registry') or {}
        if reg.get('url')=='https://plugins.paseo.sh' and valid_source(reg.get('id')):
            info['registry']=dict(url=reg['url'],id=reg['id'])
        row['installation']=dict(identity=info)
        version = (p.get('npm') or {}).get('version') if kind=='npm' else None
        version = version or install.get('currentRevision')
        if isinstance(version,str) and len(version)<=80 and re.fullmatch(r'(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64}|[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?)',version):
            row['installation']['currentRevision']=version
    return row
try:
    if sys.platform!=d['os']:
        raise ValueError()
    home=pwd.getpwuid(os.getuid()).pw_dir
    if not os.path.isabs(home): raise ValueError()
    os.chdir('/')
    paths=[p.replace('~/',home+'/',1) if p.startswith('~/') else p for p in d['paths']]
    cli=next(p for p in paths if os.path.isfile(p) and os.access(p,os.X_OK))
    # Allow package-manager links within the install prefix only.
    prefix=os.path.dirname(os.path.dirname(cli))
    cli=os.path.realpath(cli)
    if os.path.commonpath([prefix,cli])!=prefix:
        raise ValueError()
    st=os.stat(cli)
    if st.st_uid not in (0,os.getuid()) or st.st_mode & 0o022:
        raise ValueError()
    env=dict(HOME=home,PATH=d['path'],LANG='en_US.UTF-8')
    if os.environ.get('PASEO_HOME'):
        if not os.path.isabs(os.environ['PASEO_HOME']):
            raise ValueError()
        env['PASEO_HOME']=os.environ['PASEO_HOME']
    def run(*args):
        return subprocess.run([cli,*args,'--json'],env=env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,check=True,timeout=75 if 'install' in args else 10).stdout
    status=json.loads(run('status'))
    if status['serverId']!=d['serverId'] or status['localDaemon']!='running':
        raise ValueError()
    if d['source'] is None:
        rows=json.loads(run('plugin','ls'))
        if type(rows)!=list or len(rows)>500:
            raise ValueError()
        result=[project(p) for p in rows]
    else:
        if not valid_source(d['source']):
            raise ValueError()
        run('plugin','install','plugins.paseo.sh/'+d['source'])
        result=True
    data=gzip.compress(json.dumps(result).encode())
    print(d['nonce'],hashlib.sha256(data).hexdigest().upper(),base64.b64encode(data).decode(), 'END',sep=':',flush=True)
except Exception:
    print(d['nonce']+':FAIL',flush=True)
time.sleep(12)
`;

export function posixCommand(
  platform: "macos" | "linux",
  serverId: string,
  nonce: string,
  source?: string,
) {
  const record = encode(
    JSON.stringify({
      os: platform === "macos" ? "darwin" : "linux",
      paths: posixPaths(platform, "~"),
      path:
        (platform === "macos" ? "/opt/homebrew/bin:" : "") +
        "/usr/local/bin:/usr/bin:/bin",
      serverId: destination.shape.serverId.parse(serverId),
      nonce: z.uuid().parse(nonce),
      source:
        source === undefined ? null : item.shape.source.unwrap().parse(source),
    }),
  );
  return { command: "/usr/bin/python3", args: ["-IS", "-c", script, record] };
}
export function command(serverId: string, nonce: string, source?: string) {
  const record = encode(
    JSON.stringify({
      serverId: destination.shape.serverId.parse(serverId),
      nonce: z.uuid().parse(nonce),
      source:
        source === undefined ? null : item.shape.source.unwrap().parse(source),
    }),
  );
  const script = String.raw`
$ErrorActionPreference='Stop'
$env:PSModulePath="$PSHOME\Modules"
[Environment]::CurrentDirectory='C:\Windows\System32'
$d=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${record}')) | ConvertFrom-Json
try {
  Set-Location -LiteralPath 'C:\Windows\System32'
  Get-ChildItem Env: | Where-Object Name -Match '^(NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|PASEO_CLI)$' | ForEach-Object { Remove-Item -LiteralPath ("Env:"+$_.Name) }
  $env:ComSpec='C:\Windows\System32\cmd.exe'
  $env:Path='C:\Windows\System32;C:\Windows'
  Get-ChildItem Env: | Where-Object Name -Match '^PASEO_(HOST|SERVER|ENDPOINT|DAEMON_URL)' | ForEach-Object { Remove-Item -LiteralPath ("Env:"+$_.Name) }
  $programs=[Environment]::GetFolderPath('ProgramFiles')
  $local=[Environment]::GetFolderPath('LocalApplicationData')
  $cli=@("$programs\Paseo","$local\Programs\Paseo") | ForEach-Object { "$_\resources\bin\paseo.cmd" } | Where-Object { $_ -match '^[A-Za-z]:\\' -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
  if(!$cli -or $cli -match '[%!"^&|<>\x00-\x1f]'){throw 1}
  $f=Get-Item -LiteralPath $cli
  while($null -ne $f){
    if($f.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 1}
    if($f -is [IO.FileInfo]){$f=$f.Directory}else{$f=$f.Parent}
  }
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
    if($parsed -isnot [array] -or $parsed.Count -gt 500){throw 1}
    $rows=@(foreach($plugin in $parsed){
      if($plugin.id -isnot [string] -or $plugin.id -cnotmatch '^[a-z][a-z0-9-]{0,127}$' -or $plugin.enabled -isnot [bool] -or $plugin.status -isnot [string]){throw 1}
      $r=@{id=$plugin.id;enabled=$plugin.enabled;status=$(if($plugin.status -ceq 'running'){'running'}else{'other'})}
      $i=$plugin.installation.identity
      if($i.kind -is [string] -and $i.kind -cin @('npm','git')){
        $identity=@{kind=$i.kind}
        if($i.registry.id.Length -le 160 -and $i.registry.url -is [string] -and $i.registry.id -is [string] -and $i.registry.url -ceq 'https://plugins.paseo.sh' -and $i.registry.id -cmatch '^[a-z0-9]+(-[a-z0-9]+)*/[a-z0-9]+(-[a-z0-9]+)*\z'){
          $identity.registry=@{url='https://plugins.paseo.sh';id=$i.registry.id}
        }
        $r.installation=@{identity=$identity}
        $v=$plugin.installation.currentRevision
        if($i.kind -ceq 'npm' -and $plugin.npm.version){$v=$plugin.npm.version}
        if($v -is [string] -and $v.Length -le 80 -and $v -cmatch '^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64}|[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?)\z'){$r.installation.currentRevision=$v}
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
      encode(script, true),
    ],
  };
}
