import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useState } from "react";
import { View, ScrollView, Pressable, Text, TextInput } from "react-native";
import { sync, type Result } from "../shared/sync";
export function SyncScreen({ theme, layout }: PluginScreenProps) {
  const c = theme.colors,
    call = useRpc(sync);
  const [text, edit] = useState(""),
    [data, set] = useState<Result>({ target: "待读取" }),
    [selected, select] = useState<string[]>([]),
    [confirm, ask] = useState(false),
    [busy, wait] = useState(""),
    [log, report] = useState<string[]>([]);
  const [remote, mode] = useState(true),
    [hosts, setHosts] = useState<Result["choices"]>(),
    [spaces, setSpaces] = useState<Result["choices"]>(),
    [serverId, host] = useState(""),
    [workspaceId, space] = useState("");
  const destination = remote ? { serverId, workspaceId } : undefined;
  function reset() {
    set({ target: "待读取" });
    change([]);
    report([]);
  }
  async function discover(id?: string) {
    reset();
    host(id ?? "");
    space("");
    setSpaces(undefined);
    if (!id) setHosts(undefined);
    wait("正在读取连接…");
    try {
      const r = await call(
        id ? { op: "spaces", serverId: id } : { op: "hosts" },
      );
      set(r);
      if (id) setSpaces(r.choices);
      else setHosts(r.choices);
    } catch {
      set({ target: "未知", error: "连接失败，请刷新主机" });
    } finally {
      wait("");
    }
  }
  const rows = data.rows ?? [],
    missing = rows.filter((x) => x.reason === "缺失").map((x) => x.id);
  const ink = { color: c.foreground },
    line = {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      gap: 10,
    } as const;
  function button(label: string, fn: () => void, primary = false) {
    return (
      <Pressable
        accessibilityRole="button"
        disabled={!!busy}
        onPress={fn}
        style={{
          paddingHorizontal: 15,
          paddingVertical: 10,
          borderRadius: 9,
          opacity: busy ? 0.55 : 1,
          backgroundColor: primary ? c.accent : c.surface1,
        }}
      >
        <Text
          style={{
            fontWeight: "600",
            color: primary ? c.accentForeground : c.foreground,
          }}
        >
          {label}
        </Text>
      </Pressable>
    );
  }
  function change(ids: string[]) {
    ask(false);
    select(ids);
  }
  async function run(op: "export" | "preview" | "install", retry?: string) {
    if (busy) return;
    wait("正在读取…");
    ask(false);
    report([]);
    const messages: string[] = [];
    try {
      if (!remote && op === "preview" && text.length > 250000) {
        set({ target: data.target, error: "清单超过 250000 字符" });
        return;
      }
      if (op === "install" && confirm && data.token) {
        for (const id of selected) {
          wait("正在补齐并验证 · " + id);
          try {
            const r = await call({
              op: "install",
              id,
              destination,
              token: data.token,
              confirm: true,
            });
            messages.push(id + " · " + (r.error ?? "已验证运行"));
            if (r.error) {
              report([...messages]);
              break;
            }
          } catch {
            messages.push(id + " · 请求中断，请刷新核实");
            report([...messages]);
            set({ target: data.target });
            change([]);
            return;
          }
          report([...messages]);
        }
      }
      const r = await call(
        remote
          ? { op: "scan", destination: { serverId, workspaceId } }
          : op === "export"
            ? { op }
            : { op: "preview", text },
      );
      set(r);
      if (r.text) edit(r.text);
      change(
        r.rows
          ?.filter(
            (x) =>
              x.reason === "缺失" &&
              (retry ? retry === x.id : op === "preview"),
          )
          .map((x) => x.id) ?? [],
      );
    } catch {
      set({ target: "未知", error: "读取失败，请检查连接或清单长度后重试" });
    } finally {
      wait("");
    }
  }
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.surface0 }}
      contentContainerStyle={{
        padding: layout.compact ? 16 : 30,
        gap: 16,
        maxWidth: 900,
        width: "100%",
        alignSelf: "center",
      }}
    >
      <Text style={{ ...ink, fontSize: 26, fontWeight: "700" }}>插件同步</Text>
      <View style={line}>
        {button(
          "远程补齐",
          () => {
            reset();
            mode(true);
          },
          remote,
        )}
        {button(
          "本机 JSON",
          () => {
            reset();
            mode(false);
          },
          !remote,
        )}
      </View>
      {remote ? (
        <>
          <Text selectable style={ink}>
            从当前管理端读取已启用插件。请选择在线 Windows
            主机和已有工作区。扫描和安装会在目标临时打开 PowerShell
            终端，可能留下终端记录。断线或超时后安装仍可能完成，请先重新扫描。
          </Text>
          {button("刷新在线主机", () => discover())}
          {hosts?.length === 0 && <Text style={ink}>没有在线目标</Text>}
          {hosts?.map((h) => (
            <View key={h.key}>
              {button(
                h.label + " · " + h.key,
                () => discover(h.key),
                serverId === h.key,
              )}
            </View>
          ))}
          {spaces && (
            <Text style={ink}>
              {spaces.length ? "选择目标工作区" : "没有可用工作区"}
            </Text>
          )}
          {spaces?.map((w) => (
            <View key={w.key}>
              {button(
                w.label + " · " + w.key,
                () => {
                  reset();
                  space(w.key);
                },
                workspaceId === w.key,
              )}
            </View>
          ))}
          {!!workspaceId &&
            button("扫描两端并预览差异", () => run("preview"), true)}
          <Text selectable style={ink}>
            {data.target}
          </Text>
        </>
      ) : (
        <>
          <Text selectable style={ink}>
            来源　粘贴的清单　 →　 目标　{data.target}
          </Text>
          <Text style={{ ...ink, opacity: 0.75 }}>
            在源设备导出并全选复制，在目标设备粘贴后预览。导出会替换下方内容。仅识别
            plugins.paseo.sh，版本仅供参考。
          </Text>
          <TextInput
            accessibilityLabel="插件清单"
            multiline
            editable={!busy}
            autoCapitalize="none"
            autoCorrect={false}
            selectTextOnFocus={!!data.text}
            placeholder="粘贴 JSON 清单…"
            value={text}
            onChangeText={(v) => {
              edit(v);
              set({ target: data.target });
              change([]);
              report([]);
            }}
            style={{
              ...ink,
              height: 165,
              textAlignVertical: "top",
              backgroundColor: c.surface1,
              padding: 14,
              borderRadius: 12,
              fontSize: 13,
            }}
          />
          <View style={line}>
            {button("导出本机清单", () => run("export"))}
            {!!text &&
              button(
                data.rows ? "刷新差异" : "预览差异",
                () => run("preview"),
                true,
              )}
          </View>
        </>
      )}
      {!!busy && <Text style={ink}>{busy}</Text>}
      {[...log, ...(data.error ? [data.error] : [])].map((m) => (
        <Text selectable key={m} style={ink}>
          {m}
        </Text>
      ))}
      {data.rows && (
        <>
          <Text style={{ ...ink, fontSize: 17, fontWeight: "600" }}>
            共 {rows.length} 项　缺失 {missing.length}　跳过{" "}
            {rows.length - missing.length}
          </Text>
          {!!missing.length && (
            <View style={line}>
              {button("全选缺失", () => change(missing))}
              {button("清空选择", () => change([]))}
              {!!selected.length &&
                !confirm &&
                button("仅补缺 · " + selected.length, () => ask(true), true)}
            </View>
          )}
          {confirm && (
            <>
              <Text selectable style={ink}>
                {data.target}
                　将信任并运行以下市场插件的最新代码，具有目标主机访问权限。请核对发布者。
                {rows
                  .filter((x) => selected.includes(x.id))
                  .map((x) => x.source)
                  .join("、")}
              </Text>
              <View style={line}>
                {button("取消", () => ask(false))}
                {button("确认安装", () => run("install"), true)}
              </View>
            </>
          )}
          {rows.map((x) => (
            <View
              key={x.id}
              style={{
                ...line,
                paddingVertical: 12,
                borderTopWidth: 1,
                borderColor: c.surface1,
              }}
            >
              <View style={{ flex: 1, minWidth: 145, gap: 5 }}>
                <Text selectable style={{ ...ink, fontWeight: "600" }}>
                  {x.id}　{x.version}
                </Text>
                <Text selectable style={{ ...ink, opacity: 0.7 }}>
                  {x.source ?? "—"}
                </Text>
              </View>
              {x.reason === "缺失" ? (
                <>
                  {button(
                    selected.includes(x.id) ? "✓ 已选" : "□ 缺失",
                    () =>
                      change(
                        selected.includes(x.id)
                          ? selected.filter((i) => i !== x.id)
                          : [...selected, x.id],
                      ),
                    selected.includes(x.id),
                  )}
                  {log.some((m) => m.startsWith(x.id + " ·")) &&
                    button("重试预览", () => run("preview", x.id))}
                </>
              ) : (
                <Text style={ink}>{x.reason}</Text>
              )}
            </View>
          ))}
        </>
      )}
    </ScrollView>
  );
}
